import test from 'node:test';
import assert from 'node:assert/strict';
import {SYSTEM_PROMPT,STRUCTURED_TASK_PROMPT,CHAT_STYLES,DEFAULT_CHAT_STYLE,resolveChatStyle} from '../prompt.mjs';
import {Store} from '../store.mjs';
import {Agent} from '../agent.mjs';

test('core system prompt is concise, natural, anti-parroting, and preserves safety boundaries',()=>{
  assert.ok(SYSTEM_PROMPT.length<1400,'core system prompt should stay lean instead of a bureaucratic wall');
  assert.match(SYSTEM_PROMPT,/绝不机械复读/);
  assert.match(SYSTEM_PROMPT,/节奏有呼吸感/);
  assert.match(SYSTEM_PROMPT,/顺应当下氛围/);
  assert.match(SYSTEM_PROMPT,/诚实透明/);
  assert.match(SYSTEM_PROMPT,/安全优先/);
  assert.match(SYSTEM_PROMPT,/资料边界/);
});

test('structured task prompt preserves stage gates, supplement vs approval distinction, and revision rules',()=>{
  assert.match(STRUCTURED_TASK_PROMPT,/持续任务与阶段交付/);
  assert.match(STRUCTURED_TASK_PROMPT,/不提前说成已完成|不要把尚未完成的阶段提前说成已完成/);
  assert.match(STRUCTURED_TASK_PROMPT,/有效回答/);
  assert.match(STRUCTURED_TASK_PROMPT,/区分「补充信息是否结束」与「批准执行不可逆外部操作」/);
  assert.match(STRUCTURED_TASK_PROMPT,/没有了/);
  assert.match(STRUCTURED_TASK_PROMPT,/自然修订受影响部分/);
});

test('chat styles resolve cleanly and agent assembles lean casual vs structured system prompts',async()=>{
  assert.equal(DEFAULT_CHAT_STYLE,'warm');
  assert.equal(resolveChatStyle('playful'),'playful');
  assert.equal(resolveChatStyle('unknown'),'warm');
  assert.deepEqual(Object.keys(CHAT_STYLES).sort(),['calm','direct','playful','warm']);

  const store=new Store(':memory:');
  const calls=[];
  const agent=new Agent(store,{complete:async messages=>{calls.push(messages);return '好的，聊聊这个。';}});
  try{
    await agent.reply('发了新模型好开心','default',{style:'playful'});
    const casualSystem=calls.at(-1)[0].content;
    assert.ok(casualSystem.includes(CHAT_STYLES.playful.instruction));
    assert.ok(!casualSystem.includes(STRUCTURED_TASK_PROMPT),'casual chat should not carry structured delivery rules');

    await assert.rejects(agent.reply('hi','default',{style:'invalid_style'}),/Invalid chat style/);

    const exp=store.createMeaningExploration();
    await agent.reply('开始人生意义探索',exp.id,{style:'calm'});
    const structuredSystem=calls.at(-1)[0].content;
    assert.ok(structuredSystem.includes(STRUCTURED_TASK_PROMPT),'structured exploration should load delivery rules');
    assert.ok(structuredSystem.includes(CHAT_STYLES.calm.instruction));
  }finally{store.close();}
});
