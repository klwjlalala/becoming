import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../store.mjs';
import {Agent} from '../agent.mjs';
import {CapabilityRegistry} from '../capabilities/registry.mjs';
import {ScheduledTaskStore,TaskScheduler,computeNextRunAt} from '../scheduler.mjs';

function makeTempDir(){
  return mkdtempSync(join(tmpdir(),'becoming-scheduler-'));
}

test('computeNextRunAt computes once, interval, daily, and weekly schedules accurately',()=>{
  // 2026-12-21T08:00:00Z is 2026-12-21 16:00:00 UTC+8 (Monday, weekday=1)
  const base=Date.parse('2026-12-21T08:00:00.000Z');
  assert.equal(
    computeNextRunAt({schedule_kind:'interval',interval_minutes:30},base),
    '2026-12-21T08:30:00.000Z'
  );
  // Daily 21:00 UTC+8 => same day 13:00Z
  assert.equal(
    computeNextRunAt({schedule_kind:'daily',time_of_day:'21:00',tz_offset_minutes:-480},base),
    '2026-12-21T13:00:00.000Z'
  );
  // Daily 09:00 UTC+8 => already passed today (16:00), rolls to next day 01:00Z
  assert.equal(
    computeNextRunAt({schedule_kind:'daily',time_of_day:'09:00',tz_offset_minutes:-480},base),
    '2026-12-22T01:00:00.000Z'
  );
  // Weekly Monday 09:00 UTC+8 => already passed Monday 16:00, rolls to next Monday 2026-12-28 01:00Z
  assert.equal(
    computeNextRunAt({schedule_kind:'weekly',weekday:1,time_of_day:'09:00',tz_offset_minutes:-480},base),
    '2026-12-28T01:00:00.000Z'
  );
  // Weekly Wednesday (3) 10:30 UTC+8 => 2026-12-23 02:30Z
  assert.equal(
    computeNextRunAt({schedule_kind:'weekly',weekday:3,time_of_day:'10:30',tz_offset_minutes:-480},base),
    '2026-12-23T02:30:00.000Z'
  );
  assert.equal(
    computeNextRunAt({schedule_kind:'once',run_at:'2026-12-22T09:00:00.000Z'},base),
    '2026-12-22T09:00:00.000Z'
  );
});

