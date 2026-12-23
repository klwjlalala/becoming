import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../store.mjs';
import {Agent} from '../agent.mjs';
import {MEANING_PROMPT,MEANING_START} from '../meaning-design.mjs';

test('meaning exploration prompt preserves 4-stage natural dialogue design and only loads in selected exploration',async()=>{
  assert.match(MEANING_PROMPT,/人生意义设计课/);
  assert.match(MEANING_PROMPT,/《个人意义设计手册》/);
  assert.match(MEANING_PROMPT,/你此刻在这里/);
  assert.match(MEANING_PROMPT,/惊奇与心流/);
  assert.match(MEANING_PROMPT,/你的罗盘/);
  assert.match(MEANING_PROMPT,/带着问题生活/);
  assert.match(MEANING_PROMPT,/严禁.*机械复述/);
  assert.match(MEANING_PROMPT,/不要.*在正文中生硬插播/);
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
