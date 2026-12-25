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
import {ChatArchiveStore,ChatArchiveAdvisor} from '../chat-archive.mjs';

async function freePort(){
  const server=createNetServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const port=server.address().port;
  await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  return port;
}

test('ChatArchiveStore supports CRUD, pinning, filtering, versioning, reopen persistence and source deletion',()=>{
  const dir=mkdtempSync(join(tmpdir(),'becoming-archive-store-'));
  const dbPath=join(dir,'agent.sqlite3');
  let store=new Store(dbPath);
  try{
    let archives=new ChatArchiveStore(store);
    const turn=store.append('我们来梳理产品原则','好的，先定三条核心原则。');
    const created=archives.create({
      title:'独立产品三原则',
      summary:'先验证真痛点，小步快跑，避免过早优化。',
      content:'1. 先找真痛点\n2. 小步迭代\n3. 避免过早架构优化',
      category:'plan',
      source_turn_id:turn.id,
      suggestion_id:'sug-001'
    });
    assert.equal(created.already_applied,false);
    assert.equal(created.archive.version,1);
    assert.equal(created.archive.pinned,false);
    assert.equal(created.archive.source_turn_id,turn.id);

    // Idempotent replay with same suggestion_id returns existing card without duplicating
    const replayed=archives.create({
      title:'重复提交',
      summary:'不应新建',
      content:'不应新建',
      category:'idea',
      suggestion_id:'sug-001'
    });
    assert.equal(replayed.already_applied,true);
    assert.equal(replayed.archive.id,created.archive.id);
    assert.equal(archives.list().length,1);

    // Second card + pin ordering
    const second=archives.create({
      title:'周末复盘灵感',
      summary:'只问三个最关键的问题，10 分钟完成。',
      content:'- 本周最有能量的瞬间\n- 本周的阻力\n- 下周的一件小事',
      category:'idea'
    });
    const pinned=archives.update(created.archive.id,{pinned:true});
    assert.equal(pinned.archive.pinned,true);
    assert.equal(pinned.archive.version,1,'Pinning alone should not bump content version');
    assert.equal(archives.list()[0].id,created.archive.id,'Pinned card should sort first');

    // Substantive update increments version and records update receipt
    const updated=archives.update(created.archive.id,{
      title:'独立产品四原则',
      summary:'增加首周找 3 位真实用户验证。',
      content:'1. 先找真痛点\n2. 小步迭代\n3. 避免过早优化\n4. 首周访谈 3 位真实用户',
      suggestion_id:'sug-002'
    });
    assert.equal(updated.already_applied,false);
    assert.equal(updated.archive.version,2);
    assert.equal(archives.receipts()['sug-002'].mode,'update');

    // Category and keyword filtering
    assert.equal(archives.list('default',{category:'plan'}).length,1);
    assert.equal(archives.list('default',{category:'insight'}).length,0);
    assert.equal(archives.list('default',{query:'真实用户'}).length,1);

    // Clearing default chat turns preserves archived cards and nulls source_turn_id
    store.deleteConversation('default');
    const afterClear=archives.get(created.archive.id,'default');
    assert.ok(afterClear,'Archived card should survive clearing daily chat turns');
    assert.equal(afterClear.source_turn_id,null);

    // Reopen SQLite verifies durability
    store.close();
    store=new Store(dbPath);
    archives=new ChatArchiveStore(store);
    assert.equal(archives.list().length,2);
    assert.equal(archives.get(created.archive.id,'default').version,2);
    assert.equal(archives.receipts()['sug-001'].archive_id,created.archive.id);

    // Deleting archived card clears its receipts so suggestion can be re-applied cleanly
    assert.equal(archives.delete(created.archive.id,'default'),true);
    assert.equal(archives.receipts()['sug-001'],undefined);
    assert.equal(archives.list().length,1);
    assert.equal(archives.delete(second.archive.id,'default'),true);
    assert.equal(archives.list().length,0);

    // Non-default conversation deletion cascades its archives
    const exp=store.createMeaningExploration();
    archives.create({title:'探索发现',summary:'摘要',content:'正文'},exp.id);
    assert.equal(archives.list(exp.id).length,1);
    store.deleteConversation(exp.id);
    assert.equal(archives.listAll().filter(x=>x.conversation_id===exp.id).length,0);
  }finally{
    try{store.close();}catch{}
    rmSync(dir,{recursive:true,force:true});
  }
});