test('ScheduledTaskStore enforces boundaries, persists across reopen, and recovers interrupted runs',()=>{
  const dir=makeTempDir();
  const dbPath=join(dir,'sched.sqlite3');
  try{
    const now=Date.parse('2026-12-21T08:00:00.000Z');
    const store1=new Store(dbPath);
    const taskStore1=new ScheduledTaskStore(store1);

    // Validation & boundary errors
    assert.throws(()=>taskStore1.create({name:'',prompt:'hello',schedule_kind:'daily',time_of_day:'09:00'},{now}));
    assert.throws(()=>taskStore1.create({name:'x',prompt:'',schedule_kind:'daily',time_of_day:'09:00'},{now}));
    assert.throws(()=>taskStore1.create({name:'x',prompt:'p',schedule_kind:'bogus'},{now}));
    assert.throws(()=>taskStore1.create({name:'x',prompt:'p',schedule_kind:'interval',interval_minutes:0},{now}));
    assert.throws(()=>taskStore1.create({name:'x',prompt:'p',schedule_kind:'interval',interval_minutes:20000},{now}));
    assert.throws(()=>taskStore1.create({name:'x',prompt:'p',schedule_kind:'daily',time_of_day:'25:00'},{now}));
    assert.throws(()=>taskStore1.create({name:'x',prompt:'p',schedule_kind:'weekly',weekday:9,time_of_day:'09:00'},{now}));
    assert.throws(()=>taskStore1.create({name:'x',prompt:'p',schedule_kind:'once',run_at:'2026-12-20T00:00:00.000Z'},{now}));
    assert.throws(()=>taskStore1.create({name:'x',prompt:'p',schedule_kind:'daily',time_of_day:'09:00',extra:1},{now}));
    assert.throws(()=>taskStore1.create({name:'x',prompt:'p',schedule_kind:'daily',time_of_day:'09:00',model:'bad model!'},{now}));

    const created=taskStore1.create({
      name:'每日晚间复盘',
      prompt:'用三个简短问题帮我复盘今天。',
      schedule_kind:'daily',
      time_of_day:'21:00',
      tz_offset_minutes:-480
    },{now});
    assert.equal(created.enabled,true);
    assert.equal(created.next_run_at,'2026-12-21T13:00:00.000Z');

    // Pause clears next_run_at; resume recomputes future next_run_at
    const paused=taskStore1.update(created.id,{enabled:false},{now});
    assert.equal(paused.enabled,false);
    assert.equal(paused.next_run_at,null);
    const resumed=taskStore1.update(created.id,{enabled:true},{now});
    assert.equal(resumed.enabled,true);
    assert.equal(resumed.next_run_at,'2026-12-21T13:00:00.000Z');

    // Simulate an interrupted running record before restart
    const {run}=taskStore1.beginRun(created.id,{trigger:'manual',now});
    assert.equal(run.status,'running');
    assert.throws(()=>taskStore1.beginRun(created.id,{trigger:'manual',now}),/already running/);
    store1.db.close();

    // Reopen recovers stale running run -> failed
    const store2=new Store(dbPath);
    const taskStore2=new ScheduledTaskStore(store2);
    const recoveredTask=taskStore2.get(created.id);
    assert.equal(recoveredTask.last_status,'failed');
    const runs=taskStore2.runs(created.id);
    assert.equal(runs.length,1);
    assert.equal(runs[0].status,'failed');
    assert.match(runs[0].error,/中断/);

    // Delete cascades runs
    assert.equal(taskStore2.delete(created.id),true);
    assert.equal(taskStore2.delete(created.id),false);
    assert.throws(()=>taskStore2.runs(created.id),/not found/);
    store2.db.close();
  }finally{
    rmSync(dir,{recursive:true,force:true});
  }
});

test('TaskScheduler ticks due tasks, records success/failure runs, and disables completed once tasks',async()=>{
  const store=new Store(':memory:');
  const taskStore=new ScheduledTaskStore(store);
  let shouldFail=false;
  const gateway={
    async *stream(){
      if(shouldFail)throw Error('上游模型暂时不可用');
      yield '今晚复盘完成：1. 推进了定时任务；2. 状态稳定。';
    }
  };
  const agent=new Agent(store,gateway);
  const scheduler=new TaskScheduler({taskStore,agent});

  const t0=Date.parse('2026-12-21T08:00:00.000Z');
  const recurring=taskStore.create({
    name:'每小时喝水提醒',
    prompt:'简短提醒我喝水并活动肩颈。',
    schedule_kind:'interval',
    interval_minutes:60
  },{now:t0});
  const oneShot=taskStore.create({
    name:'单次会议准备',
    prompt:'提醒我 5 分钟后开会。',
    schedule_kind:'once',
    run_at:'2026-12-21T08:30:00.000Z'
  },{now:t0});

  // Before due time -> nothing runs
  assert.deepEqual(await scheduler.tick(Date.parse('2026-12-21T08:10:00.000Z')),[]);

  // At 08:30 -> only oneShot runs and becomes disabled
  const firstTick=await scheduler.tick(Date.parse('2026-12-21T08:30:00.000Z'));
  assert.equal(firstTick.length,1);
  assert.equal(firstTick[0].run.status,'success');
  assert.equal(firstTick[0].run.trigger,'schedule');
  assert.ok(firstTick[0].run.turn_id);
  assert.match(firstTick[0].run.output_preview,/今晚复盘完成/);
  const updatedOnce=taskStore.get(oneShot.id);
  assert.equal(updatedOnce.enabled,false);
  assert.equal(updatedOnce.next_run_at,null);
  assert.equal(updatedOnce.run_count,1);

  // At 09:00 -> recurring runs and advances to 10:00
  const secondTick=await scheduler.tick(Date.parse('2026-12-21T09:00:00.000Z'));
  assert.equal(secondTick.length,1);
  assert.equal(secondTick[0].run.status,'success');
  assert.equal(taskStore.get(recurring.id).next_run_at,'2026-12-21T10:00:00.000Z');

  // Verify chat turns were actually persisted in Store
  const history=store.history(10,'default');
  assert.equal(history.length,2);
  assert.match(history[0].user,/\[定时任务 · 单次会议准备\]/);
  assert.match(history[1].user,/\[定时任务 · 每小时喝水提醒\]/);

  // Manual run failure is recorded cleanly without corrupting next_run_at
  shouldFail=true;
  const failedManual=await scheduler.executeTask(recurring.id,{trigger:'manual',now:Date.parse('2026-12-21T09:15:00.000Z')});
  assert.equal(failedManual.run.status,'failed');
  assert.equal(failedManual.run.trigger,'manual');
  assert.match(failedManual.run.error,/上游模型暂时不可用/);
  assert.equal(taskStore.get(recurring.id).next_run_at,'2026-12-21T10:00:00.000Z');
  assert.equal(taskStore.runs(recurring.id).length,2);
  store.db.close();
});

