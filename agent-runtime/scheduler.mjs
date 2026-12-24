import {randomUUID} from 'node:crypto';

const SCHEDULE_KINDS=['once','interval','daily','weekly'];
const NOTIFY_MODES=['always','on_change'];
const NO_NEW_UPDATE_RE=/^\s*\[NO_NEW_UPDATE\]/i;
const TIME_RE=/^(\d{1,2}):([0-5]\d)$/;
const ISO_LOCAL_RE=/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;
const HAS_TZ_RE=/(?:Z|[+-]\d{2}:?\d{2})$/i;
const MODEL_RE=/^[A-Za-z0-9._:/-]{1,128}$/;
const MAX_TASKS_PER_USER=50;

function parseTimeOfDay(value){
  if(typeof value!=='string')throw Error('time_of_day must be HH:MM');
  const match=TIME_RE.exec(value.trim());
  if(!match)throw Error('time_of_day must be HH:MM');
  const hh=Number(match[1]),mm=Number(match[2]);
  if(hh<0||hh>23)throw Error('time_of_day must be HH:MM');
  return {hh,mm,text:String(hh).padStart(2,'0')+':'+String(mm).padStart(2,'0')};
}

function parseTzOffset(value,fallback=-480){
  if(value===undefined||value===null)return fallback;
  if(!Number.isSafeInteger(value)||value<-840||value>840)throw Error('Invalid timezone offset');
  return value;
}

function parseOnceTimestamp(raw,tzOffset=-480){
  if(typeof raw!=='string'||!raw.trim())throw Error('run_at is required for once schedule');
  const trimmed=raw.trim();
  if(!HAS_TZ_RE.test(trimmed)){
    const m=ISO_LOCAL_RE.exec(trimmed);
    if(m){
      const y=Number(m[1]),mo=Number(m[2]),d=Number(m[3]),h=Number(m[4]),mi=Number(m[5]),s=Number(m[6]||'0'),ms=Number((m[7]||'0').padEnd(3,'0'));
      const check=new Date(Date.UTC(y,mo-1,d,h,mi,s,ms));
      if(check.getUTCFullYear()!==y||check.getUTCMonth()!==mo-1||check.getUTCDate()!==d||check.getUTCHours()!==h||check.getUTCMinutes()!==mi||check.getUTCSeconds()!==s){
        throw Error('Invalid run_at timestamp');
      }
      const utcMs=check.getTime()+tzOffset*60_000;
      if(!Number.isNaN(utcMs))return utcMs;
    }
  }
  const ts=Date.parse(trimmed);
  if(Number.isNaN(ts))throw Error('Invalid run_at timestamp');
  return ts;
}

export function computeNextRunAt(spec,nowMs=Date.now()){
  const kind=spec.schedule_kind;
  if(!SCHEDULE_KINDS.includes(kind))throw Error('Invalid schedule_kind');
  const tzOffset=parseTzOffset(spec.tz_offset_minutes,-480);
  if(kind==='once'){
    const raw=spec.run_at??spec.next_run_at;
    const ts=parseOnceTimestamp(raw,tzOffset);
    return new Date(ts).toISOString();
  }
  if(kind==='interval'){
    const mins=spec.interval_minutes;
    if(!Number.isSafeInteger(mins)||mins<1||mins>10080)throw Error('interval_minutes must be between 1 and 10080');
    return new Date(nowMs+mins*60_000).toISOString();
  }
  const {hh,mm}=parseTimeOfDay(spec.time_of_day);
  // JS getTimezoneOffset(): UTC - local in minutes (UTC+8 => -480).
  const localNow=new Date(nowMs-tzOffset*60_000);
  const y=localNow.getUTCFullYear(),m=localNow.getUTCMonth(),d=localNow.getUTCDate();
  if(kind==='daily'){
    let utcMs=Date.UTC(y,m,d,hh,mm,0,0)+tzOffset*60_000;
    if(utcMs<=nowMs)utcMs=Date.UTC(y,m,d+1,hh,mm,0,0)+tzOffset*60_000;
    return new Date(utcMs).toISOString();
  }
  const weekday=spec.weekday;
  if(!Number.isSafeInteger(weekday)||weekday<0||weekday>6)throw Error('weekday must be an integer 0..6');
  const currentDay=localNow.getUTCDay();
  const delta=(weekday-currentDay+7)%7;
  let utcMs=Date.UTC(y,m,d+delta,hh,mm,0,0)+tzOffset*60_000;
  if(utcMs<=nowMs)utcMs=Date.UTC(y,m,d+delta+7,hh,mm,0,0)+tzOffset*60_000;
  return new Date(utcMs).toISOString();
}

