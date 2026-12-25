import {randomUUID} from 'node:crypto';

export const VALID_CLIENT_SURFACES=new Set(['web','desktop','browser_extension']);
export const EXPECTED_EXTENSION_VERSION='0.3.1';

export const BROWSER_CONTROL_TOOL_NAMES=[
  'browser_list_tabs',
  'browser_open_tab',
  'browser_switch_tab',
  'browser_go_back',
  'browser_observe_page',
  'browser_click',
  'browser_type',
  'browser_press_key',
  'browser_scroll',
  'browser_wait',
  'browser_close_tab'
];

export const EXTENSION_DISABLED_TOOL_NAMES=[
  'local_list_dir',
  'local_find_files',
  'local_read_file',
  'local_write_file',
  'local_edit_file',
  'workspace_recent_work',
  'concept_diagram_create',
  'card_grid_create',
  'action_card_create',
  'chart_create',
  'diagram_create',
  'image_generate',
  'goal_execution_plan'
];

const SAFE_SESSION_ID=/^[A-Za-z0-9_-]{8,80}$/;
const SAFE_EXTENSION_ID=/^[a-p]{32}$/;
const MUTATING_ACTIONS=new Set(['open_tab','switch_tab','go_back','click','type','press_key','scroll','close_tab']);

export function normalizeClientSurface(value){
  if(value===null||value===undefined||value==='')return 'web';
  if(typeof value!=='string'||!VALID_CLIENT_SURFACES.has(value))throw Error('Invalid client_surface');
  return value;
}

export function validateBrowserNavigationUrl(rawUrl){
  if(typeof rawUrl!=='string'||!rawUrl.trim()||rawUrl.length>2048){
    throw Error('URL must be a non-empty string up to 2048 characters');
  }
  let parsed;
  try{
    parsed=new URL(rawUrl.trim());
  }catch{
    throw Error('Invalid URL format');
  }
  if(parsed.protocol!=='http:'&&parsed.protocol!=='https:'){
    throw Error(`Blocked URL scheme "${parsed.protocol}": only http:// and https:// are allowed`);
  }
  if(parsed.username||parsed.password){
    throw Error('URLs with embedded credentials are not allowed');
  }
  return parsed.toString();
}

export class BrowserBridgeService{
  constructor({commandTimeoutMs=25000,maxSessions=8}={}){
    this.commandTimeoutMs=commandTimeoutMs;
    this.maxSessions=maxSessions;
    this.sessions=new Map();
    this.pending=new Map();
    this.recentEvents=[];
  }

  _recordEvent(entry){
    this.recentEvents.push({at:new Date().toISOString(),...entry});
    if(this.recentEvents.length>60)this.recentEvents.splice(0,this.recentEvents.length-60);
  }

  registerSession({sessionId=null,extensionId=null,version='0.1.0',send}){
    if(typeof send!=='function')throw Error('Bridge session requires a send callback');
    const id=typeof sessionId==='string'&&SAFE_SESSION_ID.test(sessionId)?sessionId:`ext_${randomUUID().replace(/-/g,'').slice(0,16)}`;
    const cleanExtId=typeof extensionId==='string'&&SAFE_EXTENSION_ID.test(extensionId)?extensionId:null;
    const cleanVersion=typeof version==='string'&&version.trim()?version.trim().slice(0,32):'0.1.0';

    if(this.sessions.has(id)){
      this.unregisterSession(id,{reason:'replaced'});
    }
    while(this.sessions.size>=this.maxSessions){
      let oldestId=null,oldestAt=Infinity;
      for(const [sid,rec] of this.sessions.entries()){
        if(rec.lastSeenAt<oldestAt){oldestAt=rec.lastSeenAt;oldestId=sid;}
      }
      if(!oldestId)break;
      this.unregisterSession(oldestId,{reason:'evicted'});
    }

    const now=Date.now();
    const record={
      sessionId:id,
      extensionId:cleanExtId,
      version:cleanVersion,
      connectedAt:now,
      lastSeenAt:now,
      activeTab:null,
      controlledTabIds:[],
      humanTakeover:false,
      takeoverReason:null,
      send
    };
    this.sessions.set(id,record);
    this._recordEvent({type:'connected',session_id:id,extension_id:cleanExtId,version:cleanVersion});
    return {
      session_id:id,
      extension_id:cleanExtId,
      version:cleanVersion,
      connected_at:new Date(now).toISOString()
    };
  }

