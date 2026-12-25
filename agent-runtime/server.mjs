import {createServer} from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {createReadStream,readFileSync,mkdirSync} from 'node:fs';
import {resolve,dirname,join} from 'node:path';
import {Gateway} from './agent.mjs';
import {AuthStore,RateLimiter,parseCookie} from './auth.mjs';
import {UserRuntimeManager,buildUserRuntime} from './user-runtime.mjs';
import {PUSH_CHANNEL_KINDS} from './push.mjs';
import {filterPastSnapshot,parsePastRange} from './past.mjs';
import {formatDateKey,isValidDateKey} from './desktop-activity.mjs';
import {MAX_UPLOAD_BYTES,MAX_ATTACHMENTS_PER_TURN} from './files.mjs';
import {BROWSER_CONTROL_TOOL_NAMES,EXPECTED_EXTENSION_VERSION,EXTENSION_DISABLED_TOOL_NAMES,normalizeClientSurface} from './browser-bridge.mjs';

const autoReloadCooldowns=new Map();

const trustProxy=process.env.BECOMING_TRUST_PROXY==='1';
const desktopMode=process.env.BECOMING_DESKTOP_MODE==='1';
const desktopToken=(process.env.BECOMING_DESKTOP_TOKEN||'').trim();
const desktopTokenBuf=desktopToken?Buffer.from(desktopToken,'utf8'):null;
const allowedExtensionIds=new Set((process.env.BECOMING_ALLOWED_EXTENSION_IDS||'').split(',').map(s=>s.trim()).filter(Boolean));
const CHROME_EXT_ORIGIN_RE=/^chrome-extension:\/\/([a-p]{32})$/;
function parseAllowedExtensionOrigin(origin){
  if(typeof origin!=='string')return null;
  const m=CHROME_EXT_ORIGIN_RE.exec(origin.trim());
  if(!m)return null;
  const extId=m[1];
  if(allowedExtensionIds.size&&!allowedExtensionIds.has(extId))return null;
  return extId;
}
function parseBearerToken(authHeader){
  if(typeof authHeader!=='string')return null;
  const m=/^Bearer\s+([A-Za-z0-9._~+/=-]{16,256})$/.exec(authHeader.trim());
  return m?m[1]:null;
}
function hasValidDesktopToken(req){
  if(!desktopTokenBuf)return false;
  const raw=req.headers['x-becoming-desktop-token'];
  if(typeof raw!=='string'||!raw)return false;
  const got=Buffer.from(raw,'utf8');
  return got.length===desktopTokenBuf.length&&timingSafeEqual(got,desktopTokenBuf);
}

const port=Number(process.env.BECOMING_LOCAL_PORT||4310);
const host='127.0.0.1:'+port;
const allowedOriginByHost=new Map([[host,'http://'+host]]);
const publicOriginRaw=(process.env.BECOMING_PUBLIC_ORIGIN||'').trim();
if(publicOriginRaw){
  const u=new URL(publicOriginRaw);
  const loopback=['localhost','127.0.0.1','[::1]'].includes(u.hostname);
  if(u.username||u.password||u.pathname!=='/'||u.search||u.hash||!(u.protocol==='https:'||(u.protocol==='http:'&&loopback)))throw Error('Invalid BECOMING_PUBLIC_ORIGIN');
  allowedOriginByHost.set(u.host,u.origin);
}

const path=resolve(process.env.BECOMING_LOCAL_DB||'data/agent-local.sqlite3');
mkdirSync(dirname(path),{recursive:true});
const gatewayToken=(process.env.BECOMING_GATEWAY_TOKEN||'').trim()||null;
const gateway=new Gateway(process.env.BECOMING_GATEWAY||'http://127.0.0.1:8000',{token:gatewayToken});
const memoryMode=process.env.BECOMING_MEMORY_MODE||'lexical';
if(!['lexical','semantic','historical','improved'].includes(memoryMode))throw Error('Invalid memory mode');
const enableLongMemory=process.env.BECOMING_ENABLE_LONG_MEMORY!=='0';
const enableEmbeddings=process.env.BECOMING_ENABLE_EMBEDDINGS==='1';
const enablePersonalUnderstanding=process.env.BECOMING_ENABLE_PERSONAL_UNDERSTANDING!=='0';

const authEnabled=process.env.BECOMING_DISABLE_AUTH!=='1';
const SESSION_COOKIE='becoming_session';
const inviteCodes=(process.env.BECOMING_INVITE_CODES||'').split(',').map(s=>s.trim()).filter(Boolean);
const authLimiter=new RateLimiter({maxAttempts:Number(process.env.BECOMING_AUTH_RATE_LIMIT||20),windowMs:15*60*1000});

let authStore=null,runtimeManager=null,defaultRuntime=null;
if(authEnabled){
  const authDbPath=resolve(process.env.BECOMING_AUTH_DB||join(dirname(path),'auth.sqlite3'));
  const usersDir=resolve(process.env.BECOMING_USERS_DIR||join(dirname(path),'users'));
  mkdirSync(dirname(authDbPath),{recursive:true});
  authStore=new AuthStore(authDbPath,{inviteCodes});
  runtimeManager=new UserRuntimeManager({usersDir,gateway,memoryMode,enableLongMemory,enableEmbeddings,enablePersonalUnderstanding});
}else{
  const growthPath=resolve(process.env.BECOMING_LOCAL_GROWTH_DB||path+'.growth.sqlite3');
  mkdirSync(dirname(growthPath),{recursive:true});
  defaultRuntime=buildUserRuntime({
    dbPath:path,
    growthPath,
    assetDir:process.env.BECOMING_ASSET_DIR||path+'.assets',
    gateway,
    memoryMode,
    enableLongMemory,
    enableEmbeddings,
    enablePersonalUnderstanding,
    allowLocalWorkspace:desktopMode&&!authEnabled
  });
}

const workerTimer=setInterval(()=>{
  if(authEnabled)runtimeManager.tickWorkers().catch(err=>console.error('Background worker tick failed:',err?.message||err));
  else defaultRuntime.worker.tick().catch(err=>console.error('Background worker tick failed:',err?.message||err));
},1000);
workerTimer.unref();

let schedulerTimer=null;
if(process.env.BECOMING_DISABLE_SCHEDULER!=='1'){
  const schedulerInterval=Math.max(1000,Number(process.env.BECOMING_SCHEDULER_INTERVAL_MS||15000));
  if(authEnabled){
    schedulerTimer=setInterval(()=>{
      runtimeManager.tickSchedulers(authStore).catch(err=>console.error('Scheduled task tick failed:',err?.message||err));
    },schedulerInterval);
    schedulerTimer.unref();
  }else{
    defaultRuntime.scheduler.start(schedulerInterval);
  }
}

const publicAssets=new Map([
  ['/app.js',['text/javascript; charset=utf-8','app.js']],
  ['/product.js',['text/javascript; charset=utf-8','product.js']],
  ['/login.js',['text/javascript; charset=utf-8','login.js']],
  ['/desktop-quick.js',['text/javascript; charset=utf-8','desktop-quick.js']],
  ['/motion.js',['application/javascript; charset=utf-8','motion.js']],
  ['/style.css',['text/css; charset=utf-8','style.css']],
  ['/modules.css',['text/css; charset=utf-8','modules.css']]
]);

const MONITOR_DRAFT_RE=/监听|盯着|盯紧|帮我盯|关注动态|新闻|动态|报名|早鸟|开售|发售|降价|价格|通知我|出成绩|放票|更新提醒|发布提醒|追踪/i;
const VISION_DRAFT_RE=/希望|过上|想要一种|生活方式|梦想|理想生活|有一天|向往|成为一个|长远|未来想/i;
const WEEKLY_VALUE_RE=/^([0-6])[\s:,-]+([01]\d|2[0-3]):([0-5]\d)$/;
const TIME_HM_RE=/^([01]\d|2[0-3]):([0-5]\d)$/;

function parseJsonObjectFromText(raw){
  if(typeof raw!=='string')return null;
  let text=raw.trim();
  const fenced=text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if(fenced)text=fenced[1].trim();
  const start=text.indexOf('{'),end=text.lastIndexOf('}');
  if(start===-1||end<=start)return null;
  try{
    const parsed=JSON.parse(text.slice(start,end+1));
    return parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed:null;
  }catch{return null;}
}

function normalizeScheduledTaskPayload(input,existing=null){
  if(!input||typeof input!=='object'||Array.isArray(input))throw Error('Invalid scheduled task payload');
  const next={...input};
  if(Object.hasOwn(next,'title')){
    if(!Object.hasOwn(next,'name'))next.name=next.title;
    delete next.title;
  }
  if(Object.hasOwn(next,'schedule_value')){
    const rawVal=next.schedule_value;
    delete next.schedule_value;
    const kind=next.schedule_kind??existing?.schedule_kind;
    if(kind==='daily'){
      if(typeof rawVal!=='string'||!TIME_HM_RE.test(rawVal.trim()))throw Error('Invalid schedule_value for daily task');
      next.time_of_day=rawVal.trim();
    }else if(kind==='interval'){
      const mins=typeof rawVal==='number'?rawVal:Number(String(rawVal??'').trim());
      if(!Number.isSafeInteger(mins))throw Error('Invalid schedule_value for interval task');
      next.interval_minutes=mins;
    }else if(kind==='once'){
      if(typeof rawVal!=='string'||!rawVal.trim())throw Error('Invalid schedule_value for once task');
      next.run_at=rawVal.trim();
    }else if(kind==='weekly'){
      if(rawVal&&typeof rawVal==='object'&&!Array.isArray(rawVal)){
        if(rawVal.weekday!==undefined)next.weekday=Number(rawVal.weekday);
        if(rawVal.time_of_day!==undefined)next.time_of_day=String(rawVal.time_of_day).trim();
      }else if(typeof rawVal==='string'){
        const trimmed=rawVal.trim();
        const pair=WEEKLY_VALUE_RE.exec(trimmed);
        if(pair){
          next.weekday=Number(pair[1]);
          next.time_of_day=`${pair[2]}:${pair[3]}`;
        }else if(TIME_HM_RE.test(trimmed)){
          next.time_of_day=trimmed;
        }else{
          throw Error('Invalid schedule_value for weekly task');
        }
      }else{
        throw Error('Invalid schedule_value for weekly task');
      }
    }else{
      throw Error('Invalid schedule_kind');
    }
  }
  return next;
}

