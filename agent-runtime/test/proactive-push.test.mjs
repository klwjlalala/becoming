import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {createServer as createHttpServer} from 'node:http';
import {createServer as createNetServer} from 'node:net';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {Store} from '../store.mjs';
import {Agent} from '../agent.mjs';
import {CapabilityRegistry} from '../capabilities/registry.mjs';
import {ScheduledTaskStore,TaskScheduler} from '../scheduler.mjs';
import {PushService,canonicalizeUrl,maskEndpoint,validatePushEndpoint} from '../push.mjs';

async function freePort(){
  const server=createNetServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const port=server.address().port;
  await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  return port;
}

test('Push endpoint SSRF validation, URL canonicalization, and secret masking enforce strict boundaries',async()=>{
  assert.equal(
    canonicalizeUrl('https://Example.COM/news/ai-2026/?utm_source=twitter&id=42&from=wechat#top'),
    'https://example.com/news/ai-2026?id=42'
  );
  assert.equal(canonicalizeUrl('javascript:alert(1)'),null);

  const masked=maskEndpoint('https://open.feishu.cn/open-apis/bot/v2/hook/secret-token-1234567890');
  assert.doesNotMatch(masked,/secret-token-123/);
  assert.match(masked,/open\.feishu\.cn/);

  await assert.rejects(()=>validatePushEndpoint('http://example.com/hook'),/HTTPS/);
  await assert.rejects(()=>validatePushEndpoint('http://127.0.0.1:9000/hook'),/HTTPS|Loopback/);
  await assert.rejects(()=>validatePushEndpoint('https://127.0.0.1/hook'),/Loopback/);
  await assert.rejects(()=>validatePushEndpoint('https://169.254.169.254/latest/meta-data/'),/Private IP/);
  await assert.rejects(()=>validatePushEndpoint('https://10.0.0.8/hook'),/Private IP/);
  await assert.rejects(()=>validatePushEndpoint('https://user:pass@example.com/hook'),/credentials/);
  await assert.rejects(()=>validatePushEndpoint('https://internal.local/hook'),/Private network/);
  assert.equal(await validatePushEndpoint('http://127.0.0.1:4321/hook',{allowLoopback:true}),'http://127.0.0.1:4321/hook');
});