  unregisterSession(sessionId,{reason='disconnected'}={}){
    const rec=this.sessions.get(sessionId);
    if(!rec)return false;
    this.sessions.delete(sessionId);
    for(const [cmdId,item] of [...this.pending.entries()]){
      if(item.sessionId!==sessionId)continue;
      clearTimeout(item.timer);
      this.pending.delete(cmdId);
      item.reject(Error(`extension_${reason}`));
    }
    this._recordEvent({type:'disconnected',session_id:sessionId,reason});
    return true;
  }

  updateState(sessionId,{activeTab,controlledTabIds,humanTakeover,takeoverReason}={}){
    const rec=this.sessions.get(sessionId);
    if(!rec)throw Error('Bridge session not found');
    rec.lastSeenAt=Date.now();
    if(activeTab!==undefined){
      if(activeTab===null){
        rec.activeTab=null;
      }else if(activeTab&&typeof activeTab==='object'&&!Array.isArray(activeTab)){
        rec.activeTab={
          id:Number.isSafeInteger(activeTab.id)?activeTab.id:null,
          title:typeof activeTab.title==='string'?activeTab.title.slice(0,200):'',
          url:typeof activeTab.url==='string'?activeTab.url.slice(0,1000):''
        };
      }
    }
    if(Array.isArray(controlledTabIds)){
      rec.controlledTabIds=controlledTabIds.filter(n=>Number.isSafeInteger(n)).slice(0,32);
    }
    if(typeof humanTakeover==='boolean'){
      const changed=rec.humanTakeover!==humanTakeover;
      rec.humanTakeover=humanTakeover;
      rec.takeoverReason=humanTakeover?(typeof takeoverReason==='string'?takeoverReason.slice(0,120):'user_takeover'):null;
      if(changed){
        this._recordEvent({type:humanTakeover?'human_takeover':'agent_resumed',session_id:sessionId,reason:rec.takeoverReason});
      }
    }
    return this._publicSession(rec);
  }

  setTakeover(sessionId,humanTakeover,{reason='user_takeover'}={}){
    const targetId=sessionId||this._resolveSessionId(null);
    if(!targetId||!this.sessions.has(targetId))throw Error('Bridge session not found');
    const updated=this.updateState(targetId,{humanTakeover:Boolean(humanTakeover),takeoverReason:reason});
    const rec=this.sessions.get(targetId);
    if(rec){
      try{
        rec.send('control',{type:humanTakeover?'takeover':'resume',session_id:targetId,reason:updated.takeover_reason});
      }catch{}
    }
    if(humanTakeover){
      for(const [cmdId,item] of [...this.pending.entries()]){
        if(item.sessionId!==targetId||!MUTATING_ACTIONS.has(item.action))continue;
        clearTimeout(item.timer);
        this.pending.delete(cmdId);
        item.reject(Error('human_takeover_active: 用户已接管浏览器控制权'));
      }
    }
    return updated;
  }

  notifyTaskLifecycle(sessionId,phase,{conversationId='default',tool=null}={}){
    const targetId=this._resolveSessionId(sessionId);
    if(!targetId)return false;
    const rec=this.sessions.get(targetId);
    if(!rec)return false;
    try{
      rec.send('control',{type:phase,session_id:targetId,conversation_id:conversationId,tool});
      return true;
    }catch{
      return false;
    }
  }

  isConnected(sessionId=null){
    return Boolean(this._resolveSessionId(sessionId));
  }

  _resolveSessionId(preferredSessionId=null){
    if(preferredSessionId){
      return this.sessions.has(preferredSessionId)?preferredSessionId:null;
    }
    let bestId=null,bestSeen=-1;
    for(const [sid,rec] of this.sessions.entries()){
      if(rec.lastSeenAt>bestSeen){bestSeen=rec.lastSeenAt;bestId=sid;}
    }
    return bestId;
  }

  _publicSession(rec){
    return {
      session_id:rec.sessionId,
      extension_id:rec.extensionId,
      version:rec.version,
      outdated:rec.version!==EXPECTED_EXTENSION_VERSION,
      connected_at:new Date(rec.connectedAt).toISOString(),
      last_seen_at:new Date(rec.lastSeenAt).toISOString(),
      active_tab:rec.activeTab,
      controlled_tab_ids:[...rec.controlledTabIds],
      human_takeover:rec.humanTakeover,
      takeover_reason:rec.takeoverReason
    };
  }

  status(){
    const sessions=[...this.sessions.values()]
      .sort((a,b)=>b.lastSeenAt-a.lastSeenAt)
      .map(rec=>this._publicSession(rec));
    return {
      connected:sessions.length>0,
      session_count:sessions.length,
      expected_extension_version:EXPECTED_EXTENSION_VERSION,
      has_outdated_session:sessions.some(s=>s.outdated),
      sessions,
      recent_events:this.recentEvents.slice(-20)
    };
  }

