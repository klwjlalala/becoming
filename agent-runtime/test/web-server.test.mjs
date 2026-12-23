import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer as createHttpServer,request as httpRequest} from 'node:http';
import {createServer as createNetServer} from 'node:net';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {MEANING_PROMPT} from '../meaning-design.mjs';

async function freePort(){
  const server=createNetServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const port=server.address().port;
  await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  return port;
}
test('Web shell serves one long conversation with streamed chat and idempotent retries',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'becoming-web-'));
  const gatewayCalls={count:0,models:[]};
  const gateway=createHttpServer(async(req,res)=>{
    if(req.url==='/v1/llm/models'){
      res.writeHead(200,{'Content-Type':'application/json'});
      res.end(JSON.stringify({default_model:'codex/gpt-6-luna',models:[{id:'codex/gpt-6-luna',label:'GPT-6 Luna'},{id:'codex/gpt-6.2-sol',label:'GPT-6.2 Sol'}]}));
      return;
    }
    let raw='';for await(const chunk of req)raw+=chunk;
    let parsed=null;try{parsed=raw?JSON.parse(raw):null;}catch{}
    if(req.url==='/v1/llm/complete'){
      gatewayCalls.count++;
      if(parsed?.model)gatewayCalls.models.push(parsed.model);
      res.writeHead(200,{'Content-Type':'application/json'});
      res.end(JSON.stringify({text:'你好，这里是测试回复。',tool_calls:[],finish_reason:'stop'}));
      return;
    }
    if(req.url!=='/v1/llm/stream'){res.writeHead(404);res.end();return;}
    gatewayCalls.count++;
    if(parsed?.model)gatewayCalls.models.push(parsed.model);
    res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
    const chunks=['你好，','这里是测试回复。'];
    for(const content of chunks)res.write('data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n');
    res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve=>gateway.listen(0,'127.0.0.1',resolve));
  const gatewayPort=gateway.address().port,port=await freePort();
  const runtimeDir=fileURLToPath(new URL('..',import.meta.url));
  const base='http://127.0.0.1:'+port;
  const child=spawn(process.execPath,['server.mjs'],{
    cwd:runtimeDir,stdio:'ignore',
    env:{...process.env,BECOMING_LOCAL_PORT:String(port),BECOMING_LOCAL_DB:join(dir,'agent.sqlite3'),BECOMING_LOCAL_GROWTH_DB:join(dir,'growth.sqlite3'),BECOMING_GATEWAY:'http://127.0.0.1:'+gatewayPort,BECOMING_ENABLE_LONG_MEMORY:'0',BECOMING_ENABLE_PERSONAL_UNDERSTANDING:'0',BECOMING_DISABLE_AUTH:'1'}
  });
  try{
    let ready=false;
    for(let i=0;i<50;i++){
      try{const response=await fetch(base+'/api/status');if(response.ok){ready=true;break;}}catch{}
      await delay(50);
    }
    assert.equal(ready,true,'local Node server did not become ready');
    const page=await fetch(base+'/');
    assert.equal(page.status,200);
    const html=await page.text();
    assert.match(html,/app-header/);
    assert.match(html,/data-nav/);
    assert.match(html,/global-chat-button/);
    assert.match(html,/id="model-select"/);
    const modelsRes=await fetch(base+'/api/models').then(r=>r.json());
    assert.equal(modelsRes.default_model,'codex/gpt-6-luna');
    assert.equal(modelsRes.models.length,2);
    const favRes=await fetch(base+'/favicon.ico');
    assert.equal(favRes.status,204);
    const motionRes=await fetch(base+'/motion.js');
    assert.equal(motionRes.status,200);
    assert.match(motionRes.headers.get('content-type')||'',/application\/javascript/);
    const modulesCssRes=await fetch(base+'/modules.css');
    assert.equal(modulesCssRes.status,200);
    assert.match(modulesCssRes.headers.get('content-type')||'',/text\/css/);
    const appScript=await (await fetch(base+'/app.js')).text();
    assert.match(appScript,/api\/chat\/stream/);
    assert.match(appScript,/整理成一次小尝试/);
    assert.match(appScript,/我们把刚才认可的方向整理成一次小尝试吧/);
    assert.match(appScript,/index===turns\.length-1&&turns\.length>1/);
    assert.doesNotMatch(appScript,/请基于这次回看和我已经表达的判断/);
    const productScript=await (await fetch(base+'/product.js')).text();
    assert.match(productScript,/低成本、可调整的小尝试/);
    assert.match(productScript,/查看会带入的记录/);
    assert.match(productScript,/guided-review-sources-list/);
    assert.match(productScript,/disable_memory:\s*true,\s*disable_understanding:\s*true/);
    assert.equal((await fetch(base+'/api/history').then(r=>r.json())).turns.length,0);
    assert.equal((await fetch(base+'/api/conversations',{method:'POST',headers:{'content-type':'application/json','origin':base},body:JSON.stringify({title:'新会话'})})).status,404);

    const requestId='bcb56b1e-57f8-4f58-9c55-0123456789ab';
    const payload={text:'你好',request_id:requestId,model:'codex/gpt-6.2-sol'};
    const badModel=await fetch(base+'/api/chat/stream',{method:'POST',headers:{'content-type':'application/json','origin':base},body:JSON.stringify({text:'你好',request_id:requestId,model:'bad model name'})});
    assert.equal(badModel.status,400);
    const first=await fetch(base+'/api/chat/stream',{method:'POST',headers:{'content-type':'application/json','origin':base},body:JSON.stringify(payload)});
    assert.equal(first.status,200);
    const stream=await first.text();
    assert.match(stream,/event: token/);
    assert.match(stream,/event: done/);
    assert.match(stream,/这里是测试回复/);
    assert.deepEqual(gatewayCalls.models,['codex/gpt-6.2-sol']);
    const history=await fetch(base+'/api/history').then(r=>r.json());
    assert.equal(history.turns.length,1);
    assert.equal(history.turns[0].user,'你好');
    assert.equal(history.turns[0].assistant,'你好，这里是测试回复。');

    const retry=await fetch(base+'/api/chat/stream',{method:'POST',headers:{'content-type':'application/json','origin':base},body:JSON.stringify(payload)});
    const retryText=await retry.text();
    assert.match(retryText,/event: done/);
    assert.doesNotMatch(retryText,/event: token/);
    assert.equal(gatewayCalls.count,1);
    assert.equal((await fetch(base+'/api/history').then(r=>r.json())).turns.length,1);
    const receipt=await fetch(base+'/api/requests/'+requestId).then(r=>r.json());
    assert.equal(receipt.turn.user,'你好');
    const headers={'content-type':'application/json','origin':base};
    assert.equal((await fetch(base+'/api/meaning-explorations',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,403);
    const created=await fetch(base+'/api/meaning-explorations',{method:'POST',headers,body:'{}'});
    assert.equal(created.status,201);
    const {exploration}=await created.json(),q='?exploration='+exploration.id;
    const start={text:'开始人生意义探索',request_id:'bcb56b1e-57f8-4f58-9c55-0123456789ac'};
    const reply=await fetch(base+'/api/chat/stream'+q,{method:'POST',headers,body:JSON.stringify(start)});
    assert.match(await reply.text(),/event: done/);
    assert.equal((await fetch(base+'/api/history'+q).then(r=>r.json())).turns[0].user,start.text);
    assert.equal((await fetch(base+'/api/history').then(r=>r.json())).turns.length,1);
    assert.equal((await fetch(base+'/api/status'+q).then(r=>r.json())).sessionInstruction.characters,Array.from(MEANING_PROMPT).length);
    const badStyle=await fetch(base+'/api/chat/stream',{method:'POST',headers,body:JSON.stringify({text:'hi',request_id:'bcb56b1e-57f8-4f58-9c55-0123456789ad',style:'not_valid'})});
    assert.equal(badStyle.status,400);
    assert.equal((await fetch(base+'/api/status').then(r=>r.json())).sessionInstruction.active,false);
    assert.equal((await fetch(base+'/api/meaning-explorations').then(r=>r.json())).explorations[0].turn_count,1);
    assert.equal((await fetch(base+'/api/requests/'+start.request_id).then(r=>r.json())).turn,null);
    assert.equal((await fetch(base+'/api/history?exploration=unknown')).status,404);
  }finally{
    child.kill('SIGTERM');
    await new Promise(resolve=>setTimeout(resolve,80));
    await new Promise(resolve=>gateway.close(resolve));
    rmSync(dir,{recursive:true,force:true});
  }
});

function rawHttp(port,{method='GET',path='/',headers={},body=null}){
  return new Promise((resolve,reject)=>{
    const req=httpRequest({hostname:'127.0.0.1',port,method,path,headers},res=>{
      let data='';
      res.setEncoding('utf8');
      res.on('data',chunk=>{data+=chunk;});
      res.on('end',()=>resolve({status:res.statusCode,body:data}));
    });
    req.on('error',reject);
    if(body!==null)req.write(body);
    req.end();
  });
}

test('Web server honors BECOMING_PUBLIC_ORIGIN and rejects mismatched or invalid origins',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'becoming-origin-'));
  const port=await freePort();
  const runtimeDir=fileURLToPath(new URL('..',import.meta.url));
  const publicOrigin='https://becoming.example.test:8088';
  const publicHost='becoming.example.test:8088';
  const child=spawn(process.execPath,['server.mjs'],{
    cwd:runtimeDir,stdio:'ignore',
    env:{...process.env,BECOMING_LOCAL_PORT:String(port),BECOMING_LOCAL_DB:join(dir,'agent.sqlite3'),BECOMING_LOCAL_GROWTH_DB:join(dir,'growth.sqlite3'),BECOMING_PUBLIC_ORIGIN:publicOrigin,BECOMING_ENABLE_LONG_MEMORY:'0',BECOMING_ENABLE_PERSONAL_UNDERSTANDING:'0',BECOMING_DISABLE_AUTH:'1'}
  });
  try{
    let ready=false;
    for(let i=0;i<50;i++){
      try{const r=await rawHttp(port,{path:'/api/status',headers:{Host:'127.0.0.1:'+port}});if(r.status===200){ready=true;break;}}catch{}
      await delay(50);
    }
    assert.equal(ready,true,'server with BECOMING_PUBLIC_ORIGIN did not become ready');

    // Configured HTTPS Host + Origin works for GET and mutations
    assert.equal((await rawHttp(port,{path:'/api/status',headers:{Host:publicHost}})).status,200);
    assert.equal((await rawHttp(port,{method:'POST',path:'/api/goals',headers:{Host:publicHost,Origin:publicOrigin,'Content-Type':'application/json'},body:JSON.stringify({text:'线上部署验收目标'})})).status,201);

    // Unknown Host, mismatched Host/Origin pair, and cross-origin requests are rejected
    assert.equal((await rawHttp(port,{path:'/api/status',headers:{Host:'evil.example.test:8088'}})).status,403);
    assert.equal((await rawHttp(port,{method:'POST',path:'/api/goals',headers:{Host:publicHost,Origin:'http://127.0.0.1:'+port,'Content-Type':'application/json'},body:JSON.stringify({text:'mismatch'})})).status,403);
    assert.equal((await rawHttp(port,{method:'POST',path:'/api/goals',headers:{Host:publicHost,Origin:'https://evil.example.test:8088','Content-Type':'application/json'},body:JSON.stringify({text:'evil'})})).status,403);
  }finally{
    child.kill('SIGTERM');
    await new Promise(resolve=>setTimeout(resolve,80));
  }

  // Invalid BECOMING_PUBLIC_ORIGIN (non-HTTPS non-loopback or with path) fails fast
  for(const badOrigin of ['http://becoming.example.test:8088','https://becoming.example.test/subpath']){
    const bad=spawn(process.execPath,['server.mjs'],{
      cwd:runtimeDir,stdio:'ignore',
      env:{...process.env,BECOMING_LOCAL_PORT:String(await freePort()),BECOMING_LOCAL_DB:join(dir,'bad.sqlite3'),BECOMING_LOCAL_GROWTH_DB:join(dir,'bad-growth.sqlite3'),BECOMING_PUBLIC_ORIGIN:badOrigin}
    });
    const code=await new Promise(resolve=>bad.once('exit',resolve));
    assert.notEqual(code,0,`expected non-zero exit for ${badOrigin}`);
  }
  rmSync(dir,{recursive:true,force:true});
});