function cleanDraftTitle(text){
  const stripped=text
    .replace(/^(?:我想|我要|帮我|请帮我|希望|计划|打算|准备|盯着|监听|持续关注|关注一下|关注)\s*/,'')
    .replace(/[。！？!?\s]+$/,'')
    .trim();
  const base=stripped||text.trim();
  return base.length>48?base.slice(0,48).trim():base;
}

function buildFallbackFutureDraft(text){
  const raw=text.trim();
  const title=cleanDraftTitle(raw);
  if(MONITOR_DRAFT_RE.test(raw)){
    return {
      kind:'monitor',
      title,
      motivation:'有新进展或关键变化时自动提醒，无需反复手动刷新查看',
      steps:[],
      suggested_reminder:{
        schedule_kind:'daily',
        time_of_day:'09:30',
        schedule_value:'09:30',
        label:'每天 09:30 自动检查，仅在有新动态时通知'
      },
      monitor:{
        name:title,
        title,
        prompt:`请检索并核实以下事项的最新动态与关键进展：${raw}。若没有实质性新变化请静默跳过。`,
        schedule_kind:'daily',
        time_of_day:'09:30',
        schedule_value:'09:30',
        notify_mode:'on_change'
      },
      source:'fallback'
    };
  }
  if(VISION_DRAFT_RE.test(raw)){
    return {
      kind:'vision',
      title,
      motivation:raw.length<=360?raw:raw.slice(0,360),
      steps:[
        `写下「${title.slice(0,18)}」里你最在意的 1-2 个日常画面`,
        '挑一个本周就能低成本体验的小切片先试一次'
      ],
      suggested_reminder:{
        schedule_kind:'weekly',
        weekday:0,
        time_of_day:'20:00',
        schedule_value:'0 20:00',
        label:'每周日 20:00 回看一次方向感'
      },
      monitor:null,
      source:'fallback'
    };
  }
  const motivationMatch=raw.match(/(?:为了|因为)([^，,。！？!?]{2,80})/);
  const motivation=motivationMatch?motivationMatch[1].trim():'';
  const clauses=raw.split(/[，,；;\n]+/).map(s=>s.trim()).filter(s=>s.length>=4&&s.length<=60);
  let steps;
  if(clauses.length>=2){
    steps=clauses.slice(0,3);
  }else{
    const shortTitle=title.length>20?title.slice(0,20)+'…':title;
    steps=[
      `明确「${shortTitle}」的完成标准与截止节点`,
      '拆出最小可启动的第一步并先跑通一版',
      '安排一次 25 分钟专注推进并记录卡点'
    ];
  }
  const isDaily=/每天|每日/.test(raw);
  const suggested_reminder=isDaily
    ?{schedule_kind:'daily',time_of_day:'20:00',schedule_value:'20:00',label:'每天 20:00 轻量确认今日推进'}
    :{schedule_kind:'weekly',weekday:0,time_of_day:'20:00',schedule_value:'0 20:00',label:'每周日 20:00 复盘目标进展'};
  return {kind:'goal',title,motivation,steps,suggested_reminder,monitor:null,source:'fallback'};
}

function sanitizeReminder(candidate,fallback){
  if(candidate===null)return null;
  if(!candidate||typeof candidate!=='object'||Array.isArray(candidate))return fallback;
  const kind=['daily','weekly','interval'].includes(candidate.schedule_kind)?candidate.schedule_kind:null;
  if(!kind)return fallback;
  const label=typeof candidate.label==='string'&&candidate.label.trim()?candidate.label.trim().slice(0,80):(fallback?.label||'');
  if(kind==='daily'){
    const time=typeof candidate.time_of_day==='string'&&TIME_HM_RE.test(candidate.time_of_day.trim())?candidate.time_of_day.trim():'09:30';
    return {schedule_kind:'daily',time_of_day:time,schedule_value:time,label:label||`每天 ${time} 提醒`};
  }
  if(kind==='weekly'){
    const weekday=Number.isInteger(candidate.weekday)&&candidate.weekday>=0&&candidate.weekday<=6?candidate.weekday:0;
    const time=typeof candidate.time_of_day==='string'&&TIME_HM_RE.test(candidate.time_of_day.trim())?candidate.time_of_day.trim():'20:00';
    return {schedule_kind:'weekly',weekday,time_of_day:time,schedule_value:`${weekday} ${time}`,label:label||`每周提醒 ${time}`};
  }
  const mins=Number.isSafeInteger(candidate.interval_minutes)&&candidate.interval_minutes>=15&&candidate.interval_minutes<=10080?candidate.interval_minutes:240;
  return {schedule_kind:'interval',interval_minutes:mins,schedule_value:String(mins),label:label||`每 ${mins} 分钟检查`};
}

function sanitizeFutureDraft(parsed,fallback,rawText){
  if(!parsed||typeof parsed!=='object')return fallback;
  const kind=['goal','monitor','vision'].includes(parsed.kind)?parsed.kind:fallback.kind;
  const title=typeof parsed.title==='string'&&parsed.title.trim()?parsed.title.trim().slice(0,120):fallback.title;
  const motivation=typeof parsed.motivation==='string'?parsed.motivation.trim().slice(0,400):fallback.motivation;
  const steps=Array.isArray(parsed.steps)
    ?parsed.steps.filter(s=>typeof s==='string'&&s.trim()).map(s=>s.trim().slice(0,200)).slice(0,5)
    :fallback.steps;
  const suggested_reminder=sanitizeReminder(parsed.suggested_reminder,fallback.suggested_reminder);
  let monitor=null;
  if(kind==='monitor'){
    const m=parsed.monitor&&typeof parsed.monitor==='object'&&!Array.isArray(parsed.monitor)?parsed.monitor:{};
    const mName=typeof m.name==='string'&&m.name.trim()?m.name.trim().slice(0,120):title;
    const mPrompt=typeof m.prompt==='string'&&m.prompt.trim()?m.prompt.trim().slice(0,1800):`请检索并核实以下事项的最新动态与关键进展：${rawText}。如无实质新变化请静默跳过。`;
    const mKind=['daily','interval'].includes(m.schedule_kind)?m.schedule_kind:'daily';
    if(mKind==='interval'){
      const mins=Number.isSafeInteger(m.interval_minutes)&&m.interval_minutes>=15&&m.interval_minutes<=10080?m.interval_minutes:240;
      monitor={name:mName,title:mName,prompt:mPrompt,schedule_kind:'interval',interval_minutes:mins,schedule_value:String(mins),notify_mode:'on_change'};
    }else{
      const time=typeof m.time_of_day==='string'&&TIME_HM_RE.test(m.time_of_day.trim())?m.time_of_day.trim():'09:30';
      monitor={name:mName,title:mName,prompt:mPrompt,schedule_kind:'daily',time_of_day:time,schedule_value:time,notify_mode:'on_change'};
    }
  }
  return {
    kind,
    title,
    motivation,
    steps:kind==='monitor'?[]:(steps.length?steps:fallback.steps),
    suggested_reminder,
    monitor,
    source:'llm'
  };
}

async function generateFutureDraft(gateway,text){
  const fallback=buildFallbackFutureDraft(text);
  const prompt=[
    {
      role:'system',
      content:`你是 Becoming 未来规划轻量拆解助手。根据用户一句话，判断它最适合归为以下哪一类并输出严格 JSON（不要 Markdown 代码围栏或多余文字）：
- "monitor"：需要外部信息跟踪/监听动态/报名/开售/价格/新闻变化
- "vision"：偏生活方式、长期理想状态、探索性愿景
- "goal"：明确要推进的工作/学习/个人项目目标
输出格式：
{"kind":"goal|monitor|vision","title":"简洁标题(<=36字)","motivation":"一句话动机或背景(可空)","steps":["具体可执行步骤1","步骤2","步骤3"],"suggested_reminder":{"schedule_kind":"daily|weekly|interval","time_of_day":"09:30","weekday":0,"label":"简短提醒说明"},"monitor":null}
若 kind="monitor"，steps 为 []，并填写 monitor:{"name":"监听标题","prompt":"给联网定时任务的明确检索指令","schedule_kind":"daily","time_of_day":"09:30","notify_mode":"on_change"}。`
    },
    {role:'user',content:text}
  ];
  try{
    const raw=await gateway.complete(prompt,{signal:AbortSignal.timeout(8000),reasoningEffort:'low'});
    const parsed=parseJsonObjectFromText(raw);
    if(!parsed)return fallback;
    return sanitizeFutureDraft(parsed,fallback,text);
  }catch{
    return fallback;
  }
}