  submitResult({sessionId,commandId,ok,result=null,error=null}){
    if(typeof commandId!=='string'||!commandId)throw Error('command_id is required');
    const pending=this.pending.get(commandId);
    if(!pending)return {accepted:false,reason:'unknown_or_expired_command'};
    if(sessionId&&pending.sessionId!==sessionId)throw Error('Bridge session mismatch');
    const rec=this.sessions.get(pending.sessionId);
    if(rec)rec.lastSeenAt=Date.now();
    clearTimeout(pending.timer);
    this.pending.delete(commandId);
    const durationMs=Math.max(0,Date.now()-pending.startedAt);
    if(ok){
      this._recordEvent({type:'command_ok',session_id:pending.sessionId,command_id:commandId,action:pending.action,duration_ms:durationMs});
      pending.resolve({
        ...(result&&typeof result==='object'&&!Array.isArray(result)?result:{value:result}),
        bridge_session_id:pending.sessionId,
        command_id:commandId,
        action:pending.action,
        duration_ms:durationMs
      });
    }else{
      const errMsg=typeof error==='string'&&error.trim()?error.trim().slice(0,300):'browser_command_failed';
      this._recordEvent({type:'command_error',session_id:pending.sessionId,command_id:commandId,action:pending.action,error:errMsg,duration_ms:durationMs});
      pending.reject(Error(errMsg));
    }
    return {accepted:true,command_id:commandId};
  }

  execute(action,params={},{sessionId=null,timeoutMs=null,signal=null,conversationId='default'}={}){
    if(typeof action!=='string'||!action.trim())return Promise.reject(Error('Invalid browser action'));
    const targetId=this._resolveSessionId(sessionId);
    if(!targetId){
      return Promise.reject(Error(sessionId
        ?`extension_not_connected: 指定的浏览器插件会话 (${sessionId}) 未连接，请先在 Chrome/Chromium 侧边栏连接 Becoming 插件。`
        :'extension_not_connected: 当前没有已连接的 Becoming 浏览器插件，请先打开 Chrome/Chromium 中的 Becoming 插件侧边栏。'));
    }
    const rec=this.sessions.get(targetId);
    if(rec.humanTakeover&&MUTATING_ACTIONS.has(action)){
      return Promise.reject(Error('human_takeover_active: 用户当前已手动接管浏览器，请等待用户点击「恢复协助」后再操作。'));
    }
    if(signal?.aborted){
      return Promise.reject(Error('browser_command_aborted'));
    }

    const commandId='bcmd_'+randomUUID().replace(/-/g,'').slice(0,16);
    const effectiveTimeout=Math.max(1000,Math.min(60000,Number(timeoutMs)||this.commandTimeoutMs));
    const startedAt=Date.now();
    rec.lastSeenAt=startedAt;

    return new Promise((resolve,reject)=>{
      const onAbort=()=>{
        if(!this.pending.has(commandId))return;
        clearTimeout(timer);
        this.pending.delete(commandId);
        try{rec.send('control',{type:'cancel_command',command_id:commandId,session_id:targetId});}catch{}
        reject(Error('browser_command_aborted'));
      };
      const timer=setTimeout(()=>{
        if(!this.pending.has(commandId))return;
        this.pending.delete(commandId);
        signal?.removeEventListener?.('abort',onAbort);
        this._recordEvent({type:'command_timeout',session_id:targetId,command_id:commandId,action});
        reject(Error(`browser_command_timeout: 浏览器操作 ${action} 超时（${effectiveTimeout}ms）`));
      },effectiveTimeout);
      timer.unref?.();

      const cleanupResolve=value=>{
        signal?.removeEventListener?.('abort',onAbort);
        resolve(value);
      };
      const cleanupReject=err=>{
        signal?.removeEventListener?.('abort',onAbort);
        reject(err);
      };
      if(signal)signal.addEventListener('abort',onAbort,{once:true});

      this.pending.set(commandId,{
        sessionId:targetId,
        action,
        startedAt,
        timer,
        resolve:cleanupResolve,
        reject:cleanupReject
      });

      try{
        rec.send('command',{
          command_id:commandId,
          session_id:targetId,
          action,
          params,
          timeout_ms:effectiveTimeout,
          conversation_id:conversationId
        });
      }catch(err){
        clearTimeout(timer);
        this.pending.delete(commandId);
        signal?.removeEventListener?.('abort',onAbort);
        this.unregisterSession(targetId,{reason:'send_failed'});
        reject(Error('extension_send_failed: '+(err?.message||'unable to dispatch command')));
      }
    });
  }

  close(){
    for(const sid of [...this.sessions.keys()]){
      this.unregisterSession(sid,{reason:'server_shutdown'});
    }
  }
}
