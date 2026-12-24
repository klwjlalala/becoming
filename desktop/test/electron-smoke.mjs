import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const __dirname=dirname(fileURLToPath(import.meta.url));
const desktopDir=resolve(__dirname,'..');
const tmp=mkdtempSync(join(tmpdir(),'becoming-electron-smoke-'));
const smokeOut=join(tmp,'smoke-report.json');
const shotDir=process.env.BECOMING_SMOKE_SHOT_DIR||join(tmp,'shots');
const keepShots=Boolean(process.env.BECOMING_SMOKE_SHOT_DIR);

// Offline local stub gateway supporting SSE tool calling so Electron smoke tests real goal_plan card rendering + adoption with 0 paid calls.
const stubGw=createServer((req,res)=>{
  if(req.url==='/health'){
    res.writeHead(200,{'Content-Type':'application/json'});
    return res.end(JSON.stringify({ok:true,model_configured:true}));
  }
  if(req.url==='/models'){
    res.writeHead(200,{'Content-Type':'application/json'});
    return res.end(JSON.stringify({default_model:'demo-offline',models:['demo-offline']}));
  }
  const chunks=[];
  req.on('data',c=>chunks.push(c));
  req.on('end',()=>{
    let body={};
    try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{}
    if(req.url==='/v1/llm/stream'){
      res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache'});
      const msgs=body.messages||[];
      const hasToolMsg=msgs.some(m=>m.role==='tool');
      if(!hasToolMsg){
        const planArgs=JSON.stringify({
          goal_title:'4 周掌握 Rust 命令行开发',
          horizon_label:'4 周',
          daily_minutes:45,
          rationale:'每天保持稳定动手写小例子，优先建立所有权与编译器直觉，不贪大求全。',
          milestones:[
            {stage:'第 1 周',title:'环境与基础语法跑通',deliverable:'写出 3 个能运行的 CLI 小练习',actions:['安装 rustup 并用 cargo run 跑通首程序','练熟变量、控制流与 match 模式匹配']},
            {stage:'第 2-3 周',title:'所有权与错误处理过关',deliverable:'完成一个读取本地文件的日志统计工具',actions:['理解所有权转移与借用规则','用 Result/Option 替换 unwrap']},
            {stage:'第 4 周',title:'独立完成完整项目',deliverable:'可日常使用的本地待办/记账 CLI',actions:['加入命令行参数解析与持久化','写完 README 并复盘踩坑笔记']}
          ],
          today_first_step:{text:'安装 rustup，用 cargo new 创建 hello-cli 并跑通第一次 cargo run',minutes:20,fallback_2min:'打开 Rust 官网复制安装命令并新建一个空白学习文件夹'},
          obstacles:[
            {risk:'下班太累不想开电脑',countermeasure:'直接切换到 2 分钟保底版，先保持连续节奏不中断'},
            {risk:'第二周被借用检查器报错劝退',countermeasure:'先用 clone 让程序跑起来，再逐行对照理解所有权'}
          ]
        });
        res.write(`data: ${JSON.stringify({choices:[{delta:{tool_calls:[{index:0,id:'smoke_plan_1',type:'function',function:{name:'goal_execution_plan',arguments:planArgs}}]},finish_reason:'tool_calls'}]})}\n\n`);
        res.write('data: [DONE]\n\n');
        return res.end();
      }
      const reply='已为你拆解出「4 周掌握 Rust 命令行开发」的分阶段路线，并附上了今天就能启动的 20 分钟第一步与 2 分钟保底版。确认合适的话，点击下方卡片按钮即可一键写入「未来 · 目标」。';
      res.write(`data: ${JSON.stringify({choices:[{delta:{content:reply},finish_reason:'stop'}]})}\n\n`);
      res.write('data: [DONE]\n\n');
      return res.end();
    }
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({text:'{"should_suggest":false}',tool_calls:[],finish_reason:'stop'}));
  });
});

await new Promise(r=>stubGw.listen(0,'127.0.0.1',r));
const gwPort=stubGw.address().port;

const useXvfb=process.platform==='linux'&&!process.env.BECOMING_SKIP_XVFB;
const cmd=useXvfb?'xvfb-run':process.execPath;
const args=useXvfb
  ?['-a','-s','-screen 0 1440x960x24',process.execPath,join(desktopDir,'scripts','launch.mjs')]
  :[join(desktopDir,'scripts','launch.mjs')];

try{
  const exitCode=await new Promise((resolveExit,rejectExit)=>{
    const child=spawn(cmd,args,{
      cwd:desktopDir,
      env:{
        ...process.env,
        BECOMING_GATEWAY:`http://127.0.0.1:${gwPort}`,
        BECOMING_DESKTOP_DATA_DIR:join(tmp,'user-data'),
        BECOMING_DESKTOP_ALLOW_MULTI_INSTANCE:'1',
        BECOMING_DESKTOP_SMOKE_OUT:smokeOut,
        BECOMING_DESKTOP_SMOKE_SHOT_DIR:shotDir,
        BECOMING_DISABLE_SCHEDULER:'1',
        BECOMING_ELECTRON_NO_SANDBOX:'1',
        ELECTRON_DISABLE_SECURITY_WARNINGS:'true'
      },
      stdio:'inherit'
    });
    const timer=setTimeout(()=>{
      try{child.kill('SIGKILL');}catch{}
      rejectExit(Error('Electron smoke test timed out after 60s'));
    },60_000);
    child.on('exit',code=>{clearTimeout(timer);resolveExit(code??1);});
    child.on('error',err=>{clearTimeout(timer);rejectExit(err);});
  });

  assert.equal(exitCode,0,`Electron smoke exited with code ${exitCode}`);
  assert.ok(existsSync(smokeOut),'Smoke report was not created');
  const report=JSON.parse(readFileSync(smokeOut,'utf8'));
  console.log('Electron Smoke Report:',JSON.stringify(report,null,2));
  assert.equal(report.ok,true,'Electron smoke assertions failed: '+JSON.stringify(report));
  assert.equal(report.preloadExposed,true);
  assert.equal(report.nodeNotExposed,true);
  assert.equal(report.companionPillVisible,true);
  assert.equal(report.companionDialogOpened,true);
  assert.equal(report.manualCheckinWorked,true,'Browser manual check-in failed');
  assert.equal(report.goalPlanCardRendered,true,'goal_plan card did not render');
  assert.equal(report.goalPlanAdoptWorked,true,'1-click goal_plan adoption failed');
  assert.equal(report.consoleErrors.length,0,'Console errors found: '+JSON.stringify(report.consoleErrors));
  assert.equal(report.quickLoaded,true);
  assert.ok(report.screenshots.length>=3,'Expected main + goal_plan + quick HUD screenshots');
  for(const p of report.screenshots)assert.ok(existsSync(p),'Missing screenshot: '+p);
  console.log('Electron desktop smoke test PASSED (all UI, IPC, check-in, goal-plan & adoption verified).');
}finally{
  await new Promise(r=>stubGw.close(r));
  if(!keepShots)rmSync(tmp,{recursive:true,force:true});
}