test('Agent capability loop discovers and executes schedule tools end-to-end with mock model',async()=>{
  const store=new Store(':memory:');
  const taskStore=new ScheduledTaskStore(store);
  const registry=new CapabilityRegistry();

  let step=0;
  let capturedTaskId=null;
  const gateway={
    streamStructured:async(messages)=>{
      step++;
      if(step===1){
        return {
          text:'',
          streamed:false,
          tool_calls:[{id:'c1',type:'function',function:{name:'discover_capabilities',arguments:JSON.stringify({query:'定时任务'})}}]
        };
      }
      if(step===2){
        return {
          text:'',
          streamed:false,
          tool_calls:[{id:'c2',type:'function',function:{name:'schedule_create',arguments:JSON.stringify({name:'早安清单',prompt:'每天早上帮我列出三件重点。',schedule_kind:'daily',time_of_day:'08:30',tz_offset_minutes:-480})}}]
        };
      }
      if(step===3){
        const createResult=JSON.parse(messages.at(-1).content);
        capturedTaskId=createResult.result.task.id;
        return {
          text:'',
          streamed:false,
          tool_calls:[
            {id:'c3',type:'function',function:{name:'schedule_list',arguments:'{}'}},
            {id:'c4',type:'function',function:{name:'schedule_update',arguments:JSON.stringify({id:capturedTaskId,enabled:false})}},
            {id:'c5',type:'function',function:{name:'schedule_runs',arguments:JSON.stringify({task_id:capturedTaskId})}}
          ]
        };
      }
      return {text:'已为你创建并暂停了定时任务「早安清单」。',streamed:false,tool_calls:[]};
    }
  };

  const agent=new Agent(store,gateway,{capabilities:registry});
  const scheduler=new TaskScheduler({taskStore,agent});
  scheduler.registerCapabilities(registry);

  const statuses=[];
  const turn=await agent.replyStream('帮我创建一个每天早上 8:30 的早安清单定时任务，然后先暂停它。','default',{
    onStatus:s=>statuses.push(s.phase)
  });

  assert.ok(capturedTaskId);
  assert.match(turn.assistant,/早安清单/);
  assert.ok(statuses.includes('thinking'));
  assert.ok(statuses.includes('executing'));
  const saved=taskStore.get(capturedTaskId);
  assert.equal(saved.name,'早安清单');
  assert.equal(saved.schedule_kind,'daily');
  assert.equal(saved.time_of_day,'08:30');
  assert.equal(saved.enabled,false);
  assert.equal(saved.next_run_at,null);
  assert.deepEqual(turn.event.capabilities.map(e=>e.name),['discover_capabilities','schedule_create','schedule_list','schedule_update','schedule_runs']);
  assert.ok(turn.event.capabilities.every(e=>e.status==='completed'));
  store.db.close();
});
