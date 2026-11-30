import assert from 'node:assert/strict';
import {Store} from '../store.mjs';
import {Agent,Gateway} from '../agent.mjs';
import {MEANING_START,MEANING_PROMPT} from '../meaning-design.mjs';
const store=new Store(':memory:');
try{
  const agent=new Agent(store,new Gateway(process.env.BECOMING_GATEWAY||'http://127.0.0.1:8000'));
  const c=store.createMeaningExploration();
  const t=await agent.reply(MEANING_START,c.id);
  assert.equal(t.event.session_instruction.status,'pinned');
  assert.equal(store.getInstructions(c.id).content,MEANING_PROMPT);
  assert.equal(store.history(1,'default').length,0);
  assert.ok(t.assistant.length>0);
  console.log(JSON.stringify({status:'passed',opening:t.assistant,session_instruction:t.event.session_instruction}));
}finally{store.close();}
