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

test('chat tool modals share split-pane frosted workspace layout and empty states with archive modal',()=>{
  const html=readFileSync(new URL('../../web/index.html',import.meta.url),'utf8');
  for(const id of ['search-dialog','exploration-dialog','schedule-dialog','archive-modal']){
    const pattern=new RegExp(`<dialog[^>]*class="[^"]*archive-modal[^"]*"[^>]*id="${id}"`);
    assert.match(html,pattern,`${id} should use shared archive-modal frosted split-pane shell`);
  }
  for(const requiredId of [
    'search-modal-expand','search-detail-view','search-empty-view','search-detail-jump','search-detail-copy',
    'exploration-modal-expand','exploration-detail-view','exploration-empty-view','exploration-detail-body','exploration-continue',
    'schedule-modal-expand','schedule-detail-view','schedule-create-form','schedule-empty-view','schedule-empty-new'
  ]){
    assert.match(html,new RegExp(`id="${requiredId}"`),`missing modal element #${requiredId}`);
  }
  // Ensure exploration transcript fetch bypasses active workspace scene query injection.
  assert.match(source,/rawApi\('\/api\/history\?exploration='\+encodeURIComponent/);
  // Ensure schedule form captures form element before await to avoid null event.currentTarget.
  assert.match(source,/const form=event\.currentTarget;[\s\S]*?form\.reset\(\)/);
});

test('product shell preserves active module across page reloads without forcing future',()=>{
  const productSource=readFileSync(new URL('../../web/product.js',import.meta.url),'utf8');
  assert.match(productSource,/function syncModuleUrl\(mode,section=state\.section\)/);
  assert.match(productSource,/localStorage\.setItem\('becoming-space','chat'\)/);
  assert.match(productSource,/params\.has\('chat'\)\|\|\(!requestedSection&&savedSpace==='chat'\)/);
  assert.match(productSource,/if\(!state\.sectionRendered\)\{showSection\(state\.section\);return;\}/);
});
