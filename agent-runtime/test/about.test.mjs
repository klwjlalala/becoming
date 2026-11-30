import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../store.mjs';
import {LongMemory} from '../memory.mjs';
import {PersonalUnderstanding} from '../understanding.mjs';
import {aboutOverview,claimHistory} from '../about.mjs';
test('about projections preserve source, previous versions and distinguish AI inference',async()=>{
 const store=new Store(':memory:');
 const first=store.append('我喜欢阅读','好的');
 const memory=new LongMemory(store,{complete:async()=>''});
 store.db.prepare('INSERT INTO long_memories(key,category,quote,source_turn_id,active) VALUES(?,?,?,?,?)').run('reading','subjective',first.user,first.id,1);
 const u=new PersonalUnderstanding(store,{complete:async()=>JSON.stringify({evidence:[{ref:'e1',turn_index:0,quote:first.user,kind:'direct_statement',event_time:null}],operations:[{operation:'CREATE',claim_ref:'c1',claim_id:null,expected_version:null,content:'用户可能重视阅读体验',dimension:'values',basis:'ai_inference',scope:{},temporal_scope:'unknown',evidence:[{ref:'e1',relation:'support'}],prior_evidence:[],reason:'用户表达阅读偏好'}],confirmation:null})});
 try{
   await u.processTurn(first.id);
   const d=aboutOverview(store,memory,u);
   assert.equal(d.memories[0].quote,first.user);assert.equal(d.memories[0].source.turn_id,first.id);
   assert.equal(d.claims[0].basis,'ai_inference');assert.equal(d.claims[0].user_validation,'unconfirmed');
   const h=claimHistory(store,u,d.claims[0].id);
   assert.equal(h[0].evidence[0].quote,first.user);assert.equal(h[0].evidence[0].source.conversation_id,'default');
   assert.equal(claimHistory(store,u,'missing'),null);
   store.db.prepare('UPDATE long_memories SET active=0').run();
   assert.equal(aboutOverview(store,memory,u).memories[0].active,false);
   const e=store.createMeaningExploration(),t=store.append('探索','手册',[],e.id);
   assert.equal(store.saveMeaningResult(first.id),null);
   store.saveMeaningResult(t.id);store.saveMeaningResult(t.id);
   assert.equal(aboutOverview(store,memory,u).saved_results.length,1);
   store.deleteConversation(e.id);assert.equal(store.savedMeaningResults().length,0);
 }finally{store.close();}
});