test('PushService enforces smart_single anti-repeat routing, failover, online skip, and persistence across reopen',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'becoming-push-unit-'));
  const dbPath=join(dir,'agent.sqlite3');
  let store=new Store(dbPath);
  const sent=[];
  let failPrimary=false;
  const fakeFetch=async(url,opts)=>{
    const payload=JSON.parse(opts.body);
    sent.push({url,payload});
    if(url.includes('/primary')&&failPrimary){
      return new Response(JSON.stringify({code:99991,msg:'rate limited'}),{status:200,headers:{'Content-Type':'application/json'}});
    }
    return new Response(JSON.stringify({code:0,msg:'ok'}),{status:200,headers:{'Content-Type':'application/json'}});
  };
  try{
    let push=new PushService(store,{fetchImpl:fakeFetch,allowLoopback:true});
    const ch2=await push.createChannel({name:'备用 Bark',kind:'bark',endpoint:'http://127.0.0.1:9999/backup',priority:20});
    const ch1=await push.createChannel({name:'主飞书群',kind:'feishu',endpoint:'http://127.0.0.1:9999/primary',priority:5});
    assert.equal(push.listChannels()[0].id,ch1.id,'Channels must sort by priority ascending');
    assert.equal(push.listChannels()[0].endpoint,undefined,'Public channel list must not expose raw endpoint');
    await assert.rejects(()=>push.createChannel({name:'坏类型',kind:'sms',endpoint:'http://127.0.0.1:9999/x'}),/Invalid push channel kind/);

    // 1. Offline + smart_single: sends ONLY to primary, skips backup without blasting multiple channels
    const r1=await push.dispatchProactivePush({
      task:{id:'t1',name:'早间 AI 简报',conversation_id:'default'},
      title:'早间 AI 简报',
      body:'- 发布新推理引擎 [详见报道](https://example.com/a1?utm_source=x)'
    });
    assert.equal(r1.external_delivered,1);
    assert.equal(sent.length,1);
    assert.match(sent[0].url,/\/primary$/);
    assert.equal(sent[0].payload.msg_type,'text');
    assert.ok(r1.receipts.some(r=>r.channel_id===ch2.id&&r.status==='skipped_already_delivered'));

    // 2. Exact same news URL from another task (with different tracking query) -> blocked globally before hitting any channel!
    const rDup=await push.dispatchProactivePush({
      task:{id:'t2',name:'午间科技追踪',conversation_id:'default'},
      title:'午间科技追踪',
      body:'- 重点新闻：[点击查看](https://example.com/a1?from=timeline)'
    });
    assert.equal(rDup.skipped_duplicate,true);
    assert.equal(sent.length,1,'Duplicate item must never be re-pushed to any channel');

    // 3. Online in chat -> delivers in-app SSE ONLY and skips external channels
    const sseEvents=[];
    const off=push.registerClient((name,data)=>sseEvents.push({name,data}),{activeInChat:true,conversationId:'default',clientId:'tab-1'});
    const rOnline=await push.dispatchProactivePush({
      task:{id:'t1',name:'早间 AI 简报',conversation_id:'default'},
      title:'早间 AI 简报',
      body:'- 全新开源语音模型发布 https://example.com/voice-2026'
    });
    off();
    assert.equal(rOnline.skipped_external_online,true);
    assert.equal(sseEvents.length,1);
    assert.equal(sseEvents[0].name,'proactive_message');
    assert.equal(sent.length,1,'Should not push externally while user is actively viewing chat');

    // 4. Primary channel fails -> automatically fails over to backup Bark channel
    failPrimary=true;
    const rFailover=await push.dispatchProactivePush({
      task:{id:'t1',name:'晚间快讯',conversation_id:'default'},
      title:'晚间快讯',
      body:'- 突破性固态电池试产 https://example.com/battery-2026'
    });
    assert.equal(rFailover.external_delivered,1);
    assert.equal(sent.length,3,'Primary failed (call 2), backup succeeded (call 3)');
    assert.match(sent[2].url,/\/backup$/);
    assert.equal(sent[2].payload.group,'Becoming');
    assert.ok(rFailover.receipts.some(r=>r.channel_id===ch1.id&&r.status==='failed'));
    assert.ok(rFailover.receipts.some(r=>r.channel_id===ch2.id&&r.status==='delivered'));

    // 5. Reopen SQLite verifies channels, settings & known items persist
    push.updateSettings({delivery_mode:'all_enabled',skip_external_when_online:false});
    store.close();
    store=new Store(dbPath);
    push=new PushService(store,{fetchImpl:fakeFetch,allowLoopback:true});
    assert.equal(push.getSettings().delivery_mode,'all_enabled');
    assert.equal(push.getSettings().skip_external_when_online,false);
    assert.equal(push.listChannels().length,2);
    assert.ok(push.listKnownItems().length>=3);
  }finally{
    store.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

test('TaskScheduler on_change mode deduplicates against chat turns, silent-skips [NO_NEW_UPDATE], and exposes capabilities cleanly',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'becoming-push-sched-'));
  const store=new Store(join(dir,'agent.sqlite3'));
  const webhookCalls=[];
  const fakeFetch=async(url,opts)=>{
    webhookCalls.push({url,body:JSON.parse(opts.body)});
    return new Response(JSON.stringify({errcode:0,errmsg:'ok'}),{status:200,headers:{'Content-Type':'application/json'}});
  };
  try{
    const pushService=new PushService(store,{fetchImpl:fakeFetch,allowLoopback:true});
    await pushService.createChannel({name:'企微通知',kind:'wecom',endpoint:'http://127.0.0.1:9998/wecom',priority:1});

    const registry=new CapabilityRegistry();
    const taskStore=new ScheduledTaskStore(store);

    let replyScript=[];
    const mockModel={
      async completeStructured(messages){
        const next=replyScript.shift();
        return typeof next==='function'?next(messages):next;
      }
    };
    const agent=new Agent(store,mockModel,{capabilities:registry,pushService});
    const scheduler=new TaskScheduler({taskStore,agent,pushService});
    scheduler.registerCapabilities(registry);
    pushService.registerCapabilities(registry);

    // 1. User discusses an article URL in normal chat -> passively captured into known ledger
    replyScript.push({text:'这篇文章分析得很透彻，我已经记下你关注这个方向了。',tool_calls:[]});
    await agent.reply('我刚看了这篇文章 https://news.example.com/chip-breakthrough?utm_source=rss 挺有意思');
    assert.equal(pushService.listKnownItems().some(i=>i.canonical_url==='https://news.example.com/chip-breakthrough'),true);

    // 2. Agent creates an on_change monitoring task & inspects push_channels_status via capability loop
    replyScript.push(
      {text:'',tool_calls:[{id:'d1',type:'function',function:{name:'discover_capabilities',arguments:JSON.stringify({query:'定时任务 推送渠道'})}}]},
      {
        text:'',
        tool_calls:[
          {
            id:'c1',
            type:'function',
            function:{
              name:'schedule_create',
              arguments:JSON.stringify({
                name:'芯片动态监听',
                prompt:'检索最新芯片行业新闻并只汇报我没看过的新动态',
                schedule_kind:'interval',
                interval_minutes:60,
                notify_mode:'on_change'
              })
            }
          },
          {id:'c2',type:'function',function:{name:'push_channels_status',arguments:'{}'}}
        ]
      },
      messages=>{
        const statusMsg=messages.find(m=>m.role==='tool'&&m.tool_call_id==='c2');
        assert.ok(statusMsg&&statusMsg.content.includes('企微通知'));
        assert.doesNotMatch(statusMsg.content,/127\.0\.0\.1:9998\/wecom/,'Raw webhook URL must not be exposed to LLM');
        return {text:'已为你开启「芯片动态监听」，每小时检查一次，只在有新动态且未看过时才推送。',tool_calls:[]};
      }
    );
    const setupTurn=await agent.reply('帮我每小时监听芯片动态，有新进展再发我，顺便看看我的推送通道状态');
    assert.match(setupTurn.assistant,/芯片动态监听/);
    const task=taskStore.list()[0];
    assert.equal(task.notify_mode,'on_change');

    const turnsBefore=store.history(50).length;

    // 3. First monitoring run returns ONLY the article URL the user already discussed in chat -> deterministic dedup silent-skips!
    replyScript.push(messages=>{
      assert.match(messages[0].content,/用户已知内容/);
      assert.match(messages[0].content,/chip-breakthrough/);
      return {text:'- 芯片突破报道：https://news.example.com/chip-breakthrough?from=share',tool_calls:[]};
    });
    const run1=await scheduler.executeTask(task.id,{trigger:'schedule'});
    assert.equal(run1.run.status,'success');
    assert.equal(run1.run.turn_id,null,'Duplicate on_change run must not pollute chat history');
    assert.equal(run1.run.push_status,'skipped_duplicate');
    assert.equal(store.history(50).length,turnsBefore);
    assert.equal(webhookCalls.length,0,'No external push for already-known URL');

    // 4. Second monitoring run emits [NO_NEW_UPDATE] -> silent skip, zero chat spam, zero push
    replyScript.push({text:'[NO_NEW_UPDATE] 过去一小时没有新的芯片行业重大动态。',tool_calls:[]});
    const run2=await scheduler.executeTask(task.id,{trigger:'schedule'});
    assert.equal(run2.run.turn_id,null);
    assert.equal(run2.run.push_status,'skipped_no_change');
    assert.equal(store.history(50).length,turnsBefore);
    assert.equal(webhookCalls.length,0);

    // 5. Third monitoring run discovers genuinely NEW news -> persists turn & pushes to WeCom!
    replyScript.push({text:'- 某晶圆厂宣布 2nm 量产时间提前：[详情](https://news.example.com/2nm-early)',tool_calls:[]});
    const run3=await scheduler.executeTask(task.id,{trigger:'schedule'});
    assert.ok(run3.run.turn_id,'Genuine new update must persist chat turn');
    assert.equal(run3.run.push_status,'delivered');
    assert.equal(store.history(50).length,turnsBefore+1);
    assert.equal(webhookCalls.length,1);
    assert.equal(webhookCalls[0].body.msg_type,'markdown');
  }finally{
    store.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

test('Web server exposes push APIs, streams live in-app proactive messages over /api/events, and keeps webhook secrets out of export',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'becoming-push-web-'));
  const hookHits=[];
  const webhookServer=createHttpServer(async(req,res)=>{
    let raw='';for await(const c of req)raw+=c;
    hookHits.push(JSON.parse(raw||'{}'));
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({code:0}));
  });
  await new Promise(resolve=>webhookServer.listen(0,'127.0.0.1',resolve));
  const hookPort=webhookServer.address().port;

  const gateway=createHttpServer(async(req,res)=>{
    if(req.url==='/v1/llm/stream'){
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
      res.write('data: '+JSON.stringify({choices:[{delta:{content:'- 新动态：开源多模态模型发布 https://example.com/live-sse-news'},finish_reason:'stop'}]})+'\n\n');
      res.end('data: [DONE]\n\n');
      return;
    }
    if(req.url==='/v1/llm/complete'){
      res.writeHead(200,{'Content-Type':'application/json'});
      res.end(JSON.stringify({text:JSON.stringify({should_archive:false,reason:'简讯'}),tool_calls:[],finish_reason:'stop'}));
      return;
    }
    res.writeHead(404);res.end();
  });
  await new Promise(resolve=>gateway.listen(0,'127.0.0.1',resolve));
  const gwPort=gateway.address().port,port=await freePort(),base='http://127.0.0.1:'+port;
  const runtimeDir=fileURLToPath(new URL('..',import.meta.url));
  const child=spawn(process.execPath,['server.mjs'],{
    cwd:runtimeDir,stdio:'ignore',
    env:{
      ...process.env,
      BECOMING_LOCAL_PORT:String(port),
      BECOMING_LOCAL_DB:join(dir,'agent.sqlite3'),
      BECOMING_LOCAL_GROWTH_DB:join(dir,'growth.sqlite3'),
      BECOMING_GATEWAY:'http://127.0.0.1:'+gwPort,
      BECOMING_ENABLE_LONG_MEMORY:'0',
      BECOMING_ENABLE_PERSONAL_UNDERSTANDING:'0',
      BECOMING_DISABLE_SCHEDULER:'1',
      BECOMING_DISABLE_AUTH:'1',
      BECOMING_ALLOW_LOOPBACK_PUSH:'1'
    }
  });
  try{
    let ready=false;
    for(let i=0;i<50;i++){
      try{const r=await fetch(base+'/api/status');if(r.ok){ready=true;break;}}catch{}
      await delay(50);
    }
    assert.equal(ready,true,'server did not start');

    // UI must NOT use browser Notification API
    const appJs=await (await fetch(base+'/app.js')).text();
    assert.doesNotMatch(appJs,/Notification\.requestPermission|new Notification\(/,'Must not use browser notifications');
    assert.match(appJs,/\/api\/events/);

    // CSRF rejected without Origin
    const noOrigin=await fetch(base+'/api/push/channels',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'x',kind:'webhook',endpoint:`http://127.0.0.1:${hookPort}/secret-hook-token`})});
    assert.equal(noOrigin.status,403);

    // Create channel & test delivery
    const secretEndpoint=`http://127.0.0.1:${hookPort}/secret-hook-token-999`;
    const createdCh=await fetch(base+'/api/push/channels',{
      method:'POST',
      headers:{'Content-Type':'application/json',Origin:base},
      body:JSON.stringify({name:'测试飞书',kind:'feishu',endpoint:secretEndpoint,priority:5})
    }).then(r=>r.json());
    assert.ok(createdCh.channel?.id);
    assert.equal(createdCh.channel.endpoint,undefined);

    const testRes=await fetch(base+'/api/push/channels/'+createdCh.channel.id+'/test',{
      method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:'{}'
    }).then(r=>r.json());
    assert.equal(testRes.ok,true);
    assert.equal(hookHits.length,1);

    // Open live SSE /api/events while active in chat -> manual/scheduled run delivers in-app & skips external duplicate!
    const sseAbort=new AbortController();
    const sseRes=await fetch(base+'/api/events?client_id=tab-test&active_in_chat=1&conversation=default',{signal:sseAbort.signal});
    assert.equal(sseRes.status,200);
    const reader=sseRes.body.getReader();
    const decoder=new TextDecoder();
    let sseBuf='';
    const readUntil=async(pattern)=>{
      for(let i=0;i<20;i++){
        if(pattern.test(sseBuf))return sseBuf;
        const {value,done}=await reader.read();
        if(done)break;
        sseBuf+=decoder.decode(value,{stream:true});
        if(pattern.test(sseBuf))return sseBuf;
      }
      return sseBuf;
    };
    await readUntil(/event: ready/);

    const taskRes=await fetch(base+'/api/scheduled-tasks',{
      method:'POST',
      headers:{'Content-Type':'application/json',Origin:base},
      body:JSON.stringify({name:'AI 快讯',prompt:'检索最新动态',schedule_kind:'daily',time_of_day:'09:00',notify_mode:'on_change'})
    }).then(r=>r.json());

    const runRes=await fetch(base+'/api/scheduled-tasks/'+taskRes.task.id+'/run',{
      method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:'{}'
    }).then(r=>r.json());
    assert.equal(runRes.run.status,'success');
    assert.equal(runRes.run.push_status,'skipped_online','Active in-app user should get SSE delivery without duplicate external webhook');
    assert.equal(hookHits.length,1,'External webhook must NOT be hit again while user is actively viewing chat');

    const streamText=await readUntil(/event: proactive_message/);
    assert.match(streamText,/event: proactive_message/);
    assert.match(streamText,/live-sse-news/);
    sseAbort.abort();

    // Local export must NOT leak raw webhook endpoint secret
    const exportText=await (await fetch(base+'/api/local-data/export')).text();
    assert.doesNotMatch(exportText,/secret-hook-token-999/);
  }finally{
    child.kill('SIGTERM');
    await new Promise(resolve=>child.once('exit',resolve));
    await new Promise(resolve=>gateway.close(resolve));
    await new Promise(resolve=>webhookServer.close(resolve));
    rmSync(dir,{recursive:true,force:true});
  }
});