function normalizeLineKey(line){
  return String(line||'').toLowerCase().replace(/^[-*+•\d.、\s]+/,'').replace(/\s+/g,' ').trim();
}

function mergeLearningNotesFallback(existingNotes,excerpt){
  const base=String(existingNotes||'').replace(/\r\n/g,'\n').trim();
  const rawLines=String(excerpt||'').replace(/\r\n/g,'\n').split('\n').map(l=>l.trim()).filter(Boolean);
  const seen=new Set(base.split('\n').map(normalizeLineKey).filter(Boolean));
  const novel=[];
  for(const line of rawLines){
    const key=normalizeLineKey(line);
    if(!key||seen.has(key))continue;
    seen.add(key);
    novel.push(line);
  }
  if(!novel.length)return base.slice(0,4000);
  const formatted=novel.map(line=>/^(?:#{1,4}\s|[-*+]\s|\d+\.\s|>\s)/.test(line)?line:`- ${line}`).join('\n');
  if(!base)return formatted.slice(0,4000);
  const combined=`${base}\n\n### 新补充要点\n${formatted}`;
  return combined.length<=4000?combined:combined.slice(0,4000).trimEnd();
}

async function mergeLearningNotes(gateway,record,excerpt){
  const fallback=mergeLearningNotesFallback(record.notes,excerpt);
  const prompt=[
    {
      role:'system',
      content:'你是学习笔记整理助手。请把新的对话要点有机合并、去重地融入用户现有的学习笔记中，保留全部有效旧内容，输出结构清晰的简洁 Markdown 笔记正文（总长度严格不超过 3800 字）。只输出合并后的笔记正文，不要解释说明或代码块围栏。'
    },
    {
      role:'user',
      content:`【学习主题】${record.topic}\n【学习意图】${record.intention||'无'}\n\n【现有笔记】\n${record.notes||'（暂无）'}\n\n【本次新对话要点】\n${excerpt}`
    }
  ];
  try{
    const utilityModel=process.env.BECOMING_UTILITY_MODEL?.trim()||null;
    const raw=await gateway.complete(prompt,{signal:AbortSignal.timeout(10000),reasoningEffort:'low',...(utilityModel?{model:utilityModel}:{})});
    const cleaned=String(raw||'').trim().replace(/^```(?:markdown|md)?\s*|\s*```$/gi,'').trim();
    if(!cleaned)return {merged_notes:fallback,source:'fallback'};
    return {merged_notes:cleaned.slice(0,4000),source:'llm'};
  }catch{
    return {merged_notes:fallback,source:'fallback'};
  }
}

function json(res,status,body,extraHeaders={}){
  if(res.destroyed||res.writableEnded)return;
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...extraHeaders});
  res.end(JSON.stringify(body));
}
function event(res,name,data){if(!res.destroyed&&!res.writableEnded)res.write('event: '+name+'\ndata: '+JSON.stringify(data)+'\n\n');}
async function rawBody(req,maxBytes=MAX_UPLOAD_BYTES){
  const chunks=[];
  let totalBytes=0;
  for await(const chunk of req){
    const buf=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
    totalBytes+=buf.length;
    if(totalBytes>maxBytes)throw Error('File too large');
    chunks.push(buf);
  }
  return Buffer.concat(chunks,totalBytes);
}
async function body(req,maxBytes=100000){
  const buf=await rawBody(req,maxBytes);
  return JSON.parse(buf.toString('utf8'));
}
function isHttpsRequest(req){
  return publicOriginRaw.startsWith('https://')||(trustProxy&&String(req.headers['x-forwarded-proto']||'').split(',')[0].trim()==='https');
}
function sessionCookieHeader(req,token,maxAgeSeconds){
  const secure=isHttpsRequest(req)?'; Secure':'';
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
}
function clientKey(req){
  if(trustProxy){
    const forwarded=String(req.headers['x-forwarded-for']||'').split(',')[0].trim();
    if(forwarded)return forwarded;
  }
  return req.socket?.remoteAddress||'local';
}

