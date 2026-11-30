import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Store} from '../store.mjs';
import {Agent} from '../agent.mjs';
import {MEANING_PROMPT,MEANING_START} from '../meaning-design.mjs';
test('original prompt is unchanged and only loaded in selected exploration',async()=>{
  assert.equal(createHash('sha256').update(MEANING_PROMPT).digest('hex'),'8e9ceb3ed57884d05321e369b341811f7389c6faca9b90cad68f0ba55c32f2d0');
  const store=new Store(':memory:'),calls=[];
  const model={complete:async messages=>{calls.push(messages);return '你好';}};
  const agent=new Agent(store,model);
  try{
    await agent.reply('普通聊天');
    const a=store.createMeaningExploration(),b=store.createMeaningExploration();
    await assert.rejects(agent.reply('尚未开始',a.id),/Start the exploration/);
    const t=await agent.reply(MEANING_START,a.id);
    assert.equal(t.user,MEANING_START);
    assert.equal(store.getInstructions(a.id).content,MEANING_PROMPT);
    assert.ok(calls.at(-1)[0].content.includes(MEANING_PROMPT));
    assert.ok(!calls.at(-1).some(m=>m.content==='普通聊天'));
    await agent.reply('我喜欢散步',a.id);
    assert.ok(calls.at(-1)[0].content.includes(MEANING_PROMPT));
    await agent.reply('继续普通聊天');
    assert.ok(!calls.at(-1)[0].content.includes(MEANING_PROMPT));
    assert.equal(store.getInstructions('default'),null);
    await agent.reply(MEANING_START,b.id);
    assert.ok(!calls.at(-1).some(m=>m.content==='我喜欢散步'));
    assert.equal(store.meaningExplorations().length,2);
  }finally{store.close();}
});
test('failed opening can retry without pinning partial instruction',async()=>{
  const store=new Store(':memory:');let fail=true;
  const agent=new Agent(store,{complete:async()=>{if(fail)throw Error('offline');return '你好';}});
  try{
    const a=store.createMeaningExploration();
    await assert.rejects(agent.reply(MEANING_START,a.id),/offline/);
    assert.equal(store.getInstructions(a.id),null);
    assert.equal(store.history(80,a.id).length,0);
    fail=false;await agent.reply(MEANING_START,a.id);
    assert.equal(store.history(80,a.id).length,1);
  }finally{store.close();}
});
