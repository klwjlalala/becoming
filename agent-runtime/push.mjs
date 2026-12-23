import {createHash,randomUUID} from 'node:crypto';
import {lookup} from 'node:dns/promises';
import {isIP} from 'node:net';

export const PUSH_CHANNEL_KINDS=Object.freeze({
  feishu:'飞书机器人',
  wecom:'企业微信机器人',
  dingtalk:'钉钉机器人',
  bark:'Bark',
  serverchan:'Server酱',
  webhook:'通用 Webhook'
});
const VALID_KINDS=new Set(Object.keys(PUSH_CHANNEL_KINDS));
const VALID_DELIVERY_MODES=new Set(['smart_single','all_enabled']);
const TRACKING_PARAMS=/^(?:utm_[a-z0-9_]+|spm|from|isappinstalled|fbclid|gclid|ref|ref_src|source|share_token|vd_source|feature)$/i;
const CJK_STOP=/[的了在是我有和就不人都一个上也很到说要去你会着没有看好好吧呢吗呀啊哦嘛这那把被让给向从对为与及或而但并]/g;
const WORD_STOP=new Set(['the','and','for','with','from','that','this','are','was','were','have','has','will','about','into','over','after','new','news','update','today','最新','消息','新闻','动态','更新','提醒','定时','任务','今天','今日']);

function isPrivateIpv4(ip){
  const parts=ip.split('.').map(Number);
  if(parts.length!==4||parts.some(n=>!Number.isInteger(n)||n<0||n>255))return true;
  const [a,b]=parts;
  return a===0||a===10||a===127||(a===169&&b===254)||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||(a===100&&b>=64&&b<=127)||a>=224;
}
function isPrivateIp(ip){
  const version=isIP(ip);
  if(version===4)return isPrivateIpv4(ip);
  if(version===6){
    const lower=ip.toLowerCase();
    if(lower==='::1'||lower==='::')return true;
    if(lower.startsWith('::ffff:'))return isPrivateIpv4(lower.slice(7));
    if(lower.startsWith('fc')||lower.startsWith('fd')||lower.startsWith('fe8')||lower.startsWith('fe9')||lower.startsWith('fea')||lower.startsWith('feb'))return true;
    return false;
  }
  return true;
}

export async function validatePushEndpoint(rawUrl,{allowLoopback=false}={}){
  if(typeof rawUrl!=='string'||!rawUrl.trim()||rawUrl.trim().length>1024)throw Error('Push endpoint URL is required');
  let parsed;
  try{parsed=new URL(rawUrl.trim());}catch{throw Error('Invalid push endpoint URL');}
  if(parsed.username||parsed.password)throw Error('Push endpoint must not include embedded credentials');
  const host=parsed.hostname.toLowerCase();
  const isLoopback=host==='localhost'||host==='127.0.0.1'||host==='::1'||host==='[::1]';
  if(parsed.protocol==='http:'){
    if(!(allowLoopback&&isLoopback))throw Error('Push endpoint must use HTTPS');
  }else if(parsed.protocol!=='https:'){
    throw Error('Push endpoint must use HTTPS');
  }
  if(isLoopback){
    if(!allowLoopback)throw Error('Loopback push endpoints are not allowed');
    return parsed.href;
  }
  if(host.endsWith('.local')||host.endsWith('.internal'))throw Error('Private network push endpoints are not allowed');
  if(isIP(host)){
    if(isPrivateIp(host))throw Error('Private IP push endpoints are not allowed');
    return parsed.href;
  }
  let records;
  try{records=await lookup(host,{all:true});}catch{throw Error('Unable to resolve push endpoint host');}
  if(!records.length||records.some(r=>isPrivateIp(r.address)))throw Error('Push endpoint resolves to a private network address');
  return parsed.href;
}

export function maskEndpoint(endpoint){
  try{
    const u=new URL(endpoint);
    const segments=(u.pathname||'/').split('/').filter(Boolean);
    const maskedPath=segments.length
      ?'/'+segments.map((seg,idx)=>{
        if(idx<segments.length-1&&seg.length<=16)return seg;
        if(seg.length<=4)return '••••';
        return seg.slice(0,2)+'…'+seg.slice(-2);
      }).join('/')
      :'/';
    const maskedSearch=u.search?'?…':'';
    return `${u.protocol}//${u.host}${maskedPath}${maskedSearch}`;
  }catch{
    return '已配置';
  }
}