test('ChatArchiveStore enforces validation boundaries and conversation isolation',()=>{
  const store=new Store(':memory:');
  try{
    const archives=new ChatArchiveStore(store);
    const otherConv=store.createConversation('其他会话');
    const otherTurn=store.append('其他会话消息','回复',[],otherConv.id);

    assert.throws(()=>archives.create({title:'',summary:'s',content:'c'}),/Invalid title/);
    assert.throws(()=>archives.create({title:'t',summary:'   ',content:'c'}),/Invalid summary/);
    assert.throws(()=>archives.create({title:'t',summary:'s',content:''}),/Invalid content/);
    assert.throws(()=>archives.create({title:'t',summary:'s',content:'c',category:'invalid'}),/Invalid archive category/);
    assert.throws(()=>archives.create({title:'t',summary:'s',content:'c',extra:1}),/Unexpected archive field/);
    assert.throws(()=>archives.create({title:'t',summary:'s',content:'c',source_turn_id:otherTurn.id},'default'),/Invalid source_turn_id/);

    const card=archives.create({title:'仅限另一会话',summary:'摘要',content:'正文'},otherConv.id).archive;
    assert.equal(archives.get(card.id,'default'),null);
    assert.throws(()=>archives.update(card.id,{title:'越权修改'},'default'),/Archive card not found/);
    assert.equal(archives.delete(card.id,'default'),false);
    assert.ok(archives.get(card.id,otherConv.id));
  }finally{
    store.close();
  }
});

test('Agent capability loop proposes create/update archive cards, injects archive index, and enforces target boundaries',async()=>{
  const store=new Store(':memory:');
  try{
    const archives=new ChatArchiveStore(store);
    const registry=new CapabilityRegistry();
    archives.registerCapabilities(registry);

    // 1. Casual chat without tool call produces zero archive suggestions
    const casualAgent=new Agent(store,{
      completeStructured:async(messages,{tools})=>{
        assert.ok(tools.some(t=>t.function.name==='propose_archive_card'));
        assert.ok(tools.some(t=>t.function.name==='get_archive_card'));
        assert.match(messages[0].content,/对话成果归档建议/);
        return {text:'今天辛苦了，先好好休息一下吧。',tool_calls:[]};
      }
    },{capabilities:registry,archives});
    const casualTurn=await casualAgent.reply('今天好累啊');
    assert.equal(casualTurn.content_blocks.length,0);
    assert.equal(archives.list().length,0);

    // 2. Propose creating a new archive card (must NOT persist until user clicks)
    let createRound=0;
    const createAgent=new Agent(store,{
      completeStructured:async(messages)=>{
        createRound++;
        if(createRound===1){
          return {
            text:'',
            tool_calls:[{
              id:'call-propose-create',
              type:'function',
              function:{
                name:'propose_archive_card',
                arguments:JSON.stringify({
                  mode:'create',
                  title:'晨间深度工作法',
                  summary:'每天早上前 90 分钟断网只做最难的一件事。',
                  content:'## 核心规则\n- 起床后不刷消息\n- 连续 90 分钟只推进 1 个核心任务',
                  category:'plan',
                  change_note:'整理出清晰的晨间执行方案'
                })
              }
            }]
          };
        }
        assert.ok(messages.some(m=>m.role==='tool'&&m.tool_call_id==='call-propose-create'&&m.content.includes('NOT saved until the user clicks')));
        return {text:'这套晨间 90 分钟方案很清晰，我也在下面放了一张归档卡片，觉得合适的话点一下就能存到左侧。',tool_calls:[]};
      }
    },{capabilities:registry,archives});

    const createTurn=await createAgent.reply('帮我总结一下刚才聊的晨间深度工作法');
    assert.equal(createTurn.content_blocks.length,1);
    const suggestion=createTurn.content_blocks[0];
    assert.equal(suggestion.type,'archive_suggestion');
    assert.equal(suggestion.mode,'create');
    assert.equal(suggestion.title,'晨间深度工作法');
    assert.ok(suggestion.suggestion_id);
    assert.equal(archives.list().length,0,'Proposing a card must not write to chat_archives before user action');
    assert.deepEqual(store.turn(createTurn.id).content_blocks,createTurn.content_blocks,'Suggestion block must persist across history reload');

    // Simulate user clicking the suggestion card
    const saved=archives.create({
      title:suggestion.title,
      summary:suggestion.summary,
      content:suggestion.content,
      category:suggestion.category,
      source_turn_id:createTurn.id,
      suggestion_id:suggestion.suggestion_id
    }).archive;
    assert.equal(archives.list().length,1);

    // 3. Subsequent turn injects existing archive index, model reads card + proposes update (and invalid target fails safely)
    let updateRound=0;
    const updateAgent=new Agent(store,{
      completeStructured:async(messages)=>{
        updateRound++;
        if(updateRound===1){
          assert.match(messages[0].content,new RegExp(saved.id));
          assert.match(messages[0].content,/晨间深度工作法/);
          return {
            text:'',
            tool_calls:[
              {id:'call-get',type:'function',function:{name:'get_archive_card',arguments:JSON.stringify({archive_id:saved.id})}},
              {id:'call-bad-update',type:'function',function:{name:'propose_archive_card',arguments:JSON.stringify({mode:'update',target_id:'nonexistent-id',title:'x',summary:'y',content:'z',category:'plan'})}}
            ]
          };
        }
        if(updateRound===2){
          const badResult=messages.find(m=>m.role==='tool'&&m.tool_call_id==='call-bad-update');
          assert.ok(badResult&&badResult.content.includes('"ok":false'));
          return {
            text:'',
            tool_calls:[{
              id:'call-good-update',
              type:'function',
              function:{
                name:'propose_archive_card',
                arguments:JSON.stringify({
                  mode:'update',
                  target_id:saved.id,
                  title:'晨间深度工作法（含启动仪式）',
                  summary:'90 分钟专注前先泡一杯温水并写下唯一目标。',
                  content:'## 核心规则\n- 先泡一杯温水，写下今天的唯一核心任务\n- 断网连续专注 90 分钟',
                  category:'plan',
                  change_note:'新增 2 分钟启动仪式'
                })
              }
            }]
          };
        }
        return {text:'已整理好更新建议卡片，点击即可合并到左侧原卡片。',tool_calls:[]};
      }
    },{capabilities:registry,archives});

    const updateTurn=await updateAgent.reply('我觉得开始前应该加一个泡温水、写下唯一目标的启动仪式。');
    assert.equal(updateTurn.event.capabilities.find(e=>e.call_id==='call-bad-update').status,'failed');
    assert.equal(updateTurn.event.capabilities.find(e=>e.call_id==='call-good-update').status,'completed');
    assert.equal(updateTurn.content_blocks.length,1);
    assert.equal(updateTurn.content_blocks[0].mode,'update');
    assert.equal(updateTurn.content_blocks[0].target_id,saved.id);
    assert.equal(updateTurn.content_blocks[0].target_title,'晨间深度工作法');
    assert.equal(archives.get(saved.id).version,1,'Update proposal must not overwrite card before user clicks');

    // 4. Discover and execute list_archive_cards
    let listRound=0;
    const listAgent=new Agent(store,{
      completeStructured:async(messages,{tools})=>{
        listRound++;
        if(listRound===1)return {text:'',tool_calls:[{id:'disc',type:'function',function:{name:'discover_capabilities',arguments:'{"query":"归档列表"}'}}]};
        if(listRound===2){
          assert.ok(tools.some(t=>t.function.name==='list_archive_cards'));
          return {text:'',tool_calls:[{id:'list-1',type:'function',function:{name:'list_archive_cards',arguments:'{"category":"plan"}'}}]};
        }
        const toolMsg=messages.find(m=>m.role==='tool'&&m.tool_call_id==='list-1');
        assert.ok(toolMsg&&toolMsg.content.includes('晨间深度工作法'));
        return {text:'左侧目前有 1 张方案类卡片。',tool_calls:[]};
      }
    },{capabilities:registry,archives});
    const listTurn=await listAgent.reply('帮我列出方案类的成果卡片');
    assert.deepEqual(listTurn.event.capabilities.map(e=>e.name),['discover_capabilities','list_archive_cards']);
  }finally{
    store.close();
  }
});

