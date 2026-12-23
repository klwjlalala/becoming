import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

import {Store} from '../store.mjs';
import {Agent,BackgroundWorker,resolveAdaptiveReasoningEffort} from '../agent.mjs';
import {CapabilityRegistry,runCapabilityLoop} from '../capabilities/registry.mjs';
import {isPrivateIp,assertPublicHttpUrl,evaluateMathExpression} from '../capabilities/research.mjs';
import {registerRichVisualCapabilities} from '../capabilities/visual-widgets.mjs';
import {LongMemory} from '../memory.mjs';
import {HistoricalMemory} from '../memory-search.mjs';
import {PersonalUnderstanding} from '../understanding.mjs';
import {ConversationCompactor} from '../context-compaction.mjs';
import {ChatArchiveStore} from '../chat-archive.mjs';
import {ScheduledTaskStore,TaskScheduler,computeNextRunAt} from '../scheduler.mjs';
import {PushService} from '../push.mjs';
import {AuthStore,RateLimiter} from '../auth.mjs';

test('SSRF guard blocks IPv4-mapped IPv6 hex/dotted forms, NAT64, and reserved ranges while permitting public IPs',async()=>{
  // Canonicalized hex forms produced by WHATWG URL parser for ::ffff:127.0.0.1 etc.
  assert.equal(isPrivateIp('::ffff:7f00:1'),true);
  assert.equal(isPrivateIp('::ffff:a9fe:a9fe'),true);
  assert.equal(isPrivateIp('::ffff:a00:1'),true);
  assert.equal(isPrivateIp('::ffff:c0a8:101'),true);
  assert.equal(isPrivateIp('64:ff9b::7f00:1'),true);
  assert.equal(isPrivateIp('64:ff9b:1::1'),true);
  assert.equal(isPrivateIp('::ffff:0:7f00:1'),true);
  assert.equal(isPrivateIp('2002:7f00:0001::1'),true);
  assert.equal(isPrivateIp('fec0::1'),true);
  assert.equal(isPrivateIp('198.18.0.1'),true);
  assert.equal(isPrivateIp('93.184.216.34'),false);
  assert.equal(isPrivateIp('2606:2800:220:1:248:1893:25c8:1946'),false);

  await assert.rejects(()=>assertPublicHttpUrl('http://[::ffff:127.0.0.1]:8000/health'),/private IP/);
  await assert.rejects(()=>assertPublicHttpUrl('http://[::ffff:169.254.169.254]/latest/meta-data/'),/private IP/);
  await assert.rejects(()=>assertPublicHttpUrl('http://[::ffff:10.0.0.1]/'),/private IP/);
});

test('calculate enforces operator precedence, prototype safety, arity, percent suffix, **, and safe integer precision',()=>{
  assert.equal(evaluateMathExpression('-2^2').value,-4);
  assert.equal(evaluateMathExpression('(-2)^2').value,4);
  assert.equal(evaluateMathExpression('2^-3').value,0.125);
  assert.equal(evaluateMathExpression('2**10').value,1024);
  assert.equal(evaluateMathExpression('100 * 5%').value,5);
  assert.equal(evaluateMathExpression('10 % 3').value,1);
  assert.equal(evaluateMathExpression('1234567890123').value,1234567890123);
  assert.throws(()=>evaluateMathExpression('constructor(1)'),/Unknown function/);
  assert.throws(()=>evaluateMathExpression('sqrt()'),/requires 1 argument/);
});

