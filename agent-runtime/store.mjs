import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {ValidationError,NotFoundError,ConflictError} from './errors.mjs';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function withBlocks(row){if(!row)return row;const content_blocks=JSON.parse(row.assistant_blocks||'[]');if(!Array.isArray(content_blocks))throw Error('Invalid persisted assistant content blocks');const {assistant_blocks,...rest}=row;return {...rest,content_blocks};}
export class Store {
  constructor(path){
    this.db=new DatabaseSync(path);
    this.db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS conversations(id TEXT PRIMARY KEY,title TEXT NOT NULL,created_at TEXT NOT NULL);
      INSERT OR IGNORE INTO conversations VALUES('default','长期会话',CURRENT_TIMESTAMP);
      CREATE TABLE IF NOT EXISTS meaning_explorations(conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS turns(id TEXT PRIMARY KEY,user TEXT NOT NULL,assistant TEXT NOT NULL,assistant_blocks TEXT NOT NULL DEFAULT '[]',created_at TEXT NOT NULL,conversation_id TEXT NOT NULL DEFAULT 'default' REFERENCES conversations(id) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY,file_name TEXT NOT NULL UNIQUE,mime_type TEXT NOT NULL CHECK(mime_type IN ('image/png','image/jpeg','image/webp')),size_bytes INTEGER NOT NULL CHECK(size_bytes>0 AND size_bytes<=15000000),created_at TEXT NOT NULL,turn_id TEXT REFERENCES turns(id) ON DELETE SET NULL,batch_id TEXT,pending_delete INTEGER NOT NULL DEFAULT 0 CHECK(pending_delete IN (0,1)),CHECK(turn_id IS NULL OR batch_id IS NULL));
      CREATE TABLE IF NOT EXISTS conversation_instructions(conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,content TEXT NOT NULL CHECK(length(trim(content))>0 AND length(content)<=16000),source_turn_id TEXT REFERENCES turns(id) ON DELETE SET NULL,version INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS conversation_instruction_sources(conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,source_turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,created_at TEXT NOT NULL,PRIMARY KEY(conversation_id,source_turn_id));
      CREATE TABLE IF NOT EXISTS turn_requests(request_id TEXT PRIMARY KEY,turn_id TEXT NOT NULL UNIQUE REFERENCES turns(id) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS idempotency_requests(request_id TEXT PRIMARY KEY,operation TEXT NOT NULL,request_json TEXT NOT NULL,result_json TEXT NOT NULL,created_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idempotency_created ON idempotency_requests(created_at);
      CREATE TABLE IF NOT EXISTS background_jobs(id INTEGER PRIMARY KEY,turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,kind TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',attempts INTEGER NOT NULL DEFAULT 0,error TEXT,priority INTEGER NOT NULL DEFAULT 0, UNIQUE(turn_id,kind));
      CREATE TABLE IF NOT EXISTS long_memories(id INTEGER PRIMARY KEY AUTOINCREMENT,key TEXT NOT NULL,category TEXT NOT NULL CHECK(category IN ('fact','experience','subjective')),quote TEXT NOT NULL,source_turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)));
      CREATE UNIQUE INDEX IF NOT EXISTS one_active_memory_per_key ON long_memories(key) WHERE active=1;
      CREATE TABLE IF NOT EXISTS blocked_memory_keys(key TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS long_memory_extraction_receipts(turn_id TEXT PRIMARY KEY REFERENCES turns(id) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS learning_records(
        id TEXT PRIMARY KEY,
        topic TEXT NOT NULL CHECK(length(trim(topic)) BETWEEN 1 AND 160),
        intention TEXT NOT NULL DEFAULT '' CHECK(length(intention)<=1000),
        notes TEXT NOT NULL DEFAULT '' CHECK(length(notes)<=4000),
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','paused','completed')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT
      );
      CREATE INDEX IF NOT EXISTS learning_records_created ON learning_records(created_at DESC);
      CREATE TABLE IF NOT EXISTS practice_records(
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK(kind IN ('meditation','mindfulness','breathing')),
        title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 120),
        duration_seconds INTEGER NOT NULL CHECK(duration_seconds BETWEEN 1 AND 3600),
        completed_seconds INTEGER NOT NULL CHECK(completed_seconds BETWEEN 1 AND duration_seconds),
        note TEXT NOT NULL DEFAULT '' CHECK(length(note)<=1000),
        created_at TEXT NOT NULL,
        completed_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS practice_records_created ON practice_records(created_at DESC);
      CREATE TABLE IF NOT EXISTS personal_fragments(
        id TEXT PRIMARY KEY,
        text TEXT NOT NULL CHECK(length(trim(text)) BETWEEN 1 AND 4000),
        source_turn_id TEXT REFERENCES turns(id) ON DELETE SET NULL,
        source_role TEXT NOT NULL CHECK(source_role IN ('note','user','assistant')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS personal_fragments_created ON personal_fragments(created_at DESC,id DESC);
      CREATE TABLE IF NOT EXISTS life_compass(id INTEGER PRIMARY KEY CHECK(id=1),dimensions TEXT NOT NULL,updated_at TEXT NOT NULL);`);

    if(!this.db.prepare('PRAGMA table_info(turns)').all().some(c=>c.name==='conversation_id'))this.db.exec("ALTER TABLE turns ADD COLUMN conversation_id TEXT NOT NULL DEFAULT 'default'");
    if(!this.db.prepare('PRAGMA table_info(turns)').all().some(c=>c.name==='assistant_blocks'))this.db.exec("ALTER TABLE turns ADD COLUMN assistant_blocks TEXT NOT NULL DEFAULT '[]'");
    if(!this.db.prepare('PRAGMA table_info(background_jobs)').all().some(c=>c.name==='priority'))this.db.exec('ALTER TABLE background_jobs ADD COLUMN priority INTEGER NOT NULL DEFAULT 0');
    const fragmentColumns=this.db.prepare('PRAGMA table_info(personal_fragments)').all().map(c=>c.name);
    if(!fragmentColumns.includes('record_kind'))this.db.exec("ALTER TABLE personal_fragments ADD COLUMN record_kind TEXT NOT NULL DEFAULT 'fragment' CHECK(record_kind IN ('fragment','review','goal_closure'))");
    if(!fragmentColumns.includes('title'))this.db.exec("ALTER TABLE personal_fragments ADD COLUMN title TEXT NOT NULL DEFAULT ''");
    const assetColumns=this.db.prepare('PRAGMA table_info(assets)').all().map(c=>c.name);
    if(!assetColumns.includes('turn_id'))this.db.exec('ALTER TABLE assets ADD COLUMN turn_id TEXT REFERENCES turns(id) ON DELETE SET NULL');
    if(!assetColumns.includes('batch_id'))this.db.exec('ALTER TABLE assets ADD COLUMN batch_id TEXT');
    if(!assetColumns.includes('pending_delete'))this.db.exec('ALTER TABLE assets ADD COLUMN pending_delete INTEGER NOT NULL DEFAULT 0 CHECK(pending_delete IN (0,1))');
    this.db.exec('CREATE INDEX IF NOT EXISTS turns_conversation ON turns(conversation_id); CREATE INDEX IF NOT EXISTS assets_turn ON assets(turn_id); CREATE INDEX IF NOT EXISTS assets_batch ON assets(batch_id)');
    this.backfillAssetOwnership();
    this.db.exec("UPDATE background_jobs SET status=CASE WHEN attempts>=3 THEN 'failed' ELSE 'pending' END,error='Interrupted' WHERE status='running'");
    this.db.exec("UPDATE background_jobs SET status='done',error=NULL WHERE kind='long_memory.extract' AND turn_id IN (SELECT turn_id FROM long_memory_extraction_receipts)");
  }
  backfillAssetOwnership(){
    const owners=new Map();
    const rows=this.db.prepare("SELECT id,assistant_blocks FROM turns WHERE assistant_blocks IS NOT NULL AND assistant_blocks<>'' AND assistant_blocks<>'[]'").all();
    for(const row of rows){
      const blocks=JSON.parse(row.assistant_blocks);
      if(!Array.isArray(blocks))throw Error('Invalid persisted assistant content blocks in turn '+row.id);
      for(const block of blocks){
        if(block?.type!=='image')continue;
        if(typeof block.asset_id!=='string'||!UUID.test(block.asset_id))throw Error('Invalid persisted image asset reference in turn '+row.id);
        const previous=owners.get(block.asset_id);
        if(previous&&previous!==row.id)throw Error('Image asset is referenced by multiple turns: '+block.asset_id);
        owners.set(block.asset_id,row.id);
      }
    }
    const find=this.db.prepare('SELECT turn_id,pending_delete FROM assets WHERE id=?');
    const attach=this.db.prepare('UPDATE assets SET turn_id=? WHERE id=? AND turn_id IS NULL AND pending_delete=0');
    for(const [assetId,turnId] of owners){
      const asset=find.get(assetId);
      if(!asset)continue;
      if(asset.turn_id&&asset.turn_id!==turnId)throw Error('Image asset ownership conflicts with persisted message: '+assetId);
      if(!asset.turn_id&&!asset.pending_delete)attach.run(turnId,assetId);
    }
  }
  transaction(fn){
    this.db.exec('BEGIN IMMEDIATE');
    try{const r=fn();this.db.exec('COMMIT');return r;}catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  idempotent(requestId,operation,input,action){
    if(requestId===null||requestId===undefined)return action();
    if(typeof requestId!=='string'||!UUID.test(requestId))throw new ValidationError('A valid Idempotency-Key header is required');
    if(typeof operation!=='string'||!operation||typeof action!=='function')throw Error('Invalid idempotent operation contract');
    const requestJson=JSON.stringify(input??null);
    return this.transaction(()=>{
      const previous=this.db.prepare('SELECT operation,request_json,result_json FROM idempotency_requests WHERE request_id=?').get(requestId);
      if(previous){
        if(previous.operation!==operation||previous.request_json!==requestJson)throw new ConflictError('Idempotency key was already used for a different request');
        return JSON.parse(previous.result_json);
      }
      const result=action(),resultJson=JSON.stringify(result);
      if(resultJson===undefined)throw Error('Idempotent operations must return a JSON value');
      this.db.prepare('INSERT INTO idempotency_requests(request_id,operation,request_json,result_json,created_at) VALUES(?,?,?,?,?)').run(requestId,operation,requestJson,resultJson,new Date().toISOString());
      return result;
    });
  }
  conversations(){return this.db.prepare('SELECT * FROM conversations ORDER BY created_at,id').all();}
  createConversation(title='新会话'){if(typeof title!=='string'||!title.trim()||title.length>120)throw Error('Invalid title');const c={id:randomUUID(),title:title.trim(),created_at:new Date().toISOString()};this.db.prepare('INSERT INTO conversations VALUES(?,?,?)').run(c.id,c.title,c.created_at);return c;}
  createMeaningExploration(){return this.transaction(()=>{const c=this.createConversation('人生意义探索');this.db.prepare('INSERT INTO meaning_explorations VALUES(?)').run(c.id);return c;});}
  ensureWorkspaceConversation(scene){
    if(typeof scene!=='string'||!/^(?:goal:[1-9]\d{0,9}|learning:[0-9a-f-]{36}|review:[0-9a-f-]{36}|self:[a-z-]{1,40})$/.test(scene))throw Error('Invalid workspace scene');
    const id='workspace:'+scene,title=scene.startsWith('goal:')?'目标讨论':scene.startsWith('learning:')?'学习探讨':scene.startsWith('review:')?'历史回看':'自我探索';
    this.db.prepare('INSERT OR IGNORE INTO conversations VALUES(?,?,?)').run(id,title,new Date().toISOString());
    return id;
  }
  workspaceConversation(scene){
    const id='workspace:'+scene;
    return this.db.prepare('SELECT id FROM conversations WHERE id=?').get(id)?.id??null;
  }
  isMeaningExploration(id){return !!this.db.prepare('SELECT 1 FROM meaning_explorations WHERE conversation_id=?').get(id);}
  meaningExplorations(){return this.db.prepare('SELECT c.*, (SELECT COUNT(*) FROM turns t WHERE t.conversation_id=c.id) AS turn_count FROM meaning_explorations e JOIN conversations c ON c.id=e.conversation_id ORDER BY c.created_at DESC,c.id DESC').all();}
  requireConversation(id){if(typeof id!=='string'||!this.db.prepare('SELECT 1 FROM conversations WHERE id=?').get(id))throw Error('Unknown conversation');}
  getInstructions(conversationId='default'){this.requireConversation(conversationId);return this.db.prepare('SELECT conversation_id,content,source_turn_id,version,created_at,updated_at FROM conversation_instructions WHERE conversation_id=?').get(conversationId)||null;}
  clearInstructions(conversationId='default'){this.requireConversation(conversationId);return this.db.prepare('DELETE FROM conversation_instructions WHERE conversation_id=?').run(conversationId).changes>0;}
  instructionSourceIds(conversationId='default'){this.requireConversation(conversationId);return this.db.prepare('SELECT source_turn_id FROM conversation_instruction_sources WHERE conversation_id=? ORDER BY created_at,source_turn_id').all(conversationId).map(row=>row.source_turn_id);}
  deleteConversation(id){this.requireConversation(id);return this.transaction(()=>{this.db.prepare("UPDATE assets SET pending_delete=1,turn_id=NULL,batch_id=NULL WHERE turn_id IN (SELECT id FROM turns WHERE conversation_id=?) AND pending_delete=0").run(id);this.db.prepare('DELETE FROM conversation_instructions WHERE conversation_id=?').run(id);this.db.prepare('DELETE FROM conversation_instruction_sources WHERE conversation_id=?').run(id);this.db.prepare('DELETE FROM turns WHERE conversation_id=?').run(id);if(id!=='default')this.db.prepare('DELETE FROM conversations WHERE id=?').run(id);});}
  requestTurn(requestId){if(typeof requestId!=='string'||!requestId)return null;const row=this.db.prepare('SELECT turn_id FROM turn_requests WHERE request_id=?').get(requestId);return row?this.turn(row.turn_id):null;}
  append(user,assistant,kinds=[],conversationId='default',requestId=null,instructionUpdate=null,blocks=[],assetBatchId=null){
    this.requireConversation(conversationId);
    if(!Array.isArray(blocks)||blocks.length>16)throw Error('Invalid content blocks');
    if(assetBatchId!==null&&(typeof assetBatchId!=='string'||!UUID.test(assetBatchId)))throw Error('Invalid asset batch ID');
    const imageAssetIds=blocks.filter(block=>block?.type==='image').map(block=>block.asset_id);
    if(imageAssetIds.some(id=>typeof id!=='string'||!UUID.test(id))||new Set(imageAssetIds).size!==imageAssetIds.length)throw Error('Invalid or duplicate image asset references');
    if(imageAssetIds.length&&!assetBatchId)throw Error('Image blocks require a staged asset batch');
    const blockJson=JSON.stringify(blocks);if(blockJson.length>128000)throw Error('Content blocks too large');
    return this.transaction(()=>{
      if(requestId){const existing=this.db.prepare('SELECT turn_id FROM turn_requests WHERE request_id=?').get(requestId);if(existing)return this.turn(existing.turn_id);}
      const t={id:randomUUID(),user,assistant,created_at:new Date().toISOString(),conversation_id:conversationId};
      this.db.prepare('INSERT INTO turns(id,user,assistant,assistant_blocks,created_at,conversation_id) VALUES(?,?,?,?,?,?)').run(t.id,t.user,assistant,blockJson,t.created_at,conversationId);
      if(requestId)this.db.prepare('INSERT INTO turn_requests(request_id,turn_id) VALUES(?,?)').run(requestId,t.id);
      if(assetBatchId!==null){
        const staged=this.db.prepare('SELECT id FROM assets WHERE batch_id=? AND pending_delete=0 ORDER BY id').all(assetBatchId).map(row=>row.id);
        const expected=[...imageAssetIds].sort();
        if(staged.length!==expected.length||staged.some((id,index)=>id!==expected[index]))throw Error('Staged image assets do not match message content blocks');
        if(staged.length){
          const attached=this.db.prepare('UPDATE assets SET turn_id=?,batch_id=NULL WHERE batch_id=? AND pending_delete=0').run(t.id,assetBatchId);
          if(attached.changes!==staged.length)throw Error('Unable to attach all staged image assets to the message');
        }
      }
      if(instructionUpdate){
        const content=instructionUpdate.content;
        if(typeof content!=='string'||!content.trim()||content.length>16000)throw Error('Invalid session instructions');
        const time=new Date().toISOString();
        this.db.prepare(`INSERT INTO conversation_instructions(conversation_id,content,source_turn_id,version,created_at,updated_at) VALUES(?,?,?,1,?,?)
          ON CONFLICT(conversation_id) DO UPDATE SET content=excluded.content,source_turn_id=excluded.source_turn_id,version=conversation_instructions.version+1,updated_at=excluded.updated_at`).run(conversationId,content.trim(),t.id,time,time);
        this.db.prepare('INSERT OR IGNORE INTO conversation_instruction_sources(conversation_id,source_turn_id,created_at) VALUES(?,?,?)').run(conversationId,t.id,time);
      }
      const insert=this.db.prepare('INSERT INTO background_jobs(turn_id,kind,priority) VALUES(?,?,?)');
      for(const spec of kinds)insert.run(t.id,typeof spec==='string'?spec:spec.kind,typeof spec==='string'?0:spec.priority);
      return {...t,content_blocks:blocks};
    });
  }
  history(limit=12,conversationId='default'){this.requireConversation(conversationId);return this.db.prepare('SELECT id,user,assistant,assistant_blocks,created_at,conversation_id FROM turns WHERE conversation_id=? ORDER BY rowid DESC LIMIT ?').all(conversationId,limit).reverse().map(withBlocks);}
  historyPage(limit=80,conversationId='default',before=null){
    this.requireConversation(conversationId);
    if(!Number.isInteger(limit)||limit<1||limit>200)throw Error('Invalid page size');
    if(before!==null&&(!Number.isSafeInteger(before)||before<1))throw Error('Invalid cursor');
    const rows=before===null
      ?this.db.prepare('SELECT rowid AS cursor,id,user,assistant,assistant_blocks,created_at,conversation_id FROM turns WHERE conversation_id=? ORDER BY rowid DESC LIMIT ?').all(conversationId,limit+1)
      :this.db.prepare('SELECT rowid AS cursor,id,user,assistant,assistant_blocks,created_at,conversation_id FROM turns WHERE conversation_id=? AND rowid<? ORDER BY rowid DESC LIMIT ?').all(conversationId,before,limit+1);
    const has_more=rows.length>limit,selected=rows.slice(0,limit).reverse();
    return {turns:selected.map(withBlocks),has_more,before:selected.length?selected[0].cursor:null};
  }
  historyAround(id,limit=80,conversationId='default'){
    this.requireConversation(conversationId);
    if(!Number.isInteger(limit)||limit<2||limit>200)throw Error('Invalid page size');
    const target=this.db.prepare('SELECT rowid AS cursor FROM turns WHERE id=? AND conversation_id=?').get(id,conversationId);
    if(!target)return null;
    const leftCount=Math.floor(limit/2),rightCount=limit-leftCount;
    const left=this.db.prepare('SELECT rowid AS cursor,id,user,assistant,assistant_blocks,created_at,conversation_id FROM turns WHERE conversation_id=? AND rowid<=? ORDER BY rowid DESC LIMIT ?').all(conversationId,target.cursor,leftCount);
    const right=this.db.prepare('SELECT rowid AS cursor,id,user,assistant,assistant_blocks,created_at,conversation_id FROM turns WHERE conversation_id=? AND rowid>? ORDER BY rowid ASC LIMIT ?').all(conversationId,target.cursor,rightCount);
    const oldest=left.at(-1)?.cursor??null,newest=right.at(-1)?.cursor??left[0]?.cursor??null;
    const has_more_before=oldest!==null&&!!this.db.prepare('SELECT 1 FROM turns WHERE conversation_id=? AND rowid<? LIMIT 1').get(conversationId,oldest);
    const has_more_after=newest!==null&&!!this.db.prepare('SELECT 1 FROM turns WHERE conversation_id=? AND rowid>? LIMIT 1').get(conversationId,newest);
    return {turns:[...left.reverse(),...right].map(withBlocks),has_more_before,has_more_after,before:oldest};
  }
  search(query,{from=null,to=null,limit=50,conversationId='default'}={}){
    this.requireConversation(conversationId);
    if(typeof query!=='string'||!query.trim()||query.length>120)throw Error('Invalid search query');
    if(!Number.isInteger(limit)||limit<1||limit>100)throw Error('Invalid search limit');
    const clauses=['conversation_id=?','(instr(lower(user),lower(?))>0 OR instr(lower(assistant),lower(?))>0)'];
    const args=[conversationId,query.trim(),query.trim()];
    if(from){clauses.push('substr(created_at,1,10)>=?');args.push(from);}
    if(to){clauses.push('substr(created_at,1,10)<=?');args.push(to);}
    args.push(limit);
    return this.db.prepare('SELECT rowid AS cursor,id,user,assistant,assistant_blocks,created_at,conversation_id FROM turns WHERE '+clauses.join(' AND ')+' ORDER BY rowid DESC LIMIT ?').all(...args).map(withBlocks);
  }
  turn(id){return withBlocks(this.db.prepare('SELECT id,user,assistant,assistant_blocks,created_at,conversation_id FROM turns WHERE id=?').get(id));}
  jobs(turnId){return turnId?this.db.prepare('SELECT * FROM background_jobs WHERE turn_id=? ORDER BY id').all(turnId):this.db.prepare('SELECT * FROM background_jobs ORDER BY id DESC LIMIT 200').all();}
  failedJobs(){return this.db.prepare("SELECT id,turn_id,kind,attempts,error FROM background_jobs WHERE status='failed' ORDER BY id DESC LIMIT 100").all();}
  activeJobKinds(){return this.db.prepare("SELECT DISTINCT kind FROM background_jobs WHERE status IN ('pending','running','paused') ORDER BY kind").all().map(row=>row.kind);}
  pauseJobs(kinds){
    if(!Array.isArray(kinds)||kinds.some(kind=>typeof kind!=='string'||!kind))throw Error('Invalid job kinds');
    const values=[...new Set(kinds)];if(!values.length)return 0;
    return this.db.prepare("UPDATE background_jobs SET status='paused',error='Feature disabled' WHERE status='pending' AND kind IN ("+values.map(()=>'?').join(',')+")").run(...values).changes;
  }
  resumeJobs(kinds){
    if(!Array.isArray(kinds)||kinds.some(kind=>typeof kind!=='string'||!kind))throw Error('Invalid job kinds');
    const values=[...new Set(kinds)];if(!values.length)return 0;
    return this.db.prepare("UPDATE background_jobs SET status='pending',error=NULL WHERE status='paused' AND kind IN ("+values.map(()=>'?').join(',')+")").run(...values).changes;
  }
  retryJob(id,enabledKinds=null,disabledKinds=[]){
    if(!Number.isSafeInteger(id)||id<1)throw Error('Invalid job ID');
    if(enabledKinds!==null&&(!Array.isArray(enabledKinds)||enabledKinds.some(kind=>typeof kind!=='string'||!kind)))throw Error('Invalid enabled job kinds');
    if(!Array.isArray(disabledKinds)||disabledKinds.some(kind=>typeof kind!=='string'||!kind))throw Error('Invalid disabled job kinds');
    const enabled=new Set(enabledKinds||[]),disabled=new Set(disabledKinds);
    if([...enabled].some(kind=>disabled.has(kind)))throw Error('A background job kind cannot be both enabled and disabled');
    return this.transaction(()=>{
      const job=this.db.prepare("SELECT kind FROM background_jobs WHERE id=? AND status='failed'").get(id);
      if(!job)return false;
      if(enabledKinds!==null&&!enabled.has(job.kind)&&!disabled.has(job.kind))return false;
      const ready=enabledKinds===null||enabled.has(job.kind);
      const status=ready?'pending':'paused',error=ready?null:'Feature disabled';
      return this.db.prepare("UPDATE background_jobs SET status=?,attempts=0,error=? WHERE id=? AND status='failed'").run(status,error,id).changes===1;
    });
  }
  claim(availableKinds=null){
    if(availableKinds!==null&&(!Array.isArray(availableKinds)||availableKinds.some(kind=>typeof kind!=='string'||!kind)))throw Error('Invalid available job kinds');
    const kinds=availableKinds===null?null:[...new Set(availableKinds)];if(kinds&&kinds.length===0)return null;
    return this.transaction(()=>{
      const filter=kinds?' AND kind IN ('+kinds.map(()=>'?').join(',')+')':'';
      const j=this.db.prepare("SELECT * FROM background_jobs WHERE status='pending' AND attempts<3"+filter+" ORDER BY priority DESC,id LIMIT 1").get(...(kinds||[]));
      if(!j)return null;
      this.db.prepare("UPDATE background_jobs SET status='running',attempts=attempts+1,error=NULL WHERE id=?").run(j.id);
      return {...j,attempts:j.attempts+1};
    });
  }
  finish(id,error=null){
    const detail=error===null?null:String(error).slice(0,500);
    return this.db.prepare("UPDATE background_jobs SET status=CASE WHEN ? IS NULL THEN 'done' WHEN attempts>=3 THEN 'failed' ELSE 'pending' END,error=? WHERE id=? AND status='running'").run(detail,detail,id).changes===1;
  }
  jobCounts(){return Object.fromEntries(this.db.prepare('SELECT status,COUNT(*) AS count FROM background_jobs GROUP BY status').all().map(r=>[r.status,r.count]));}

  createLearningRecord(input,requestId=null){
    return this.idempotent(requestId,'learning.create',input,()=>{
      if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['topic','intention'].includes(key)))throw new ValidationError('Invalid learning record');
      const topic=typeof input.topic==='string'?input.topic.trim():'';
      const intention=typeof input.intention==='string'?input.intention.trim():'';
      if(!topic||topic.length>160||intention.length>1000)throw new ValidationError('Invalid learning topic or intention');
      const time=new Date().toISOString(),record={id:randomUUID(),topic,intention,notes:'',status:'active',created_at:time,updated_at:time,completed_at:null};
      this.db.prepare('INSERT INTO learning_records(id,topic,intention,notes,status,created_at,updated_at,completed_at) VALUES(?,?,?,?,?,?,?,?)').run(record.id,record.topic,record.intention,record.notes,record.status,record.created_at,record.updated_at,record.completed_at);
      return record;
    });
  }
  learningRecords(limit=100){
    if(!Number.isInteger(limit)||limit<1||limit>200)throw Error('Invalid learning record limit');
    return this.db.prepare('SELECT * FROM learning_records ORDER BY created_at DESC,id DESC LIMIT ?').all(limit).map(row=>({...row}));
  }
  updateLearningRecord(id,input){
    if(typeof id!=='string'||!id||!input||typeof input!=='object'||Array.isArray(input))throw new ValidationError('Invalid learning record update');
    const before=this.db.prepare('SELECT * FROM learning_records WHERE id=?').get(id);
    if(!before)throw new NotFoundError('Learning record not found');
    if(Object.keys(input).some(key=>!['notes','status','intention'].includes(key)))throw new ValidationError('Unexpected learning record field');
    const notes=Object.hasOwn(input,'notes')?input.notes:before.notes;
    const status=Object.hasOwn(input,'status')?input.status:before.status;
    const intention=Object.hasOwn(input,'intention')?input.intention:before.intention;
    if(typeof intention!=='string'||intention.length>1000||typeof notes!=='string'||notes.length>4000||!['active','paused','completed'].includes(status))throw new ValidationError('Invalid learning record update');
    const time=new Date().toISOString(),completedAt=status==='completed'?(before.completed_at||time):null;
    this.db.prepare('UPDATE learning_records SET notes=?,status=?,intention=?,updated_at=?,completed_at=? WHERE id=?').run(notes,status,intention,time,completedAt,id);
    return {...this.db.prepare('SELECT * FROM learning_records WHERE id=?').get(id)};
  }
  deleteLearningRecord(id){
    if(typeof id!=='string'||!id)throw new ValidationError('Invalid learning record ID');
    return this.db.prepare('DELETE FROM learning_records WHERE id=?').run(id).changes>0;
  }
  createPracticeRecord(input,requestId=null){
    return this.idempotent(requestId,'practice.create',input,()=>{
      if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['kind','title','duration_seconds','completed_seconds','note'].includes(key)))throw new ValidationError('Invalid practice record');
      const kind=input.kind??'meditation',title=typeof input.title==='string'?input.title.trim():'';
      const duration=input.duration_seconds,completed=input.completed_seconds,note=input.note??'';
      if(!['meditation','mindfulness','breathing'].includes(kind)||!title||title.length>120||!Number.isSafeInteger(duration)||duration<1||duration>3600||!Number.isSafeInteger(completed)||completed<1||completed>duration||typeof note!=='string'||note.length>1000)throw new ValidationError('Invalid practice record');
      const time=new Date().toISOString(),record={id:randomUUID(),kind,title,duration_seconds:duration,completed_seconds:completed,note,created_at:time,completed_at:time};
      this.db.prepare('INSERT INTO practice_records(id,kind,title,duration_seconds,completed_seconds,note,created_at,completed_at) VALUES(?,?,?,?,?,?,?,?)').run(record.id,record.kind,record.title,record.duration_seconds,record.completed_seconds,record.note,record.created_at,record.completed_at);
      return record;
    });
  }
  practiceRecords(limit=100){
    if(!Number.isInteger(limit)||limit<1||limit>200)throw Error('Invalid practice record limit');
    return this.db.prepare('SELECT * FROM practice_records ORDER BY created_at DESC,id DESC LIMIT ?').all(limit).map(row=>({...row}));
  }
  createFragment(input,requestId=null){
    return this.idempotent(requestId,'fragment.create',input,()=>{
      if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['text','source_turn_id','source_role','record_kind'].includes(k)))throw new ValidationError('Invalid fragment');
      const text=typeof input.text==='string'?input.text.trim():'',role=input.source_role??'note',source=input.source_turn_id??null;
      if(!text||text.length>4000||!['note','user','assistant'].includes(role))throw new ValidationError('Invalid fragment');
      if(role==='note'?source!==null:typeof source!=='string'||!this.turn(source))throw new ValidationError('Invalid fragment source');
      const kind=input.record_kind??'fragment';
      if(!['fragment','review'].includes(kind))throw new ValidationError('Invalid record kind');
      if(kind==='review'&&(role!=='assistant'||!this.turn(source)?.conversation_id?.startsWith('workspace:review:')))throw new ValidationError('Invalid review source');
      return this.insertPersonalRecord({text,source_turn_id:source,source_role:role,record_kind:kind,title:kind==='review'?'阶段回顾':''});
    });
  }
  insertPersonalRecord({text,source_turn_id=null,source_role='note',record_kind='fragment',title=''}){
    const time=new Date().toISOString(),record={id:randomUUID(),text,source_turn_id,source_role,created_at:time,updated_at:time,record_kind,title};
    this.db.prepare('INSERT INTO personal_fragments(id,text,source_turn_id,source_role,created_at,updated_at,record_kind,title) VALUES(?,?,?,?,?,?,?,?)').run(record.id,text,source_turn_id,source_role,time,time,record_kind,title);
    return record;
  }
  createGoalConclusion(input,goal){
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==1||typeof input.text!=='string'||!input.text.trim()||input.text.trim().length>2000||!goal||!['completed','abandoned'].includes(goal.status))throw new ValidationError('Invalid goal conclusion');
    return this.insertPersonalRecord({text:input.text.trim(),record_kind:'goal_closure',title:(goal.status==='completed'?'已实现 · ':'已放下 · ')+goal.text});
  }
  fragments(){
    return this.db.prepare('SELECT * FROM personal_fragments ORDER BY created_at DESC,id DESC').all().map(row=>({...row}));
  }
  updateFragment(id,input){
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==1||typeof input.text!=='string'||!input.text.trim()||input.text.trim().length>4000)throw new ValidationError('Invalid fragment');
    const changed=this.db.prepare('UPDATE personal_fragments SET text=?,updated_at=? WHERE id=?').run(input.text.trim(),new Date().toISOString(),id);
    if(!changed.changes)throw new NotFoundError('Fragment not found');
    return {...this.db.prepare('SELECT * FROM personal_fragments WHERE id=?').get(id)};
  }
  deleteFragment(id){return this.db.prepare('DELETE FROM personal_fragments WHERE id=?').run(id).changes>0;}
  lifeCompass(){
    const row=this.db.prepare('SELECT dimensions,updated_at FROM life_compass WHERE id=1').get();
    const dimensions=row?JSON.parse(row.dimensions):['热爱与创造','深度关系','身心能量','认知视野','现实立足'].map((name,index)=>({id:index+1,name,aspiration:null,current:null,note:''}));
    return {dimensions,updated_at:row?.updated_at??null,links:[]};
  }
  legacyGoalDimensions(){
    const exists=this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='goal_dimensions'").get();
    return exists?this.db.prepare('SELECT goal_id,dimension_id FROM goal_dimensions ORDER BY goal_id').all():[];
  }
  dropLegacyGoalDimensions(){
    if(this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='goal_dimensions'").get())this.db.exec('DROP TABLE goal_dimensions');
  }
  updateLifeCompass(input){
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==1||!Array.isArray(input.dimensions)||input.dimensions.length!==5)throw new ValidationError('Invalid compass');
    const allowed=[null,'少量','适中','较多','重心'];
    const dimensions=input.dimensions.map((d,i)=>{
      if(!d||Object.keys(d).some(k=>!['id','name','aspiration','current','note'].includes(k))||d.id!==i+1||typeof d.name!=='string'||!d.name.trim()||d.name.trim().length>24||!allowed.includes(d.aspiration)||!allowed.includes(d.current)||typeof d.note!=='string'||d.note.length>1000)throw new ValidationError('Invalid compass dimension');
      return {id:d.id,name:d.name.trim(),aspiration:d.aspiration,current:d.current,note:d.note.trim()};
    });
    if(new Set(dimensions.map(d=>d.name)).size!==5)throw new ValidationError('Duplicate dimension');
    this.db.prepare('INSERT INTO life_compass VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET dimensions=excluded.dimensions,updated_at=excluded.updated_at').run(JSON.stringify(dimensions),new Date().toISOString());
    return this.lifeCompass();
  }
  close(){this.db.close();}
}
