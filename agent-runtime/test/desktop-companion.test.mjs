import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import net from 'node:net';
import {Store} from '../store.mjs';
import {Agent} from '../agent.mjs';
import {GrowthStore,GrowthTools} from '../growth.mjs';
import {CapabilityRegistry} from '../capabilities/registry.mjs';
import {DesktopCompanionStore,classifyActivity,sanitizeActivityInput} from '../desktop-activity.mjs';
import {buildGoalPlanBlock,registerDesktopCompanionCapabilities} from '../capabilities/desktop-companion.mjs';

function freePort(){
  return new Promise((res,rej)=>{
    const s=net.createServer();
    s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>res(p));});
    s.on('error',rej);
  });
}

async function waitReady(url,timeoutMs=15000){
  const dl=Date.now()+timeoutMs;
  while(Date.now()<dl){
    try{if((await fetch(url)).ok)return;}catch{}
    await new Promise(r=>setTimeout(r,120));
  }
  throw Error('Timeout waiting for '+url);
}

test('DesktopCompanionStore enforces privacy redaction, coalescing, daily summary, and authorized workspace sandboxing',()=>{
  const tmp=mkdtempSync(join(tmpdir(),'becoming-desktop-store-'));
  try{
    assert.equal(classifyActivity('VS Code','index.mjs'), 'coding');
    assert.equal(classifyActivity('Obsidian','年度规划'), 'writing');
    assert.equal(classifyActivity('Figma','Landing Page'), 'design');
    assert.equal(classifyActivity('Chrome','MDN Docs'), 'reading');
    assert.equal(classifyActivity('Chrome','Google Search'), 'research');

    // Privacy filtering (including long-title suffix incognito & browser-tab sensitive apps)
    assert.equal(sanitizeActivityInput({appName:'1Password',windowTitle:'Vault'}).skip,true);
    assert.equal(sanitizeActivityInput({appName:'Chrome',windowTitle:'Bank - Incognito'}).skip,true);
    assert.equal(sanitizeActivityInput({appName:'Chrome',windowTitle:'A'.repeat(220)+' - (Incognito)'}).skip,true);
    assert.equal(sanitizeActivityInput({appName:'Chrome',windowTitle:'Bitwarden Web Vault'}).skip,true);
    assert.equal(sanitizeActivityInput({appName:'Chrome',windowTitle:'无痕窗口'}).skip,true);
    const redacted=sanitizeActivityInput({appName:'Chrome',windowTitle:'https://api.example.com?token=secret123456'});
    assert.equal(redacted.skip,false);
    assert.equal(redacted.redacted,true);
    assert.ok(!redacted.window_title.includes('secret123456'));
    const loginTitle=sanitizeActivityInput({appName:'Chrome',windowTitle:'Sign in to GitHub'});
    assert.equal(loginTitle.skip,false);
    assert.equal(loginTitle.window_title,'');

    // Manual check-in with words like "银行" must still record cleanly without crashing
    const manualBank=sanitizeActivityInput({appName:'去银行办业务',isManual:true});
    assert.equal(manualBank.skip,false);
    assert.equal(manualBank.app_name,'去银行办业务');

    const store=new Store(join(tmp,'agent.sqlite3'));
    const growthStore=new GrowthStore(join(tmp,'growth.sqlite3'));
    const companion=new DesktopCompanionStore(store,{allowLocalWorkspace:true});

    // Non-desktop mode must refuse workspace_roots authorization
    const remoteCompanion=new DesktopCompanionStore(store,{allowLocalWorkspace:false});
    assert.throws(()=>remoteCompanion.updateSettings({workspace_roots:[tmp]}),/desktop mode/);
    assert.equal(remoteCompanion.scanAuthorizedWorkspaces().configured,false);

    // Honest empty day summary
    const empty=companion.summarizeDay({dateKey:'2026-12-24',growthStore});
    assert.equal(empty.total_active_minutes,0);
    assert.equal(empty.has_any_data,false);
    assert.ok(empty.honesty_note&&empty.honesty_note.includes('尚无桌面窗口'));

    // Consecutive heartbeats merge cleanly
    const t0=Date.parse('2026-12-24T02:00:00Z');
    const r1=companion.recordSession({
      app_name:'VS Code',window_title:'becoming/server.mjs',category:'coding',
      duration_seconds:600,started_at:new Date(t0).toISOString(),ended_at:new Date(t0+600_000).toISOString(),date_key:'2026-12-24'
    });
    assert.equal(r1.recorded,true);
    assert.equal(r1.merged,false);

    const r2=companion.recordSession({
      app_name:'VS Code',window_title:'becoming/server.mjs',category:'coding',
      duration_seconds:300,started_at:new Date(t0+620_000).toISOString(),ended_at:new Date(t0+920_000).toISOString(),date_key:'2026-12-24'
    });
    assert.equal(r2.recorded,true);
    assert.equal(r2.merged,true);
    assert.equal(r2.session.duration_seconds,900);

    // Sensitive app skipped even on direct recordSession
    const blocked=companion.recordSession({app_name:'Bitwarden',window_title:'Passwords',duration_seconds:60,date_key:'2026-12-24'});
    assert.equal(blocked.recorded,false);
    assert.equal(blocked.reason,'sensitive_app');

    // Manual check-in
    const manual=companion.logManualCheckin({title:'晨跑 5 公里',category:'life',duration_minutes:35,note:'状态不错',date_key:'2026-12-24'});
    assert.equal(manual.recorded,true);

    // Pause tracking blocks desktop_observer but allows manual check-ins
    companion.updateSettings({tracking_enabled:false,blocked_apps:['Slack']});
    const paused=companion.recordSession({app_name:'Obsidian',window_title:'Notes',duration_seconds:120,date_key:'2026-12-24'});
    assert.equal(paused.recorded,false);
    assert.equal(paused.reason,'tracking_paused');

    // Cross-reference Becoming growth goal
    const goal=growthStore.apply(growthStore.prepare('create_goal',{text:'完成桌面陪伴助手'})).record;
    growthStore.apply(growthStore.prepare('create_action',{goal_id:goal.id,text:'跑通 Electron 冒烟测试',due_date:'2026-12-24',pinned_today:true}));

    const summary=companion.summarizeDay({dateKey:'2026-12-24',growthStore});
    assert.equal(summary.total_active_minutes,50); // 15m VS Code + 35m 晨跑
    assert.equal(summary.session_count,2);
    assert.equal(summary.manual_checkins.length,1);
    assert.equal(summary.becoming_activity.goals.active_count,1);
    assert.equal(summary.becoming_activity.goals.pending_actions_today.length,1);

    // Authorized workspace sandboxing + secret filtering + symlink escape defense
    assert.equal(companion.scanAuthorizedWorkspaces().configured,false);
    assert.throws(()=>companion.updateSettings({workspace_roots:['relative/path']}),/absolute path/);
    assert.throws(()=>companion.updateSettings({workspace_roots:['/etc']}),/Restricted/);
    assert.throws(()=>companion.updateSettings({workspace_roots:['/etc/ssh']}),/Restricted/);
    const etcLink=join(tmp,'etc-symlink');
    symlinkSync('/etc',etcLink);
    assert.throws(()=>companion.updateSettings({workspace_roots:[etcLink]}),/Restricted/);

    const repoDir=join(tmp,'demo-repo');
    const outsideDir=join(tmp,'outside-secret');
    mkdirSync(repoDir,{recursive:true});
    mkdirSync(outsideDir,{recursive:true});
    writeFileSync(join(repoDir,'notes.md'),'# Hello\n');
    writeFileSync(join(repoDir,'.env.local'),'API_KEY=supersecret\n');
    writeFileSync(join(repoDir,'server.key'),'PRIVATE KEY');
    writeFileSync(join(outsideDir,'leak.txt'),'do not read');
    symlinkSync(join(outsideDir,'leak.txt'),join(repoDir,'escape-link.txt'));
    execFileSync('git',['init','-q'],{cwd:repoDir});
    execFileSync('git',['config','user.email','test@example.com'],{cwd:repoDir});
    execFileSync('git',['config','user.name','Test'],{cwd:repoDir});
    execFileSync('git',['add','notes.md'],{cwd:repoDir});
    execFileSync('git',['commit','-q','-m','feat: add initial notes'],{cwd:repoDir});

    companion.updateSettings({workspace_roots:[repoDir]});
    const ws=companion.scanAuthorizedWorkspaces({hours:24});
    assert.equal(ws.configured,true);
    assert.equal(ws.roots.length,1);
    const filePaths=ws.roots[0].recent_files.map(f=>f.path);
    assert.ok(filePaths.includes('notes.md'));
    assert.ok(!filePaths.includes('.env.local'));
    assert.ok(!filePaths.includes('server.key'));
    assert.ok(!filePaths.includes('escape-link.txt'));
    assert.ok(ws.roots[0].git_commits.some(c=>c.subject.includes('add initial notes')));

    // Delete & clear
    assert.equal(companion.deleteSession(manual.session.id),true);
    assert.equal(companion.clearDay('2026-12-24'),1);
    assert.equal(companion.listSessions({dateKey:'2026-12-24'}).length,0);

    growthStore.close();
    store.db.close();
  }finally{
    rmSync(tmp,{recursive:true,force:true});
  }
});

