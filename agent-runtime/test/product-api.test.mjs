import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer as createHttpServer} from 'node:http';
import {createServer as createNetServer} from 'node:net';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {Store} from '../store.mjs';
import {GrowthStore} from '../growth.mjs';
import {filterPastSnapshot} from '../past.mjs';

async function freePort(){
  const server=createNetServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const port=server.address().port;
  await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  return port;
}
async function jsonRequest(base,path,method='GET',payload=null){
  const headers=method==='GET'?{}:{'origin':base,...(payload===null?{}:{'content-type':'application/json'})};
  const response=await fetch(base+path,{method,headers,body:payload===null?undefined:JSON.stringify(payload)});
  return {response,data:await response.json().catch(()=>({}))};
}

test('three-space product APIs persist goals, learning, practice and past records',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'becoming-product-'));
  const gateway=createHttpServer((req,res)=>{res.writeHead(404);res.end();});
  await new Promise(resolve=>gateway.listen(0,'127.0.0.1',resolve));
  const port=await freePort(),base='http://127.0.0.1:'+port;
  const runtimeDir=fileURLToPath(new URL('..',import.meta.url));
  const child=spawn(process.execPath,['server.mjs'],{
    cwd:runtimeDir,stdio:'ignore',
    env:{...process.env,BECOMING_LOCAL_PORT:String(port),BECOMING_LOCAL_DB:join(dir,'agent.sqlite3'),BECOMING_LOCAL_GROWTH_DB:join(dir,'growth.sqlite3'),BECOMING_GATEWAY:'http://127.0.0.1:'+gateway.address().port,BECOMING_ENABLE_LONG_MEMORY:'0',BECOMING_ENABLE_PERSONAL_UNDERSTANDING:'0',BECOMING_DISABLE_AUTH:'1'}
  });
  try{
    let ready=false;
    for(let i=0;i<60;i++){
      try{const response=await fetch(base+'/api/status');if(response.ok){ready=true;break;}}catch{}
      await delay(50);
    }
    assert.equal(ready,true,'product API server did not become ready');

    const page=await fetch(base+'/');
    assert.equal(page.status,200);
    const html=await page.text();
    for(const section of ['future','now','past'])assert.match(html,new RegExp('data-nav="'+section+'"'));
    assert.match(html,/id="global-chat-button"/);
    const productScript=await fetch(base+'/product.js');
    assert.equal(productScript.status,200);
    const productSource=await productScript.text();
    assert.match(productSource,/becoming:toggle-chat/);
    assert.match(productSource,/guided-review/);
    assert.match(productSource,/\/api\/past\?from=/);
    assert.match(productSource,/这段时间留下了/);
    assert.match(productSource,/只把选定日期内的记录作为历史资料/);
    assert.match(productSource,/不会自动带入其他历史记忆/);
    assert.match(productSource,/loadingMarkup/);
    assert.match(productSource,/errorMarkup/);
    assert.match(productSource,/dailyDiscoveryMarkup/);
    assert.match(productSource,/data-action=\"daily-discovery\"/);
    assert.match(productSource,/每日发现/);
    assert.match(productSource,/retry-past/);
    assert.match(productSource,/正在准备回看/);
    assert.match(productSource,/aria-busy/);

    let result=await jsonRequest(base,'/api/goals');
    assert.equal(result.response.status,200);assert.deepEqual(result.data.goals,[]);
    result=await jsonRequest(base,'/api/past');
    assert.equal(result.response.status,200);assert.deepEqual(result.data.learning_records,[]);assert.deepEqual(result.data.practice_records,[]);

    result=await jsonRequest(base,'/api/goals','POST',{text:'开发一款自己的游戏'});
    assert.equal(result.response.status,201);
    const goal=result.data.goal;assert.equal(goal.text,'开发一款自己的游戏');assert.equal(goal.status,'active');

    const compass=await jsonRequest(base,'/api/life-compass');
    assert.equal(compass.response.status,200);assert.equal(compass.data.dimensions.length,5);
    assert.ok(compass.data.dimensions.every(d=>d.current===null&&d.aspiration===null));
    const dimensions=compass.data.dimensions.map((d,i)=>i===0?{...d,name:'自由创造',current:'适中',aspiration:'重心',note:'自己定义的方向'}:d);
    assert.equal((await jsonRequest(base,'/api/life-compass','PUT',{dimensions})).response.status,200);
    assert.equal((await jsonRequest(base,'/api/life-compass','PUT',{dimensions:dimensions.map(d=>({...d,current:99}))})).response.status,400);
    assert.equal((await jsonRequest(base,'/api/goals/999999/dimension','PUT',{dimension_id:1})).response.status,400);
    assert.equal((await jsonRequest(base,'/api/goals/'+goal.id+'/dimension','PUT',{dimension_id:9})).response.status,400);
    assert.equal((await jsonRequest(base,'/api/goals/'+goal.id+'/dimension','PUT',{dimension_id:1})).response.status,200);
    assert.equal((await jsonRequest(base,'/api/life-compass')).data.links[0].goal_id,goal.id);
    assert.equal((await jsonRequest(base,'/api/local-data/export')).data.life_compass.dimensions[0].name,'自由创造');
    assert.equal((await jsonRequest(base,'/api/goals/'+goal.id+'/dimension','PUT',{dimension_id:null})).response.status,200);
    assert.deepEqual((await jsonRequest(base,'/api/life-compass')).data.links,[]);
    const forbidden=await fetch(base+'/api/life-compass',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({dimensions})});
    assert.equal(forbidden.status,403);

    result=await jsonRequest(base,'/api/goals/'+goal.id+'/actions','POST',{text:'完成一个可运行的原型'});
    assert.equal(result.response.status,201);
    const action=result.data.record;assert.equal(action.kind,'action');assert.equal(action.status,'pending');

    result=await jsonRequest(base,'/api/goals/items/'+action.id,'PATCH',{status:'done'});
    assert.equal(result.response.status,200);assert.equal(result.data.record.status,'done');

    result=await jsonRequest(base,'/api/goals/'+goal.id+'/reflections','POST',{text:'第一次原型运行成功'});
    assert.equal(result.response.status,201);assert.equal(result.data.record.kind,'reflection');

    result=await jsonRequest(base,'/api/goals/items/'+goal.id,'PATCH',{status:'paused'});
    assert.equal(result.response.status,200);assert.equal(result.data.record.status,'paused');

    result=await jsonRequest(base,'/api/goals/'+goal.id);
    assert.equal(result.response.status,200);assert.equal(result.data.goal.status,'paused');assert.equal(result.data.items.length,2);
    result=await jsonRequest(base,'/api/goals/items/'+goal.id,'PATCH',{motivation:'自由创造',status:'exploring'});
    assert.equal(result.response.status,200);assert.equal(result.data.record.motivation,'自由创造');assert.equal(result.data.record.status,'exploring');
    const goalScene='goal:'+goal.id;
    const opened=await jsonRequest(base,'/api/workspace-conversations','POST',{scene:goalScene});
    assert.equal(opened.response.status,200);
    const reopened=await jsonRequest(base,'/api/workspace-conversations','POST',{scene:goalScene});
    assert.equal(reopened.data.conversation_id,opened.data.conversation_id);
    assert.equal((await jsonRequest(base,'/api/history?scene='+encodeURIComponent(goalScene))).response.status,200);
    assert.equal((await jsonRequest(base,'/api/workspace-conversations','POST',{scene:'goal:99999'})).response.status,404);
    assert.equal((await jsonRequest(base,'/api/history?scene='+encodeURIComponent('goal:99999'))).response.status,404);


    result=await jsonRequest(base,'/api/learning','POST',{topic:'Python 异步编程',intention:'理解事件循环并完成练习'});
    assert.equal(result.response.status,201);
    const learning=result.data.record;assert.equal(learning.status,'active');
    result=await jsonRequest(base,'/api/learning');
    assert.equal(result.response.status,200);assert.equal(result.data.records.length,1);

    result=await jsonRequest(base,'/api/learning/'+learning.id,'PATCH',{notes:'已理解 Promise 与 async/await',status:'completed'});
    assert.equal(result.response.status,200);assert.equal(result.data.record.status,'completed');assert.equal(result.data.record.notes,'已理解 Promise 与 async/await');

    result=await jsonRequest(base,'/api/learning','POST',{topic:''});
    assert.equal(result.response.status,400);

    result=await jsonRequest(base,'/api/practice','POST',{kind:'meditation',title:'呼吸觉察',duration_seconds:180,completed_seconds:165});
    assert.equal(result.response.status,201);assert.equal(result.data.record.completed_seconds,165);
    result=await jsonRequest(base,'/api/practice');
    assert.equal(result.response.status,200);assert.equal(result.data.records.length,1);

    result=await jsonRequest(base,'/api/practice','POST',{kind:'meditation',title:'无效练习',duration_seconds:60,completed_seconds:61});
    assert.equal(result.response.status,400);

    result=await jsonRequest(base,'/api/past');
    assert.equal(result.response.status,200);
    assert.equal(result.data.learning_records.length,1);
    assert.equal(result.data.practice_records.length,1);
    const today=new Date().toISOString().slice(0,10);
    result=await jsonRequest(base,'/api/past?from='+today+'&to='+today+'&tz_offset=0');
    assert.equal(result.response.status,200);
    assert.equal(result.data.learning_records.length,1);
    assert.equal(result.data.goals.length,1);
    assert.equal(result.data.goals[0].entries.length,2);
    result=await jsonRequest(base,'/api/past?from='+today+'&to='+today);
    assert.equal(result.response.status,200);
    assert.deepEqual(result.data.range,{from:today,to:today});
    assert.equal(result.data.goals.length,1);
    assert.equal(result.data.learning_records.length,1);
    assert.equal(result.data.practice_records.length,1);
    assert.equal((await jsonRequest(base,'/api/past?from=2099-01-01&to=2099-01-02')).data.goals.length,0);
    assert.equal((await jsonRequest(base,'/api/past?from=2026-12-20&to=2026-12-01')).response.status,400);
    assert.equal((await jsonRequest(base,'/api/past?from=not-a-date')).response.status,400);

    const note=await jsonRequest(base,'/api/fragments','POST',{text:'随手记下一念'});
    assert.equal(note.response.status,201);assert.equal(note.data.record.source_role,'note');
    const fragmentId=note.data.record.id;
    const invalid=await jsonRequest(base,'/api/fragments','POST',{text:'伪造来源',source_role:'user',source_turn_id:'missing'});
    assert.equal(invalid.response.status,400);
    const changed=await jsonRequest(base,'/api/fragments/'+fragmentId,'PATCH',{text:'修改后的随手一念'});
    assert.equal(changed.response.status,200);assert.equal(changed.data.record.text,'修改后的随手一念');
    assert.equal((await jsonRequest(base,'/api/past')).data.fragments[0].text,'修改后的随手一念');
    assert.equal((await jsonRequest(base,'/api/local-data/export')).data.fragments[0].id,fragmentId);
    assert.equal((await jsonRequest(base,'/api/fragments/'+fragmentId,'DELETE')).response.status,200);
    assert.deepEqual((await jsonRequest(base,'/api/fragments')).data.records,[]);

    assert.equal((await jsonRequest(base,'/api/goals/'+goal.id+'/conclusion','POST',{text:'尚未结束'})).response.status,400);
    assert.equal((await jsonRequest(base,'/api/goals/items/'+goal.id,'PATCH',{status:'abandoned'})).response.status,200);
    const conclusion=await jsonRequest(base,'/api/goals/'+goal.id+'/conclusion','POST',{text:'选择放下也有意义'});
    assert.equal(conclusion.response.status,201);assert.equal(conclusion.data.record.record_kind,'goal_closure');
    assert.equal(conclusion.data.record.title,'已放下 · 开发一款自己的游戏');
    assert.equal((await jsonRequest(base,'/api/past')).data.fragments[0].id,conclusion.data.record.id);
    assert.equal((await jsonRequest(base,'/api/goals/items/'+goal.id,'PATCH',{status:'exploring'})).response.status,200);

    result=await jsonRequest(base,'/api/goals/items/'+action.id,'DELETE');
    assert.equal(result.response.status,200);
    result=await jsonRequest(base,'/api/goals/'+goal.id);
    assert.equal(result.data.items.length,1);

    const denied=await fetch(base+'/api/goals',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text:'cross-origin'})});
    assert.equal(denied.status,403);

    result=await jsonRequest(base,'/api/chat/stream','POST',{text:'帮我回顾最近的学习情况',request_id:'3bcb56b1-57f8-4f58-9c55-0123456789ab',context:{unexpected:'not allowed'}});
    assert.equal(result.response.status,400);
    result=await jsonRequest(base,'/api/chat/stream','POST',{text:'帮我回顾最近的学习情况',request_id:'5bcb56b1-57f8-4f58-9c55-0123456789ab',context:{disable_memory:'yes'}});
    assert.equal(result.response.status,400);
    result=await jsonRequest(base,'/api/chat/stream','POST',{text:'帮我回顾最近的学习情况',request_id:'4bcb56b1-57f8-4f58-9c55-0123456789ab',context:{instruction:'参考用户的记录',data:{notes:'测试资料'},disable_memory:true,disable_understanding:true}});
    assert.equal(result.response.status,200);
    result=await jsonRequest(base,'/api/local-data/export');
    assert.equal(result.response.status,200);assert.equal(result.data.format,'becoming-text-export-v1');assert.equal(result.data.learning_records.length,1);
    assert.ok(result.data.conversations.some(c=>c.id===opened.data.conversation_id));
    assert.equal(result.data.goals.find(g=>g.id===goal.id).motivation,'自由创造');
    result=await jsonRequest(base,'/api/model-status');assert.equal(result.response.status,200);assert.equal(result.data.gateway_reachable,false);
    result=await jsonRequest(base,'/api/self-understanding');assert.equal(result.data.enabled,false);assert.deepEqual(result.data.claims,[]);
    result=await jsonRequest(base,'/api/local-data/daily-chat','DELETE');assert.equal(result.response.status,200);
    assert.equal((await jsonRequest(base,'/api/history')).data.turns.length,0);
    assert.equal((await jsonRequest(base,'/api/history?scene='+encodeURIComponent(goalScene))).response.status,200);
    assert.equal((await jsonRequest(base,'/api/learning')).data.records.length,1);
  }finally{
    child.kill('SIGTERM');
    await delay(100);
    await new Promise(resolve=>gateway.close(resolve));
    rmSync(dir,{recursive:true,force:true});
  }
});