const server=createServer(async(req,res)=>{
  try{
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  const expectedOrigin=allowedOriginByHost.get(req.headers.host);
  const extId=parseAllowedExtensionOrigin(req.headers.origin);
  if(extId){
    res.setHeader('Access-Control-Allow-Origin',req.headers.origin);
    res.setHeader('Access-Control-Allow-Headers','Content-Type, Authorization, X-Becoming-Client, X-Becoming-Bridge-Session');
    res.setHeader('Access-Control-Allow-Methods','GET, POST, PATCH, DELETE, OPTIONS');
    res.setHeader('Vary','Origin');
  }
  if(req.method==='OPTIONS'){
    if(!expectedOrigin||!extId)return json(res,403,{error:'Forbidden origin'});
    res.writeHead(204,{'Cache-Control':'no-store'});
    return res.end();
  }
  if(!expectedOrigin||(req.headers.origin&&req.headers.origin!==expectedOrigin&&!extId))return json(res,403,{error:'Forbidden origin'});
  let url;
  try{url=new URL(req.url,'http://'+host);}catch{return json(res,400,{error:'Invalid request URL'});}
  const p=url.pathname;

  if((req.method==='GET'||req.method==='HEAD')&&p==='/favicon.ico'){
    res.writeHead(204,{'Cache-Control':'public, max-age=86400'});
    return res.end();
  }
  if(req.method==='GET'&&publicAssets.has(p)){
    const [type,file]=publicAssets.get(p);
    try{
      const content=readFileSync(new URL('../web/'+file,import.meta.url));
      res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-store'});
      return res.end(content);
    }catch{
      return json(res,404,{error:'Asset not found'});
    }
  }

  const cookieToken=authEnabled?parseCookie(req.headers.cookie,SESSION_COOKIE):null;
  const bearerToken=authEnabled&&extId?parseBearerToken(req.headers.authorization):null;
  const sessionToken=cookieToken||bearerToken;
  const currentUser=authEnabled&&sessionToken?authStore.authenticateToken(sessionToken):null;

  if(req.method==='GET'&&p==='/login'){
    if(!authEnabled||currentUser){
      res.writeHead(302,{Location:'/','Cache-Control':'no-store'});
      return res.end();
    }
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
    return res.end(readFileSync(new URL('../web/login.html',import.meta.url)));
  }
  if(req.method==='GET'&&p==='/'){
    if(authEnabled&&!currentUser){
      res.writeHead(302,{Location:'/login','Cache-Control':'no-store'});
      return res.end();
    }
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
    return res.end(readFileSync(new URL('../web/index.html',import.meta.url)));
  }
  if(req.method==='GET'&&p==='/desktop-quick'){
    if(authEnabled&&!currentUser){
      res.writeHead(302,{Location:'/login','Cache-Control':'no-store'});
      return res.end();
    }
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
    return res.end(readFileSync(new URL('../web/desktop-quick.html',import.meta.url)));
  }

  const isExtensionClient=Boolean(extId&&req.headers['x-becoming-client']==='browser-extension');
  const validProductMutation=()=>(req.headers.origin===expectedOrigin||isExtensionClient)&&(req.method==='DELETE'||req.headers['content-type']?.startsWith('application/json'));
  const validDesktopMutation=()=>validProductMutation()||(hasValidDesktopToken(req)&&(req.method==='DELETE'||req.headers['content-type']?.startsWith('application/json')));

  if(req.method==='GET'&&p==='/api/auth/me'){
    return json(res,200,{
      authenticated:!authEnabled||!!currentUser,
      auth_enabled:authEnabled,
      invite_required:authEnabled?authStore.inviteRequired:false,
      user:currentUser
    });
  }
  if(req.method==='POST'&&p==='/api/auth/register'){
    if(!authEnabled)return json(res,404,{error:'Auth disabled'});
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    if(!authLimiter.check('reg:'+clientKey(req)))return json(res,429,{error:'操作过于频繁，请稍后再试'});
    try{
      const result=await authStore.registerAsync(await body(req,16000));
      return json(res,201,{user:result.user,...(isExtensionClient?{token:result.token}:{})},{'Set-Cookie':sessionCookieHeader(req,result.token,2592000)});
    }catch(error){
      return json(res,400,{error:error?.message||'注册失败'});
    }
  }
  if(req.method==='POST'&&p==='/api/auth/login'){
    if(!authEnabled)return json(res,404,{error:'Auth disabled'});
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    if(!authLimiter.check('login:'+clientKey(req)))return json(res,429,{error:'尝试次数过多，请稍后再试'});
    try{
      const result=await authStore.loginAsync(await body(req,16000));
      return json(res,200,{user:result.user,...(isExtensionClient?{token:result.token}:{})},{'Set-Cookie':sessionCookieHeader(req,result.token,2592000)});
    }catch(error){
      return json(res,401,{error:error?.message||'账号或密码错误'});
    }
  }
  if(req.method==='POST'&&p==='/api/auth/logout'){
    if(req.headers.origin!==expectedOrigin&&!isExtensionClient)return json(res,403,{error:'Invalid request origin'});
    if(authEnabled&&sessionToken)authStore.revokeToken(sessionToken);
    return json(res,200,{ok:true},{'Set-Cookie':sessionCookieHeader(req,'',0)});
  }

  if(authEnabled&&!currentUser){
    return json(res,401,{error:'请先登录',code:'auth_required'});
  }

  const runtime=authEnabled?runtimeManager.get(currentUser.id):defaultRuntime;
  const {store,assetStore,fileStore,memory,understanding,growth,taskStore,archiveStore,pushService,compactor,companionStore,browserBridge,capabilities,agent,scheduler}=runtime;

  if(req.method==='GET'&&p.startsWith('/api/assets/')){
    const id=p.slice('/api/assets/'.length);
    const asset=assetStore.get(id);if(!asset)return json(res,404,{error:'Asset not found'});
    res.writeHead(200,{'Content-Type':asset.mime_type,'Content-Length':asset.size_bytes,'Cache-Control':'private, max-age=3600','X-Content-Type-Options':'nosniff'});
    const stream=createReadStream(asset.path);
    stream.on('error',()=>{if(!res.destroyed&&!res.writableEnded)res.end();});
    stream.pipe(res);
    return;
  }
  if(p==='/api/meaning-explorations'){
    if(req.method==='GET')return json(res,200,{explorations:store.meaningExplorations()});
    if(req.method==='POST'){
      if(req.headers.origin!==expectedOrigin||!req.headers['content-type']?.startsWith('application/json'))return json(res,403,{error:'Invalid request origin'});
      try{await body(req);return json(res,201,{exploration:store.createMeaningExploration()});}catch{return json(res,400,{error:'Unable to create exploration'});}
    }
  }
  const validWorkspace=scene=>{
    if(typeof scene!=='string')return false;
    if(/^goal:[1-9]\d{0,9}$/.test(scene)){try{growth.store.goal(Number(scene.slice(5)));return true;}catch{return false;}}
    if(/^learning:[0-9a-f-]{36}$/.test(scene))return !!store.db.prepare('SELECT 1 FROM learning_records WHERE id=?').get(scene.slice(9));
    return /^(?:review:[0-9a-f-]{36}|self:[a-z-]{1,40})$/.test(scene);
  };
  if(p==='/api/workspace-conversations'&&req.method==='POST'){
    if(req.headers.origin!==expectedOrigin||!req.headers['content-type']?.startsWith('application/json'))return json(res,403,{error:'Invalid request origin'});
    try{const {scene}=await body(req);if(!validWorkspace(scene))return json(res,404,{error:'Workspace not found'});return json(res,200,{conversation_id:store.ensureWorkspaceConversation(scene)});}
    catch{return json(res,400,{error:'Invalid workspace'});}
  }
  const exploration=url.searchParams.get('exploration'),scene=url.searchParams.get('scene');
  if(exploration&&scene)return json(res,400,{error:'Conflicting conversation scope'});
  let conversationId=exploration??'default';
  if(exploration&&!store.isMeaningExploration(exploration))return json(res,404,{error:'Exploration not found'});
  if(scene){if(!validWorkspace(scene)||!(conversationId=store.workspaceConversation(scene)))return json(res,404,{error:'Workspace conversation not found'});}
  if(p==='/api/files'){
    if(req.method==='GET'){
      try{return json(res,200,{files:fileStore.list(conversationId,{limit:50})});}
      catch{return json(res,500,{error:'Unable to list uploaded files'});}
    }
    if(req.method==='POST'){
      if(req.headers.origin!==expectedOrigin)return json(res,403,{error:'Invalid request origin'});
      const ct=String(req.headers['content-type']||'').toLowerCase();
      try{
        let buffer,fileName,mimeType='';
        if(ct.startsWith('application/json')){
          const payload=await body(req,Math.ceil(MAX_UPLOAD_BYTES*1.45)+8192);
          if(!payload||typeof payload!=='object'||Array.isArray(payload)||typeof payload.name!=='string'||typeof payload.data_base64!=='string')throw Error('无效的文件上传参数');
          fileName=payload.name;
          mimeType=typeof payload.mime_type==='string'?payload.mime_type:'';
          buffer=Buffer.from(payload.data_base64,'base64');
        }else{
          const rawHeader=req.headers['x-file-name'];
          if(typeof rawHeader!=='string'||!rawHeader.trim())throw Error('缺少 X-File-Name 请求头');
          try{fileName=decodeURIComponent(rawHeader.trim());}catch{fileName=rawHeader.trim();}
          mimeType=ct.split(';')[0].trim();
          buffer=await rawBody(req,MAX_UPLOAD_BYTES);
        }
        const saved=fileStore.save({buffer,fileName,mimeType,conversationId});
        return json(res,201,{file:saved});
      }catch(error){
        const msg=error?.message||'文件上传失败';
        const status=msg==='File too large'||msg.includes('超过上限')?413:400;
        return json(res,status,{error:msg});
      }
    }
  }
  const fileContentMatch=p.match(/^\/api\/files\/([0-9a-f-]{36})\/content$/i);
  if(fileContentMatch&&req.method==='GET'){
    const raw=fileStore.readRaw(fileContentMatch[1],{conversationId});
    if(!raw)return json(res,404,{error:'File not found'});
    const safeDispName=encodeURIComponent(raw.file.name);
    const isSafeInlineImage=raw.file.kind==='image'&&['image/png','image/jpeg','image/webp','image/gif'].includes(raw.file.mime_type);
    res.writeHead(200,{
      'Content-Type':isSafeInlineImage?raw.file.mime_type:'application/octet-stream',
      'Content-Length':raw.buffer.length,
      'Cache-Control':'private, max-age=3600',
      'X-Content-Type-Options':'nosniff',
      'Content-Disposition':`${isSafeInlineImage?'inline':'attachment'}; filename*=UTF-8''${safeDispName}`
    });
    res.end(raw.buffer);
    return;
  }
  const fileMatch=p.match(/^\/api\/files\/([0-9a-f-]{36})$/i);
  if(fileMatch){
    const fileId=fileMatch[1];
    if(req.method==='GET'){
      const file=fileStore.get(fileId,{conversationId,includePreview:false});
      if(!file)return json(res,404,{error:'File not found'});
      const read=fileStore.readContent({conversationId,fileId,offsetChars:0,maxChars:16000});
      return json(res,200,{file,preview_text:read.content||'',truncated:Boolean(read.truncated)});
    }
    if(req.method==='DELETE'){
      if(req.headers.origin!==expectedOrigin)return json(res,403,{error:'Invalid request origin'});
      return fileStore.delete(fileId,{conversationId})?json(res,200,{deleted:true}):json(res,404,{error:'File not found'});
    }
  }
  if(req.method==='GET'&&p==='/api/history'){
    try{
      const around=url.searchParams.get('around');
      if(around){const page=store.historyAround(around,80,conversationId);if(!page)return json(res,404,{error:'Message not found'});return json(res,200,{...page,pending_growth:growth.getPending(conversationId)});}
      const raw=url.searchParams.get('before'),before=raw===null?null:Number(raw);
      if(raw!==null&&!/^\d+$/.test(raw))return json(res,400,{error:'Invalid history cursor'});
      return json(res,200,{...store.historyPage(80,conversationId,before),pending_growth:growth.getPending(conversationId)});
    }catch{return json(res,400,{error:'Unable to load history'});}
  }
  if(req.method==='GET'&&p==='/api/search'){
    const q=url.searchParams.get('q')||'',from=url.searchParams.get('from')||null,to=url.searchParams.get('to')||null;
    if(!q.trim()||q.length>120|| (from&&!/^\d{4}-\d{2}-\d{2}$/.test(from)) || (to&&!/^\d{4}-\d{2}-\d{2}$/.test(to)))return json(res,400,{error:'Invalid search query'});
    try{return json(res,200,{results:store.search(q,{from,to,limit:50,conversationId})});}catch{return json(res,400,{error:'Unable to search history'});}
  }
  if(req.method==='GET'&&p.startsWith('/api/requests/')){
    const id=p.slice('/api/requests/'.length);
    if(!/^[0-9a-f-]{36}$/i.test(id))return json(res,400,{error:'Invalid request ID'});
    const turn=store.requestTurn(id);return json(res,200,{turn:turn?.conversation_id===conversationId?turn:null});
  }
  if(req.method==='GET'&&p==='/api/status'){const instruction=store.getInstructions(conversationId);return json(res,200,{jobs:store.jobCounts(),memoryEnabled:!!memory,conversationId,sessionInstruction:instruction?{active:true,version:instruction.version,characters:Array.from(instruction.content).length}: {active:false}});}

  if(req.method==='GET'&&p==='/api/model-status'){
    try{const response=await fetch(gateway.url+'/health',{redirect:'error',signal:AbortSignal.timeout(3000)});const data=await response.json();return json(res,200,{gateway_reachable:response.ok&&data.ok===true,model_configured:typeof data.model_configured==='boolean'?data.model_configured:null});}
    catch{return json(res,200,{gateway_reachable:false,model_configured:null});}
  }
  if(req.method==='GET'&&p==='/api/models'){
    try{return json(res,200,await gateway.models({signal:AbortSignal.timeout(8000)}));}
    catch{return json(res,200,{default_model:null,models:[]});}
  }
  if(req.method==='POST'&&p==='/api/model-test'){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{
      const payload=await body(req);
      const requestedModel=payload?.model??null;
      if(requestedModel!==null&&(typeof requestedModel!=='string'||!/^[A-Za-z0-9._:/-]{1,128}$/.test(requestedModel)))return json(res,400,{ok:false,error:'Invalid model'});
      await gateway.complete([{role:'user',content:'Reply OK.'}],{signal:AbortSignal.timeout(30000),model:requestedModel});
      return json(res,200,{ok:true,...(requestedModel?{model:requestedModel}:{})});
    }catch(error){return json(res,200,{ok:false,error:error?.message||'Model test failed'});}
  }
  const compassPayload=()=>{
    const data=store.lifeCompass();
    return {...data,links:data.links.filter(link=>{try{growth.store.goal(link.goal_id);return true;}catch{return false;}})};
  };
  if(req.method==='GET'&&p==='/api/local-data/export'){
    try{
      const payload={format:'becoming-text-export-v1',exported_at:new Date().toISOString(),conversations:store.conversations().map(conversation=>({...conversation,turns:store.history(-1,conversation.id)})),goals:growth.store.db.prepare('SELECT * FROM growth_items ORDER BY id').all(),learning_records:store.db.prepare('SELECT * FROM learning_records ORDER BY created_at').all(),practice_records:store.db.prepare('SELECT * FROM practice_records ORDER BY created_at').all(),fragments:store.fragments(),chat_archives:archiveStore.listAll(),scheduled_tasks:taskStore.list(),life_compass:compassPayload(),memories:memory?.list()||[],understanding:understanding?.list().map(claim=>understanding.payload(claim))||[]};
      res.setHeader('Content-Disposition','attachment; filename="becoming-text-data.json"');return json(res,200,payload);
    }catch{return json(res,500,{error:'Unable to export local text data'});}
  }
  if(req.method==='DELETE'&&p==='/api/local-data/daily-chat'){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{
      await agent.enqueue('default',()=>{growth.cancel('default');compactor?.clear('default');fileStore?.purgeConversationFiles('default');store.deleteConversation('default');});
      return json(res,200,{deleted:true});
    }catch{return json(res,500,{error:'Unable to clear daily chat'});}
  }
  if(req.method==='GET'&&p==='/api/life-compass')return json(res,200,compassPayload());
  if(req.method==='PUT'&&p==='/api/life-compass'){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{store.updateLifeCompass(await body(req));return json(res,200,compassPayload());}
    catch{return json(res,400,{error:'Invalid compass dimensions'});}
  }
  const goalDimensionMatch=p.match(/^\/api\/goals\/(\d+)\/dimension$/);
  if(req.method==='PUT'&&goalDimensionMatch){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{
      const id=Number(goalDimensionMatch[1]),input=await body(req);
      growth.store.goal(id);
      if(!input||Object.keys(input).length!==1||!Object.hasOwn(input,'dimension_id'))throw Error('Invalid goal dimension');
      store.setGoalDimension(id,input.dimension_id);
      return json(res,200,compassPayload());
    }catch{return json(res,400,{error:'Invalid goal or dimension'});}
  }
  if(req.method==='GET'&&p==='/api/future/overview'){
    try{
      const compass=compassPayload();
      const dimensionsById=new Map(compass.dimensions.map(d=>[d.id,d]));
      const goalDimensionMap=new Map(compass.links.map(link=>[link.goal_id,link.dimension_id]));
      const rawGoals=growth.store.listGoals({limit:200});
      const counts=Object.fromEntries(compass.dimensions.map(d=>[d.id,0]));
      const goals=rawGoals.map(goal=>{
        const dimId=goalDimensionMap.get(goal.id)??null;
        const dim=dimId&&dimensionsById.get(dimId)?dimensionsById.get(dimId):null;
        if(dimId&&!['completed','abandoned'].includes(goal.status))counts[dimId]=(counts[dimId]||0)+1;
        return {...goal,dimension_id:dimId,dimension:dim?{id:dim.id,name:dim.name}:null};
      });
      const next_actions=growth.store.listPendingActions({goalDimensionMap,dimensionsById,limit:100});
      const monitors=taskStore.list({limit:100})
        .filter(task=>task.notify_mode==='on_change')
        .map(task=>{
          const latestRun=taskStore.runs(task.id,{limit:1})[0]||null;
          return {
            ...task,
            title:task.name,
            last_run_at:latestRun?.started_at??task.last_run_at??null,
            last_status:latestRun?.status??task.last_status??null,
            last_summary:latestRun?(latestRun.output_preview||latestRun.push_summary||latestRun.error||''):''
          };
        });
      const dimensions=compass.dimensions.map(d=>({...d,active_goal_count:counts[d.id]||0}));
      return json(res,200,{
        goals,
        next_actions,
        monitors,
        compass:{...compass,dimensions,dimension_goal_counts:counts},
        dimensions
      });
    }catch{
      return json(res,500,{error:'Unable to load future overview'});
    }
  }
  if(req.method==='POST'&&p==='/api/future/draft'){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    let text;
    try{
      const input=await body(req,16000);
      if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>k!=='text')||typeof input.text!=='string')throw Error();
      text=input.text.trim();
      if(!text||text.length>2000)throw Error();
    }catch{return json(res,400,{error:'Invalid draft text'});}
    return json(res,200,await generateFutureDraft(gateway,text));
  }
  if(req.method==='GET'&&p==='/api/goals'){
    try{return json(res,200,{goals:growth.store.read('list_goals',{offset:0}).items});}
    catch{return json(res,500,{error:'Unable to load goals'});}
  }
  const goalMatch=p.match(/^\/api\/goals\/(\d+)$/);
  if(req.method==='GET'&&goalMatch){
    try{const page=growth.store.read('get_goal',{goal_id:Number(goalMatch[1]),offset:0});return json(res,200,{goal:page.goal,items:page.items,next_offset:page.next_offset});}
    catch{return json(res,404,{error:'Goal not found'});}
  }
  if(req.method==='POST'&&p==='/api/goals'){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{
      const input=await body(req);
      if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['text','motivation','status'].includes(k)))throw Error('Invalid goal input');
      const args={text:input.text,...(Object.hasOwn(input,'motivation')?{motivation:input.motivation}:{}),...(Object.hasOwn(input,'status')?{status:input.status}:{})};
      const result=growth.store.apply(growth.store.prepare('create_goal',args));
      return json(res,201,{goal:result.record});
    }catch{return json(res,400,{error:'Unable to create goal'});}
  }
  const goalConclusionMatch=p.match(/^\/api\/goals\/(\d+)\/conclusion$/);
  if(req.method==='POST'&&goalConclusionMatch){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{const input=await body(req),goal=growth.store.goal(Number(goalConclusionMatch[1]));return json(res,201,{record:store.createGoalConclusion(input,goal)});}
    catch{return json(res,400,{error:'Only a completed or released goal can receive a conclusion'});}
  }
  const goalChildMatch=p.match(/^\/api\/goals\/(\d+)\/(actions|reflections)$/);
  if(req.method==='POST'&&goalChildMatch){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{
      const input=await body(req),isAction=goalChildMatch[2]==='actions',tool=isAction?'create_action':'record_reflection';
      if(!input||typeof input!=='object'||Array.isArray(input))throw Error('Invalid goal child input');
      const allowedKeys=isAction?['text','due_date','pinned_today']:['text'];
      if(Object.keys(input).some(k=>!allowedKeys.includes(k)))throw Error('Unexpected goal child field');
      const args={goal_id:Number(goalChildMatch[1]),text:input.text};
      if(isAction&&Object.hasOwn(input,'due_date'))args.due_date=input.due_date;
      if(isAction&&Object.hasOwn(input,'pinned_today'))args.pinned_today=input.pinned_today;
      const result=growth.store.apply(growth.store.prepare(tool,args));
      return json(res,201,{record:result.record});
    }catch{return json(res,400,{error:'Unable to add goal record'});}
  }
  const goalItemMatch=p.match(/^\/api\/goals\/items\/(\d+)$/);
  if(req.method==='PATCH'&&goalItemMatch){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{
      const input=await body(req);
      if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['text','status','motivation','due_date','pinned_today'].includes(k)))throw Error('Invalid goal item patch');
      const args={id:Number(goalItemMatch[1])};
      if(Object.hasOwn(input,'text'))args.text=input.text;
      if(Object.hasOwn(input,'status'))args.status=input.status;
      if(Object.hasOwn(input,'motivation'))args.motivation=input.motivation;
      if(Object.hasOwn(input,'due_date'))args.due_date=input.due_date;
      if(Object.hasOwn(input,'pinned_today'))args.pinned_today=input.pinned_today;
      const result=growth.store.apply(growth.store.prepare('update_item',args));
      return json(res,200,{record:result.record});
    }catch{return json(res,400,{error:'Unable to update goal record'});}
  }
  if(req.method==='DELETE'&&goalItemMatch){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{const result=growth.store.apply(growth.store.prepare('delete_item',{id:Number(goalItemMatch[1])}));return json(res,200,result);}
    catch{return json(res,404,{error:'Goal record not found'});}
  }
  if(req.method==='GET'&&p==='/api/learning'){
    try{return json(res,200,{records:store.learningRecords(100)});}
    catch{return json(res,500,{error:'Unable to load learning records'});}
  }
  if(req.method==='POST'&&p==='/api/learning'){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{return json(res,201,{record:store.createLearningRecord(await body(req))});}
    catch{return json(res,400,{error:'Unable to create learning record'});}
  }
  const learningMergeMatch=p.match(/^\/api\/learning\/([0-9a-f-]{36})\/merge-notes$/i);
  if(req.method==='POST'&&learningMergeMatch){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    const record=store.learningRecord(learningMergeMatch[1]);
    if(!record)return json(res,404,{error:'Learning record not found'});
    let excerpt;
    try{
      const input=await body(req,32000);
      if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>k!=='excerpt')||typeof input.excerpt!=='string')throw Error();
      excerpt=input.excerpt.trim();
      if(!excerpt||excerpt.length>8000)throw Error();
    }catch{return json(res,400,{error:'Invalid notes excerpt'});}
    return json(res,200,await mergeLearningNotes(gateway,record,excerpt));
  }
  const learningMatch=p.match(/^\/api\/learning\/([0-9a-f-]{36})$/i);
  if(req.method==='PATCH'&&learningMatch){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{return json(res,200,{record:store.updateLearningRecord(learningMatch[1],await body(req))});}
    catch{return json(res,400,{error:'Unable to update learning record'});}
  }
  if(req.method==='DELETE'&&learningMatch){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{return store.deleteLearningRecord(learningMatch[1])?json(res,200,{deleted:true}):json(res,404,{error:'Learning record not found'});}
    catch{return json(res,400,{error:'Unable to delete learning record'});}
  }
  if(req.method==='GET'&&p==='/api/practice'){
    try{return json(res,200,{records:store.practiceRecords(100)});}
    catch{return json(res,500,{error:'Unable to load practice records'});}
  }
  if(req.method==='POST'&&p==='/api/practice'){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{return json(res,201,{record:store.createPracticeRecord(await body(req))});}
    catch{return json(res,400,{error:'Unable to save practice record'});}
  }
  if(req.method==='GET'&&p==='/api/fragments')return json(res,200,{records:store.fragments()});
  if(req.method==='POST'&&p==='/api/fragments'){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{return json(res,201,{record:store.createFragment(await body(req))});}
    catch{return json(res,400,{error:'Unable to save fragment'});}
  }
  const fragmentMatch=p.match(/^\/api\/fragments\/([0-9a-f-]{36})$/i);
  if(req.method==='PATCH'&&fragmentMatch){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{return json(res,200,{record:store.updateFragment(fragmentMatch[1],await body(req))});}
    catch{return json(res,400,{error:'Unable to update fragment'});}
  }
  if(req.method==='DELETE'&&fragmentMatch){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    return store.deleteFragment(fragmentMatch[1])?json(res,200,{deleted:true}):json(res,404,{error:'Fragment not found'});
  }
  if(req.method==='GET'&&p==='/api/past'){
    try{
      const range=parsePastRange(url.searchParams);
      const goals=growth.store.read('list_goals',{offset:0}).items.map(goal=>({...goal,entries:growth.store.read('get_goal',{goal_id:goal.id,offset:0}).items}));
      const snapshot={learning_records:store.learningRecords(100),practice_records:store.practiceRecords(100),fragments:store.fragments(),chat_archives:store.listChatArchivesForPast({limit:200}),goals,meaning_explorations:store.meaningExplorations()};
      return json(res,200,{...filterPastSnapshot(snapshot,range),range:{from:range.from,to:range.to}});
    }catch(error){return json(res,error?.message==='Invalid history date range'?400:500,{error:error?.message==='Invalid history date range'?'Invalid history date range':'Unable to load personal history'});}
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
    try{const input=await body(req);if(!input||Object.keys(input).some(key=>!['version','action','content'].includes(key)))throw Error();const claim=understanding.userReview(claimMatch[1],input);return json(res,200,{claim:claim?understanding.payload(claim):null});}
    catch{return json(res,409,{error:'理解已变化，或修订内容不符合要求，请重新读取后尝试'});}
  }
  if(req.method==='GET'&&p==='/api/jobs')return json(res,200,{jobs:store.jobs()});
  if(p==='/api/scheduled-tasks'){
    if(req.method==='GET'){
      try{return json(res,200,{tasks:taskStore.list()});}
      catch{return json(res,500,{error:'Unable to load scheduled tasks'});}
    }
    if(req.method==='POST'){
      if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
      try{return json(res,201,{task:taskStore.create(normalizeScheduledTaskPayload(await body(req)))});}
      catch(error){return json(res,400,{error:error?.message||'Unable to create scheduled task'});}
    }
  }
  const scheduledTaskRunsMatch=p.match(/^\/api\/scheduled-tasks\/([0-9a-f-]{36})\/runs$/i);
  if(req.method==='GET'&&scheduledTaskRunsMatch){
    try{
      const id=scheduledTaskRunsMatch[1];
      return json(res,200,{task:taskStore.get(id),runs:taskStore.runs(id,{limit:50})});
    }catch(error){
      return json(res,error?.message==='Scheduled task not found'?404:400,{error:error?.message||'Unable to load task runs'});
    }
  }
  const scheduledTaskRunNowMatch=p.match(/^\/api\/scheduled-tasks\/([0-9a-f-]{36})\/run$/i);
  if(req.method==='POST'&&scheduledTaskRunNowMatch){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{
      const result=await scheduler.executeTask(scheduledTaskRunNowMatch[1],{trigger:'manual'});
      return json(res,200,result);
    }catch(error){
      const msg=error?.message||'Unable to execute scheduled task';
      const code=msg==='Scheduled task not found'?404:msg==='Scheduled task is already running'?409:500;
      return json(res,code,{error:msg});
    }
  }
  const scheduledTaskMatch=p.match(/^\/api\/scheduled-tasks\/([0-9a-f-]{36})$/i);
  if(scheduledTaskMatch){
    const id=scheduledTaskMatch[1];
    if(req.method==='PATCH'){
      if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
      try{
        const existing=taskStore.get(id);
        return json(res,200,{task:taskStore.update(id,normalizeScheduledTaskPayload(await body(req),existing))});
      }catch(error){return json(res,error?.message==='Scheduled task not found'?404:400,{error:error?.message||'Unable to update scheduled task'});}
    }
    if(req.method==='DELETE'){
      if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
      return taskStore.delete(id)?json(res,200,{deleted:true}):json(res,404,{error:'Scheduled task not found'});
    }
  }
  if(req.method==='GET'&&p==='/api/events'){
    const clientId=(url.searchParams.get('client_id')||'').slice(0,80)||null;
    const activeInChat=url.searchParams.get('active_in_chat')==='1';
    const conv=url.searchParams.get('conversation')||'default';
    res.writeHead(200,{
      'Content-Type':'text/event-stream; charset=utf-8',
      'Cache-Control':'no-cache, no-transform',
      'Connection':'keep-alive',
      'X-Accel-Buffering':'no'
    });
    res.flushHeaders?.();
    event(res,'ready',{connected:true});
    const unregister=pushService.registerClient((name,payload)=>{
      if(!res.writableEnded)event(res,name,payload);
    },{activeInChat,conversationId:conv,clientId});
    const ping=setInterval(()=>{
      if(!res.destroyed&&!res.writableEnded){
        try{res.write(': ping\n\n');}catch{}
      }
    },25000);
    ping.unref?.();
    const cleanup=()=>{
      clearInterval(ping);
      unregister();
    };
    req.on('close',cleanup);
    res.on('close',cleanup);
    return;
  }
  if(req.method==='POST'&&p==='/api/presence'){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{
      const data=await body(req);
      pushService.recordPresence(data?.client_id||'default-tab',{
        activeInChat:Boolean(data?.active_in_chat),
        conversationId:typeof data?.conversation_id==='string'?data.conversation_id:'default'
      });
      return json(res,200,{ok:true});
    }catch{return json(res,400,{error:'Invalid presence payload'});}
  }
  if(req.method==='GET'&&p==='/api/push/config'){
    return json(res,200,{
      settings:pushService.getSettings(),
      channels:pushService.listChannels({includeEndpoint:false}),
      kinds:PUSH_CHANNEL_KINDS,
      deliveries:pushService.listDeliveries({limit:20}),
      known_items_count:pushService.listKnownItems({limit:200}).length
    });
  }
  if(req.method==='PATCH'&&p==='/api/push/settings'){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{return json(res,200,{settings:pushService.updateSettings(await body(req))});}
    catch(error){return json(res,400,{error:error?.message||'Unable to update push settings'});}
  }
  if(p==='/api/push/channels'){
    if(req.method==='GET')return json(res,200,{channels:pushService.listChannels({includeEndpoint:false})});
    if(req.method==='POST'){
      if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
      try{return json(res,201,{channel:await pushService.createChannel(await body(req))});}
      catch(error){return json(res,400,{error:error?.message||'Unable to create push channel'});}
    }
  }
  const pushChannelTestMatch=p.match(/^\/api\/push\/channels\/([0-9a-f-]{36})\/test$/i);
  if(req.method==='POST'&&pushChannelTestMatch){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{return json(res,200,await pushService.testChannel(pushChannelTestMatch[1]));}
    catch(error){
      const msg=error?.message||'推送测试失败';
      return json(res,msg==='Push channel not found'?404:400,{ok:false,error:msg});
    }
  }
  const pushChannelMatch=p.match(/^\/api\/push\/channels\/([0-9a-f-]{36})$/i);
  if(pushChannelMatch){
    const id=pushChannelMatch[1];
    if(req.method==='PATCH'){
      if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
      try{return json(res,200,{channel:await pushService.updateChannel(id,await body(req))});}
      catch(error){
        const msg=error?.message||'Unable to update push channel';
        return json(res,msg==='Push channel not found'?404:400,{error:msg});
      }
    }
    if(req.method==='DELETE'){
      if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
      return pushService.deleteChannel(id)?json(res,200,{deleted:true}):json(res,404,{error:'Push channel not found'});
    }
  }
  if(p==='/api/chat-archives'){
    if(req.method==='GET'){
      try{
        const category=url.searchParams.get('category')||null;
        const query=url.searchParams.get('q')||null;
        return json(res,200,{archives:archiveStore.list(conversationId,{category,query}),receipts:archiveStore.receipts(conversationId)});
      }catch(error){
        return json(res,400,{error:error?.message||'Unable to load chat archives'});
      }
    }
    if(req.method==='POST'){
      if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
      try{
        const result=archiveStore.create(await body(req),conversationId);
        return json(res,result.already_applied?200:201,{archive:result.archive,already_applied:result.already_applied,receipts:archiveStore.receipts(conversationId)});
      }catch(error){
        return json(res,400,{error:error?.message||'Unable to save archive card'});
      }
    }
  }
  const chatArchiveMatch=p.match(/^\/api\/chat-archives\/([0-9a-f-]{36})$/i);
  if(chatArchiveMatch){
    const id=chatArchiveMatch[1];
    if(req.method==='PATCH'){
      if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
      try{
        const result=archiveStore.update(id,await body(req),conversationId);
        return json(res,200,{archive:result.archive,already_applied:result.already_applied,receipts:archiveStore.receipts(conversationId)});
      }catch(error){
        const msg=error?.message||'Unable to update archive card';
        return json(res,msg==='Archive card not found'?404:400,{error:msg});
      }
    }
    if(req.method==='DELETE'){
      if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
      return archiveStore.delete(id,conversationId)
        ?json(res,200,{deleted:true,receipts:archiveStore.receipts(conversationId)})
        :json(res,404,{error:'Archive card not found'});
    }
  }
  if(p==='/api/desktop/status'&&req.method==='GET'){
    try{
      const settings=companionStore.getSettings();
      const today=companionStore.summarizeDay({includeTimeline:false,growthStore:growth.store});
      const bridgeState=browserBridge.status();
      return json(res,200,{
        desktop_mode:desktopMode,
        local_service_url:'http://'+host,
        allow_local_workspace:companionStore.allowLocalWorkspace,
        browser_bridge:{connected:bridgeState.connected,session_count:bridgeState.session_count},
        settings,
        today
      });
    }catch(error){
      return json(res,500,{error:error?.message||'Unable to load desktop companion status'});
    }
  }
  if(p==='/api/desktop/settings'&&req.method==='PATCH'){
    if(!validDesktopMutation())return json(res,403,{error:'Invalid request origin'});
    try{
      const updated=companionStore.updateSettings(await body(req,32000));
      return json(res,200,{settings:updated});
    }catch(error){
      return json(res,400,{error:error?.message||'Unable to update desktop settings'});
    }
  }
  if(p==='/api/desktop/activity/ingest'&&req.method==='POST'){
    const allowed=desktopTokenBuf
      ?(hasValidDesktopToken(req)&&req.headers['content-type']?.startsWith('application/json'))
      :validProductMutation();
    if(!allowed)return json(res,403,{error:'Invalid desktop bridge authorization'});
    try{
      const result=companionStore.recordSession(await body(req,16000));
      return json(res,result.recorded?201:200,result);
    }catch(error){
      return json(res,400,{error:error?.message||'Unable to record desktop activity'});
    }
  }
  if(p==='/api/desktop/activity/checkin'&&req.method==='POST'){
    if(!validDesktopMutation())return json(res,403,{error:'Invalid request origin'});
    try{
      const result=companionStore.logManualCheckin(await body(req,16000));
      return json(res,result.recorded?201:200,result);
    }catch(error){
      return json(res,400,{error:error?.message||'Unable to log manual check-in'});
    }
  }
  if(p==='/api/desktop/activity/summary'&&req.method==='GET'){
    try{
      const dateParam=url.searchParams.get('date')||null;
      if(dateParam&&!isValidDateKey(dateParam))return json(res,400,{error:'Invalid date parameter'});
      const includeTimeline=url.searchParams.get('timeline')!=='0';
      return json(res,200,{summary:companionStore.summarizeDay({dateKey:dateParam,includeTimeline,growthStore:growth.store})});
    }catch(error){
      return json(res,400,{error:error?.message||'Unable to load activity summary'});
    }
  }
  if(p==='/api/desktop/activity/day'&&req.method==='DELETE'){
    if(!validDesktopMutation())return json(res,403,{error:'Invalid request origin'});
    try{
      const dateParam=url.searchParams.get('date')||null;
      if(dateParam&&!isValidDateKey(dateParam))return json(res,400,{error:'Invalid date parameter'});
      const deleted=companionStore.clearDay(dateParam);
      return json(res,200,{deleted});
    }catch(error){
      return json(res,400,{error:error?.message||'Unable to clear day activity'});
    }
  }
  const desktopActivityMatch=p.match(/^\/api\/desktop\/activity\/([0-9a-f-]{36})$/i);
  if(desktopActivityMatch&&req.method==='DELETE'){
    if(!validDesktopMutation())return json(res,403,{error:'Invalid request origin'});
    return companionStore.deleteSession(desktopActivityMatch[1])
      ?json(res,200,{deleted:true})
      :json(res,404,{error:'Activity session not found'});
  }
  if(p==='/api/desktop/workspace/recent'&&req.method==='GET'){
    if(!companionStore.allowLocalWorkspace)return json(res,403,{error:'Local workspace scanning is only available in desktop mode'});
    try{
      const hours=Number(url.searchParams.get('hours')||24);
      return json(res,200,companionStore.scanAuthorizedWorkspaces({hours}));
    }catch(error){
      return json(res,400,{error:error?.message||'Unable to scan authorized workspaces'});
    }
  }
  if(p==='/api/desktop/goal-plan/adopt'&&req.method==='POST'){
    if(!validDesktopMutation())return json(res,403,{error:'Invalid request origin'});
    let createdGoal=null;
    try{
      const payload=await body(req,32000);
      const title=typeof payload?.goal_title==='string'?payload.goal_title.trim().slice(0,120):'';
      if(!title)return json(res,400,{error:'goal_title is required'});
      const motivation=typeof payload?.motivation==='string'?payload.motivation.trim().slice(0,200):'';
      const firstStep=typeof payload?.today_first_step?.text==='string'?payload.today_first_step.text.trim().slice(0,180):'';
      const extraActions=Array.isArray(payload?.actions)
        ?payload.actions.filter(a=>typeof a==='string'&&a.trim()).map(a=>a.trim().slice(0,180)).slice(0,6)
        :[];
      const settings=companionStore.getSettings();
      const todayDate=formatDateKey(new Date(),settings.timezone);
      createdGoal=growth.store.apply(growth.store.prepare('create_goal',{text:title,...(motivation?{motivation}:{})})).record;
      const createdActions=[];
      const seen=new Set();
      if(firstStep){
        seen.add(firstStep);
        const rec=growth.store.apply(growth.store.prepare('create_action',{
          goal_id:createdGoal.id,
          text:firstStep,
          due_date:todayDate,
          pinned_today:true
        })).record;
        createdActions.push(rec);
      }
      for(const act of extraActions){
        if(seen.has(act))continue;
        seen.add(act);
        const rec=growth.store.apply(growth.store.prepare('create_action',{
          goal_id:createdGoal.id,
          text:act
        })).record;
        createdActions.push(rec);
      }
      return json(res,201,{goal:createdGoal,actions:createdActions});
    }catch(error){
      if(createdGoal?.id){
        try{growth.store.apply(growth.store.prepare('delete_item',{id:createdGoal.id}));}catch{}
      }
      return json(res,400,{error:error?.message||'Unable to adopt goal plan'});
    }
  }
  if(p==='/api/browser-bridge/status'&&req.method==='GET'){
    const allNames=capabilities.list().map(t=>t.name);
    const browserSet=new Set(BROWSER_CONTROL_TOOL_NAMES);
    const extDisabled=new Set(EXTENSION_DISABLED_TOOL_NAMES);
    const bridgeStatus=browserBridge.status();
    return json(res,200,{
      ...bridgeStatus,
      local_service_url:'http://'+host,
      desktop_mode:desktopMode,
      surfaces:{
        web:{
          browser_tools_enabled:false,
          tools:allNames.filter(n=>!browserSet.has(n))
        },
        desktop:{
          browser_tools_enabled:bridgeStatus.connected,
          local_fs_enabled:Boolean(runtime.localFs?.isActive?.()),
          tools:allNames.filter(n=>bridgeStatus.connected||!browserSet.has(n))
        },
        browser_extension:{
          browser_tools_enabled:true,
          browser_tools:[...BROWSER_CONTROL_TOOL_NAMES],
          disabled_tools:[...EXTENSION_DISABLED_TOOL_NAMES],
          tools:allNames.filter(n=>!extDisabled.has(n))
        }
      }
    });
  }
  if(p==='/api/browser-bridge/stream'&&req.method==='GET'){
    const requestedSessionId=(url.searchParams.get('session_id')||req.headers['x-becoming-bridge-session']||'').trim()||null;
    const requestedExtId=extId||(url.searchParams.get('extension_id')||'').trim()||null;
    const version=(url.searchParams.get('version')||'0.1.0').trim().slice(0,32);
    res.writeHead(200,{
      'Content-Type':'text/event-stream; charset=utf-8',
      'Cache-Control':'no-cache, no-transform',
      'Connection':'keep-alive',
      'X-Accel-Buffering':'no'
    });
    res.flushHeaders?.();
    const reg=browserBridge.registerSession({
      sessionId:requestedSessionId,
      extensionId:requestedExtId,
      version,
      send:(name,payload)=>{
        if(!res.destroyed&&!res.writableEnded)event(res,name,payload);
      }
    });
    event(res,'ready',{...reg,connected:true});
    // Auto-reload outdated unpacked extensions (>=0.2.0) once per cooldown window so updates apply seamlessly
    if(version!==EXPECTED_EXTENSION_VERSION&&version!=='0.1.0'){
      const reloadKey=requestedExtId||reg.session_id;
      const lastReloadAt=autoReloadCooldowns.get(reloadKey)||0;
      if(Date.now()-lastReloadAt>60000){
        autoReloadCooldowns.set(reloadKey,Date.now());
        setTimeout(()=>{
          if(!res.destroyed&&!res.writableEnded)event(res,'control',{type:'reload',reason:'version_upgrade',expected_version:EXPECTED_EXTENSION_VERSION});
        },400).unref?.();
      }
    }
    const ping=setInterval(()=>{
      if(!res.destroyed&&!res.writableEnded){
        try{event(res,'ping',{ts:Date.now()});}catch{}
      }
    },15000);
    ping.unref?.();
    let closed=false;
    const cleanup=()=>{
      if(closed)return;
      closed=true;
      clearInterval(ping);
      browserBridge.unregisterSession(reg.session_id,{reason:'disconnected'});
    };
    req.on('close',cleanup);
    res.on('close',cleanup);
    return;
  }
  if(p==='/api/browser-bridge/result'&&req.method==='POST'){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{
      const payload=await body(req,4_000_000);
      const outcome=browserBridge.submitResult({
        sessionId:typeof payload?.session_id==='string'?payload.session_id:null,
        commandId:payload?.command_id,
        ok:Boolean(payload?.ok),
        result:payload?.result??null,
        error:payload?.error??null
      });
      return json(res,200,outcome);
    }catch(error){
      return json(res,400,{error:error?.message||'Unable to process browser bridge result'});
    }
  }
  if(p==='/api/browser-bridge/state'&&req.method==='POST'){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{
      const payload=await body(req,64000);
      if(typeof payload?.session_id!=='string'||!payload.session_id)return json(res,400,{error:'session_id is required'});
      const session=browserBridge.updateState(payload.session_id,{
        activeTab:payload.active_tab,
        controlledTabIds:payload.controlled_tab_ids,
        humanTakeover:payload.human_takeover,
        takeoverReason:payload.takeover_reason
      });
      return json(res,200,{session});
    }catch(error){
      const msg=error?.message||'Unable to update bridge state';
      return json(res,msg==='Bridge session not found'?404:400,{error:msg});
    }
  }
  if(p==='/api/browser-bridge/takeover'&&req.method==='POST'){
    if(!validProductMutation())return json(res,403,{error:'Invalid request origin'});
    try{
      const payload=await body(req,16000);
      const session=browserBridge.setTakeover(
        typeof payload?.session_id==='string'?payload.session_id:null,
        Boolean(payload?.human_takeover),
        {reason:typeof payload?.reason==='string'?payload.reason:'user_takeover'}
      );
      return json(res,200,{session});
    }catch(error){
      const msg=error?.message||'Unable to toggle takeover state';
      return json(res,msg==='Bridge session not found'?404:400,{error:msg});
    }
  }
  if(req.method==='POST'&&p==='/api/chat/stream'){
    if((req.headers.origin!==expectedOrigin&&!isExtensionClient)||!req.headers['content-type']?.startsWith('application/json'))return json(res,403,{error:'Invalid request origin'});
    let input,requestId,context=null,selectedModel=null,chatStyle=null,reasoningEffort=null,fileIds=[],clientSurface=isExtensionClient?'browser_extension':'web',bridgeSessionId=null;
    try{
      const b=await body(req,5_000_000);input=typeof b.text==='string'?b.text:'';requestId=b.request_id;context=b.context??null;selectedModel=b.model??null;chatStyle=b.style??null;reasoningEffort=b.reasoning_effort??null;
      if(b.client_surface!==undefined&&b.client_surface!==null){
        clientSurface=normalizeClientSurface(b.client_surface);
      }
      if(b.bridge_session_id!==undefined&&b.bridge_session_id!==null){
        if(typeof b.bridge_session_id!=='string'||!/^[A-Za-z0-9_-]{8,80}$/.test(b.bridge_session_id))throw Error();
        bridgeSessionId=b.bridge_session_id;
      }
      if(b.file_ids!==undefined&&b.file_ids!==null){
        if(!Array.isArray(b.file_ids)||b.file_ids.length>MAX_ATTACHMENTS_PER_TURN)throw Error();
        for(const fid of b.file_ids){
          if(typeof fid!=='string'||!/^[0-9a-f-]{36}$/i.test(fid))throw Error();
        }
        fileIds=b.file_ids;
      }
      if((!input.trim()&&!fileIds.length)||input.length>96000||typeof requestId!=='string'||!/^[0-9a-f-]{36}$/i.test(requestId))throw Error();
      if(fileIds.length){
        fileStore.getMany(fileIds,conversationId);
      }
      if(selectedModel!==null&&(typeof selectedModel!=='string'||!/^[A-Za-z0-9._:/-]{1,128}$/.test(selectedModel)))throw Error();
      if(chatStyle!==null&&(typeof chatStyle!=='string'||!['warm','playful','direct','calm'].includes(chatStyle)))throw Error();
      if(reasoningEffort!==null&&(typeof reasoningEffort!=='string'||!['low','medium','high'].includes(reasoningEffort)))throw Error();
      if(context!==null){
        if(typeof context!=='object'||Array.isArray(context)||Object.keys(context).some(key=>!['instruction','data','disable_memory','disable_understanding'].includes(key)))throw Error();
        if(context.instruction!==undefined&&(typeof context.instruction!=='string'||context.instruction.length>6000))throw Error();
        if(context.data!==undefined&&(!context.data||typeof context.data!=='object'))throw Error();
        for(const key of ['disable_memory','disable_understanding'])if(context[key]!==undefined&&typeof context[key]!=='boolean')throw Error();
        if(Buffer.byteLength(JSON.stringify(context))>40000)throw Error();
      }
    }catch{return json(res,400,{error:'Invalid input'});}
    const controller=new AbortController();
    res.on('close',()=>{if(!res.writableEnded)controller.abort();});
    req.on('aborted',()=>controller.abort());
    res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no'});
    res.flushHeaders?.();
    const heartbeat=setInterval(()=>{
      if(!res.destroyed&&!res.writableEnded){
        try{res.write(': ping\n\n');}catch{}
      }
    },15000);
    heartbeat.unref?.();
    try{
      const turn=await agent.replyStream(input,conversationId,{signal:controller.signal,requestId,context,fileIds,model:selectedModel,style:chatStyle,reasoningEffort,clientSurface,bridgeSessionId,onToken:token=>event(res,'token',{text:token}),onReasoning:text=>event(res,'reasoning',{text}),onStatus:status=>event(res,'status',status)});
      if(!controller.signal.aborted){
        event(res,'done',{turn});
        try{
          pushService.emitInApp('conversation_sync',{conversation_id:conversationId,turn_id:turn.id,source_surface:clientSurface,created_at:turn.created_at});
        }catch{}
      }
    }catch(error){
      if(error?.name!=='AbortError')console.error('Chat stream failed:',error?.message||error);
      if(!controller.signal.aborted)event(res,'error',{message:error?.name==='AbortError'?'回复已停止':'暂时无法获取回复，请检查模型服务后重试'});
    }finally{
      clearInterval(heartbeat);
      if(!res.writableEnded)res.end();
    }
    return;
  }
  return json(res,404,{error:'Not found'});
  }catch(error){
    console.error('Unhandled request error:',error?.message||error);
    if(!res.headersSent)json(res,500,{error:'Internal server error'});
    else if(!res.writableEnded)res.end();
  }
});

server.listen(port,'127.0.0.1',()=>console.log('Becoming AI friend: http://'+host));

let shuttingDown=false;
function shutdown(){
  if(shuttingDown)return;
  shuttingDown=true;
  clearInterval(workerTimer);
  if(schedulerTimer)clearInterval(schedulerTimer);
  server.close(()=>{
    try{runtimeManager?.closeAll();}catch{}
    try{defaultRuntime?.close();}catch{}
    try{authStore?.close();}catch{}
    process.exit(0);
  });
  setTimeout(()=>{
    try{runtimeManager?.closeAll();}catch{}
    try{defaultRuntime?.close();}catch{}
    try{authStore?.close();}catch{}
    process.exit(0);
  },3000).unref();
}
process.on('SIGINT',shutdown);
process.on('SIGTERM',shutdown);
if(process.env.BECOMING_PARENT_STDIN_WATCHDOG==='1'){
  process.stdin.resume();
  process.stdin.on('end',shutdown);
  process.stdin.on('close',shutdown);
}