function hydrateTask(row){
  if(!row)return null;
  return {
    id:row.id,
    name:row.name,
    prompt:row.prompt,
    schedule_kind:row.schedule_kind,
    interval_minutes:row.interval_minutes??null,
    time_of_day:row.time_of_day??null,
    weekday:row.weekday??null,
    tz_offset_minutes:row.tz_offset_minutes,
    model:row.model??null,
    conversation_id:row.conversation_id,
    notify_mode:NOTIFY_MODES.includes(row.notify_mode)?row.notify_mode:'always',
    push_enabled:row.push_enabled===undefined?true:Boolean(row.push_enabled),
    enabled:Boolean(row.enabled),
    next_run_at:row.next_run_at??null,
    last_run_at:row.last_run_at??null,
    last_status:row.last_status??null,
    run_count:row.run_count??0,
    created_at:row.created_at,
    updated_at:row.updated_at
  };
}

function hydrateRun(row){
  if(!row)return null;
  return {
    id:row.id,
    task_id:row.task_id,
    trigger:row.trigger,
    status:row.status,
    started_at:row.started_at,
    finished_at:row.finished_at??null,
    duration_ms:row.duration_ms??null,
    turn_id:row.turn_id??null,
    output_preview:row.output_preview||'',
    push_status:row.push_status||'',
    push_summary:row.push_summary||'',
    error:row.error??null
  };
}