test('Companion capabilities run end-to-end through mock-model Agent loop, persist goal_plan blocks, and disable on trivial greetings',async()=>{
  const tmp=mkdtempSync(join(tmpdir(),'becoming-companion-agent-'));
  const dbPath=join(tmp,'agent.sqlite3');
  const growthPath=join(tmp,'growth.sqlite3');
  try{
    // Direct validation boundary checks
    assert.throws(()=>buildGoalPlanBlock({goal_title:'x',horizon_label:'4周',daily_minutes:30,milestones:[{title:'only one',deliverable:'d',actions:['a']}],today_first_step:{text:'step',minutes:10,fallback_2min:'2m'}}),/2\.\.6/);
    assert.throws(()=>buildGoalPlanBlock({goal_title:'x',horizon_label:'4周',daily_minutes:2,milestones:[{title:'s1',deliverable:'d',actions:['a']},{title:'s2',deliverable:'d',actions:['a']}],today_first_step:{text:'step',minutes:10,fallback_2min:'2m'}}),/5 and 480/);

    const store=new Store(dbPath);
    const growthStore=new GrowthStore(growthPath);
    const growth=new GrowthTools(null,growthStore);
    const companion=new DesktopCompanionStore(store);
    companion.recordSession({app_name:'VS Code',window_title:'becoming',category:'coding',duration_seconds:1800});

    const registry=new CapabilityRegistry();
    registerDesktopCompanionCapabilities({registry,companionStore:companion,growth});

    const seenToolNames=[];
    let callStep=0;
    const mockModel={
      async streamStructured(messages,{tools=[],onToken}){
        seenToolNames.push(tools.map(t=>t.function.name));
        const lastUser=messages.filter(m=>m.role==='user').at(-1)?.content||'';
        if(lastUser==='你好'){
          const text='你好呀！';
          onToken?.(text);
          return {text,tool_calls:[],finish_reason:'stop',streamed:true};
        }
        callStep++;
        if(callStep===1){
          return {
            text:'',
            tool_calls:[
              {id:'c1',type:'function',function:{name:'today_activity_summary',arguments:'{}'}},
              {id:'c2',type:'function',function:{name:'goal_execution_plan',arguments:JSON.stringify({
                goal_title:'4 周掌握 Rust 命令行开发',
                horizon_label:'4 周',
                daily_minutes:45,
                rationale:'每天保持稳定输入与动手写代码。',
                milestones:[
                  {stage:'第 1 周',title:'语法与 Cargo 上手',deliverable:'写出第一个 CLI 工具',actions:['安装 rustup 并跑通 hello world','完成变量与控制流练习']},
                  {stage:'第 2-4 周',title:'所有权与完整项目',deliverable:'可发布的本地记账 CLI',actions:['掌握所有权与借用','完成命令行参数解析与文件存储']}
                ],
                today_first_step:{text:'安装 rustup 并用 cargo new 跑通第一个程序',minutes:20,fallback_2min:'只打开 Rust 官方安装页并复制安装命令'},
                obstacles:[{risk:'下班太累不想开电脑',countermeasure:'直接切换为 2 分钟保底版，先保持节奏不中断'}]
              })}}
            ],
            finish_reason:'tool_calls',
            streamed:true
          };
        }
        // Ensure UI blocks were stripped from tool message returned to model
        const toolMsgs=messages.filter(m=>m.role==='tool');
        assert.equal(toolMsgs.length,2);
        const planToolPayload=JSON.parse(toolMsgs[1].content);
        assert.equal(planToolPayload.ok,true);
        assert.equal(planToolPayload.result.blocks,undefined,'UI blocks must be stripped from LLM context');

        const text='结合你今天在 VS Code 专注了 30 分钟的状态，我为你拆解了 4 周 Rust 路线图，点击卡片可一键写入目标。';
        onToken?.(text);
        return {text,tool_calls:[],finish_reason:'stop',streamed:true};
      }
    };

    const agent=new Agent(store,mockModel,{capabilities:registry,growth});

    // 1. Trivial greeting must disable companion tools
    const greet=await agent.replyStream('你好');
    assert.equal(greet.assistant,'你好呀！');
    assert.ok(!seenToolNames[0].includes('today_activity_summary'));
    assert.ok(!seenToolNames[0].includes('goal_execution_plan'));

    // 2. Substantive companion turn calls both tools in parallel and persists goal_plan block
    const planTurn=await agent.replyStream('看看我今天做了什么，顺便帮我规划一下 4 周学 Rust 的目标路线');
    assert.equal(planTurn.content_blocks.length,1);
    assert.equal(planTurn.content_blocks[0].type,'goal_plan');
    assert.equal(planTurn.content_blocks[0].goal_title,'4 周掌握 Rust 命令行开发');
    assert.equal(planTurn.content_blocks[0].today_first_step.fallback_2min,'只打开 Rust 官方安装页并复制安装命令');

    // Verify persistence across SQLite reopen
    growthStore.close();
    store.db.close();
    const reopened=new Store(dbPath);
    const hist=reopened.history(10);
    const saved=hist.find(t=>t.id===planTurn.id);
    assert.equal(saved.content_blocks.length,1);
    assert.equal(saved.content_blocks[0].type,'goal_plan');
    reopened.db.close();
  }finally{
    rmSync(tmp,{recursive:true,force:true});
  }
});