export function canonicalizeUrl(raw){
  if(typeof raw!=='string')return null;
  const trimmed=raw.trim().replace(/[),.;:!?\]>'"]+$/,'');
  try{
    const u=new URL(trimmed);
    if(u.protocol!=='http:'&&u.protocol!=='https:')return null;
    u.hash='';
    u.hostname=u.hostname.toLowerCase();
    for(const key of [...u.searchParams.keys()]){
      if(TRACKING_PARAMS.test(key))u.searchParams.delete(key);
    }
    u.searchParams.sort();
    let pathname=u.pathname.replace(/\/+$/,'')||'/';
    return `${u.protocol}//${u.host}${pathname}${u.search}`;
  }catch{
    return null;
  }
}

export function extractCanonicalUrls(text){
  if(typeof text!=='string'||!text)return [];
  const matches=text.match(/https?:\/\/[^\s<>()[\]"'`]+/gi)||[];
  const seen=new Set(),out=[];
  for(const raw of matches){
    const canon=canonicalizeUrl(raw);
    if(canon&&!seen.has(canon)){seen.add(canon);out.push(canon);}
  }
  return out;
}

export function sha256(text){
  return createHash('sha256').update(String(text||'')).digest('hex');
}

export function normalizeTextForHash(text){
  return String(text||'')
    .toLowerCase()
    .replace(/https?:\/\/[^\s)]+/gi,'')
    .replace(/[#*_`>\-\[\]()]/g,' ')
    .replace(/\s+/g,' ')
    .trim();
}

export function tokenizeTopic(text){
  const raw=String(text||'').toLowerCase().replace(/https?:\/\/[^\s)]+/gi,' ');
  const tokens=new Set();
  for(const word of raw.match(/[a-z0-9]{2,}/g)||[]){
    if(!WORD_STOP.has(word))tokens.add(word);
  }
  const cjkRuns=raw.replace(CJK_STOP,' ').match(/[\u3400-\u9fff]{2,}/g)||[];
  for(const run of cjkRuns){
    if(run.length<=2){
      if(!WORD_STOP.has(run))tokens.add(run);
    }else{
      for(let i=0;i<run.length-1;i++){
        const bg=run.slice(i,i+2);
        if(!WORD_STOP.has(bg))tokens.add(bg);
      }
    }
  }
  return tokens;
}

export function topicOverlapRatio(a,b){
  if(!a.size||!b.size)return 0;
  let shared=0;
  for(const t of a)if(b.has(t))shared++;
  return shared/Math.min(a.size,b.size);
}

export function extractReportItems(text,fallbackTitle=''){
  const raw=String(text||'').trim();
  const urls=extractCanonicalUrls(raw);
  const items=[];
  const seenFp=new Set();
  const pushItem=({url=null,title='',summary=''})=>{
    const cleanTitle=String(title||'').replace(/^[\s\-*+\d.、#]+/,'').replace(/\*\*/g,'').trim().slice(0,120);
    const cleanSummary=String(summary||cleanTitle).replace(/\s+/g,' ').trim().slice(0,220);
    if(!url&&cleanTitle.length<6)return;
    const fp=url?'url:'+sha256(url):'topic:'+sha256(normalizeTextForHash(cleanTitle));
    if(seenFp.has(fp))return;
    seenFp.add(fp);
    items.push({fingerprint:fp,canonical_url:url,title:cleanTitle||url,summary:cleanSummary||cleanTitle||url});
  };

  // Extract markdown links [title](url)
  const linkRe=/\[([^\]]{2,140})\]\((https?:\/\/[^)\s]+)\)/g;
  let m;
  const linkedUrls=new Set();
  while((m=linkRe.exec(raw))){
    const canon=canonicalizeUrl(m[2]);
    if(canon){linkedUrls.add(canon);pushItem({url:canon,title:m[1]});}
  }
  for(const url of urls){
    if(!linkedUrls.has(url))pushItem({url,title:fallbackTitle||url});
  }

  // Extract bullet / numbered headline points if no URLs or as supplemental topic items
  const lines=raw.split('\n').map(l=>l.trim()).filter(Boolean);
  for(const line of lines){
    if(/^(?:[-*+]\s+|\d+[.、]\s+|#{2,4}\s+)/.test(line)){
      const stripped=line
        .replace(/^(?:[-*+]\s+|\d+[.、]\s+|#{2,4}\s+)/,'')
        .replace(/\[([^\]]+)\]\([^)]+\)/g,'$1')
        .replace(/https?:\/\/\S+/g,'')
        .replace(/[*_`]/g,'')
        .trim();
      if(stripped.length>=8){
        const colonIdx=stripped.search(/[：:]/);
        const headline=colonIdx>=4&&colonIdx<=45?stripped.slice(0,colonIdx):stripped.slice(0,60);
        pushItem({title:headline,summary:stripped});
      }
      if(items.length>=12)break;
    }
  }

  if(!items.length&&raw.length>=12){
    const firstLine=lines[0]?.replace(/[*_`#]/g,'').trim().slice(0,80)||fallbackTitle||'推送内容';
    pushItem({title:firstLine,summary:raw.slice(0,220)});
  }
  return items;
}

export function buildChannelPayload(kind,{title,body,items=[],taskId=null,sentAt=new Date().toISOString()}){
  const cleanTitle=String(title||'Becoming 主动推送').trim().slice(0,120);
  const cleanBody=String(body||'').trim().slice(0,3800);
  if(kind==='feishu'){
    return {
      msg_type:'text',
      content:{text:`【${cleanTitle}】\n\n${cleanBody}`}
    };
  }
  if(kind==='wecom'){
    return {
      msg_type:'markdown',
      markdown:{content:`### ${cleanTitle}\n${cleanBody}`}
    };
  }
  if(kind==='dingtalk'){
    return {
      msg_type:'markdown',
      markdown:{title:cleanTitle,text:`### ${cleanTitle}\n\n${cleanBody}`}
    };
  }
  if(kind==='bark'){
    return {
      title:cleanTitle,
      body:cleanBody.slice(0,1200),
      group:'Becoming'
    };
  }
  if(kind==='serverchan'){
    return {
      title:cleanTitle,
      desp:cleanBody
    };
  }
  return {
    event:'becoming.proactive_push',
    title:cleanTitle,
    content:cleanBody,
    items:items.map(({title:t,canonical_url,summary})=>({title:t,url:canonical_url,summary})),
    task_id:taskId,
    sent_at:sentAt
  };
}

export class PushService{
  constructor(store,{fetchImpl=fetch,allowLoopback=false,presenceTtlMs=45_000,dedupWindowDays=14}={}){
    if(!store||!store.db)throw Error('PushService requires store');
    this.store=store;
    this.db=store.db;
    this.fetchImpl=fetchImpl;
    this.allowLoopback=Boolean(allowLoopback);
    this.presenceTtlMs=presenceTtlMs;
    this.dedupWindowDays=dedupWindowDays;
    this._clients=new Set();
    this._presence=new Map();
    this._initSchema();
  }

  _initSchema(){
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS push_channels(
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        priority INTEGER NOT NULL DEFAULT 10,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS push_settings(
        id INTEGER PRIMARY KEY CHECK(id=1),
        delivery_mode TEXT NOT NULL DEFAULT 'smart_single',
        skip_external_when_online INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS push_known_items(
        id TEXT PRIMARY KEY,
        fingerprint TEXT NOT NULL,
        canonical_url TEXT,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        source_kind TEXT NOT NULL,
        source_id TEXT,
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS push_known_items_fp_idx
        ON push_known_items(fingerprint);
      CREATE INDEX IF NOT EXISTS push_known_items_seen_idx
        ON push_known_items(last_seen_at DESC);
      CREATE TABLE IF NOT EXISTS push_deliveries(
        id TEXT PRIMARY KEY,
        content_hash TEXT NOT NULL,
        task_id TEXT,
        run_id TEXT,
        channel_id TEXT NOT NULL,
        channel_name TEXT NOT NULL,
        channel_kind TEXT NOT NULL,
        status TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS push_deliveries_hash_idx
        ON push_deliveries(content_hash, channel_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS push_deliveries_recent_idx
        ON push_deliveries(created_at DESC);
    `);
    const existing=this.db.prepare('SELECT id FROM push_settings WHERE id=1').get();
    if(!existing){
      this.db.prepare('INSERT INTO push_settings(id,delivery_mode,skip_external_when_online,updated_at) VALUES(1,?,?,?)')
        .run('smart_single',1,new Date().toISOString());
    }
  }

  // ---- Presence & In-App SSE Event Bus (no Browser Notification API) ----
  registerClient(listener,{activeInChat=false,conversationId='default',clientId=null}={}){
    const id=clientId||randomUUID();
    const entry={id,listener,activeInChat:Boolean(activeInChat),conversationId:conversationId||'default',lastSeen:Date.now()};
    this._clients.add(entry);
    this._presence.set(id,{activeInChat:entry.activeInChat,conversationId:entry.conversationId,lastSeen:entry.lastSeen});
    return ()=>{
      this._clients.delete(entry);
      this._presence.delete(id);
    };
  }

  recordPresence(clientId,{activeInChat=false,conversationId='default',now=Date.now()}={}){
    const id=typeof clientId==='string'&&clientId.trim()?clientId.trim().slice(0,80):'default-tab';
    const next={activeInChat:Boolean(activeInChat),conversationId:conversationId||'default',lastSeen:now};
    this._presence.set(id,next);
    for(const client of this._clients){
      if(client.id===id){
        client.activeInChat=next.activeInChat;
        client.conversationId=next.conversationId;
        client.lastSeen=now;
      }
    }
    this._prunePresence(now);
  }

  _prunePresence(now=Date.now()){
    for(const [id,info] of this._presence.entries()){
      if(now-info.lastSeen>this.presenceTtlMs)this._presence.delete(id);
    }
  }

  isActivelyInChat(conversationId='default',now=Date.now()){
    this._prunePresence(now);
    for(const info of this._presence.values()){
      if(info.activeInChat&&(!conversationId||info.conversationId===conversationId))return true;
    }
    return false;
  }

  emitInApp(eventName,payload){
    let delivered=0;
    for(const client of this._clients){
      try{client.listener(eventName,payload);delivered++;}catch{}
    }
    return delivered;
  }

  // ---- Settings & Channels CRUD ----
  getSettings(){
    const row=this.db.prepare('SELECT delivery_mode,skip_external_when_online,updated_at FROM push_settings WHERE id=1').get();
    return {
      delivery_mode:VALID_DELIVERY_MODES.has(row?.delivery_mode)?row.delivery_mode:'smart_single',
      skip_external_when_online:row?Boolean(row.skip_external_when_online):true,
      updated_at:row?.updated_at||new Date().toISOString()
    };
  }

  updateSettings(input={}){
    if(!input||typeof input!=='object'||Array.isArray(input))throw Error('Invalid push settings');
    const allowed=new Set(['delivery_mode','skip_external_when_online']);
    if(Object.keys(input).some(k=>!allowed.has(k)))throw Error('Unexpected push settings field');
    const current=this.getSettings();
    const deliveryMode=input.delivery_mode!==undefined?input.delivery_mode:current.delivery_mode;
    if(!VALID_DELIVERY_MODES.has(deliveryMode))throw Error('Invalid delivery_mode');
    const skipOnline=input.skip_external_when_online!==undefined?Boolean(input.skip_external_when_online):current.skip_external_when_online;
    const now=new Date().toISOString();
    this.db.prepare('UPDATE push_settings SET delivery_mode=?,skip_external_when_online=?,updated_at=? WHERE id=1')
      .run(deliveryMode,skipOnline?1:0,now);
    return this.getSettings();
  }

  _hydrateChannel(row,{includeEndpoint=false}={}){
    if(!row)return null;
    const base={
      id:row.id,
      name:row.name,
      kind:row.kind,
      kind_label:PUSH_CHANNEL_KINDS[row.kind]||row.kind,
      endpoint_masked:maskEndpoint(row.endpoint),
      enabled:Boolean(row.enabled),
      priority:Number(row.priority),
      created_at:row.created_at,
      updated_at:row.updated_at
    };
    if(includeEndpoint)base.endpoint=row.endpoint;
    return base;
  }

  listChannels({includeEndpoint=false}={}){
    return this.db.prepare('SELECT * FROM push_channels ORDER BY priority ASC, created_at ASC')
      .all()
      .map(row=>this._hydrateChannel(row,{includeEndpoint}));
  }

  getChannel(id,{includeEndpoint=false}={}){
    if(typeof id!=='string'||!id.trim())return null;
    const row=this.db.prepare('SELECT * FROM push_channels WHERE id=?').get(id.trim());
    return this._hydrateChannel(row,{includeEndpoint});
  }

  async createChannel(input){
    if(!input||typeof input!=='object'||Array.isArray(input))throw Error('Invalid channel input');
    const allowed=new Set(['name','kind','endpoint','enabled','priority']);
    if(Object.keys(input).some(k=>!allowed.has(k)))throw Error('Unexpected channel field');
    const name=typeof input.name==='string'?input.name.trim():'';
    if(!name||name.length>60)throw Error('Channel name must be 1..60 characters');
    const kind=typeof input.kind==='string'?input.kind.trim():'';
    if(!VALID_KINDS.has(kind))throw Error('Invalid push channel kind');
    const endpoint=await validatePushEndpoint(input.endpoint,{allowLoopback:this.allowLoopback});
    const enabled=input.enabled===undefined?true:Boolean(input.enabled);
    const priority=input.priority===undefined?10:Number(input.priority);
    if(!Number.isSafeInteger(priority)||priority<1||priority>999)throw Error('Channel priority must be 1..999');
    const id=randomUUID(),now=new Date().toISOString();
    this.db.prepare(`INSERT INTO push_channels(id,name,kind,endpoint,enabled,priority,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?)`).run(id,name,kind,endpoint,enabled?1:0,priority,now,now);
    return this.getChannel(id);
  }

  async updateChannel(id,patch){
    const existing=this.getChannel(id,{includeEndpoint:true});
    if(!existing)throw Error('Push channel not found');
    if(!patch||typeof patch!=='object'||Array.isArray(patch))throw Error('Invalid channel patch');
    const allowed=new Set(['name','kind','endpoint','enabled','priority']);
    if(!Object.keys(patch).length||Object.keys(patch).some(k=>!allowed.has(k)))throw Error('Unexpected channel field');
    const name=patch.name!==undefined?String(patch.name||'').trim():existing.name;
    if(!name||name.length>60)throw Error('Channel name must be 1..60 characters');
    const kind=patch.kind!==undefined?String(patch.kind||'').trim():existing.kind;
    if(!VALID_KINDS.has(kind))throw Error('Invalid push channel kind');
    const endpoint=patch.endpoint!==undefined?await validatePushEndpoint(patch.endpoint,{allowLoopback:this.allowLoopback}):existing.endpoint;
    const enabled=patch.enabled!==undefined?Boolean(patch.enabled):existing.enabled;
    const priority=patch.priority!==undefined?Number(patch.priority):existing.priority;
    if(!Number.isSafeInteger(priority)||priority<1||priority>999)throw Error('Channel priority must be 1..999');
    const now=new Date().toISOString();
    this.db.prepare('UPDATE push_channels SET name=?,kind=?,endpoint=?,enabled=?,priority=?,updated_at=? WHERE id=?')
      .run(name,kind,endpoint,enabled?1:0,priority,now,existing.id);
    return this.getChannel(existing.id);
  }

  deleteChannel(id){
    if(typeof id!=='string'||!id.trim())return false;
    return this.db.prepare('DELETE FROM push_channels WHERE id=?').run(id.trim()).changes>0;
  }

  async testChannel(id){
    const channel=this.getChannel(id,{includeEndpoint:true});
    if(!channel)throw Error('Push channel not found');
    const result=await this._sendToChannel(channel,{
      title:'Becoming 推送测试',
      body:'这条消息来自 Becoming 主动推送测试。通道已连通，后续将按你的防重规则送达重要提醒与新动态。'
    });
    return {channel:this.getChannel(id),...result};
  }

  // ---- Unified Knowledge Ledger & Deduplication ----
  recordKnownItems(items,{sourceKind='scheduled_push',sourceId=null,now=Date.now()}={}){
    if(!Array.isArray(items)||!items.length)return 0;
    const ts=new Date(now).toISOString();
    let count=0;
    const stmt=this.db.prepare(`
      INSERT INTO push_known_items(id,fingerprint,canonical_url,title,summary,source_kind,source_id,first_seen_at,last_seen_at)
      VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT(fingerprint) DO UPDATE SET last_seen_at=excluded.last_seen_at
    `);
    this.store.transaction(()=>{
      for(const item of items){
        if(!item?.fingerprint||!item?.title)continue;
        stmt.run(randomUUID(),item.fingerprint,item.canonical_url||null,String(item.title).slice(0,120),String(item.summary||item.title).slice(0,220),sourceKind,sourceId||null,ts,ts);
        count++;
      }
    });
    return count;
  }

  ingestChatTurn({userText='',assistantText='',turnId=null,now=Date.now()}={}){
    // Passively capture URLs discussed in chat so monitoring tasks don't re-notify about articles the user already saw
    const urls=extractCanonicalUrls(`${userText}\n${assistantText}`);
    if(!urls.length)return 0;
    const items=urls.map(url=>({
      fingerprint:'url:'+sha256(url),
      canonical_url:url,
      title:url,
      summary:String(userText||assistantText).replace(/\s+/g,' ').trim().slice(0,180)
    }));
    return this.recordKnownItems(items,{sourceKind:'chat_turn',sourceId:turnId,now});
  }

  listKnownItems({limit=40,windowDays=null,now=Date.now()}={}){
    const days=windowDays??this.dedupWindowDays;
    const cutoff=new Date(now-days*86400_000).toISOString();
    return this.db.prepare('SELECT * FROM push_known_items WHERE last_seen_at>=? ORDER BY last_seen_at DESC LIMIT ?')
      .all(cutoff,Math.max(1,Math.min(200,Number(limit)||40)));
  }

  listDeliveries({limit=30}={}){
    return this.db.prepare('SELECT * FROM push_deliveries ORDER BY created_at DESC LIMIT ?')
      .all(Math.max(1,Math.min(100,Number(limit)||30)));
  }

  knownContextBlock(conversationId='default',{archiveStore=null,now=Date.now()}={}){
    const known=this.listKnownItems({limit:30,now});
    const recentTurns=this.store.history(6,conversationId);
    const chatUrls=new Set();
    for(const t of recentTurns){
      for(const u of extractCanonicalUrls(`${t.user||''}\n${t.assistant||''}`))chatUrls.add(u);
    }
    const lines=[];
    for(const item of known.slice(0,24)){
      const urlPart=item.canonical_url?` (${item.canonical_url})`:'';
      lines.push(`- ${item.title}${urlPart}`);
    }
    for(const u of [...chatUrls].slice(0,8)){
      if(!known.some(k=>k.canonical_url===u))lines.push(`- 对话中已提及链接：${u}`);
    }
    if(archiveStore){
      try{
        const cards=archiveStore.list(conversationId,{limit:8});
        for(const c of cards)lines.push(`- 已归档成果「${c.title}」：${c.summary}`);
      }catch{}
    }
    if(!lines.length)return '';
    return '【用户已知内容（全局去重基线，严禁重复播报）】\n以下新闻、链接或要点用户已通过站内对话、其他定时任务或外部渠道获知；若本轮检索结果与它们重复，必须过滤掉，不要再次通知用户：\n'+lines.join('\n');
  }

  evaluateDuplicate({title='',body='',taskId=null,now=Date.now()}={}){
    const normalized=normalizeTextForHash(body);
    const contentHash=sha256(`${normalizeTextForHash(title)}|${normalized}`);
    const cutoff24h=new Date(now-86400_000).toISOString();
    const priorDelivery=this.db.prepare(
      "SELECT id,channel_name,created_at FROM push_deliveries WHERE content_hash=? AND status='delivered' AND created_at>=? LIMIT 1"
    ).get(contentHash,cutoff24h);
    const extracted=extractReportItems(body,title);
    if(priorDelivery){
      return {duplicate:true,reason:'same_content_already_delivered',contentHash,items:extracted,novelItems:[],priorChannel:priorDelivery.channel_name};
    }

    const known=this.listKnownItems({limit:120,now});
    if(!known.length||!extracted.length){
      return {duplicate:false,reason:null,contentHash,items:extracted,novelItems:extracted};
    }

    const knownUrlSet=new Set(known.map(k=>k.canonical_url).filter(Boolean));
    const knownFpSet=new Set(known.map(k=>k.fingerprint));
    const knownTokenSets=known.map(k=>tokenizeTopic(`${k.title} ${k.summary}`));

    const novelItems=[];
    let matchedCount=0;
    for(const item of extracted){
      if(knownFpSet.has(item.fingerprint)||(item.canonical_url&&knownUrlSet.has(item.canonical_url))){
        matchedCount++;
        continue;
      }
      const itemTokens=tokenizeTopic(`${item.title} ${item.summary}`);
      const nearDup=itemTokens.size>=4&&knownTokenSets.some(kt=>kt.size>=4&&topicOverlapRatio(itemTokens,kt)>=0.72);
      if(nearDup){
        matchedCount++;
        continue;
      }
      novelItems.push(item);
    }

    // If every extracted item was already known to the user across any task/channel/chat, treat as duplicate
    if(matchedCount>0&&novelItems.length===0){
      return {duplicate:true,reason:'all_items_already_known',contentHash,items:extracted,novelItems:[]};
    }
    return {duplicate:false,reason:null,contentHash,items:extracted,novelItems};
  }

  _recordDelivery({contentHash,taskId=null,runId=null,channelId,channelName,channelKind,status,detail='',now=Date.now()}){
    const id=randomUUID();
    const ts=new Date(now).toISOString();
    this.db.prepare(`INSERT INTO push_deliveries(id,content_hash,task_id,run_id,channel_id,channel_name,channel_kind,status,detail,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(id,contentHash,taskId,runId,channelId,channelName,channelKind,status,String(detail||'').slice(0,300),ts);
    return {id,content_hash:contentHash,channel_id:channelId,channel_name:channelName,channel_kind:channelKind,status,detail,created_at:ts};
  }

  async _sendToChannel(channel,{title,body,items=[],taskId=null}){
    const safeUrl=await validatePushEndpoint(channel.endpoint,{allowLoopback:this.allowLoopback});
    const payload=buildChannelPayload(channel.kind,{title,body,items,taskId});
    const response=await this.fetchImpl(safeUrl,{
      method:'POST',
      headers:{'Content-Type':'application/json','User-Agent':'Becoming-Push/1.0'},
      body:JSON.stringify(payload),
      redirect:'error',
      signal:AbortSignal.timeout(10_000)
    });
    const raw=await response.text().catch(()=>'');
    if(!response.ok){
      throw Error(`HTTP ${response.status}${raw?': '+raw.slice(0,160):''}`);
    }
    // Check common China webhook app-level error codes (Feishu/WeCom/DingTalk/Bark return HTTP 200 with nonzero code/errcode)
    if(raw){
      try{
        const json=JSON.parse(raw);
        if(typeof json?.code==='number'&&json.code!==0&&json.code!==200)throw Error(json.msg||json.message||`code ${json.code}`);
        if(typeof json?.errcode==='number'&&json.errcode!==0)throw Error(json.errmsg||`errcode ${json.errcode}`);
      }catch(err){
        if(err instanceof SyntaxError){/* non-JSON 2xx is fine */}
        else throw err;
      }
    }
    return {ok:true,status:response.status};
  }

  async dispatchProactivePush({task,runId=null,turn=null,title,body,allowDuplicate=false,pushExternal=true,now=Date.now()}={}){
    const conversationId=task?.conversation_id||'default';
    const taskId=task?.id||null;
    const dedup=this.evaluateDuplicate({title,body,taskId,now});
    const receipts=[];

    if(!allowDuplicate&&dedup.duplicate){
      receipts.push(this._recordDelivery({
        contentHash:dedup.contentHash,taskId,runId,
        channelId:'dedup',channelName:'全局防重',channelKind:'system',
        status:'skipped_duplicate',detail:dedup.reason==='same_content_already_delivered'?`24小时内已通过「${dedup.priorChannel}」送达相同内容`:'本轮要点与用户已知内容重复，已自动拦截',now
      }));
      return {delivered:false,skipped_duplicate:true,reason:dedup.reason,content_hash:dedup.contentHash,receipts};
    }

    // 1. Always deliver in-app via live SSE stream (NO browser system notifications)
    const connectedCount=this.emitInApp('proactive_message',{
      task_id:taskId,
      task_name:task?.name||title,
      conversation_id:conversationId,
      turn,
      created_at:new Date(now).toISOString()
    });
    const activelyInChat=this.isActivelyInChat(conversationId,now);
    if(activelyInChat||connectedCount>0){
      receipts.push(this._recordDelivery({
        contentHash:dedup.contentHash,taskId,runId,
        channelId:'in_app',channelName:'站内实时消息',channelKind:'in_app',
        status:'delivered',detail:activelyInChat?'用户正在站内聊天中，已实时送达':'已推送至站内页面未读提示',now
      }));
    }

    // Record newly reported items into unified known-knowledge ledger immediately
    this.recordKnownItems(dedup.novelItems.length?dedup.novelItems:dedup.items,{
      sourceKind:'scheduled_push',sourceId:taskId||runId,now
    });

    // 2. External channel routing with anti-repeat cross-channel policy
    const settings=this.getSettings();
    const enabledChannels=pushExternal?this.listChannels({includeEndpoint:true}).filter(c=>c.enabled):[];
    if(!pushExternal||!enabledChannels.length){
      return {delivered:true,skipped_duplicate:false,content_hash:dedup.contentHash,in_app_clients:connectedCount,receipts};
    }

    if(settings.skip_external_when_online&&activelyInChat){
      receipts.push(this._recordDelivery({
        contentHash:dedup.contentHash,taskId,runId,
        channelId:'external_guard',channelName:'跨渠道防重',channelKind:'system',
        status:'skipped_online',detail:'用户当前正在站内聊天中，跳过外部渠道重复推送',now
      }));
      return {delivered:true,skipped_duplicate:false,skipped_external_online:true,content_hash:dedup.contentHash,in_app_clients:connectedCount,receipts};
    }

    const cutoff24h=new Date(now-86400_000).toISOString();
    let externalSucceeded=0;
    for(const channel of enabledChannels){
      if(settings.delivery_mode==='smart_single'&&externalSucceeded>0){
        receipts.push(this._recordDelivery({
          contentHash:dedup.contentHash,taskId,runId,
          channelId:channel.id,channelName:channel.name,channelKind:channel.kind,
          status:'skipped_already_delivered',detail:'智能单通道模式：已由更高优先级渠道成功送达，避免多渠道重复通知',now
        }));
        continue;
      }
      // Channel-level idempotency check
      const alreadySentToChannel=this.db.prepare(
        "SELECT id FROM push_deliveries WHERE content_hash=? AND channel_id=? AND status='delivered' AND created_at>=? LIMIT 1"
      ).get(dedup.contentHash,channel.id,cutoff24h);
      if(alreadySentToChannel){
        receipts.push(this._recordDelivery({
          contentHash:dedup.contentHash,taskId,runId,
          channelId:channel.id,channelName:channel.name,channelKind:channel.kind,
          status:'skipped_duplicate',detail:'该渠道 24 小时内已送达过相同内容',now
        }));
        externalSucceeded++;
        continue;
      }
      try{
        await this._sendToChannel(channel,{title,body,items:dedup.novelItems.length?dedup.novelItems:dedup.items,taskId});
        externalSucceeded++;
        receipts.push(this._recordDelivery({
          contentHash:dedup.contentHash,taskId,runId,
          channelId:channel.id,channelName:channel.name,channelKind:channel.kind,
          status:'delivered',detail:'外部渠道送达成功',now
        }));
      }catch(error){
        receipts.push(this._recordDelivery({
          contentHash:dedup.contentHash,taskId,runId,
          channelId:channel.id,channelName:channel.name,channelKind:channel.kind,
          status:'failed',detail:error?.message||'推送失败',now
        }));
      }
    }

    return {
      delivered:externalSucceeded>0||connectedCount>0,
      external_delivered:externalSucceeded,
      skipped_duplicate:false,
      content_hash:dedup.contentHash,
      in_app_clients:connectedCount,
      receipts
    };
  }

  registerCapabilities(registry){
    if(!registry)throw Error('Capability registry is required');
    registry.register({
      name:'push_channels_status',
      description:'View the user push notification settings (delivery mode, online skip rule), configured external push channels (with masked URLs), and recent push delivery/dedup logs. Does NOT expose raw webhook secrets.',
      category:'schedule',
      keywords:['推送渠道','主动推送','飞书','企业微信','钉钉','Bark','Server酱','Webhook','去重','push','channels','notify'],
      parameters:{type:'object',properties:{},additionalProperties:false},
      handler:()=>({
        settings:this.getSettings(),
        channels:this.listChannels({includeEndpoint:false}),
        recent_deliveries:this.listDeliveries({limit:10}),
        known_items_count:this.listKnownItems({limit:200}).length
      })
    });
    return registry;
  }
}