test('learning and practice history survive SQLite reopen and reject unexpected fields',()=>{
  const dir=mkdtempSync(join(tmpdir(),'becoming-product-store-'));
  const path=join(dir,'agent.sqlite3');
  try{
    const first=new Store(path);
    const learning=first.createLearningRecord({topic:'认知心理学',intention:'理解注意力'});
    const practice=first.createPracticeRecord({kind:'meditation',title:'呼吸觉察',duration_seconds:60,completed_seconds:45});
    assert.throws(()=>first.createLearningRecord({topic:'不应保存',unexpected:true}));
    assert.throws(()=>first.createPracticeRecord({kind:'meditation',title:'无效',duration_seconds:60,completed_seconds:30,unexpected:true}));
    first.close();
    const reopened=new Store(path);
    assert.equal(reopened.learningRecords()[0].id,learning.id);
    assert.equal(reopened.learningRecords()[0].topic,'认知心理学');
    assert.equal(reopened.practiceRecords()[0].id,practice.id);
    assert.equal(reopened.practiceRecords()[0].completed_seconds,45);
    reopened.close();
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('curated fragments survive reopen and source-chat deletion; deleting a fragment leaves the original turn intact',()=>{
  const dir=mkdtempSync(join(tmpdir(),'becoming-fragments-')),path=join(dir,'agent.sqlite3');
  try{
    const store=new Store(path),turn=store.append('我的想法','一个启发');
    const note=store.createFragment({text:'整理后的启发',source_role:'assistant',source_turn_id:turn.id});
    assert.throws(()=>store.createFragment({text:'',source_role:'note'}));
    assert.throws(()=>store.createFragment({text:'x'.repeat(4001)}));
    const temp=store.createFragment({text:'我的想法',source_role:'user',source_turn_id:turn.id});
    store.deleteFragment(temp.id);assert.equal(store.turn(turn.id).user,'我的想法');
    store.close();
    const reopened=new Store(path);assert.equal(reopened.fragments()[0].id,note.id);
    reopened.deleteConversation('default');
    assert.equal(reopened.fragments()[0].source_turn_id,null);
    assert.equal(reopened.fragments()[0].source_role,'assistant');
    assert.equal(reopened.fragments()[0].text,'整理后的启发');
    reopened.close();
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('typed review and goal conclusion snapshots validate provenance and survive deletion of source',()=>{
  const store=new Store(':memory:');
  const turn=store.append('普通聊天','不是回顾');
  assert.throws(()=>store.createFragment({text:'不应保存为回顾',source_role:'assistant',source_turn_id:turn.id,record_kind:'review'}));
  const scene=store.ensureWorkspaceConversation('review:00000000-0000-4000-8000-000000000001');
  const reply=store.append('回看这段经历','# 阶段观察',[],scene);
  assert.throws(()=>store.createFragment({text:'用户提问',source_role:'user',source_turn_id:reply.id,record_kind:'review'}));
  const review=store.createFragment({text:'# 整理后的观察',source_role:'assistant',source_turn_id:reply.id,record_kind:'review'});
  assert.equal(review.title,'阶段回顾');
  assert.throws(()=>store.createFragment({text:'伪造结语',record_kind:'goal_closure'}));
  assert.throws(()=>store.createGoalConclusion({text:'未收尾'},{status:'active',text:'目标'}));
  const closure=store.createGoalConclusion({text:'结束后的思考'},{status:'completed',text:'目标'});
  assert.equal(closure.title,'已实现 · 目标');
  store.deleteConversation(scene);
  const records=store.fragments();assert.equal(records.find(r=>r.id===review.id).source_turn_id,null);
  assert.equal(records.find(r=>r.id===review.id).text,'# 整理后的观察');
  assert.equal(records.find(r=>r.id===closure.id).record_kind,'goal_closure');
  store.close();
});

test('life compass persists editable qualitative dimensions and links without filling unknown values',()=>{
  const dir=mkdtempSync(join(tmpdir(),'becoming-compass-')),path=join(dir,'agent.sqlite3');
  try{
    const first=new Store(path);
    const original=first.lifeCompass();
    const dimensions=original.dimensions.map((d,i)=>i===2?{...d,name:'休息与健康',aspiration:'较多',current:null,note:'我希望拥有恢复的时间'}:d);
    first.updateLifeCompass({dimensions});first.setGoalDimension(100,3);
    assert.throws(()=>first.updateLifeCompass({dimensions:dimensions.map(d=>({...d,name:'重复'}))}));
    assert.throws(()=>first.setGoalDimension(100,0));
    first.close();
    const reopened=new Store(path);
    assert.deepEqual(reopened.lifeCompass().dimensions,dimensions);
    assert.deepEqual(reopened.lifeCompass().links.map(x=>({...x})),[{goal_id:100,dimension_id:3}]);
    reopened.setGoalDimension(100,null);assert.deepEqual(reopened.lifeCompass().links,[]);
    reopened.close();
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('growth actions persist due_date and pinned_today, enrich goals, and rank pending actions cleanly',()=>{
  const dir=mkdtempSync(join(tmpdir(),'becoming-growth-due-')),path=join(dir,'growth.sqlite3');
  try{
    const g=new GrowthStore(path);
    const activeGoal=g.apply(g.prepare('create_goal',{text:'推进前端重构'})).record;
    const pausedGoal=g.apply(g.prepare('create_goal',{text:'备选阅读清单',status:'paused'})).record;
    const doneGoal=g.apply(g.prepare('create_goal',{text:'已完成旧目标',status:'completed'})).record;

    const aLate=g.apply(g.prepare('create_action',{goal_id:activeGoal.id,text:'月底回归验证',due_date:'2026-12-30',pinned_today:false})).record;
    const aEarly=g.apply(g.prepare('create_action',{goal_id:activeGoal.id,text:'先完成接口联调',due_date:'2026-12-24'})).record;
    const aPinned=g.apply(g.prepare('create_action',{goal_id:activeGoal.id,text:'今天先修阻塞项',due_date:null,pinned_today:true})).record;
    const aDone=g.apply(g.prepare('create_action',{goal_id:activeGoal.id,text:'写完设计稿'})).record;
    g.apply(g.prepare('update_item',{id:aDone.id,status:'done'}));
    const aPaused=g.apply(g.prepare('create_action',{goal_id:pausedGoal.id,text:'抽空翻两章',due_date:'2026-12-22'})).record;
    g.apply(g.prepare('create_action',{goal_id:doneGoal.id,text:'不应出现在待办中',due_date:'2026-12-21'}));

    assert.equal(aLate.due_date,'2026-12-30');
    assert.equal(aLate.pinned_today,false);
    assert.equal(aPinned.pinned_today,true);
    assert.equal(aPinned.due_date,null);

    assert.throws(()=>g.prepare('create_action',{goal_id:activeGoal.id,text:'非法日期',due_date:'2026-02-31'}));
    assert.throws(()=>g.prepare('create_action',{goal_id:activeGoal.id,text:'非法标记',pinned_today:'yes'}));
    const ref=g.apply(g.prepare('record_reflection',{goal_id:activeGoal.id,text:'一条反思'})).record;
    assert.throws(()=>g.prepare('update_item',{id:ref.id,due_date:'2026-12-25'}));
    assert.throws(()=>g.prepare('update_item',{id:ref.id,pinned_today:true}));

    const goals=g.listGoals();
    const enriched=goals.find(item=>item.id===activeGoal.id);
    assert.equal(enriched.action_total,4);
    assert.equal(enriched.action_done,1);
    assert.equal(enriched.next_action_id,aPinned.id);
    assert.equal(enriched.next_action_text,'今天先修阻塞项');
    assert.equal(enriched.next_action_due_date,null);

    const pending=g.listPendingActions({
      goalDimensionMap:new Map([[activeGoal.id,1]]),
      dimensionsById:new Map([[1,{id:1,name:'热爱与创造'}]])
    });
    assert.deepEqual(pending.map(a=>a.id),[aPinned.id,aEarly.id,aLate.id,aPaused.id]);
    assert.equal(pending[0].goal_title,'推进前端重构');
    assert.equal(pending[0].goal_status,'active');
    assert.deepEqual(pending[0].dimension,{id:1,name:'热爱与创造'});

    const updated=g.apply(g.prepare('update_item',{id:aPinned.id,due_date:'2026-12-23',pinned_today:0})).record;
    assert.equal(updated.due_date,'2026-12-23');
    assert.equal(updated.pinned_today,false);
    const cleared=g.apply(g.prepare('update_item',{id:aPinned.id,due_date:''})).record;
    assert.equal(cleared.due_date,null);

    g.close();
    const reopened=new GrowthStore(path);
    assert.equal(reopened.item(aEarly.id).due_date,'2026-12-24');
    assert.equal(reopened.item(aPinned.id).pinned_today,false);
    reopened.close();
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('past snapshot filters chat_archives by timezone calendar boundaries',()=>{
  const snap={
    learning_records:[],
    practice_records:[],
    fragments:[],
    goals:[],
    meaning_explorations:[],
    chat_archives:[
      {id:'a1',title:'方案一',updated_at:'2026-12-19T16:30:00.000Z',created_at:'2026-12-10T00:00:00.000Z'},
      {id:'a2',title:'旧卡片',updated_at:'2026-12-01T08:00:00.000Z',created_at:'2026-12-01T08:00:00.000Z'}
    ]
  };
  const utc=filterPastSnapshot(snap,{from:'2026-12-20',to:'2026-12-20',timezoneOffsetMinutes:0});
  assert.deepEqual(utc.chat_archives,[]);
  const cst=filterPastSnapshot(snap,{from:'2026-12-20',to:'2026-12-20',timezoneOffsetMinutes:-480});
  assert.deepEqual(cst.chat_archives.map(a=>a.id),['a1']);
  const all=filterPastSnapshot(snap);
  assert.equal(all.chat_archives.length,2);
});

test('future overview, future draft (fallback + LLM), learning rename/merge-notes, and past chat_archives work end-to-end',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'becoming-phase2-api-'));
  let gatewayMode='offline';
  let llmResponse='';
  const gateway=createHttpServer(async(req,res)=>{
    let raw='';for await(const chunk of req)raw+=chunk;
    if(req.url==='/v1/llm/complete'&&gatewayMode==='llm'){
      res.writeHead(200,{'Content-Type':'application/json'});
      res.end(JSON.stringify({text:llmResponse,tool_calls:[],finish_reason:'stop'}));
      return;
    }
    res.writeHead(503,{'Content-Type':'application/json'});
    res.end(JSON.stringify({detail:'Model not configured'}));
  });
  await new Promise(resolve=>gateway.listen(0,'127.0.0.1',resolve));
  const port=await freePort(),base='http://127.0.0.1:'+port;
  const runtimeDir=fileURLToPath(new URL('..',import.meta.url));
  const child=spawn(process.execPath,['server.mjs'],{
    cwd:runtimeDir,stdio:'ignore',
    env:{...process.env,BECOMING_LOCAL_PORT:String(port),BECOMING_LOCAL_DB:join(dir,'agent.sqlite3'),BECOMING_LOCAL_GROWTH_DB:join(dir,'growth.sqlite3'),BECOMING_GATEWAY:'http://127.0.0.1:'+gateway.address().port,BECOMING_ENABLE_LONG_MEMORY:'0',BECOMING_ENABLE_PERSONAL_UNDERSTANDING:'0',BECOMING_DISABLE_SCHEDULER:'1',BECOMING_DISABLE_AUTH:'1'}
  });
  try{
    let ready=false;
    for(let i=0;i<60;i++){
      try{const response=await fetch(base+'/api/status');if(response.ok){ready=true;break;}}catch{}
      await delay(50);
    }
    assert.equal(ready,true,'server did not start');

    // Goals + actions with due_date & pinned_today + dimension link
    const createdGoal=await jsonRequest(base,'/api/goals','POST',{text:'完成架构迁移',motivation:'降低维护成本'});
    assert.equal(createdGoal.response.status,201);
    const goalId=createdGoal.data.goal.id;
    assert.equal((await jsonRequest(base,'/api/goals/'+goalId+'/dimension','PUT',{dimension_id:1})).response.status,200);

    const a1=await jsonRequest(base,'/api/goals/'+goalId+'/actions','POST',{text:'梳理核心接口',due_date:'2026-12-28',pinned_today:false});
    assert.equal(a1.response.status,201);
    assert.equal(a1.data.record.due_date,'2026-12-28');
    assert.equal(a1.data.record.pinned_today,false);

    const a2=await jsonRequest(base,'/api/goals/'+goalId+'/actions','POST',{text:'先验证灰度开关',due_date:'2026-12-25',pinned_today:true});
    assert.equal(a2.response.status,201);
    assert.equal(a2.data.record.pinned_today,true);

    // Invalid action dates/flags rejected
    assert.equal((await jsonRequest(base,'/api/goals/'+goalId+'/actions','POST',{text:'bad',due_date:'2026-02-30'})).response.status,400);
    assert.equal((await jsonRequest(base,'/api/goals/items/'+a1.data.record.id,'PATCH',{pinned_today:'nope'})).response.status,400);

    // Update due_date + pinned_today via PATCH
    const patched=await jsonRequest(base,'/api/goals/items/'+a1.data.record.id,'PATCH',{due_date:'2026-12-24',pinned_today:true});
    assert.equal(patched.response.status,200);
    assert.equal(patched.data.record.due_date,'2026-12-24');
    assert.equal(patched.data.record.pinned_today,true);

    // Create one on_change monitor and one always reminder
    const mon=await jsonRequest(base,'/api/scheduled-tasks','POST',{title:'盯着某大会早鸟报名',prompt:'查官网是否开放早鸟票',schedule_kind:'daily',schedule_value:'09:30',notify_mode:'on_change'});
    assert.equal(mon.response.status,201);
    assert.equal(mon.data.task.name,'盯着某大会早鸟报名');
    const rem=await jsonRequest(base,'/api/scheduled-tasks','POST',{name:'每日总结',prompt:'总结今天',schedule_kind:'daily',time_of_day:'21:00',notify_mode:'always'});
    assert.equal(rem.response.status,201);

    // GET /api/future/overview aggregates goals, next_actions, monitors, compass, dimensions
    const overview=await jsonRequest(base,'/api/future/overview');
    assert.equal(overview.response.status,200);
    assert.equal(overview.data.goals.length,1);
    assert.equal(overview.data.goals[0].action_total,2);
    assert.equal(overview.data.goals[0].action_done,0);
    assert.equal(overview.data.goals[0].next_action_id,a1.data.record.id);
    assert.equal(overview.data.next_actions.length,2);
    assert.equal(overview.data.next_actions[0].goal_title,'完成架构迁移');
    assert.equal(overview.data.next_actions[0].dimension.id,1);
    assert.equal(overview.data.monitors.length,1);
    assert.equal(overview.data.monitors[0].id,mon.data.task.id);
    assert.equal(overview.data.compass.dimension_goal_counts[1],1);
    assert.equal(overview.data.dimensions[0].active_goal_count,1);

    // POST /api/future/draft offline deterministic fallback for monitor / vision / goal
    assert.equal((await jsonRequest(base,'/api/future/draft','POST',{text:'   '})).response.status,400);
    assert.equal((await fetch(base+'/api/future/draft',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text:'无 origin'})})).status,403);

    const dMonitor=await jsonRequest(base,'/api/future/draft','POST',{text:'帮我盯着某科技大会早鸟报名开售动态'});
    assert.equal(dMonitor.response.status,200);
    assert.equal(dMonitor.data.kind,'monitor');
    assert.equal(dMonitor.data.source,'fallback');
    assert.equal(dMonitor.data.monitor.notify_mode,'on_change');

    const dVision=await jsonRequest(base,'/api/future/draft','POST',{text:'希望过上每天能骑车上下班的松弛生活方式'});
    assert.equal(dVision.response.status,200);
    assert.equal(dVision.data.kind,'vision');
    assert.equal(dVision.data.source,'fallback');
    assert.ok(dVision.data.steps.length>=1);

    const dGoal=await jsonRequest(base,'/api/future/draft','POST',{text:'月底前完成核心服务数据库迁移'});
    assert.equal(dGoal.response.status,200);
    assert.equal(dGoal.data.kind,'goal');
    assert.equal(dGoal.data.source,'fallback');
    assert.ok(dGoal.data.steps.length>=2);

    // POST /api/future/draft with live mock LLM + invalid JSON graceful fallback
    gatewayMode='llm';
    llmResponse=JSON.stringify({kind:'goal',title:'核心服务迁移',motivation:'提升稳定性',steps:['备份数据','灰度验证'],suggested_reminder:{schedule_kind:'weekly',weekday:5,time_of_day:'18:00',label:'每周五复盘'},monitor:null});
    const dLlm=await jsonRequest(base,'/api/future/draft','POST',{text:'月底前完成核心服务数据库迁移'});
    assert.equal(dLlm.response.status,200);
    assert.equal(dLlm.data.source,'llm');
    assert.equal(dLlm.data.title,'核心服务迁移');
    assert.deepEqual(dLlm.data.steps,['备份数据','灰度验证']);

    llmResponse='not json at all';
    const dBadJson=await jsonRequest(base,'/api/future/draft','POST',{text:'月底前完成核心服务数据库迁移'});
    assert.equal(dBadJson.response.status,200);
    assert.equal(dBadJson.data.source,'fallback');

    // Learning topic rename + merge-notes (offline fallback & LLM)
    const lr=await jsonRequest(base,'/api/learning','POST',{topic:'旧学习主题',intention:'掌握基础'});
    assert.equal(lr.response.status,201);
    const lrId=lr.data.record.id;
    const renamed=await jsonRequest(base,'/api/learning/'+lrId,'PATCH',{topic:'新学习主题',notes:'- 事件循环基础'});
    assert.equal(renamed.response.status,200);
    assert.equal(renamed.data.record.topic,'新学习主题');
    assert.equal((await jsonRequest(base,'/api/learning/'+lrId,'PATCH',{topic:''})).response.status,400);
    assert.equal((await jsonRequest(base,'/api/learning/'+lrId,'PATCH',{topic:'x'.repeat(121)})).response.status,400);

    gatewayMode='offline';
    const mergedFb=await jsonRequest(base,'/api/learning/'+lrId+'/merge-notes','POST',{excerpt:'事件循环基础\n微任务优先于宏任务执行'});
    assert.equal(mergedFb.response.status,200);
    assert.equal(mergedFb.data.source,'fallback');
    assert.match(mergedFb.data.merged_notes,/微任务优先于宏任务执行/);
    assert.equal(mergedFb.data.merged_notes.match(/事件循环基础/g).length,1);

    gatewayMode='llm';
    llmResponse='## 事件循环\n- 事件循环基础\n- 微任务队列在每个宏任务后清空';
    const mergedLlm=await jsonRequest(base,'/api/learning/'+lrId+'/merge-notes','POST',{excerpt:'微任务队列在每个宏任务后清空'});
    assert.equal(mergedLlm.response.status,200);
    assert.equal(mergedLlm.data.source,'llm');
    assert.match(mergedLlm.data.merged_notes,/微任务队列在每个宏任务后清空/);

    assert.equal((await jsonRequest(base,'/api/learning/00000000-0000-4000-8000-000000000099/merge-notes','POST',{excerpt:'hi'})).response.status,404);
    assert.equal((await jsonRequest(base,'/api/learning/'+lrId+'/merge-notes','POST',{excerpt:'  '})).response.status,400);

    // Chat archive aggregated into GET /api/past
    const arc=await jsonRequest(base,'/api/chat-archives','POST',{title:'上线前检查清单',summary:'覆盖回滚与压测',content:'1. 回滚脚本\n2. 压测指标',category:'plan'});
    assert.equal(arc.response.status,201);
    const today=new Date().toISOString().slice(0,10);
    const pastToday=await jsonRequest(base,'/api/past?from='+today+'&to='+today+'&tz_offset=0');
    assert.equal(pastToday.response.status,200);
    assert.equal(pastToday.data.chat_archives.length,1);
    assert.equal(pastToday.data.chat_archives[0].title,'上线前检查清单');
    assert.equal((await jsonRequest(base,'/api/past?from=2099-01-01&to=2099-01-02')).data.chat_archives.length,0);
  }finally{
    child.kill('SIGTERM');
    await delay(100);
    await new Promise(resolve=>gateway.close(resolve));
    rmSync(dir,{recursive:true,force:true});
  }
});