test('runCapabilityLoop runs parallelSafe tools concurrently, strips UI blocks from LLM context, aggregates usage, and breaks duplicate loops',async()=>{
  const registry=new CapabilityRegistry();
  registerRichVisualCapabilities(registry);
  let activeCount=0,peakActive=0;
  registry.register({
    name:'slow_read',
    description:'Parallel-safe read tool.',
    category:'research',
    alwaysAvailable:true,
    parallelSafe:true,
    parameters:{type:'object',properties:{id:{type:'string',minLength:1,maxLength:20}},required:['id'],additionalProperties:false},
    handler:async({id})=>{
      activeCount++;
      peakActive=Math.max(peakActive,activeCount);
      await delay(35);
      activeCount--;
      return {id,payload:'x'.repeat(25000)}; // test compactEnvelope when huge
    }
  });
  registry.register({
    name:'huge_read',
    description:'Oversized output tool.',
    category:'research',
    alwaysAvailable:true,
    parallelSafe:true,
    parameters:{type:'object',properties:{},additionalProperties:false},
    handler:()=>({blob:'y'.repeat(60000)})
  });

  let round=0;
  let seenToolMessages=[];
  const model={
    completeStructured:async(messages)=>{
      round++;
      if(round===1){
        return {
          text:'',
          usage:{prompt_tokens:100,completion_tokens:20,total_tokens:120,prompt_tokens_details:{cached_tokens:60}},
          tool_calls:[
            {id:'p1',type:'function',function:{name:'slow_read',arguments:'{"id":"a"}'}},
            {id:'p2',type:'function',function:{name:'slow_read',arguments:'{"id":"b"}'}},
            {id:'p3',type:'function',function:{name:'huge_read',arguments:''}},
            {id:'v1',type:'function',function:{name:'card_grid_create',arguments:JSON.stringify({columns:2,cards:[{icon:'unknown_icon',title:'一',description:'说明一'},{icon:'brain',title:'二',description:'说明二'}]})}}
          ]
        };
      }
      seenToolMessages=messages.filter(m=>m.role==='tool');
      return {
        text:'已完成并行读取与可视化展示。',
        usage:{prompt_tokens:150,completion_tokens:30,total_tokens:180},
        tool_calls:[]
      };
    }
  };

  const result=await runCapabilityLoop(model,[{role:'user',content:'并发读取并生成卡片'}],registry);
  assert.equal(peakActive,2,'Parallel-safe tools should execute concurrently');
  assert.deepEqual(result.events.map(e=>e.call_id),['p1','p2','p3','v1'],'Deterministic ordering must be preserved');
  assert.equal(result.events[2].status,'completed','Empty string args and >48KB output should succeed via truncation');
  assert.equal(result.blocks.length,1);
  assert.equal(result.blocks[0].cards[0].icon,'spark','Relaxed icon schema should allow builder fallback');

  // Verify UI-only blocks were stripped from LLM tool message
  const visualToolMsg=seenToolMessages.find(m=>m.tool_call_id==='v1');
  const parsedVisual=JSON.parse(visualToolMsg.content);
  assert.equal(parsedVisual.result.blocks,undefined,'UI blocks must not be echoed back into LLM context');
  assert.match(parsedVisual.result.embed_marker,/^\[\[visual:vis_/);

  // Verify usage aggregation
  assert.deepEqual(result.usage,{prompt_tokens:250,completion_tokens:50,total_tokens:300,cached_tokens:60});
});

test('runCapabilityLoop gracefully synthesizes final answer on budget exhaustion and blocks infinite duplicate calls',async()=>{
  const registry=new CapabilityRegistry();
  let calls=0;
  registry.register({
    name:'ping_tool',
    description:'Test tool.',
    alwaysAvailable:true,
    parameters:{type:'object',properties:{q:{type:'string',minLength:1,maxLength:20}},required:['q'],additionalProperties:false},
    handler:({q})=>{calls++;return {echo:q};}
  });

  // 1. Duplicate loop breaker + graceful synthesis on maxRounds
  let round=0;
  const dupModel={
    completeStructured:async(messages,{tools,tool_choice})=>{
      round++;
      if(tool_choice==='none'||tools.length===0){
        const hasDupErr=messages.some(m=>m.role==='tool'&&m.content.includes('duplicate_tool_call_blocked'));
        assert.ok(hasDupErr,'Duplicate breaker error must be surfaced to model');
        return {text:'已基于已有结果完成总结。',tool_calls:[]};
      }
      return {text:'',tool_calls:[{id:'dup-'+round,type:'function',function:{name:'ping_tool',arguments:'{"q":"same"}'}}]};
    }
  };
  const res=await runCapabilityLoop(dupModel,[{role:'user',content:'测试防循环'}],registry,{maxRounds:3,maxCalls:10});
  assert.equal(res.answer,'已基于已有结果完成总结。');
  assert.equal(calls,2,'Only 2 identical calls should execute before duplicate breaker triggers');

  // 2. Actionable validation errors & integer enum enforcement
  const missingErr=await registry.execute('ping_tool',{});
  assert.equal(missingErr.ok,false);
  assert.match(missingErr.error,/missing required field "q"/);
  const extraErr=await registry.execute('ping_tool',{q:'ok',extra:1});
  assert.match(extraErr.error,/unexpected field\(s\): extra/);

  registerRichVisualCapabilities(registry);
  const badCols=await registry.execute('card_grid_create',{columns:99,cards:[{icon:'brain',title:'a',description:'b'},{icon:'brain',title:'c',description:'d'}]});
  assert.equal(badCols.ok,false);
  assert.match(badCols.error,/must be one of \[2, 3\]/);
});

test('Agent optimizes token economy: prefix cache order, adaptive reasoning, trivial bg skip, per-conversation concurrency, and visual digests',async()=>{
  // 1. Adaptive reasoning effort
  assert.equal(resolveAdaptiveReasoningEffort('早安'), 'low');
  assert.equal(resolveAdaptiveReasoningEffort('谢谢！'), 'low');
  assert.equal(resolveAdaptiveReasoningEffort('帮我算一下房贷月供'), 'medium');
  assert.equal(resolveAdaptiveReasoningEffort('今天天气好像还不错呀，你吃午饭了吗？'), 'medium');
  assert.equal(resolveAdaptiveReasoningEffort('请帮我对比分析这两种数据库架构方案的长期取舍和风险'), 'high');
  assert.equal(resolveAdaptiveReasoningEffort('早安',{explicit:'high'}),'high');

  // Verify OpenAPI-3.0-safe toolSpecs strip internal nullable flag while still accepting null at runtime
  const archiveTestStore=new Store(':memory:');
  try{
    const arch=new ChatArchiveStore(archiveTestStore);
    const reg=new CapabilityRegistry();
    arch.registerCapabilities(reg);
    const spec=reg.toolSpecs(['propose_archive_card'])[0];
    assert.equal(spec.function.parameters.properties.target_id.type,'string','Wire schema must use OpenAPI-3.0-safe scalar type');
    assert.equal(spec.function.parameters.properties.target_id.nullable,undefined,'Internal nullable flag must be stripped from wire toolSpecs');
    const created=await reg.execute('propose_archive_card',{mode:'create',target_id:null,title:'测试卡',summary:'摘要',content:'正文',category:'idea'});
    assert.equal(created.ok,true,'Runtime validator must allow null target_id on create');
  }finally{archiveTestStore.close();}

  // Verify invalid calendar rollover date rejected in scheduler
  assert.throws(()=>computeNextRunAt({schedule_kind:'once',run_at:'2026-02-31T09:00:00',tz_offset_minutes:-480}),/Invalid run_at/);

  // 2. Prefix cache ordering + visual digest in history + trivial background skip + per-conversation concurrency
  const store=new Store(':memory:');
  try{
    const convB=store.createConversation('并发会话 B');
    const memory=new LongMemory(store,{complete:async()=>'[]'});
    const understanding=new PersonalUnderstanding(store,{complete:async()=>'{"evidence":[],"operations":[],"confirmation":null}'});
    const registry=new CapabilityRegistry();
    registerRichVisualCapabilities(registry);

    let firstSystem='',secondUserHistory='',releaseConvA=null;
    const convAStarted=new Promise(resolve=>{releaseConvA=resolve;});
    let unblockConvA=null;
    const convAGate=new Promise(resolve=>{unblockConvA=resolve;});
    const order=[];

    const mockModel={
      async completeStructured(messages,{reasoningEffort}){
        const userMsg=messages.at(-1).content;
        if(userMsg==='早安'){
          firstSystem=messages[0].content;
          assert.equal(reasoningEffort,'low');
          return {text:'早安！新的一天开始了。',tool_calls:[],usage:{prompt_tokens:100,completion_tokens:15,total_tokens:115}};
        }
        if(userMsg==='阻塞会话A'){
          order.push('A-start');
          releaseConvA();
          await convAGate;
          order.push('A-end');
          return {
            text:'这是A的回复\n[[visual:vis_12345678]]',
            tool_calls:[],
            usage:{prompt_tokens:120,completion_tokens:20,total_tokens:140}
          };
        }
        if(userMsg==='快速会话B'){
          order.push('B-done');
          return {text:'这是B的回复',tool_calls:[]};
        }
        secondUserHistory=messages.filter(m=>m.role==='assistant').map(m=>m.content).join('\n');
        return {text:'展开讲第一层内容。',tool_calls:[]};
      }
    };

    const agent=new Agent(store,mockModel,{memory,understanding,capabilities:registry,historyTurns:8,defaultReasoningEffort:null});
    const t1=await agent.reply('早安','default');
    assert.equal(t1.reasoning_effort,'low');
    assert.equal(t1.usage.total_tokens,115);
    assert.equal(store.jobs(t1.id).length,0,'Trivial greeting should skip background memory/understanding extraction jobs');
    // Verify date-only context (no HH:mm) placed after static instructions
    assert.doesNotMatch(firstSystem,/【当前时间】.*\d{2}:\d{2}/,'Minute precision must not bust prefix cache');
    assert.ok(firstSystem.indexOf('【可用工具】')<firstSystem.indexOf('【当前时间】'),'Static rules must precede date context');

    // Concurrency across conversations A and B
    const pA=agent.reply('阻塞会话A','default');
    await convAStarted;
    const pB=agent.reply('快速会话B',convB.id);
    const tB=await pB;
    assert.equal(tB.assistant,'这是B的回复');
    unblockConvA();
    await pA;
    assert.deepEqual(order,['A-start','B-done','A-end'],'Conversation B must not be blocked by Conversation A');

    // Visual block digest appears in subsequent turn history
    store.append('给我画个同心圆','看下图\n[[visual:vis_aaaaaaaa]]',[],'default',null,null,[{type:'concept_diagram',diagram_type:'concentric',title:'学习同心圆',layers:[{label:'舒适区'},{label:'挑战区'}]}]);
    await agent.reply('展开讲讲刚才图里的挑战区','default');
    assert.match(secondUserHistory,/本轮展示的视觉内容.*学习同心圆.*挑战区/);
  }finally{
    store.close();
  }
});

test('PersonalUnderstanding avoids reflective false-positive flood and memory modules parse fenced JSON with low effort',async()=>{
  const store=new Store(':memory:');
  try{
    const seenOpts=[];
    const fencedModel={
      async complete(messages,opts){
        seenOpts.push(opts);
        const sys=messages[0].content;
        if(sys.includes('长期记忆检索条件解析器'))return '```json\n{"topics":["职业"],"start":null,"end":null,"include_history":false}\n```';
        if(sys.includes('记忆证据选择器'))return '```json\n[1]\n```';
        if(sys.includes('记忆提取器'))return '```json\n[{"key":"职业","category":"fact","quote":"我的职业是前端工程师","replaces":null}]\n```';
        return '```json\n{"evidence":[{"ref":"e1","turn_index":0,"quote":"我非常重视长期自主权和深度思考","kind":"direct_statement","event_time":null}],"operations":[{"operation":"CREATE","claim_ref":"c1","claim_id":null,"expected_version":null,"content":"用户重视长期自主权和深度思考","dimension":"values","basis":"explicit_statement","scope":{},"temporal_scope":"当前","evidence":[{"ref":"e1","relation":"support"}],"reason":"明确陈述"}],"confirmation":null}\n```';
      }
    };

    const u=new PersonalUnderstanding(store,fencedModel,{utilityModel:'fast-mini'});
    const turnU=store.append('我非常重视长期自主权和深度思考','我记住了你的这个侧重。');
    await u.processTurn(turnU.id);
    assert.equal(u.list().length,1);
    assert.equal(seenOpts.at(-1).reasoningEffort,'low');
    assert.equal(seenOpts.at(-1).model,'fast-mini');

    // Technical question containing generic "选择" must NOT trigger false-positive reflective flood
    assert.equal(u.retrieve('Redis 和 SQLite 怎么选择').length,0,'Generic technical query with 选择 should not dump personal claims');
    // Genuine personal reflection DOES retrieve
    assert.equal(u.retrieve('我最近很迷茫，不知道自己真正想要什么').length,1);

    // HistoricalMemory parses fenced JSON + respects retrievalSuppression + passes utilityModel/low effort
    const hm=new HistoricalMemory(store,fencedModel,{improved:true,utilityModel:'fast-mini'});
    const turnM=store.append('我的职业是前端工程师','了解了。');
    const extracted=await hm.extract(turnM.id);
    assert.equal(extracted.written.length,1);
    assert.equal((await hm.retrieve('先别给我方案，我只是想说说')).length,0,'HistoricalMemory must honor listen_only suppression');
    const recalled=await hm.retrieve('我的职业是什么');
    assert.equal(recalled.length,1);
    assert.ok(seenOpts.every(o=>o.reasoningEffort==='low'&&o.model==='fast-mini'));
  }finally{
    store.close();
  }
});

test('BackgroundWorker backoff, error preservation, timeout, Compactor clear-race, Scheduler timezone, Push reconnect, and Async Auth',async()=>{
  const store=new Store(':memory:');
  try{
    // 1. BackgroundWorker error preservation & backoff & timeout
    const t=store.append('测试任务','ok',['fail.job','hang.job']);
    const worker=new BackgroundWorker(store,{
      'fail.job':()=>{throw Error('Upstream 429 rate limited');},
      'hang.job':()=>delay(500)
    },{retryBackoffMs:[60_000,120_000],jobTimeoutMs:50});

    const now=Date.now();
    assert.equal(await worker.tick(now),true);
    const jFail=store.jobs(t.id).find(j=>j.kind==='fail.job');
    assert.equal(jFail.status,'pending');
    assert.match(jFail.error,/Upstream 429/);
    assert.ok(jFail.next_retry_at,'Backoff should set next_retry_at');

    // Second tick runs hang.job (since fail.job is backed off) and times out cleanly without deadlocking worker.active
    assert.equal(await worker.tick(now+10),true);
    assert.equal(worker.active,false);
    const jHang=store.jobs(t.id).find(j=>j.kind==='hang.job');
    assert.match(jHang.error,/timed out/);

    // 2. Compactor clear-race protection
    let releaseCompact=null;
    const compactGate=new Promise(r=>{releaseCompact=r;});
    const compactor=new ConversationCompactor(store,{complete:async()=>{await compactGate;return '- 旧摘要';}},{keepRecent:1,minBatch:1});
    const c2=store.createConversation('清空竞态');
    store.append('第一轮','答一',[],c2.id);
    store.append('第二轮','答二',[],c2.id);
    const compactPromise=compactor.compact(c2.id,{keepRecent:1});
    store.db.prepare('DELETE FROM turns WHERE conversation_id=?').run(c2.id);
    releaseCompact();
    const compactRes=await compactPromise;
    assert.equal(compactRes.status,'stale');
    assert.equal(compactor.getSummary(c2.id),null);

    // 3. Scheduler timezone-aware once & HH:MM normalization
    const onceIso=computeNextRunAt({schedule_kind:'once',run_at:'2026-12-25T09:00:00',tz_offset_minutes:-480});
    assert.equal(onceIso,'2026-12-25T01:00:00.000Z','Local naive timestamp should apply tz_offset_minutes (-480 => UTC+8)');
    const dailyIso=computeNextRunAt({schedule_kind:'daily',time_of_day:'9:05',tz_offset_minutes:-480},Date.parse('2026-12-25T00:00:00Z'));
    assert.equal(dailyIso,'2026-12-25T01:05:00.000Z');

    // 4. PushService presence reconnect race
    const push=new PushService(store);
    const unregOld=push.registerClient(()=>{},{activeInChat:true,conversationId:'default',clientId:'tab-1'});
    const unregNew=push.registerClient(()=>{},{activeInChat:true,conversationId:'default',clientId:'tab-1'});
    unregOld();
    assert.equal(push.isActivelyInChat('default'),true,'Closing stale socket must not wipe newer connection presence');
    unregNew();
    assert.equal(push.isActivelyInChat('default'),false);

    // 5. AuthStore async scrypt + RateLimiter bounded keys
    const dir=mkdtempSync(join(tmpdir(),'becoming-auth-async-'));
    try{
      const auth=new AuthStore(join(dir,'auth.sqlite3'));
      const reg=await auth.registerAsync({identifier:'async@example.com',password:'StrongPass123!'});
      assert.equal(reg.user.email,'async@example.com');
      const logged=await auth.loginAsync({identifier:'async@example.com',password:'StrongPass123!'});
      assert.equal(logged.user.id,reg.user.id);
      assert.ok(auth.authenticateToken(logged.token));
      auth.close();
    }finally{rmSync(dir,{recursive:true,force:true});}

    const limiter=new RateLimiter({maxAttempts:2,windowMs:60_000,maxKeys:3});
    limiter.check('k1');limiter.check('k2');limiter.check('k3');limiter.check('k4');
    assert.equal(limiter.buckets.size,3,'RateLimiter must cap bucket map size');
  }finally{
    store.close();
  }
});
