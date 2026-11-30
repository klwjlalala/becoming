import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

// Execute the production function with a minimal DOM harness. The welcome
// subtree is disconnected when history is rendered, like in issue #17.
const source=readFileSync(new URL('../../web/app.js',import.meta.url),'utf8');
function harness({detached=false,fail=false}={}){
  const first={disabled:false},next={disabled:false},calls=[],navigations=[],errors=[];
  const context={state:{busy:false},welcomeNode:{querySelector:selector=>selector==='#meaning-first'?first:null},
    $:id=>id==='meaning-first'?(detached?null:first):id==='exploration-new'?next:null,
    api:async(path,options)=>{calls.push({path,options});if(fail)throw Error('offline');return {exploration:{id:'new-id'}};},
    goExploration:(...args)=>navigations.push(args),toast:message=>errors.push(message)};
  const start=source.indexOf('async function newExploration(){');
  const end=source.indexOf("$('exploration-open').addEventListener",start);
  assert.ok(start>=0&&end>start);
  runInNewContext(source.slice(start,end),context);
  return {...context,first,next,calls,navigations,errors};
}
for(const detached of [false,true])test('new exploration works with welcome '+(detached?'detached':'mounted'),async()=>{
  const h=harness({detached});
  await h.newExploration();
  assert.equal(h.calls.length,1);
  assert.equal(h.calls[0].path,'/api/meaning-explorations');
  assert.equal(h.calls[0].options.method,'POST');
  assert.deepEqual(h.navigations,[['new-id',true]]);
  await h.newExploration();
  assert.equal(h.calls.length,1,'double click must not create another exploration');
});
test('failed exploration creation restores buttons and permits retry with detached welcome',async()=>{
  const h=harness({detached:true,fail:true});
  await h.newExploration();
  assert.equal(h.next.disabled,false);
  assert.equal(h.first.disabled,false);
  assert.deepEqual(h.errors,['offline']);
  assert.equal(h.navigations.length,0);
  await h.newExploration();
  assert.equal(h.calls.length,2);
});