test('Web server exposes chat archive APIs, streams archive suggestion cards, and includes archives in export',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'becoming-archive-web-'));
  let gatewayRound=0;
  const gateway=createHttpServer(async(req,res)=>{
    if(req.url==='/v1/llm/stream'){
      gatewayRound++;
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
      if(gatewayRound===1){
        const args=JSON.stringify({
          mode:'create',
          title:'周日 15 分钟复盘清单',
          summary:'用三个固定问题快速回顾一周得失。',
          content:'1. 最有成就感的事\n2. 最消耗精力的事\n3. 下周唯一优先级',
          category:'plan',
          change_note:'形成可反复使用的周复盘清单'
        });
        res.write('data: '+JSON.stringify({choices:[{delta:{tool_calls:[{index:0,id:'tc-arch-1',type:'function',function:{name:'propose_archive_card',arguments:args}}]},finish_reason:'tool_calls'}]})+'\n\n');
        res.end('data: [DONE]\n\n');
        return;
      }
      res.write('data: '+JSON.stringify({choices:[{delta:{content:'我整理好了周日复盘清单，点下面的卡片就可以存到左侧。'},finish_reason:'stop'}]})+'\n\n');
      res.end('data: [DONE]\n\n');
      return;
    }
    res.writeHead(404);res.end();
  });
  await new Promise(resolve=>gateway.listen(0,'127.0.0.1',resolve));
  const gwPort=gateway.address().port,port=await freePort(),base='http://127.0.0.1:'+port;
  const runtimeDir=fileURLToPath(new URL('..',import.meta.url));
  const child=spawn(process.execPath,['server.mjs'],{
    cwd:runtimeDir,stdio:'ignore',
    env:{...process.env,BECOMING_LOCAL_PORT:String(port),BECOMING_LOCAL_DB:join(dir,'agent.sqlite3'),BECOMING_LOCAL_GROWTH_DB:join(dir,'growth.sqlite3'),BECOMING_GATEWAY:'http://127.0.0.1:'+gwPort,BECOMING_ENABLE_LONG_MEMORY:'0',BECOMING_ENABLE_PERSONAL_UNDERSTANDING:'0',BECOMING_DISABLE_SCHEDULER:'1',BECOMING_DISABLE_AUTH:'1'}
  });
  try{
    let ready=false;
    for(let i=0;i<50;i++){
      try{const r=await fetch(base+'/api/status');if(r.ok){ready=true;break;}}catch{}
      await delay(50);
    }
    assert.equal(ready,true,'server did not start');

    // UI shell serves left vertical category dock, frosted modal & suggestion card hooks
    const html=await (await fetch(base+'/')).text();
    assert.match(html,/id="chat-archive-dock"/);
    assert.match(html,/id="archive-modal"/);
    const appJs=await (await fetch(base+'/app.js')).text();
    assert.match(appJs,/archive-suggestion-card/);
    assert.match(appJs,/\/api\/chat-archives/);

    // Initially empty
    const init=await fetch(base+'/api/chat-archives').then(r=>r.json());
    assert.deepEqual(init.archives,[]);
    assert.deepEqual(init.receipts,{});

    // Stream chat produces archive_suggestion block without auto-writing DB
    const streamRes=await fetch(base+'/api/chat/stream',{
      method:'POST',
      headers:{'Content-Type':'application/json',Origin:base},
      body:JSON.stringify({text:'帮我整理一个周日复盘清单',request_id:'11111111-1111-4111-8111-111111111111'})
    });
    assert.equal(streamRes.status,200);
    const rawSse=await streamRes.text();
    assert.match(rawSse,/propose_archive_card/);
    assert.match(rawSse,/archive_suggestion/);
    const doneFrame=rawSse.split('\n\n').find(f=>f.includes('event: done'));
    const donePayload=JSON.parse(doneFrame.split('\n').find(l=>l.startsWith('data:')).slice(5));
    const block=donePayload.turn.content_blocks.find(b=>b.type==='archive_suggestion');
    assert.ok(block,'done turn should carry archive_suggestion block');
    assert.equal((await fetch(base+'/api/chat-archives').then(r=>r.json())).archives.length,0);

    // CSRF rejection without Origin & invalid payload rejection
    assert.equal((await fetch(base+'/api/chat-archives',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:'x',summary:'y',content:'z'})})).status,403);
    assert.equal((await fetch(base+'/api/chat-archives',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({title:'',summary:'y',content:'z'})})).status,400);

    // Click card -> POST /api/chat-archives (201), then idempotent replay (200)
    const createPayload={title:block.title,summary:block.summary,content:block.content,category:block.category,source_turn_id:donePayload.turn.id,suggestion_id:block.suggestion_id};
    const createdRes=await fetch(base+'/api/chat-archives',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify(createPayload)});
    assert.equal(createdRes.status,201);
    const createdData=await createdRes.json();
    assert.equal(createdData.archive.title,'周日 15 分钟复盘清单');
    assert.equal(createdData.receipts[block.suggestion_id].archive_id,createdData.archive.id);

    const replayRes=await fetch(base+'/api/chat-archives',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify(createPayload)});
    assert.equal(replayRes.status,200);
    assert.equal((await replayRes.json()).already_applied,true);

    // PATCH update + 404 on unknown ID
    const patchRes=await fetch(base+'/api/chat-archives/'+createdData.archive.id,{
      method:'PATCH',
      headers:{'Content-Type':'application/json',Origin:base},
      body:JSON.stringify({pinned:true,summary:'精简后的三问复盘'})
    });
    assert.equal(patchRes.status,200);
    const patched=await patchRes.json();
    assert.equal(patched.archive.pinned,true);
    assert.equal(patched.archive.version,2);
    assert.equal((await fetch(base+'/api/chat-archives/00000000-0000-4000-8000-000000000000',{method:'PATCH',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({pinned:false})})).status,404);

    // Export includes chat_archives
    const exported=await fetch(base+'/api/local-data/export').then(r=>r.json());
    assert.equal(exported.chat_archives.length,1);
    assert.equal(exported.chat_archives[0].id,createdData.archive.id);

    // Exploration scope is isolated from default chat archives
    const exp=await fetch(base+'/api/meaning-explorations',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:'{}'}).then(r=>r.json());
    assert.equal((await fetch(base+'/api/chat-archives?exploration='+exp.exploration.id).then(r=>r.json())).archives.length,0);

    // DELETE removes card and clears receipt
    const delRes=await fetch(base+'/api/chat-archives/'+createdData.archive.id,{method:'DELETE',headers:{Origin:base}});
    assert.equal(delRes.status,200);
    const delData=await delRes.json();
    assert.equal(delData.deleted,true);
    assert.equal(delData.receipts[block.suggestion_id],undefined);
    assert.equal((await fetch(base+'/api/chat-archives').then(r=>r.json())).archives.length,0);
  }finally{
    child.kill('SIGTERM');
    await new Promise(resolve=>setTimeout(resolve,80));
    await new Promise(resolve=>gateway.close(resolve));
    rmSync(dir,{recursive:true,force:true});
  }
});

