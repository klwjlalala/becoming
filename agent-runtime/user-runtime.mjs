import {existsSync,mkdirSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {Store} from './store.mjs';
import {Agent,BackgroundWorker} from './agent.mjs';
import {LongMemory} from './memory.mjs';
import {HistoricalMemory} from './memory-search.mjs';
import {PersonalUnderstanding} from './understanding.mjs';
import {GrowthStore,GrowthTools} from './growth.mjs';
import {CapabilityRegistry} from './capabilities/registry.mjs';
import {AssetStore} from './assets.mjs';
import {UploadedFileStore} from './files.mjs';
import {registerDefaultCapabilities} from './capabilities/defaults.mjs';
import {registerFileCapabilities} from './capabilities/files.mjs';
import {registerResearchCapabilities} from './capabilities/research.mjs';
import {registerRichVisualCapabilities} from './capabilities/visual-widgets.mjs';
import {DesktopCompanionStore} from './desktop-activity.mjs';
import {registerDesktopCompanionCapabilities} from './capabilities/desktop-companion.mjs';
import {LocalFilesystemService} from './local-fs.mjs';
import {registerLocalFsCapabilities} from './capabilities/local-fs.mjs';
import {BrowserBridgeService} from './browser-bridge.mjs';
import {registerBrowserControlCapabilities} from './capabilities/browser-control.mjs';
import {ScheduledTaskStore,TaskScheduler} from './scheduler.mjs';
import {ChatArchiveStore,ChatArchiveAdvisor} from './chat-archive.mjs';
import {PushService} from './push.mjs';
import {ConversationCompactor} from './context-compaction.mjs';

const SAFE_USER_ID=/^[0-9a-f-]{36}$/i;

export function buildUserRuntime({dbPath,growthPath,assetDir,gateway,memoryMode='lexical',enableLongMemory=true,enableEmbeddings=false,enablePersonalUnderstanding=true,utilityModel=null,allowLocalWorkspace=false}){
  if(growthPath===dbPath)throw Error('Growth and transcript databases must be separate');
  const resolvedUtilityModel=utilityModel??(process.env.BECOMING_UTILITY_MODEL?.trim()||null);
  const store=new Store(dbPath);
  const assetStore=new AssetStore(store,assetDir);
  const fileStore=new UploadedFileStore(store,join(assetDir,'uploads'));
  const memory=!enableLongMemory?null:['historical','improved'].includes(memoryMode)
    ?new HistoricalMemory(store,gateway,{improved:memoryMode==='improved',embedder:enableEmbeddings?gateway:null,utilityModel:resolvedUtilityModel})
    :new LongMemory(store,gateway,{semantic:memoryMode==='semantic',utilityModel:resolvedUtilityModel});
  const understanding=!enablePersonalUnderstanding?null:new PersonalUnderstanding(store,gateway,{utilityModel:resolvedUtilityModel});
  const growth=new GrowthTools(gateway,new GrowthStore(growthPath));
  const taskStore=new ScheduledTaskStore(store);
  const archiveStore=new ChatArchiveStore(store);
  const archiveAdvisor=new ChatArchiveAdvisor(archiveStore,gateway,{utilityModel:resolvedUtilityModel});
  const pushService=new PushService(store,{allowLoopback:process.env.BECOMING_ALLOW_LOOPBACK_PUSH==='1'});
  const historyTurns=16;
  const compactor=new ConversationCompactor(store,gateway,{keepRecent:historyTurns,utilityModel:resolvedUtilityModel});
  const capabilities=registerDefaultCapabilities({registry:new CapabilityRegistry(),growth,gateway,assetStore});
  registerResearchCapabilities(capabilities);
  registerRichVisualCapabilities(capabilities);
  registerFileCapabilities({registry:capabilities,fileStore});
  const deniedWorkspaceRoots=dbPath&&dbPath!==':memory:'?[dirname(dbPath),dirname(growthPath),assetDir].filter(Boolean):[];
  const companionStore=new DesktopCompanionStore(store,{allowLocalWorkspace,deniedWorkspaceRoots});
  const localFs=new LocalFilesystemService({
    enabled:allowLocalWorkspace,
    getAccessMode:()=>companionStore.getSettings().local_fs_access_mode,
    getAuthorizedRoots:()=>companionStore.getSettings().workspace_roots,
    deniedRoots:deniedWorkspaceRoots
  });
  registerDesktopCompanionCapabilities({registry:capabilities,companionStore,growth});
  registerLocalFsCapabilities({registry:capabilities,localFs});
  const browserBridge=new BrowserBridgeService();
  registerBrowserControlCapabilities({registry:capabilities,browserBridge});
  archiveStore.registerCapabilities(capabilities);
  pushService.registerCapabilities(capabilities);
  const agent=new Agent(store,gateway,{memory,understanding,growth,capabilities,archives:archiveStore,archiveAdvisor,pushService,compactor,fileStore,localFs,browserBridge,historyTurns,defaultReasoningEffort:null});
  const scheduler=new TaskScheduler({taskStore,agent,pushService,archiveStore});
  scheduler.registerCapabilities(capabilities);
  const worker=new BackgroundWorker(store,{
    'long_memory.extract':(id,opts)=>{if(!memory)throw Error('Memory disabled');return memory.extract(id,opts);},
    'personal_understanding.process':(id,opts)=>{if(!understanding)throw Error('Understanding disabled');return understanding.processTurn(id,opts);},
    'conversation.compact':(id,opts)=>{
      const turn=store.turn(id);
      if(!turn)return;
      return compactor.compact(turn.conversation_id,{keepRecent:agent.historyTurns,signal:opts?.signal??null});
    }
  },{retryBackoffMs:[10_000,60_000],jobTimeoutMs:120_000});
  return {
    store,
    assetStore,
    fileStore,
    memory,
    understanding,
    growth,
    taskStore,
    archiveStore,
    pushService,
    compactor,
    companionStore,
    localFs,
    browserBridge,
    capabilities,
    agent,
    scheduler,
    worker,
    close(){
      scheduler.stop();
      try{browserBridge.close();}catch{}
      try{store.db.exec('PRAGMA wal_checkpoint(PASSIVE)');}catch{}
      try{store.db.close();}catch{}
      try{growth.store.db.exec('PRAGMA wal_checkpoint(PASSIVE)');}catch{}
      try{growth.store.db.close();}catch{}
    }
  };
}

export class UserRuntimeManager{
  constructor({usersDir,gateway,memoryMode='lexical',enableLongMemory=true,enableEmbeddings=false,enablePersonalUnderstanding=true,maxOpenRuntimes=32,idleTtlMs=10*60*1000}){
    this.usersDir=usersDir;
    this.gateway=gateway;
    this.memoryMode=memoryMode;
    this.enableLongMemory=enableLongMemory;
    this.enableEmbeddings=enableEmbeddings;
    this.enablePersonalUnderstanding=enablePersonalUnderstanding;
    this.maxOpenRuntimes=maxOpenRuntimes;
    this.idleTtlMs=idleTtlMs;
    this.runtimes=new Map();
    this._lastAccess=new Map();
    this._accessSeq=new Map();
    this._tickingWorkers=false;
    this._tickingSchedulers=false;
    mkdirSync(this.usersDir,{recursive:true});
  }

  get(userId){
    if(typeof userId!=='string'||!SAFE_USER_ID.test(userId))throw Error('Invalid user ID');
    const cached=this.runtimes.get(userId);
    if(cached){
      this._lastAccess.set(userId,Date.now());
      this._accessSeq.set(userId,(this._accessSeq.get(userId)||0)+1);
      return cached;
    }
    this._evictIfNeeded();
    const dir=join(this.usersDir,userId);
    mkdirSync(dir,{recursive:true});
    const runtime=buildUserRuntime({
      dbPath:join(dir,'agent.sqlite3'),
      growthPath:join(dir,'growth.sqlite3'),
      assetDir:join(dir,'assets'),
      gateway:this.gateway,
      memoryMode:this.memoryMode,
      enableLongMemory:this.enableLongMemory,
      enableEmbeddings:this.enableEmbeddings,
      enablePersonalUnderstanding:this.enablePersonalUnderstanding
    });
    this.runtimes.set(userId,runtime);
    this._lastAccess.set(userId,Date.now());
    this._accessSeq.set(userId,(this._accessSeq.get(userId)||0)+1);
    return runtime;
  }

  _isRuntimeBusy(runtime){
    if(runtime.worker?.active)return true;
    if(runtime.scheduler?._runningIds?.size>0)return true;
    if(runtime.pushService?._clients?.size>0)return true;
    if(runtime.browserBridge?.isConnected?.())return true;
    if(runtime.agent?.isBusy?.())return true;
    return false;
  }

  _evictIfNeeded(now=Date.now()){
    for(const [uid,runtime] of this.runtimes.entries()){
      const last=this._lastAccess.get(uid)||0;
      if(now-last>this.idleTtlMs&&!this._isRuntimeBusy(runtime)){
        runtime.close();
        this.runtimes.delete(uid);
        this._lastAccess.delete(uid);
      }
    }
    while(this.runtimes.size>=this.maxOpenRuntimes){
      let oldestUid=null,oldestAt=Infinity;
      for(const [uid,runtime] of this.runtimes.entries()){
        if(this._isRuntimeBusy(runtime))continue;
        const at=this._lastAccess.get(uid)||0;
        if(at<oldestAt){oldestAt=at;oldestUid=uid;}
      }
      if(!oldestUid)break;
      this.runtimes.get(oldestUid)?.close();
      this.runtimes.delete(oldestUid);
      this._lastAccess.delete(oldestUid);
    }
  }

  async tickWorkers(){
    if(this._tickingWorkers)return;
    this._tickingWorkers=true;
    try{
      for(const [uid,runtime] of [...this.runtimes.entries()]){
        if(this.runtimes.get(uid)!==runtime)continue;
        try{await runtime.worker.tick();}catch(err){console.error('Background worker tick failed:',err?.message||err);}
      }
    }finally{
      this._tickingWorkers=false;
    }
  }

  async tickSchedulers(authStore){
    if(this._tickingSchedulers)return;
    this._tickingSchedulers=true;
    try{
      if(authStore){
        for(const user of authStore.listUsers()){
          const dbPath=join(this.usersDir,user.id,'agent.sqlite3');
          if(!this.runtimes.has(user.id)&&!existsSync(dbPath))continue;
          const wasLoaded=this.runtimes.has(user.id);
          try{
            const runtime=this.get(user.id);
            const seqBefore=this._accessSeq.get(user.id)||0;
            await runtime.scheduler.tick();
            const touchedDuringTick=(this._accessSeq.get(user.id)||0)!==seqBefore;
            const hasEnabledTask=Boolean(runtime.store.db.prepare('SELECT 1 FROM scheduled_tasks WHERE enabled=1 LIMIT 1').get());
            // Only release if it was transiently opened by scheduler AND no concurrent HTTP request accessed it.
            if(!wasLoaded&&!touchedDuringTick&&this.runtimes.get(user.id)===runtime&&!this._isRuntimeBusy(runtime)&&!hasEnabledTask){
              runtime.close();
              this.runtimes.delete(user.id);
              this._lastAccess.delete(user.id);
            }
          }catch(err){console.error('Scheduled task tick failed:',err?.message||err);}
        }
        return;
      }
      for(const [uid,runtime] of [...this.runtimes.entries()]){
        if(this.runtimes.get(uid)!==runtime)continue;
        try{await runtime.scheduler.tick();}catch(err){console.error('Scheduled task tick failed:',err?.message||err);}
      }
    }finally{
      this._tickingSchedulers=false;
    }
  }

  closeAll(){
    for(const runtime of this.runtimes.values())runtime.close();
    this.runtimes.clear();
    this._lastAccess.clear();
  }
}
