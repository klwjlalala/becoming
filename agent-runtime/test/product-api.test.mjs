import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {createServer as createHttpServer} from 'node:http';
import {createServer as createNetServer} from 'node:net';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {Store} from '../store.mjs';
import {GrowthStore} from '../growth.mjs';

async function freePort(){
  const server=createNetServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const port=server.address().port;
  await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  return port;
}
async function jsonRequest(base,path,method='GET',payload=null,idempotencyKey=null){
  const headers=method==='GET'?{}:{'origin':base,...(payload===null?{}:{'content-type':'application/json'})};
  if(method==='POST'&&payload!==null)headers['idempotency-key']=idempotencyKey||randomUUID();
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
    env:{...process.env,BECOMING_LOCAL_PORT:String(port),BECOMING_LOCAL_DB:join(dir,'agent.sqlite3'),BECOMING_LOCAL_GROWTH_DB:join(dir,'growth.sqlite3'),BECOMING_GATEWAY:'http://127.0.0.1:'+gateway.address().port,BECOMING_ENABLE_LONG_MEMORY:'0',BECOMING_ENABLE_PERSONAL_UNDERSTANDING:'0'}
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
    assert.match(await productScript.text(),/becoming:toggle-chat/);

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
    assert.equal((await jsonRequest(base,'/api/goals/999999/dimension','PUT',{dimension_id:1})).response.status,404);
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


    const learningPayload={topic:'Python 异步编程',intention:'理解事件循环并完成练习'},learningKey=randomUUID();
    result=await jsonRequest(base,'/api/learning','POST',learningPayload,learningKey);
    assert.equal(result.response.status,201);
    const learning=result.data.record;assert.equal(learning.status,'active');
    const duplicateLearning=await jsonRequest(base,'/api/learning','POST',learningPayload,learningKey);
    assert.equal(duplicateLearning.response.status,201);assert.equal(duplicateLearning.data.record.id,learning.id,'A retried learning create must return the original record');
    const conflictingLearning=await jsonRequest(base,'/api/learning','POST',{topic:'另一主题'},learningKey);
    assert.equal(conflictingLearning.response.status,409,'An idempotency key cannot be reused with a different payload');
    result=await jsonRequest(base,'/api/learning');
    assert.equal(result.response.status,200);assert.equal(result.data.records.length,1);

    result=await jsonRequest(base,'/api/learning/'+learning.id,'PATCH',{notes:'已理解 Promise 与 async/await',status:'completed'});
    assert.equal(result.response.status,200);assert.equal(result.data.record.status,'completed');assert.equal(result.data.record.notes,'已理解 Promise 与 async/await');

    result=await jsonRequest(base,'/api/learning','POST',{topic:''});
    assert.equal(result.response.status,400);
    const invalidJson=await fetch(base+'/api/learning',{method:'POST',headers:{origin:base,'content-type':'application/json','idempotency-key':randomUUID()},body:'{'});
    assert.equal(invalidJson.status,400,'Malformed JSON is a client error');
    const failureDb=new DatabaseSync(join(dir,'agent.sqlite3'));
    failureDb.exec("CREATE TRIGGER fail_learning_insert BEFORE INSERT ON learning_records BEGIN SELECT RAISE(FAIL,'simulated database write failure'); END;");
    failureDb.close();
    const databaseFailure=await jsonRequest(base,'/api/learning','POST',{topic:'触发数据库写入失败'});
    assert.equal(databaseFailure.response.status,500,'Unexpected database failures must not be mislabeled as bad input');
    assert.equal(databaseFailure.data.error,'Unable to create learning record');
    const cleanupDb=new DatabaseSync(join(dir,'agent.sqlite3'));cleanupDb.exec('DROP TRIGGER fail_learning_insert');cleanupDb.close();

    const practicePayload={kind:'meditation',title:'呼吸觉察',duration_seconds:180,completed_seconds:165},practiceKey=randomUUID();
    result=await jsonRequest(base,'/api/practice','POST',practicePayload,practiceKey);
    assert.equal(result.response.status,201);assert.equal(result.data.record.completed_seconds,165);
    const duplicatePractice=await jsonRequest(base,'/api/practice','POST',practicePayload,practiceKey);
    assert.equal(duplicatePractice.response.status,201);assert.equal(duplicatePractice.data.record.id,result.data.record.id);
    result=await jsonRequest(base,'/api/practice');
    assert.equal(result.response.status,200);assert.equal(result.data.records.length,1);

    result=await jsonRequest(base,'/api/practice','POST',{kind:'meditation',title:'无效练习',duration_seconds:60,completed_seconds:61});
    assert.equal(result.response.status,400);

    result=await jsonRequest(base,'/api/past');
    assert.equal(result.response.status,200);
    assert.equal(result.data.learning_records.length,1);
    assert.equal(result.data.practice_records.length,1);
    assert.equal(result.data.goals.length,1);
    assert.equal(result.data.goals[0].entries.length,2);

    const fragmentPayload={text:'随手记下一念'},fragmentKey=randomUUID();
    const note=await jsonRequest(base,'/api/fragments','POST',fragmentPayload,fragmentKey);
    assert.equal(note.response.status,201);assert.equal(note.data.record.source_role,'note');
    const duplicateNote=await jsonRequest(base,'/api/fragments','POST',fragmentPayload,fragmentKey);
    assert.equal(duplicateNote.response.status,201);assert.equal(duplicateNote.data.record.id,note.data.record.id);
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
    result=await jsonRequest(base,'/api/chat/stream','POST',{text:'帮我回顾最近的学习情况',request_id:'4bcb56b1-57f8-4f58-9c55-0123456789ab',context:{instruction:'参考用户的记录',data:{notes:'测试资料'}}});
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
    assert.equal((await jsonRequest(base,'/api/goals/'+goal.id+'/dimension','PUT',{dimension_id:2})).response.status,200);
    assert.equal((await jsonRequest(base,'/api/goals/items/'+goal.id,'DELETE')).response.status,200);
    assert.deepEqual((await jsonRequest(base,'/api/life-compass')).data.links,[],'Deleting a goal must cascade its dimension link');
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

test('life compass dimensions stay in the transcript store while goal links are owned by the growth store',()=>{
  const dir=mkdtempSync(join(tmpdir(),'becoming-compass-')),path=join(dir,'agent.sqlite3'),growthPath=join(dir,'growth.sqlite3');
  let first=new Store(path),growth=new GrowthStore(growthPath);
  try{
    const original=first.lifeCompass();
    const dimensions=original.dimensions.map((d,i)=>i===2?{...d,name:'休息与健康',aspiration:'较多',current:null,note:'我希望拥有恢复的时间'}:d);
    first.updateLifeCompass({dimensions});
    const goalId=Number(growth.db.prepare("INSERT INTO growth_items(kind,text,status) VALUES('goal','测试目标','active')").run().lastInsertRowid);
    growth.setGoalDimension(goalId,3);
    assert.throws(()=>first.updateLifeCompass({dimensions:dimensions.map(d=>({...d,name:'重复'}))}));
    assert.throws(()=>growth.setGoalDimension(goalId,0));
    first.close();growth.close();
    first=new Store(path);growth=new GrowthStore(growthPath);
    assert.deepEqual(first.lifeCompass().dimensions,dimensions);
    assert.deepEqual(growth.goalDimensions().map(row=>({...row})),[{goal_id:goalId,dimension_id:3}]);
    growth.setGoalDimension(goalId,null);assert.deepEqual(growth.goalDimensions(),[]);
  }finally{try{first.close();}catch{}try{growth.close();}catch{}rmSync(dir,{recursive:true,force:true});}
});

test('legacy goal dimension links migrate idempotently and cascade with goal deletion',()=>{
  const dir=mkdtempSync(join(tmpdir(),'becoming-compass-migration-')),path=join(dir,'agent.sqlite3'),growthPath=join(dir,'growth.sqlite3');
  const store=new Store(path),growth=new GrowthStore(growthPath);
  try{
    const goalId=Number(growth.db.prepare("INSERT INTO growth_items(kind,text,status) VALUES('goal','旧目标','active')").run().lastInsertRowid);
    store.db.exec('CREATE TABLE goal_dimensions(goal_id INTEGER PRIMARY KEY,dimension_id INTEGER NOT NULL CHECK(dimension_id BETWEEN 1 AND 5))');
    store.db.prepare('INSERT INTO goal_dimensions(goal_id,dimension_id) VALUES(?,?)').run(goalId,4);
    store.db.prepare('INSERT INTO goal_dimensions(goal_id,dimension_id) VALUES(?,?)').run(999999,2);
    const migration=growth.importGoalDimensions(store.legacyGoalDimensions());
    assert.deepEqual(migration,{migrated:1,orphaned:[999999]});
    assert.deepEqual(growth.goalDimensions().map(row=>({...row})),[{goal_id:goalId,dimension_id:4}]);
    store.dropLegacyGoalDimensions();
    const preview=growth.prepare('delete_item',{id:goalId});growth.apply(preview);
    assert.deepEqual(growth.goalDimensions(),[],'Foreign-key cascade must remove the link with its goal');
    assert.deepEqual(store.legacyGoalDimensions(),[]);
  }finally{store.close();growth.close();rmSync(dir,{recursive:true,force:true});}
});