test('Smart consolidation detects related cards, surfaces pending suggestions, and keeps only the latest suggestion block per turn',async()=>{
  const store=new Store(':memory:');
  try{
    const archives=new ChatArchiveStore(store);
    const registry=new CapabilityRegistry();
    archives.registerCapabilities(registry);

    const existing=archives.create({
      title:'「未来」模块首版：把想做的事排进接下来的生活',
      summary:'围绕有时间窗口的未来事项，帮用户倒推准备并看见最近一步。',
      content:'## 核心能力\n- 倒推准备时间\n- 首页显示最近一步',
      category:'plan'
    }).archive;
    archives.create({
      title:'周末徒步装备清单',
      summary:'轻量化一日徒步背包与补给清单。',
      content:'- 登山杖\n- 2L 饮用水',
      category:'note'
    });

    // Related-card detector matches same topic and ignores unrelated cards
    const related=archives.findRelatedCards('default',{
      title:'未来模块增加顺延提醒机制',
      summary:'当用户忙碌或计划变化时，自动顺延未来事项的准备节点。',
      category:'plan'
    });
    assert.equal(related.length,1);
    assert.equal(related[0].id,existing.id);

    const unrelated=archives.findRelatedCards('default',{
      title:'咖啡手冲水温控制',
      summary:'浅烘豆建议 92 度水温分段注水。',
      category:'note'
    });
    assert.equal(unrelated.length,0);

    // Model initially calls create on a related topic, sees related_existing_cards hint, self-corrects with mode=update;
    // Agent must deduplicate and persist ONLY the final consolidated update suggestion block.
    let round=0;
    const selfCorrectAgent=new Agent(store,{
      completeStructured:async(messages)=>{
        round++;
        if(round===1){
          assert.match(messages[0].content,/优先合并/);
          return {
            text:'',
            tool_calls:[{
              id:'c1',
              type:'function',
              function:{
                name:'propose_archive_card',
                arguments:JSON.stringify({
                  mode:'create',
                  title:'未来模块增加顺延提醒',
                  summary:'时间窗口变化时一键顺延准备节点。',
                  content:'- 支持一键顺延准备节点',
                  category:'plan'
                })
              }
            }]
          };
        }
        if(round===2){
          const firstResult=messages.find(m=>m.role==='tool'&&m.tool_call_id==='c1');
          assert.ok(firstResult&&firstResult.content.includes(existing.id),'create tool result should surface related existing card');
          return {
            text:'',
            tool_calls:[
              {id:'c2',type:'function',function:{name:'get_archive_card',arguments:JSON.stringify({archive_id:existing.id})}},
              {id:'c3',type:'function',function:{
                name:'propose_archive_card',
                arguments:JSON.stringify({
                  mode:'update',
                  target_id:existing.id,
                  title:'「未来」模块首版：把想做的事排进接下来的生活',
                  summary:'围绕有时间窗口的未来事项，倒推准备、看见最近一步并支持顺延提醒。',
                  content:'## 核心能力\n- 倒推准备时间\n- 首页显示最近一步\n- 计划变化时一键顺延节点',
                  category:'plan',
                  change_note:'补充计划变化时的顺延提醒能力'
                })
              }}
            ]
          };
        }
        return {text:'已整理为对原「未来」模块方案卡片的合并更新预览。',tool_calls:[]};
      }
    },{capabilities:registry,archives});

    const turn=await selfCorrectAgent.reply('对了，未来模块还可以加一个情况变化时顺延提醒的能力。');
    assert.equal(turn.content_blocks.length,1,'Only the latest archive_suggestion block should be kept per turn');
    assert.equal(turn.content_blocks[0].mode,'update');
    assert.equal(turn.content_blocks[0].target_id,existing.id);

    // Before user applies the suggestion, contextIndex surfaces it as pending so next turn doesn't fragment it
    const pendingIndex=archives.contextIndex('default');
    assert.match(pendingIndex,/最近待用户确认的归档建议/);
    assert.match(pendingIndex,/待合并至/);

    // Once user applies the suggestion, it disappears from pending suggestions
    archives.update(existing.id,{
      summary:turn.content_blocks[0].summary,
      content:turn.content_blocks[0].content,
      suggestion_id:turn.content_blocks[0].suggestion_id
    });
    const afterApplyIndex=archives.contextIndex('default');
    assert.doesNotMatch(afterApplyIndex,/最近待用户确认的归档建议/);
  }finally{
    store.close();
  }
});