export class ScheduledTaskStore{
  constructor(store){
    if(!store?.db)throw Error('Store with SQLite db is required');
    this.store=store;
    this.db=store.db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS scheduled_tasks(
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 120),
        prompt TEXT NOT NULL CHECK(length(trim(prompt)) BETWEEN 1 AND 2000),
        schedule_kind TEXT NOT NULL CHECK(schedule_kind IN ('once','interval','daily','weekly')),
        interval_minutes INTEGER CHECK(interval_minutes IS NULL OR interval_minutes BETWEEN 1 AND 10080),
        time_of_day TEXT,
        weekday INTEGER CHECK(weekday IS NULL OR weekday BETWEEN 0 AND 6),
        tz_offset_minutes INTEGER NOT NULL DEFAULT -480 CHECK(tz_offset_minutes BETWEEN -840 AND 840),
        model TEXT,
        conversation_id TEXT NOT NULL DEFAULT 'default' REFERENCES conversations(id) ON DELETE CASCADE,
        enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
        next_run_at TEXT,
        last_run_at TEXT,
        last_status TEXT CHECK(last_status IS NULL OR last_status IN ('running','success','failed')),
        run_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS scheduled_tasks_due ON scheduled_tasks(enabled,next_run_at);
      CREATE TABLE IF NOT EXISTS scheduled_task_runs(
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES scheduled_tasks(id) ON DELETE CASCADE,
        trigger TEXT NOT NULL CHECK(trigger IN ('schedule','manual')),
        status TEXT NOT NULL CHECK(status IN ('running','success','failed')),
        started_at TEXT NOT NULL,
        finished_at TEXT,
        duration_ms INTEGER,
        turn_id TEXT REFERENCES turns(id) ON DELETE SET NULL,
        output_preview TEXT NOT NULL DEFAULT '',
        error TEXT
      );
      CREATE INDEX IF NOT EXISTS scheduled_task_runs_task ON scheduled_task_runs(task_id,started_at DESC);
    `);
    // Safe additive migrations for existing SQLite databases.
    const taskCols=new Set(this.db.prepare('PRAGMA table_info(scheduled_tasks)').all().map(c=>c.name));
    if(!taskCols.has('notify_mode'))this.db.exec("ALTER TABLE scheduled_tasks ADD COLUMN notify_mode TEXT NOT NULL DEFAULT 'always'");
    if(!taskCols.has('push_enabled'))this.db.exec('ALTER TABLE scheduled_tasks ADD COLUMN push_enabled INTEGER NOT NULL DEFAULT 1');
    const runCols=new Set(this.db.prepare('PRAGMA table_info(scheduled_task_runs)').all().map(c=>c.name));
    if(!runCols.has('push_status'))this.db.exec("ALTER TABLE scheduled_task_runs ADD COLUMN push_status TEXT NOT NULL DEFAULT ''");
    if(!runCols.has('push_summary'))this.db.exec("ALTER TABLE scheduled_task_runs ADD COLUMN push_summary TEXT NOT NULL DEFAULT ''");
    // Recover runs interrupted by a prior process restart.
    const now=new Date().toISOString();
    this.db.prepare("UPDATE scheduled_task_runs SET status='failed',finished_at=?,error='服务重启导致执行中断' WHERE status='running'").run(now);
    this.db.prepare("UPDATE scheduled_tasks SET last_status='failed',updated_at=? WHERE last_status='running'").run(now);
  }

  list({conversationId=null,limit=100}={}){
    if(!Number.isInteger(limit)||limit<1||limit>200)throw Error('Invalid limit');
    const rows=conversationId
      ?this.db.prepare('SELECT * FROM scheduled_tasks WHERE conversation_id=? ORDER BY enabled DESC, next_run_at IS NULL ASC, next_run_at ASC, created_at DESC LIMIT ?').all(conversationId,limit)
      :this.db.prepare('SELECT * FROM scheduled_tasks ORDER BY enabled DESC, next_run_at IS NULL ASC, next_run_at ASC, created_at DESC LIMIT ?').all(limit);
    return rows.map(hydrateTask);
  }

  get(id){
    if(typeof id!=='string'||!id.trim())throw Error('Invalid task ID');
    const row=this.db.prepare('SELECT * FROM scheduled_tasks WHERE id=?').get(id);
    if(!row)throw Error('Scheduled task not found');
    return hydrateTask(row);
  }

  _normalizeSchedule(input,{existing=null,now=Date.now(),requireFutureOnce=false}={}){
    const schedule_kind=input.schedule_kind??existing?.schedule_kind;
    if(!SCHEDULE_KINDS.includes(schedule_kind))throw Error('Invalid schedule_kind');
    const tz_offset_minutes=parseTzOffset(input.tz_offset_minutes,existing?.tz_offset_minutes??-480);
    let interval_minutes=null,time_of_day=null,weekday=null,run_at=null;
    if(schedule_kind==='interval'){
      interval_minutes=input.interval_minutes??existing?.interval_minutes;
      if(!Number.isSafeInteger(interval_minutes)||interval_minutes<1||interval_minutes>10080)throw Error('interval_minutes must be 1..10080');
    }else if(schedule_kind==='daily'){
      time_of_day=parseTimeOfDay(input.time_of_day??existing?.time_of_day).text;
    }else if(schedule_kind==='weekly'){
      time_of_day=parseTimeOfDay(input.time_of_day??existing?.time_of_day).text;
      weekday=input.weekday??existing?.weekday;
      if(!Number.isSafeInteger(weekday)||weekday<0||weekday>6)throw Error('weekday must be 0..6');
    }else if(schedule_kind==='once'){
      run_at=input.run_at??existing?.next_run_at;
      const parsedMs=parseOnceTimestamp(run_at,tz_offset_minutes);
      if(requireFutureOnce&&parsedMs<now-60_000)throw Error('run_at must not be in the past');
      run_at=new Date(parsedMs).toISOString();
    }
    return {schedule_kind,interval_minutes,time_of_day,weekday,tz_offset_minutes,run_at};
  }

  create(input,{now=Date.now()}={}){
    if(!input||typeof input!=='object'||Array.isArray(input))throw Error('Invalid scheduled task input');
    const existingCount=this.db.prepare('SELECT COUNT(*) AS c FROM scheduled_tasks').get()?.c||0;
    if(existingCount>=MAX_TASKS_PER_USER)throw Error(`Maximum scheduled task limit (${MAX_TASKS_PER_USER}) reached`);
    const allowed=new Set(['name','prompt','schedule_kind','interval_minutes','time_of_day','weekday','run_at','tz_offset_minutes','model','conversation_id','notify_mode','push_enabled','enabled']);
    if(Object.keys(input).some(k=>!allowed.has(k)))throw Error('Unexpected scheduled task field');
    const name=typeof input.name==='string'?input.name.trim():'';
    const prompt=typeof input.prompt==='string'?input.prompt.trim():'';
    if(!name||name.length>120)throw Error('Task name must be 1..120 characters');
    if(!prompt||prompt.length>2000)throw Error('Task prompt must be 1..2000 characters');
    const conversation_id=input.conversation_id??'default';
    this.store.requireConversation(conversation_id);
    let model=input.model??null;
    if(model!==null){
      if(typeof model!=='string'||!MODEL_RE.test(model.trim()))throw Error('Invalid model');
      model=model.trim();
    }
    const notify_mode=input.notify_mode===undefined?'always':String(input.notify_mode);
    if(!NOTIFY_MODES.includes(notify_mode))throw Error('Invalid notify_mode');
    const push_enabled=input.push_enabled===undefined?true:Boolean(input.push_enabled);
    const enabled=input.enabled===undefined?true:Boolean(input.enabled);
    const sched=this._normalizeSchedule(input,{now,requireFutureOnce:enabled});
    const next_run_at=enabled?computeNextRunAt(sched,now):null;
    const id=randomUUID(),ts=new Date(now).toISOString();
    this.db.prepare(`INSERT INTO scheduled_tasks(
      id,name,prompt,schedule_kind,interval_minutes,time_of_day,weekday,tz_offset_minutes,
      model,conversation_id,notify_mode,push_enabled,enabled,next_run_at,last_run_at,last_status,run_count,created_at,updated_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,NULL,0,?,?)`).run(
      id,name,prompt,sched.schedule_kind,sched.interval_minutes,sched.time_of_day,sched.weekday,sched.tz_offset_minutes,
      model,conversation_id,notify_mode,push_enabled?1:0,enabled?1:0,next_run_at,ts,ts
    );
    return this.get(id);
  }

  update(id,patch,{now=Date.now()}={}){
    const existing=this.get(id);
    if(!patch||typeof patch!=='object'||Array.isArray(patch))throw Error('Invalid update payload');
    const allowed=new Set(['name','prompt','schedule_kind','interval_minutes','time_of_day','weekday','run_at','tz_offset_minutes','model','notify_mode','push_enabled','enabled']);
    if(!Object.keys(patch).length||Object.keys(patch).some(k=>!allowed.has(k)))throw Error('Invalid update fields');
    const name=Object.hasOwn(patch,'name')?(typeof patch.name==='string'?patch.name.trim():''):existing.name;
    const prompt=Object.hasOwn(patch,'prompt')?(typeof patch.prompt==='string'?patch.prompt.trim():''):existing.prompt;
    if(!name||name.length>120)throw Error('Task name must be 1..120 characters');
    if(!prompt||prompt.length>2000)throw Error('Task prompt must be 1..2000 characters');
    let model=existing.model;
    if(Object.hasOwn(patch,'model')){
      if(patch.model===null||patch.model==='')model=null;
      else if(typeof patch.model==='string'&&MODEL_RE.test(patch.model.trim()))model=patch.model.trim();
      else throw Error('Invalid model');
    }
    const notify_mode=Object.hasOwn(patch,'notify_mode')?String(patch.notify_mode):existing.notify_mode;
    if(!NOTIFY_MODES.includes(notify_mode))throw Error('Invalid notify_mode');
    const push_enabled=Object.hasOwn(patch,'push_enabled')?Boolean(patch.push_enabled):existing.push_enabled;
    const enabled=Object.hasOwn(patch,'enabled')?Boolean(patch.enabled):existing.enabled;
    const scheduleTouched=['schedule_kind','interval_minutes','time_of_day','weekday','run_at','tz_offset_minutes'].some(k=>Object.hasOwn(patch,k));
    const reEnabled=!existing.enabled&&enabled;
    let sched={
      schedule_kind:existing.schedule_kind,
      interval_minutes:existing.interval_minutes,
      time_of_day:existing.time_of_day,
      weekday:existing.weekday,
      tz_offset_minutes:existing.tz_offset_minutes,
      run_at:existing.next_run_at
    };
    let next_run_at=existing.next_run_at;
    if(scheduleTouched||reEnabled){
      sched=this._normalizeSchedule(patch,{existing,now,requireFutureOnce:enabled&&(Object.hasOwn(patch,'run_at')||reEnabled)});
      next_run_at=enabled?computeNextRunAt(sched,now):null;
    }else if(!enabled){
      next_run_at=null;
    }
    const ts=new Date(now).toISOString();
    this.db.prepare(`UPDATE scheduled_tasks SET
      name=?,prompt=?,schedule_kind=?,interval_minutes=?,time_of_day=?,weekday=?,tz_offset_minutes=?,
      model=?,notify_mode=?,push_enabled=?,enabled=?,next_run_at=?,updated_at=?
      WHERE id=?`).run(
      name,prompt,sched.schedule_kind,sched.interval_minutes,sched.time_of_day,sched.weekday,sched.tz_offset_minutes,
      model,notify_mode,push_enabled?1:0,enabled?1:0,next_run_at,ts,id
    );
    return this.get(id);
  }

  delete(id){
    if(typeof id!=='string'||!id.trim())throw Error('Invalid task ID');
    return this.db.prepare('DELETE FROM scheduled_tasks WHERE id=?').run(id).changes>0;
  }

  runs(taskId,{limit=50}={}){
    this.get(taskId);
    if(!Number.isInteger(limit)||limit<1||limit>200)throw Error('Invalid limit');
    return this.db.prepare('SELECT * FROM scheduled_task_runs WHERE task_id=? ORDER BY started_at DESC, rowid DESC LIMIT ?').all(taskId,limit).map(hydrateRun);
  }

  getRun(runId){
    const row=this.db.prepare('SELECT * FROM scheduled_task_runs WHERE id=?').get(runId);
    return hydrateRun(row);
  }

  dueTasks(nowMs=Date.now()){
    const nowIso=new Date(nowMs).toISOString();
    return this.db.prepare("SELECT * FROM scheduled_tasks WHERE enabled=1 AND next_run_at IS NOT NULL AND next_run_at<=? ORDER BY next_run_at ASC, created_at ASC").all(nowIso).map(hydrateTask);
  }

  beginRun(taskId,{trigger='schedule',now=Date.now()}={}){
    if(!['schedule','manual'].includes(trigger))throw Error('Invalid trigger');
    return this.store.transaction(()=>{
      const row=this.db.prepare('SELECT * FROM scheduled_tasks WHERE id=?').get(taskId);
      if(!row)throw Error('Scheduled task not found');
      const active=this.db.prepare("SELECT id FROM scheduled_task_runs WHERE task_id=? AND status='running' LIMIT 1").get(taskId);
      if(active)throw Error('Scheduled task is already running');
      const task=hydrateTask(row);
      const nowIso=new Date(now).toISOString();
      const runId=randomUUID();
      this.db.prepare(`INSERT INTO scheduled_task_runs(id,task_id,trigger,status,started_at,finished_at,duration_ms,turn_id,output_preview,error)
        VALUES(?,?,?,'running',?,NULL,NULL,NULL,'',NULL)`).run(runId,taskId,trigger,nowIso);
      let nextEnabled=task.enabled?1:0;
      let nextRunAt=task.next_run_at;
      if(trigger==='schedule'){
        if(task.schedule_kind==='once'){
          nextEnabled=0;
          nextRunAt=null;
        }else{
          nextRunAt=computeNextRunAt(task,now);
        }
      }
      this.db.prepare(`UPDATE scheduled_tasks SET enabled=?,next_run_at=?,last_run_at=?,last_status='running',run_count=run_count+1,updated_at=? WHERE id=?`)
        .run(nextEnabled,nextRunAt,nowIso,nowIso,taskId);
      return {task:this.get(taskId),run:this.getRun(runId)};
    });
  }

  finishRun(runId,{status,turnId=null,outputPreview='',pushStatus='',pushSummary='',error=null,now=Date.now()}={}){
    if(!['success','failed'].includes(status))throw Error('Invalid run finish status');
    return this.store.transaction(()=>{
      const run=this.getRun(runId);
      if(!run)throw Error('Scheduled task run not found');
      const finishedAt=new Date(now).toISOString();
      const startedMs=Date.parse(run.started_at);
      const durationMs=Number.isNaN(startedMs)?0:Math.max(0,now-startedMs);
      const cleanPreview=String(outputPreview||'').slice(0,8000);
      const cleanPushStatus=String(pushStatus||'').slice(0,40);
      const cleanPushSummary=String(pushSummary||'').slice(0,300);
      const cleanError=error?String(error).slice(0,1000):null;
      this.db.prepare(`UPDATE scheduled_task_runs SET status=?,finished_at=?,duration_ms=?,turn_id=?,output_preview=?,push_status=?,push_summary=?,error=? WHERE id=?`)
        .run(status,finishedAt,durationMs,turnId,cleanPreview,cleanPushStatus,cleanPushSummary,cleanError,runId);
      this.db.prepare(`UPDATE scheduled_tasks SET last_status=?,updated_at=? WHERE id=?`)
        .run(status,finishedAt,run.task_id);
      return {task:this.get(run.task_id),run:this.getRun(runId)};
    });
  }
}

function summarizePushOutcome(outcome){
  if(!outcome)return {pushStatus:'',pushSummary:''};
  if(outcome.skipped_duplicate){
    return {pushStatus:'skipped_duplicate',pushSummary:'与已知内容重复，已自动去重拦截'};
  }
  const receipts=Array.isArray(outcome.receipts)?outcome.receipts:[];
  const deliveredNames=receipts.filter(r=>r.status==='delivered').map(r=>r.channel_name);
  const failedNames=receipts.filter(r=>r.status==='failed').map(r=>r.channel_name);
  if(outcome.skipped_external_online){
    return {pushStatus:'skipped_online',pushSummary:'站内实时送达（当前在线，跳过外部渠道重复推送）'};
  }
  if(deliveredNames.length){
    const failNote=failedNames.length?`（${failedNames.join('、')} 失败）`:'';
    return {pushStatus:'delivered',pushSummary:`已送达：${deliveredNames.join('、')}${failNote}`};
  }
  if(failedNames.length){
    return {pushStatus:'failed',pushSummary:`外部推送失败：${failedNames.join('、')}`};
  }
  return {pushStatus:'delivered',pushSummary:'已写入站内聊天记录'};
}

export class TaskScheduler{
  constructor({taskStore,agent,pushService=null,archiveStore=null}){
    if(!taskStore||!agent)throw Error('taskStore and agent are required');
    this.taskStore=taskStore;
    this.agent=agent;
    this.pushService=pushService;
    this.archiveStore=archiveStore;
    this._timer=null;
    this._ticking=false;
    this._runningIds=new Set();
  }

  async executeTask(taskId,{trigger='manual',now=Date.now(),signal=null}={}){
    if(this._runningIds.has(taskId))throw Error('Scheduled task is already running');
    this._runningIds.add(taskId);
    let claimed=null;
    try{
      claimed=this.taskStore.beginRun(taskId,{trigger,now});
      const {task,run}=claimed;
      const userPrompt=`[定时任务 · ${task.name}]\n${task.prompt}`;
      const knownBlock=this.pushService?this.pushService.knownContextBlock(task.conversation_id,{archiveStore:this.archiveStore,now}):'';
      let instruction='这是一次已触发的定时任务，请直接、清晰、有条理地完成任务要求。不要编造未发生的事实；如涉及最新动态或新闻，请主动联网检索核实并附上出处链接。';
      if(task.notify_mode==='on_change'){
        instruction+='\n【仅变化触发与去重规则】本任务处于「有新动态才推送」模式。请严格对照下方用户已知内容，过滤掉用户已经看过的旧闻、相同链接或重复观点；若本轮没有任何值得打扰用户的新增进展，请严格以 `[NO_NEW_UPDATE]` 开头并附一句话说明原因（系统将静默跳过，不会写入聊天或打扰用户）。';
      }else if(knownBlock){
        instruction+='\n【防重提醒】下方列出了用户近期已获知的内容，如本任务涉及信息汇总，请优先汇报新增进展，不要重复播报已告知过的内容。';
      }
      if(knownBlock)instruction+='\n\n'+knownBlock;
      const context={
        instruction,
        disable_memory:false,
        disable_understanding:false
      };
      const skipPersistIf=task.notify_mode==='on_change'
        ?(answer=>{
          if(NO_NEW_UPDATE_RE.test(answer))return 'no_new_update';
          if(this.pushService){
            const check=this.pushService.evaluateDuplicate({title:task.name,body:answer,taskId:task.id,now:Date.now()});
            if(check.duplicate)return check.reason||'duplicate';
          }
          return false;
        })
        :null;
      const taskTimeout=AbortSignal.timeout(300_000);
      const taskSignal=signal?AbortSignal.any([signal,taskTimeout]):taskTimeout;
      const turn=await this.agent.replyStream(userPrompt,task.conversation_id,{
        signal:taskSignal,
        requestId:run.id,
        model:task.model||null,
        reasoningEffort:'medium',
        disabledTools:['schedule_create','schedule_update','schedule_delete','propose_archive_card','log_activity_checkin'],
        disableArchiveAdvisor:true,
        disableVisualWidgets:true,
        context,
        skipPersistIf
      });
      if(turn?.skipped){
        const isDup=turn.skip_reason==='all_items_already_known'||turn.skip_reason==='same_content_already_delivered'||turn.skip_reason==='duplicate';
        const cleanPreview=String(turn.assistant||'').replace(NO_NEW_UPDATE_RE,'').trim()||(isDup?'检索结果均与已知内容重复，已自动静默跳过':'暂无新增动态，已静默跳过');
        if(!this.taskStore.getRun(run.id))return {task:null,run:null,deleted_during_run:true};
        return this.taskStore.finishRun(run.id,{
          status:'success',
          turnId:null,
          outputPreview:cleanPreview,
          pushStatus:isDup?'skipped_duplicate':'skipped_no_change',
          pushSummary:isDup?'与已知内容重复，已静默跳过':'无新增动态，已静默跳过',
          now:Date.now()
        });
      }
      let pushStatus='',pushSummary='',pushResult=null;
      if(this.pushService){
        try{
          pushResult=await this.pushService.dispatchProactivePush({
            task,
            runId:run.id,
            turn,
            title:task.name,
            body:turn?.assistant||'',
            allowDuplicate:task.notify_mode==='always'&&trigger==='manual',
            pushExternal:task.push_enabled!==false,
            now:Date.now()
          });
          ({pushStatus,pushSummary}=summarizePushOutcome(pushResult));
        }catch(pushErr){
          pushStatus='failed';
          pushSummary=`推送发送异常：${String(pushErr?.message||'unknown').slice(0,120)}`;
        }
      }
      if(!this.taskStore.getRun(run.id))return {task:null,run:null,deleted_during_run:true};
      const finished=this.taskStore.finishRun(run.id,{
        status:'success',
        turnId:turn?.id??null,
        outputPreview:turn?.assistant||'',
        pushStatus,
        pushSummary,
        now:Date.now()
      });
      return {...finished,...(pushResult?{push:pushResult}:{})};
    }catch(error){
      if(claimed?.run?.id&&this.taskStore.getRun(claimed.run.id)){
        try{
          return this.taskStore.finishRun(claimed.run.id,{
            status:'failed',
            error:error?.message||'定时任务执行失败',
            now:Date.now()
          });
        }catch{}
      }
      throw error;
    }finally{
      this._runningIds.delete(taskId);
    }
  }

  async tick(now=Date.now()){
    if(this._ticking)return [];
    this._ticking=true;
    const executed=[];
    try{
      const due=this.taskStore.dueTasks(now);
      for(const task of due){
        if(this._runningIds.has(task.id))continue;
        try{
          executed.push(await this.executeTask(task.id,{trigger:'schedule',now}));
        }catch(error){
          executed.push({task_id:task.id,error:error?.message||'Execution failed'});
        }
      }
    }finally{
      this._ticking=false;
    }
    return executed;
  }

  start(intervalMs=15_000){
    if(this._timer)return;
    this._timer=setInterval(()=>{
      this.tick().catch(()=>console.error('Scheduled task tick failed'));
    },intervalMs);
    this._timer.unref?.();
  }

  stop(){
    if(this._timer){clearInterval(this._timer);this._timer=null;}
  }

  registerCapabilities(registry){
    registry.register({
      name:'schedule_list',
      description:'List user scheduled tasks (schedule config, enabled state, next run time, last status).',
      category:'schedule',
      parallelSafe:true,
      keywords:['定时任务','提醒','计划任务','查看定时','schedule','timer','cron','reminder','tasks'],
      parameters:{type:'object',properties:{limit:{type:'integer',minimum:1,maximum:50}},additionalProperties:false},
      handler:({limit=25}={})=>{
        const all=this.taskStore.list({limit});
        return {
          count:all.length,
          tasks:all.map(t=>({...t,prompt:t.prompt.length>300?t.prompt.slice(0,300)+'…':t.prompt}))
        };
      }
    });
    registry.register({
      name:'schedule_create',
      description:'Create a scheduled task in chat with proactive push deduplication. Supports once (run_at ISO string), interval (interval_minutes 1-10080), daily (time_of_day HH:MM), weekly (weekday 0=Sun..6=Sat + time_of_day). tz_offset_minutes is UTC-local minutes (default -480 for UTC+8). Use notify_mode="on_change" for monitoring/news; "always" for fixed reminders.',
      category:'schedule',
      keywords:['定时任务','创建定时','设置提醒','每天','每周','定期','监听','新闻','推送','schedule','cron','timer','reminder','monitor','watch'],
      parameters:{
        type:'object',
        properties:{
          name:{type:'string',minLength:1,maxLength:120},
          prompt:{type:'string',minLength:1,maxLength:2000},
          schedule_kind:{type:'string',enum:['once','interval','daily','weekly']},
          interval_minutes:{type:'integer',minimum:1,maximum:10080},
          time_of_day:{type:'string',minLength:4,maxLength:5},
          weekday:{type:'integer',minimum:0,maximum:6},
          run_at:{type:'string',minLength:10,maxLength:64},
          tz_offset_minutes:{type:'integer',minimum:-840,maximum:840},
          notify_mode:{type:'string',enum:['always','on_change']},
          push_enabled:{type:'boolean'},
          enabled:{type:'boolean'}
        },
        required:['name','prompt','schedule_kind'],
        additionalProperties:false
      },
      handler:(args,{conversationId}={})=>({
        task:this.taskStore.create({...args,conversation_id:conversationId||'default'})
      })
    });
    registry.register({
      name:'schedule_update',
      description:'Update, pause, or resume an existing scheduled task by id (including notify_mode or push_enabled).',
      category:'schedule',
      keywords:['定时任务','修改定时','暂停定时','启用定时','更新提醒','监听','推送','schedule','update','pause','resume'],
      parameters:{
        type:'object',
        properties:{
          id:{type:'string',minLength:1,maxLength:64},
          name:{type:'string',minLength:1,maxLength:120},
          prompt:{type:'string',minLength:1,maxLength:2000},
          schedule_kind:{type:'string',enum:['once','interval','daily','weekly']},
          interval_minutes:{type:'integer',minimum:1,maximum:10080},
          time_of_day:{type:'string',minLength:4,maxLength:5},
          weekday:{type:'integer',minimum:0,maximum:6},
          run_at:{type:'string',minLength:10,maxLength:64},
          tz_offset_minutes:{type:'integer',minimum:-840,maximum:840},
          notify_mode:{type:'string',enum:['always','on_change']},
          push_enabled:{type:'boolean'},
          enabled:{type:'boolean'}
        },
        required:['id'],
        additionalProperties:false
      },
      handler:({id,...patch})=>({task:this.taskStore.update(id,patch)})
    });
    registry.register({
      name:'schedule_delete',
      description:'Delete a scheduled task and its execution history by id.',
      category:'schedule',
      keywords:['定时任务','删除定时','取消提醒','schedule','delete','remove'],
      parameters:{
        type:'object',
        properties:{id:{type:'string',minLength:1,maxLength:64}},
        required:['id'],
        additionalProperties:false
      },
      handler:({id})=>{
        if(!this.taskStore.delete(id))throw Error('Scheduled task not found');
        return {deleted:true,id};
      }
    });
    registry.register({
      name:'schedule_runs',
      description:'View recent execution records (status, timestamps, duration, output preview, errors) of a scheduled task by task_id.',
      category:'schedule',
      parallelSafe:true,
      keywords:['定时任务','执行记录','运行历史','任务日志','schedule','runs','history','logs'],
      parameters:{
        type:'object',
        properties:{
          task_id:{type:'string',minLength:1,maxLength:64},
          limit:{type:'integer',minimum:1,maximum:50}
        },
        required:['task_id'],
        additionalProperties:false
      },
      handler:({task_id,limit=10})=>({
        task:this.taskStore.get(task_id),
        runs:this.taskStore.runs(task_id,{limit}).map(r=>({
          ...r,
          output_preview:r.output_preview&&r.output_preview.length>600?r.output_preview.slice(0,600)+'…':r.output_preview
        }))
      })
    });
    return registry;
  }
}
