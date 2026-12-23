import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {Store} from './store.mjs';
import {Agent,BackgroundWorker} from './agent.mjs';
import {LongMemory} from './memory.mjs';
import {HistoricalMemory} from './memory-search.mjs';
import {PersonalUnderstanding} from './understanding.mjs';
import {GrowthStore,GrowthTools} from './growth.mjs';
import {CapabilityRegistry} from './capabilities/registry.mjs';
import {AssetStore} from './assets.mjs';
import {registerDefaultCapabilities} from './capabilities/defaults.mjs';
import {registerResearchCapabilities} from './capabilities/research.mjs';
import {registerRichVisualCapabilities} from './capabilities/visual-widgets.mjs';
import {ScheduledTaskStore,TaskScheduler} from './scheduler.mjs';
import {ChatArchiveStore,ChatArchiveAdvisor} from './chat-archive.mjs';
import {PushService} from './push.mjs';
import {ConversationCompactor} from './context-compaction.mjs';

const SAFE_USER_ID=/^[0-9a-f-]{36}$/i;

export function buildUserRuntime({dbPath,growthPath,assetDir,gateway,memoryMode='lexical',enableLongMemory=true,enableEmbeddings=false,enablePersonalUnderstanding=true}){
  if(growthPath===dbPath)throw Error('Growth and transcript databases must be separate');
  const store=new Store(dbPath);
  const assetStore=new AssetStore(store,assetDir);
  const memory=!enableLongMemory?null:['historical','improved'].includes(memoryMode)
    ?new HistoricalMemory(store,gateway,{improved:memoryMode==='improved',embedder:enableEmbeddings?gateway:null})
    :new LongMemory(store,gateway,{semantic:memoryMode==='semantic'});
  const understanding=!enablePersonalUnderstanding?null:new PersonalUnderstanding(store,gateway);
  const growth=new GrowthTools(gateway,new GrowthStore(growthPath));
  const taskStore=new ScheduledTaskStore(store);
  const archiveStore=new ChatArchiveStore(store);
  const archiveAdvisor=new ChatArchiveAdvisor(archiveStore,gateway);
  const pushService=new PushService(store,{allowLoopback:process.env.BECOMING_ALLOW_LOOPBACK_PUSH==='1'});
  const compactor=new ConversationCompactor(store,gateway,{keepRecent:16});
  const capabilities=registerDefaultCapabilities({registry:new CapabilityRegistry(),growth,gateway,assetStore});
  registerResearchCapabilities(capabilities);
  registerRichVisualCapabilities(capabilities);
  archiveStore.registerCapabilities(capabilities);
  pushService.registerCapabilities(capabilities);
  const agent=new Agent(store,gateway,{memory,understanding,growth,capabilities,archives:archiveStore,archiveAdvisor,pushService,compactor,historyTurns:16,defaultReasoningEffort:'high'});
  const scheduler=new TaskScheduler({taskStore,agent,pushService,archiveStore});
  scheduler.registerCapabilities(capabilities);
  const worker=new BackgroundWorker(store,{
    'long_memory.extract':id=>{if(!memory)throw Error('Memory disabled');return memory.extract(id);},
    'personal_understanding.process':id=>{if(!understanding)throw Error('Understanding disabled');return understanding.processTurn(id);},
    'conversation.compact':id=>{
      const turn=store.turn(id);
      if(!turn)return;
      return compactor.compact(turn.conversation_id,{keepRecent:16});
    }
  });
  return {
    store,
    assetStore,
    memory,
    understanding,
    growth,
    taskStore,
    archiveStore,
    pushService,
    compactor,
    capabilities,
    agent,
    scheduler,
    worker,
    close(){
      scheduler.stop();
      try{store.db.close();}catch{}
      try{growth.store.db.close();}catch{}
    }
  };
}

export class UserRuntimeManager{
  constructor({usersDir,gateway,memoryMode='lexical',enableLongMemory=true,enableEmbeddings=false,enablePersonalUnderstanding=true}){
    this.usersDir=usersDir;
    this.gateway=gateway;
    this.memoryMode=memoryMode;
    this.enableLongMemory=enableLongMemory;
    this.enableEmbeddings=enableEmbeddings;
    this.enablePersonalUnderstanding=enablePersonalUnderstanding;
    this.runtimes=new Map();
    mkdirSync(this.usersDir,{recursive:true});
  }

  get(userId){
    if(typeof userId!=='string'||!SAFE_USER_ID.test(userId))throw Error('Invalid user ID');
    const cached=this.runtimes.get(userId);
    if(cached)return cached;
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
    return runtime;
  }

  async tickWorkers(){
    for(const runtime of this.runtimes.values()){
      try{await runtime.worker.tick();}catch{console.error('Background worker tick failed');}
    }
  }

  async tickSchedulers(authStore){
    if(authStore){
      for(const user of authStore.listUsers()){
        try{
          const runtime=this.get(user.id);
          await runtime.scheduler.tick();
        }catch{console.error('Scheduled task tick failed');}
      }
      return;
    }
    for(const runtime of this.runtimes.values()){
      try{await runtime.scheduler.tick();}catch{console.error('Scheduled task tick failed');}
    }
  }

  closeAll(){
    for(const runtime of this.runtimes.values())runtime.close();
    this.runtimes.clear();
  }
}