test('HTTP server exposes /api/desktop/* endpoints, desktop token auth, goal-plan adoption, and /desktop-quick HUD',async()=>{
  const tmp=mkdtempSync(join(tmpdir(),'becoming-desktop-http-'));
  const port=await freePort();
  const token='test-desktop-token-abcdef1234567890';
  const serverEntry=fileURLToPath(new URL('../server.mjs',import.meta.url));
  const serverProc=spawn(process.execPath,[serverEntry],{
    env:{
      ...process.env,
      BECOMING_LOCAL_PORT:String(port),
      BECOMING_LOCAL_DB:join(tmp,'agent.sqlite3'),
      BECOMING_LOCAL_GROWTH_DB:join(tmp,'growth.sqlite3'),
      BECOMING_DISABLE_AUTH:'1',
      BECOMING_DISABLE_SCHEDULER:'1',
      BECOMING_DESKTOP_MODE:'1',
      BECOMING_DESKTOP_TOKEN:token
    },
    stdio:'ignore'
  });
  const base=`http://127.0.0.1:${port}`;
  try{
    await waitReady(`${base}/api/desktop/status`);

    // 1. Desktop Quick HUD page + script served cleanly
    const hudRes=await fetch(`${base}/desktop-quick`);
    assert.equal(hudRes.status,200);
    const hudHtml=await hudRes.text();
    assert.match(hudHtml,/Becoming Quick Companion/);

    // 2. Ingest with spoofed Origin but missing desktop token rejected with 403
    const denied=await fetch(`${base}/api/desktop/activity/ingest`,{
      method:'POST',
      headers:{'Content-Type':'application/json','Origin':base},
      body:JSON.stringify({app_name:'VS Code',duration_seconds:120})
    });
    assert.equal(denied.status,403);

    // 3. Ingest with valid X-Becoming-Desktop-Token succeeds
    const ingested=await fetch(`${base}/api/desktop/activity/ingest`,{
      method:'POST',
      headers:{'Content-Type':'application/json','X-Becoming-Desktop-Token':token},
      body:JSON.stringify({app_name:'VS Code',window_title:'becoming/desktop',category:'coding',duration_seconds:1200})
    });
    assert.equal(ingested.status,201);

    // 4. Manual check-in with Origin header succeeds
    const checkin=await fetch(`${base}/api/desktop/activity/checkin`,{
      method:'POST',
      headers:{'Content-Type':'application/json','Origin':base},
      body:JSON.stringify({title:'冥想呼吸',category:'life',duration_minutes:15})
    });
    assert.equal(checkin.status,201);

    // 5. Summary reflects both sessions
    const summaryRes=await fetch(`${base}/api/desktop/activity/summary`);
    assert.equal(summaryRes.status,200);
    const {summary}=await summaryRes.json();
    assert.equal(summary.total_active_minutes,35);
    assert.equal(summary.timeline.length,2);

    // 6. User-confirmed goal plan adoption creates Goal + pinned today action + stage actions
    const adoptRes=await fetch(`${base}/api/desktop/goal-plan/adopt`,{
      method:'POST',
      headers:{'Content-Type':'application/json','Origin':base},
      body:JSON.stringify({
        goal_title:'每天推进桌面助手 1%',
        motivation:'让自己拥有真正懂自己的本地 AI 伙伴',
        today_first_step:{text:'完成桌面端冒烟测试',minutes:20},
        actions:['完成桌面端冒烟测试','整理本周进展复盘']
      })
    });
    assert.equal(adoptRes.status,201);
    const adopted=await adoptRes.json();
    assert.equal(adopted.goal.text,'每天推进桌面助手 1%');
    assert.equal(adopted.actions.length,2);
    assert.equal(adopted.actions[0].pinned_today,true);

    // 7. Clear day removes activity sessions without touching goals
    const cleared=await fetch(`${base}/api/desktop/activity/day`,{method:'DELETE',headers:{'Origin':base}});
    assert.equal(cleared.status,200);
    const afterClear=await (await fetch(`${base}/api/desktop/activity/summary`)).json();
    assert.equal(afterClear.summary.session_count,0);
    assert.equal(afterClear.summary.becoming_activity.goals.active_count,1);
  }finally{
    try{serverProc.kill('SIGTERM');}catch{}
    await new Promise(r=>setTimeout(r,200));
    rmSync(tmp,{recursive:true,force:true});
  }
});
