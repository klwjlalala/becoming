import {createServer} from 'node:http';
import {readFileSync,mkdirSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import {Store} from './store.mjs';
import {Agent,Gateway,BackgroundWorker} from './agent.mjs';
import {LongMemory} from './memory.mjs';
import {HistoricalMemory} from './memory-search.mjs';
import {PersonalUnderstanding} from './understanding.mjs';
import {GrowthStore,GrowthTools} from './growth.mjs';
import {CapabilityRegistry} from './capabilities/registry.mjs';
import {AssetStore} from './assets.mjs';
import {registerDefaultCapabilities} from './capabilities/defaults.mjs';
import {ValidationError,NotFoundError,ConflictError,RequestTooLargeError} from './errors.mjs';
const port=Number(process.env.BECOMING_LOCAL_PORT||4310);
const host='127.0.0.1:'+port;
const path=resolve(process.env.BECOMING_LOCAL_DB||'data/agent-local.sqlite3');
mkdirSync(dirname(path),{recursive:true});
const store=new Store(path);
const assetStore=new AssetStore(store,process.env.BECOMING_ASSET_DIR||path+'.assets');
const gateway=new Gateway(process.env.BECOMING_GATEWAY||'http://127.0.0.1:8000');
const memoryMode=process.env.BECOMING_MEMORY_MODE||'lexical';
if(!['lexical','semantic','historical','improved'].includes(memoryMode))throw Error('Invalid memory mode');
const memory=process.env.BECOMING_ENABLE_LONG_MEMORY==='0'?null:['historical','improved'].includes(memoryMode)?new HistoricalMemory(store,gateway,{improved:memoryMode==='improved',embedder:process.env.BECOMING_ENABLE_EMBEDDINGS==='1'?gateway:null}):new LongMemory(store,gateway,{semantic:memoryMode==='semantic'});
const understanding=process.env.BECOMING_ENABLE_PERSONAL_UNDERSTANDING==='0'?null:new PersonalUnderstanding(store,gateway);
const growthPath=resolve(process.env.BECOMING_LOCAL_GROWTH_DB||path+'.growth.sqlite3');
if(growthPath===path)throw Error('Growth and transcript databases must be separate');
mkdirSync(dirname(growthPath),{recursive:true});
const growth=new GrowthTools(gateway,new GrowthStore(growthPath));
const goalDimensionMigration=growth.store.importGoalDimensions(store.legacyGoalDimensions());
store.dropLegacyGoalDimensions();
if(goalDimensionMigration.orphaned.length)console.warn('[migration] Dropped orphaned goal dimension links',goalDimensionMigration.orphaned);
const capabilities=registerDefaultCapabilities({registry:new CapabilityRegistry(),growth,gateway,assetStore});
const agent=new Agent(store,gateway,{memory,understanding,growth,capabilities,assetStore});
const jobHandlers={},disabledJobKinds=[];
if(memory)jobHandlers['long_memory.extract']=id=>memory.extract(id);else disabledJobKinds.push('long_memory.extract');
if(understanding)jobHandlers['personal_understanding.process']=id=>understanding.processTurn(id);else disabledJobKinds.push('personal_understanding.process');
const worker=new BackgroundWorker(store,jobHandlers,{disabledKinds:disabledJobKinds});
setInterval(()=>{worker.tick().catch(error=>console.error('Background worker tick failed',error));},1000).unref();
const assets=new Map([['/',['text/html; charset=utf-8','index.html']],['/app.js',['text/javascript; charset=utf-8','app.js']],['/product.js',['text/javascript; charset=utf-8','product.js']],['/style.css',['text/css; charset=utf-8','style.css']]]);
function json(res,status,body){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(body));}
function apiFailure(res,error,fallback){
  if(error instanceof RequestTooLargeError)return json(res,413,{error:error.message});
  if(error instanceof ValidationError)return json(res,400,{error:error.message});
  if(error instanceof NotFoundError)return json(res,404,{error:error.message});
  if(error instanceof ConflictError)return json(res,409,{error:error.message});
  console.error('[api] '+fallback,error);
  return json(res,500,{error:fallback});
}
function event(res,name,data){if(!res.destroyed&&!res.writableEnded)res.write('event: '+name+'\ndata: '+JSON.stringify(data)+'\n\n');}
async function body(req){
  let data='';for await(const chunk of req){data+=chunk;if(Buffer.byteLength(data)>100000)throw new RequestTooLargeError();}
  try{return JSON.parse(data);}catch{throw new ValidationError('Invalid JSON body');}
}
createServer(async(req,res)=>{
  try{
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Security-Policy',"default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  if(req.headers.host!==host||(req.headers.origin&&req.headers.origin!=='http://'+host))return json(res,403,{error:'Forbidden origin'});
  const url=new URL(req.url,'http://'+host),p=url.pathname;
  if(req.method==='GET'&&p.startsWith('/api/assets/')){
    const id=p.slice('/api/assets/'.length);
    const found=assetStore.read(id);if(!found)return json(res,404,{error:'Asset not found'});
    res.writeHead(200,{'Content-Type':found.asset.mime_type,'Content-Length':found.buffer.length,'Cache-Control':'private, max-age=3600','X-Content-Type-Options':'nosniff'});
    return res.end(found.buffer);
  }
  if(req.method==='GET'&&assets.has(p)){
    const [type,file]=assets.get(p);res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-store'});return res.end(readFileSync(new URL('../web/'+file,import.meta.url)));
  }
  if(p==='/api/meaning-explorations'){
    if(req.method==='GET')return json(res,200,{explorations:store.meaningExplorations()});
    if(req.method==='POST'){
      if(req.headers.origin!=='http://'+host||!req.headers['content-type']?.startsWith('application/json'))return json(res,403,{error:'Invalid request origin'});
      try{await body(req);return json(res,201,{exploration:store.createMeaningExploration()});}catch(error){return apiFailure(res,error,'Unable to create exploration');}
    }
  }
  const validWorkspace=scene=>{
    if(typeof scene!=='string')return false;
    if(/^goal:[1-9]\d{0,9}$/.test(scene)){try{growth.store.goal(Number(scene.slice(5)));return true;}catch(error){if(error instanceof NotFoundError)return false;throw error;}}
    if(/^learning:[0-9a-f-]{36}$/.test(scene))return !!store.db.prepare('SELECT 1 FROM learning_records WHERE id=?').get(scene.slice(9));
    return /^(?:review:[0-9a-f-]{36}|self:[a-z-]{1,40})$/.test(scene);
  };
  if(p==='/api/workspace-conversations'&&req.method==='POST'){
    if(req.headers.origin!=='http://'+host||!req.headers['content-type']?.startsWith('application/json'))return json(res,403,{error:'Invalid request origin'});
    try{const input=await body(req);if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==1||typeof input.scene!=='string')throw new ValidationError('Invalid workspace scene');const {scene}=input;if(!validWorkspace(scene))return json(res,404,{error:'Workspace not found'});return json(res,200,{conversation_id:store.ensureWorkspaceConversation(scene)});}
    catch(error){return apiFailure(res,error,'Unable to open workspace');}
  }
  const exploration=url.searchParams.get('exploration'),scene=url.searchParams.get('scene');
  if(exploration&&scene)return json(res,400,{error:'Conflicting conversation scope'});
  let conversationId=exploration??'default';
  if(exploration&&!store.isMeaningExploration(exploration))return json(res,404,{error:'Exploration not found'});
  if(scene){if(!validWorkspace(scene)||!(conversationId=store.workspaceConversation(scene)))return json(res,404,{error:'Workspace conversation not found'});}
  if(req.method==='GET'&&p==='/api/history'){
    try{
      const around=url.searchParams.get('around');
      if(around){const page=store.historyAround(around,80,conversationId);if(!page)return json(res,404,{error:'Message not found'});return json(res,200,{...page,pending_growth:growth.getPending(conversationId)});}
      const raw=url.searchParams.get('before'),before=raw===null?null:Number(raw);
      if(raw!==null&&!/^\d+$/.test(raw))return json(res,400,{error:'Invalid history cursor'});
      return json(res,200,{...store.historyPage(80,conversationId,before),pending_growth:growth.getPending(conversationId)});
    }catch(error){return apiFailure(res,error,'Unable to load history');}
  }
  if(req.method==='GET'&&p==='/api/search'){
    const q=url.searchParams.get('q')||'',from=url.searchParams.get('from')||null,to=url.searchParams.get('to')||null;
    if(!q.trim()||q.length>120|| (from&&!/^\d{4}-\d{2}-\d{2}$/.test(from)) || (to&&!/^\d{4}-\d{2}-\d{2}$/.test(to)))return json(res,400,{error:'Invalid search query'});
    try{return json(res,200,{results:store.search(q,{from,to,limit:50,conversationId})});}catch(error){return apiFailure(res,error,'Unable to search history');}
  }
  if(req.method==='GET'&&p.startsWith('/api/requests/')){
    const id=p.slice('/api/requests/'.length);
    if(!/^[0-9a-f-]{36}$/i.test(id))return json(res,400,{error:'Invalid request ID'});
    const turn=store.requestTurn(id);return json(res,200,{turn:turn?.conversation_id===conversationId?turn:null});
  }
  if(req.method==='GET'&&p==='/api/status'){const instruction=store.getInstructions(conversationId);return json(res,200,{jobs:store.jobCounts(),memoryEnabled:!!memory,conversationId,sessionInstruction:instruction?{active:true,version:instruction.version,characters:Array.from(instruction.content).length}: {active:false}});}

  const validProductMutation=()=>req.headers.origin==='http://'+host&&(req.method==='DELETE'||req.headers['content-type']?.startsWith('application/json'));
  if(req.method==='GET'&&p==='/api/jobs/failed')return json(res,200,{jobs:store.failedJobs()});
  const retryJobMatch=p.match(/^\/api\/jobs\/(\d+)\/retry$/);
  if(req.method==='POST'&&retryJobMatch){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    const id=Number(retryJobMatch[1]);if(!Number.isSafeInteger(id)||id<1)return json(res,400,{error:'Invalid job ID'});
    let payload;
    try{payload=await body(req);if(!payload||typeof payload!=='object'||Array.isArray(payload)||Object.keys(payload).length)throw new ValidationError('Invalid retry request');}
    catch(error){return apiFailure(res,error,'Invalid retry request');}
    try{return store.retryJob(id,worker.enabledKinds,worker.disabledKinds)?json(res,200,{retried:true}):json(res,409,{error:'Job is not failed or does not exist'});}
    catch(error){return apiFailure(res,error,'Unable to retry background job');}
  }
  if(req.method==='GET'&&p==='/api/model-status'){
    try{const response=await fetch(gateway.url+'/health',{redirect:'error',signal:AbortSignal.timeout(3000)});const data=await response.json();return json(res,200,{gateway_reachable:response.ok&&data.ok===true,model_configured:typeof data.model_configured==='boolean'?data.model_configured:null});}
    catch{return json(res,200,{gateway_reachable:false,model_configured:null});}
  }
  if(req.method==='POST'&&p==='/api/model-test'){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{await body(req);await gateway.complete([{role:'user',content:'Reply OK.'}],{signal:AbortSignal.timeout(15000)});return json(res,200,{ok:true});}
    catch{return json(res,200,{ok:false});}
  }
  const compassPayload=()=>({...store.lifeCompass(),links:growth.store.goalDimensions()});
  if(req.method==='GET'&&p==='/api/local-data/export'){
    try{
      const payload={format:'becoming-text-export-v1',exported_at:new Date().toISOString(),conversations:store.conversations().map(conversation=>({...conversation,turns:store.history(-1,conversation.id)})),goals:growth.store.db.prepare('SELECT * FROM growth_items ORDER BY id').all(),learning_records:store.db.prepare('SELECT * FROM learning_records ORDER BY created_at').all(),practice_records:store.db.prepare('SELECT * FROM practice_records ORDER BY created_at').all(),fragments:store.fragments(),life_compass:compassPayload(),memories:memory?.list()||[],understanding:understanding?.list().map(claim=>understanding.payload(claim))||[]};
      res.setHeader('Content-Disposition','attachment; filename="becoming-text-data.json"');return json(res,200,payload);
    }catch(error){return apiFailure(res,error,'Unable to export local text data');}
  }
  if(req.method==='DELETE'&&p==='/api/local-data/daily-chat'){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    // Queue the deletion behind any currently running agent request.
    let conversationDeleted=false;
    const operation=agent.tail.then(()=>{growth.cancel('default');store.deleteConversation('default');conversationDeleted=true;assetStore.cleanupPendingDeletes();});
    // Keep later deletions serialized; this request still awaits and reports the original operation.
    agent.tail=operation.catch(()=>{});
    try{await operation;return json(res,200,{deleted:true});}
    catch(error){console.error('[api] clear daily chat failed',error);return json(res,500,{error:conversationDeleted?'Chat deleted; image file cleanup is pending':'Unable to clear daily chat',deleted:conversationDeleted});}
  }
  if(req.method==='GET'&&p==='/api/life-compass')return json(res,200,compassPayload());
  if(req.method==='PUT'&&p==='/api/life-compass'){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{store.updateLifeCompass(await body(req));return json(res,200,compassPayload());}
    catch(error){return apiFailure(res,error,'Unable to update life compass');}
  }
  const goalDimensionMatch=p.match(/^\/api\/goals\/(\d+)\/dimension$/);
  if(req.method==='PUT'&&goalDimensionMatch){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{
      const id=Number(goalDimensionMatch[1]),input=await body(req);
      if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==1||!Object.hasOwn(input,'dimension_id'))throw new ValidationError('Invalid goal dimension');
      growth.store.setGoalDimension(id,input.dimension_id);
      return json(res,200,compassPayload());
    }catch(error){return apiFailure(res,error,'Unable to update goal dimension');}
  }
  if(req.method==='GET'&&p==='/api/goals'){
    try{return json(res,200,{goals:growth.store.read('list_goals',{offset:0}).items});}
    catch(error){return apiFailure(res,error,'Unable to load goals');}
  }
  const goalMatch=p.match(/^\/api\/goals\/(\d+)$/);
  if(req.method==='GET'&&goalMatch){
    try{const page=growth.store.read('get_goal',{goal_id:Number(goalMatch[1]),offset:0});return json(res,200,{goal:page.goal,items:page.items,next_offset:page.next_offset});}
    catch(error){return apiFailure(res,error,'Unable to load goal');}
  }
  if(req.method==='POST'&&p==='/api/goals'){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{const input=await body(req);if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['text','motivation'].includes(key)))throw new ValidationError('Invalid goal request');const result=growth.store.apply(growth.store.prepare('create_goal',{text:input.text,...(Object.hasOwn(input,'motivation')?{motivation:input.motivation}:{})}));return json(res,201,{goal:result.record});}
    catch(error){return apiFailure(res,error,'Unable to create goal');}
  }
  const goalConclusionMatch=p.match(/^\/api\/goals\/(\d+)\/conclusion$/);
  if(req.method==='POST'&&goalConclusionMatch){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{const input=await body(req),goal=growth.store.goal(Number(goalConclusionMatch[1]));return json(res,201,{record:store.createGoalConclusion(input,goal)});}
    catch(error){return apiFailure(res,error,'Unable to save goal conclusion');}
  }
  const goalChildMatch=p.match(/^\/api\/goals\/(\d+)\/(actions|reflections)$/);
  if(req.method==='POST'&&goalChildMatch){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{
      const input=await body(req);if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==1||typeof input.text!=='string')throw new ValidationError('Invalid goal record');
      const tool=goalChildMatch[2]==='actions'?'create_action':'record_reflection';
      const result=growth.store.apply(growth.store.prepare(tool,{goal_id:Number(goalChildMatch[1]),text:input.text}));
      return json(res,201,{record:result.record});
    }catch(error){return apiFailure(res,error,'Unable to add goal record');}
  }
  const goalItemMatch=p.match(/^\/api\/goals\/items\/(\d+)$/);
  if(req.method==='PATCH'&&goalItemMatch){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{
      const input=await body(req);if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['text','status','motivation'].includes(key)))throw new ValidationError('Invalid goal update');
      const args={id:Number(goalItemMatch[1])};
      if(Object.hasOwn(input,'text'))args.text=input.text;
      if(Object.hasOwn(input,'status'))args.status=input.status;
      if(Object.hasOwn(input,'motivation'))args.motivation=input.motivation;
      const result=growth.store.apply(growth.store.prepare('update_item',args));
      return json(res,200,{record:result.record});
    }catch(error){return apiFailure(res,error,'Unable to update goal record');}
  }
  if(req.method==='DELETE'&&goalItemMatch){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{const result=growth.store.apply(growth.store.prepare('delete_item',{id:Number(goalItemMatch[1])}));return json(res,200,result);}
    catch(error){return apiFailure(res,error,'Unable to delete goal record');}
  }
  if(req.method==='GET'&&p==='/api/learning'){
    try{return json(res,200,{records:store.learningRecords(100)});}
    catch(error){return apiFailure(res,error,'Unable to load learning records');}
  }
  if(req.method==='POST'&&p==='/api/learning'){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{
      const input=await body(req),key=req.headers['idempotency-key'];
      if(typeof key!=='string')throw new ValidationError('Idempotency-Key header is required');
      return json(res,201,{record:store.createLearningRecord(input,key)});
    }catch(error){return apiFailure(res,error,'Unable to create learning record');}
  }
  const learningMatch=p.match(/^\/api\/learning\/([0-9a-f-]{36})$/i);
  if(req.method==='PATCH'&&learningMatch){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{return json(res,200,{record:store.updateLearningRecord(learningMatch[1],await body(req))});}
    catch(error){return apiFailure(res,error,'Unable to update learning record');}
  }
  if(req.method==='DELETE'&&learningMatch){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{return store.deleteLearningRecord(learningMatch[1])?json(res,200,{deleted:true}):json(res,404,{error:'Learning record not found'});}
    catch(error){return apiFailure(res,error,'Unable to delete learning record');}
  }
  if(req.method==='GET'&&p==='/api/practice'){
    try{return json(res,200,{records:store.practiceRecords(100)});}
    catch(error){return apiFailure(res,error,'Unable to load practice records');}
  }
  if(req.method==='POST'&&p==='/api/practice'){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{
      const input=await body(req),key=req.headers['idempotency-key'];
      if(typeof key!=='string')throw new ValidationError('Idempotency-Key header is required');
      return json(res,201,{record:store.createPracticeRecord(input,key)});
    }catch(error){return apiFailure(res,error,'Unable to save practice record');}
  }
  if(req.method==='GET'&&p==='/api/fragments'){
    try{return json(res,200,{records:store.fragments()});}
    catch(error){return apiFailure(res,error,'Unable to load fragments');}
  }
  if(req.method==='POST'&&p==='/api/fragments'){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{
      const input=await body(req),key=req.headers['idempotency-key'];
      if(typeof key!=='string')throw new ValidationError('Idempotency-Key header is required');
      return json(res,201,{record:store.createFragment(input,key)});
    }catch(error){return apiFailure(res,error,'Unable to save fragment');}
  }
  const fragmentMatch=p.match(/^\/api\/fragments\/([0-9a-f-]{36})$/i);
  if(req.method==='PATCH'&&fragmentMatch){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{return json(res,200,{record:store.updateFragment(fragmentMatch[1],await body(req))});}
    catch(error){return apiFailure(res,error,'Unable to update fragment');}
  }
  if(req.method==='DELETE'&&fragmentMatch){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{return store.deleteFragment(fragmentMatch[1])?json(res,200,{deleted:true}):json(res,404,{error:'Fragment not found'});}
    catch(error){return apiFailure(res,error,'Unable to delete fragment');}
  }
  if(req.method==='GET'&&p==='/api/past'){
    try{
      const goals=growth.store.read('list_goals',{offset:0}).items.map(goal=>({...goal,entries:growth.store.read('get_goal',{goal_id:goal.id,offset:0}).items}));
      return json(res,200,{learning_records:store.learningRecords(100),practice_records:store.practiceRecords(100),fragments:store.fragments(),goals,meaning_explorations:store.meaningExplorations()});
    }catch(error){return apiFailure(res,error,'Unable to load personal history');}
  }
  if(req.method==='GET'&&p==='/api/memories')return json(res,200,{memories:memory?.list()||[]});
  if(req.method==='GET'&&p==='/api/understanding')return json(res,200,{claims:understanding?.list()||[]});
  if(req.method==='GET'&&p==='/api/self-understanding'){
    return json(res,200,{enabled:!!understanding,claims:understanding?.list().map(claim=>understanding.payload(claim))||[]});
  }
  const claimMatch=p.match(/^\/api\/self-understanding\/([0-9a-f]{32})$/);
  if(req.method==='PATCH'&&claimMatch){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    if(!understanding)return json(res,503,{error:'Personal understanding is disabled'});
    try{const input=await body(req);if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['version','action','content'].includes(key)))throw new ValidationError('Invalid personal understanding review');const claim=understanding.userReview(claimMatch[1],input);return json(res,200,{claim:claim?understanding.payload(claim):null});}
    catch(error){return apiFailure(res,error,'Unable to update personal understanding');}
  }
  if(req.method==='GET'&&p==='/api/jobs')return json(res,200,{jobs:store.jobs()});
  if(req.method==='POST'&&p==='/api/chat/stream'){
    if(req.headers.origin!=='http://'+host||!req.headers['content-type']?.startsWith('application/json'))return json(res,403,{error:'Invalid request origin'});
    let input,requestId,context=null;
    try{
      const b=await body(req);input=b.text;requestId=b.request_id;context=b.context??null;
      if(typeof input!=='string'||!input.trim()||input.length>16000||typeof requestId!=='string'||!/^[0-9a-f-]{36}$/i.test(requestId))throw Error();
      if(context!==null){
        if(typeof context!=='object'||Array.isArray(context)||Object.keys(context).some(key=>!['instruction','data'].includes(key)))throw Error();
        if(context.instruction!==undefined&&(typeof context.instruction!=='string'||context.instruction.length>6000))throw Error();
        if(context.data!==undefined&&(!context.data||typeof context.data!=='object'))throw Error();
        if(Buffer.byteLength(JSON.stringify(context))>40000)throw Error();
      }
    }catch{return json(res,400,{error:'Invalid input'});}
    const controller=new AbortController();
    res.on('close',()=>{if(!res.writableEnded)controller.abort();});
    req.on('aborted',()=>controller.abort());
    res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no'});
    res.flushHeaders?.();
    try{
      const turn=await agent.replyStream(input,conversationId,{signal:controller.signal,requestId,context,onToken:token=>event(res,'token',{text:token})});
      if(!controller.signal.aborted)event(res,'done',{turn});
    }catch(error){
      if(!controller.signal.aborted)event(res,'error',{message:error?.name==='AbortError'?'回复已停止':'暂时无法获取回复，请检查模型服务后重试'});
    }finally{if(!res.writableEnded)res.end();}
    return;
  }
  return json(res,404,{error:'Not found'});
  }catch(error){
    if(res.destroyed||res.writableEnded)return;
    if(res.headersSent){console.error('[http] request failed after response headers were sent',error);res.end();return;}
    return apiFailure(res,error,'Internal server error');
  }
}).listen(port,'127.0.0.1',()=>console.log('Becoming AI friend: http://'+host));