test('ChatArchiveAdvisor automatically proposes create/update cards after reply, skips trivial turns & duplicates, and tolerates errors',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'becoming-archive-advisor-'));
  const store=new Store(join(dir,'agent.sqlite3'));
  try{
    const archives=new ChatArchiveStore(store);
    const registry=new CapabilityRegistry();
    archives.registerCapabilities(registry);

    const existing=archives.create({
      title:'「未来」模块首版：把想做的事排进接下来的生活',
      summary:'围绕有时间窗口的未来事项，倒推准备节点并在首页看见最近一步。',
      content:'## 首版方案\n- 倒推准备时间\n- 首页展示最近一步',
      category:'plan'
    }).archive;

    // 1. Main reply yields a compelling new direction WITHOUT calling propose_archive_card -> Advisor auto-proposes create (and attaches related card hint)
    let advisorCalls=0,advisorMessages=null,advisorOptions=null;
    const mockModel={
      async completeStructured(){
        return {
          text:'其实如果结合 Becoming，这里有一个非常值得探索的方向：**让用户提前看见自己想要的人生**。用户描述向往的生活，AI 陪他一起推演，再把最值得期待的瞬间生成一段温暖的原创动画。人有时候需要先在情感上抵达一次未来，才会更愿意在现实中朝它走去。',
          tool_calls:[]
        };
      },
      async complete(messages,options){
        advisorCalls++;
        advisorMessages=messages;
        advisorOptions=options;
        return '```json\n' + JSON.stringify({
          should_archive:true,
          mode:'create',
          target_id:null,
          category:'idea',
          title:'「未来」模块创意方向：让用户提前看见自己想要的人生',
          summary:'把用户向往的未来生活瞬间推演并生成温暖原创动画，让人先在情感上抵达未来。',
          content:'## 核心构想\n- 用户描述想拥有的生活，AI 一起推演关键画面\n- 将最值得期待的瞬间生成具有温度的原创动画\n- 核心洞察：人先在情感上抵达一次未来，才更愿意在现实中朝它走去',
          change_note:'「未来」模块很有灵魂的新产品方向，值得先留存'
        }) + '\n```';
      }
    };
    const advisor=new ChatArchiveAdvisor(archives,mockModel);
    const agent=new Agent(store,mockModel,{capabilities:registry,archives,archiveAdvisor:advisor});

    const ideaTurn=await agent.reply('你觉得 Becoming 的未来模块还有什么更有灵魂的玩法？');
    assert.equal(advisorCalls,1,'Advisor should run once when main turn did not emit archive_suggestion');
    assert.equal(advisorOptions?.reasoningEffort,'low','Advisor should use low reasoning effort for speed');
    assert.ok(advisorMessages[1].content.includes(existing.id),'Advisor prompt should include existing card context for merge evaluation');
    assert.equal(ideaTurn.content_blocks.length,1);
    const autoBlock=ideaTurn.content_blocks[0];
    assert.equal(autoBlock.type,'archive_suggestion');
    assert.equal(autoBlock.mode,'create');
    assert.equal(autoBlock.category,'idea');
    assert.ok(Array.isArray(autoBlock.related_cards)&&autoBlock.related_cards.some(c=>c.id===existing.id),'Should attach related existing card for one-click merge option');
    assert.equal(ideaTurn.event.archive_advisor?.suggested,true);
    assert.ok(ideaTurn.event.capabilities.some(e=>e.name==='propose_archive_card'&&e.source==='post_reply_advisor'));
    assert.equal(archives.list().length,1,'Auto suggestion must still wait for user confirmation before saving');

    // 2. Substantive update to existing card -> Advisor proposes mode="update" with valid target_id
    const updateModel={
      async completeStructured(){
        return {
          text:'很赞的补充！可以在首版「未来」模块里加入「计划变化自动顺延」机制：当用户某一步来不及完成时，一键顺延后续准备节点并温和提醒，而不是标红催促。',
          tool_calls:[]
        };
      },
      async complete(){
        return JSON.stringify({
          should_archive:true,
          mode:'update',
          target_id:existing.id,
          category:'plan',
          title:'「未来」模块首版：把想做的事排进接下来的生活',
          summary:'围绕有时间窗口的未来事项，倒推准备、展示最近一步，并支持计划变化时顺延节点。',
          content:'## 首版方案\n- 倒推准备时间\n- 首页展示最近一步\n- 计划变化时一键顺延后续节点，温和提醒不标红',
          change_note:'补充计划变化时的自动顺延提醒机制'
        });
      }
    };
    const updateAgent=new Agent(store,updateModel,{capabilities:registry,archives,archiveAdvisor:new ChatArchiveAdvisor(archives,updateModel)});
    const updateTurn=await updateAgent.reply('另外首版未来模块还需要考虑计划有变化时怎么顺延提醒。');
    assert.equal(updateTurn.content_blocks.length,1);
    assert.equal(updateTurn.content_blocks[0].mode,'update');
    assert.equal(updateTurn.content_blocks[0].target_id,existing.id);

    // 3. When main loop ALREADY called propose_archive_card, advisor is NOT invoked
    let duplicateAdvisorCalls=0;
    let inTurnRound=0;
    const inTurnModel={
      async completeStructured(){
        inTurnRound++;
        if(inTurnRound===1){
          return {
            text:'',
            tool_calls:[{
              id:'c-direct',
              type:'function',
              function:{
                name:'propose_archive_card',
                arguments:JSON.stringify({
                  mode:'create',
                  title:'晨间三问清单',
                  summary:'用三个简短问题定调当天状态。',
                  content:'1. 今天最重要的一件事\n2. 容易分心的干扰\n3. 晚上想留给自己的小奖励',
                  category:'note'
                })
              }
            }]
          };
        }
        return {text:'整理好了一份很轻量的晨间三问清单，放在下面了，随时可以点开存到左侧。',tool_calls:[]};
      },
      async complete(){
        duplicateAdvisorCalls++;
        return JSON.stringify({should_archive:true});
      }
    };
    const inTurnAgent=new Agent(store,inTurnModel,{capabilities:registry,archives,archiveAdvisor:new ChatArchiveAdvisor(archives,inTurnModel)});
    const directTurn=await inTurnAgent.reply('帮我列个晨间三问清单');
    assert.equal(duplicateAdvisorCalls,0,'Advisor must skip when main loop already produced archive_suggestion');
    assert.equal(directTurn.content_blocks.length,1);
    assert.equal(directTurn.event.archive_advisor,null);

    // 4. Short casual greeting is fast-skipped without calling advisor model
    let casualAdvisorCalls=0;
    const casualModel={
      async completeStructured(){return {text:'早安！今天过得怎么样？',tool_calls:[]};},
      async complete(){casualAdvisorCalls++;return JSON.stringify({should_archive:true});}
    };
    const casualAgent=new Agent(store,casualModel,{capabilities:registry,archives,archiveAdvisor:new ChatArchiveAdvisor(archives,casualModel)});
    const casualTurn=await casualAgent.reply('早安');
    assert.equal(casualAdvisorCalls,0,'Trivial short reply should be fast-skipped');
    assert.equal(casualTurn.content_blocks.length,0);
    assert.equal(casualTurn.event.archive_advisor?.reason,'too_short');

    // 5. Advisor returning should_archive:false, invalid JSON, invalid target_id, or throwing NEVER breaks the reply
    for(const [label,completeImpl,expectedReason] of [
      ['not_worth',async()=>JSON.stringify({should_archive:false,reason:'纯情绪倾诉'}),'纯情绪倾诉'],
      ['invalid_json',async()=>'not json at all','invalid_json'],
      ['invalid_target',async()=>JSON.stringify({should_archive:true,mode:'update',target_id:'00000000-0000-4000-8000-000000000000',category:'plan',title:'x',summary:'y',content:'z'}),'invalid_target'],
      ['network_error',async()=>{throw Error('Gateway 502');},'advisor_error']
    ]){
      const resilientModel={
        async completeStructured(){
          return {text:'听起来今天真的挺累的，加班到这么晚脑子发沉很正常。先不用急着整理任何计划，洗个热水澡早点休息更重要。',tool_calls:[]};
        },
        complete:completeImpl
      };
      const resilientAgent=new Agent(store,resilientModel,{capabilities:registry,archives,archiveAdvisor:new ChatArchiveAdvisor(archives,resilientModel)});
      const resTurn=await resilientAgent.reply('今天加班好累 '+label);
      assert.match(resTurn.assistant,/先不用急着整理/,`${label}: main reply must still succeed`);
      assert.equal(resTurn.content_blocks.length,0,`${label}: no broken archive suggestion should attach`);
      assert.equal(resTurn.event.archive_advisor?.suggested,false);
      assert.equal(resTurn.event.archive_advisor?.reason,expectedReason);
    }
  }finally{
    store.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

test('Web server automatically attaches post-reply archive suggestion over SSE without explicit save prompt',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'becoming-archive-auto-sse-'));
  let advisorInvoked=false;
  const gateway=createHttpServer(async(req,res)=>{
    let raw='';for await(const chunk of req)raw+=chunk;
    if(req.url==='/v1/llm/stream'){
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
      const text='结合 Becoming 的定位，有一个很有灵魂的方向：**让用户提前看见自己想要的人生**。用户描绘向往的生活，AI 陪他一起推演并生成温暖的原创动画，先在情感上抵达未来，才更有动力在现实中走过去。';
      res.write('data: '+JSON.stringify({choices:[{delta:{content:text},finish_reason:'stop'}]})+'\n\n');
      res.end('data: [DONE]\n\n');
      return;
    }
    if(req.url==='/v1/llm/complete'){
      advisorInvoked=true;
      const parsed=JSON.parse(raw||'{}');
      assert.equal(parsed.reasoning_effort,'low');
      res.writeHead(200,{'Content-Type':'application/json'});
      res.end(JSON.stringify({
        text:JSON.stringify({
          should_archive:true,
          mode:'create',
          target_id:null,
          category:'idea',
          title:'让用户提前看见自己想要的人生',
          summary:'用 AI 推演与原创动画呈现用户向往的未来生活瞬间，激发真实行动动力。',
          content:'## 核心想法\n- 用户描述理想生活，AI 共同推演关键场景\n- 生成温暖的原创动画，先在情感上抵达未来',
          change_note:'很有灵魂的「未来」模块产品方向'
        }),
        tool_calls:[],
        finish_reason:'stop'
      }));
      return;
    }
    res.writeHead(404);res.end();
  });
  await new Promise(resolve=>gateway.listen(0,'127.0.0.1',resolve));
  const gwPort=gateway.address().port,port=await freePort(),base='http://127.0.0.1:'+port;
  const runtimeDir=fileURLToPath(new URL('..',import.meta.url));
  const child=spawn(process.execPath,['server.mjs'],{
    cwd:runtimeDir,stdio:'ignore',
    env:{...process.env,BECOMING_LOCAL_PORT:String(port),BECOMING_LOCAL_DB:join(dir,'agent.sqlite3'),BECOMING_LOCAL_GROWTH_DB:join(dir,'growth.sqlite3'),BECOMING_GATEWAY:'http://127.0.0.1:'+gwPort,BECOMING_ENABLE_LONG_MEMORY:'0',BECOMING_ENABLE_PERSONAL_UNDERSTANDING:'0',BECOMING_DISABLE_SCHEDULER:'1',BECOMING_DISABLE_AUTH:'1'}
  });
  try{
    let ready=false;
    for(let i=0;i<50;i++){
      try{const r=await fetch(base+'/api/status');if(r.ok){ready=true;break;}}catch{}
      await delay(50);
    }
    assert.equal(ready,true,'server did not start');
    const streamRes=await fetch(base+'/api/chat/stream',{
      method:'POST',
      headers:{'Content-Type':'application/json',Origin:base},
      body:JSON.stringify({text:'聊聊 Becoming 未来模块还可以怎么做出灵魂感',request_id:'22222222-2222-4222-8222-222222222222'})
    });
    assert.equal(streamRes.status,200);
    const rawSse=await streamRes.text();
    assert.equal(advisorInvoked,true,'Server runtime should invoke post-reply ChatArchiveAdvisor');
    const doneFrame=rawSse.split('\n\n').find(f=>f.includes('event: done'));
    const donePayload=JSON.parse(doneFrame.split('\n').find(l=>l.startsWith('data:')).slice(5));
    const block=donePayload.turn.content_blocks.find(b=>b.type==='archive_suggestion');
    assert.ok(block,'done turn should automatically carry archive_suggestion block');
    assert.equal(block.category,'idea');
    assert.equal(block.title,'让用户提前看见自己想要的人生');
    // Persisted in history reload as well
    const history=await fetch(base+'/api/history').then(r=>r.json());
    assert.equal(history.turns[0].content_blocks[0].suggestion_id,block.suggestion_id);
  }finally{
    child.kill('SIGTERM');
    await new Promise(resolve=>child.once('exit',resolve));
    await new Promise(resolve=>gateway.close(resolve));
    rmSync(dir,{recursive:true,force:true});
  }
});