test('Web server exposes scheduled tasks CRUD, manual run execution, and run history APIs',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'becoming-sched-web-'));
  const gateway=createHttpServer(async(req,res)=>{
    if(req.url==='/v1/llm/stream'){
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
      res.write('data: '+JSON.stringify({choices:[{delta:{content:'定时任务已顺利完成。'}}]})+'\n\n');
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

    // Empty list initially
    assert.deepEqual((await fetch(base+'/api/scheduled-tasks').then(r=>r.json())).tasks,[]);

    // CSRF rejection without Origin
    const noOrigin=await fetch(base+'/api/scheduled-tasks',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'x',prompt:'y',schedule_kind:'daily',time_of_day:'09:00'})});
    assert.equal(noOrigin.status,403);

    // Invalid payload -> 400
    const badRes=await fetch(base+'/api/scheduled-tasks',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({name:'',prompt:'y',schedule_kind:'daily',time_of_day:'09:00'})});
    assert.equal(badRes.status,400);

    // Create task -> 201
    const createRes=await fetch(base+'/api/scheduled-tasks',{
      method:'POST',
      headers:{'Content-Type':'application/json',Origin:base},
      body:JSON.stringify({name:'每日晚间复盘',prompt:'帮我复盘今天。',schedule_kind:'daily',time_of_day:'21:00',tz_offset_minutes:-480})
    });
    assert.equal(createRes.status,201);
    const {task}=await createRes.json();
    assert.equal(task.name,'每日晚间复盘');
    assert.equal(task.enabled,true);

    // List contains created task
    const listData=await fetch(base+'/api/scheduled-tasks').then(r=>r.json());
    assert.equal(listData.tasks.length,1);
    assert.equal(listData.tasks[0].id,task.id);

    // Manual run -> 200, writes run record + chat turn
    const runRes=await fetch(base+'/api/scheduled-tasks/'+task.id+'/run',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:'{}'});
    assert.equal(runRes.status,200);
    const runPayload=await runRes.json();
    assert.equal(runPayload.run.status,'success');
    assert.equal(runPayload.run.trigger,'manual');
    assert.ok(runPayload.run.turn_id);
    assert.match(runPayload.run.output_preview,/定时任务已顺利完成/);

    // Fetch runs history
    const runsData=await fetch(base+'/api/scheduled-tasks/'+task.id+'/runs').then(r=>r.json());
    assert.equal(runsData.task.run_count,1);
    assert.equal(runsData.runs.length,1);
    assert.equal(runsData.runs[0].id,runPayload.run.id);

    // Verify turn exists in daily chat history
    const hist=await fetch(base+'/api/history').then(r=>r.json());
    assert.equal(hist.turns.length,1);
    assert.equal(hist.turns[0].id,runPayload.run.turn_id);

    // Edit with title + schedule_value + notify_mode + enabled via PATCH
    const editRes=await fetch(base+'/api/scheduled-tasks/'+task.id,{
      method:'PATCH',
      headers:{'Content-Type':'application/json',Origin:base},
      body:JSON.stringify({title:'晚间复盘（已改）',prompt:'聚焦今日卡点。',schedule_kind:'weekly',schedule_value:'5 20:30',notify_mode:'on_change',enabled:false})
    });
    assert.equal(editRes.status,200);
    const edited=(await editRes.json()).task;
    assert.equal(edited.name,'晚间复盘（已改）');
    assert.equal(edited.prompt,'聚焦今日卡点。');
    assert.equal(edited.schedule_kind,'weekly');
    assert.equal(edited.weekday,5);
    assert.equal(edited.time_of_day,'20:30');
    assert.equal(edited.notify_mode,'on_change');
    assert.equal(edited.enabled,false);

    // Invalid schedule_value rejected with 400
    const badEdit=await fetch(base+'/api/scheduled-tasks/'+task.id,{
      method:'PATCH',
      headers:{'Content-Type':'application/json',Origin:base},
      body:JSON.stringify({schedule_kind:'daily',schedule_value:'99:99'})
    });
    assert.equal(badEdit.status,400);

    // Delete -> 200 and subsequent runs lookup -> 404
    const delRes=await fetch(base+'/api/scheduled-tasks/'+task.id,{method:'DELETE',headers:{Origin:base}});
    assert.equal(delRes.status,200);
    assert.equal((await fetch(base+'/api/scheduled-tasks/'+task.id+'/runs')).status,404);
  }finally{
    child.kill('SIGTERM');
    await new Promise(resolve=>setTimeout(resolve,80));
    await new Promise(resolve=>gateway.close(resolve));
    rmSync(dir,{recursive:true,force:true});
  }
});