test('ChatArchiveAdvisor and Agent block zombie re-proposals of stale pending suggestions on unrelated turns',async()=>{
  const store=new Store(':memory:');
  const archives=new ChatArchiveStore(store);

  // Turn 1 leaves an unconfirmed pending suggestion on topic A (anime character design)
  const pendingSuggestion=archives.buildSuggestion({
    mode:'create',
    category:'idea',
    title:'紫金星月魔女角色设定图',
    summary:'包含紫金色长裙、星月法杖与光晕特效的角色设定方向。',
    content:'### 角色设定\n- 紫金色长裙与星月法杖\n- 蓝紫光晕特效'
  },'default');
  store.append('你看这个图片的内容是什么','这是一张紫金星月魔女角色设定图。',[],'default',null,null,pendingSuggestion.blocks);

  // Buggy advisor model tries to recycle the old pending suggestion during an unrelated project query
  const zombieAdvisorModel={
    async complete(){
      return JSON.stringify({
        should_archive:true,
        mode:'create',
        target_id:null,
        category:'idea',
        title:'紫金星月魔女角色设定图',
        summary:'包含紫金色长裙、星月法杖与光晕特效的角色设定方向。',
        content:'### 角色设定\n- 紫金色长裙与星月法杖\n- 蓝紫光晕特效'
      });
    }
  };
  const advisor=new ChatArchiveAdvisor(archives,zombieAdvisorModel);
  const evalRes=await advisor.evaluate({
    conversationId:'default',
    userText:'你能看到我当前在做的项目是什么吗？',
    assistantText:'最近有改动痕迹的项目是 becoming，它的 .gitignore 今天有更新，另外还有 creative-workshop 等项目目录。'
  });
  assert.equal(evalRes.suggested,false,'Advisor must block recycling stale pending suggestion on unrelated turn');
  assert.equal(evalRes.reason,'unrelated_pending_recycle');

  // After 2 subsequent turns without that suggestion, recentPendingSuggestions drops it completely
  store.append('你能看到我当前在做的项目是什么吗？','最近改动的是 becoming 项目。',[],'default');
  store.append('帮我看下 README','已读取 README 内容。',[],'default');
  assert.equal(archives.recentPendingSuggestions('default',4).length,0,'Pending suggestions older than 2 turns should expire from prompt context');
  store.db.close();
});
