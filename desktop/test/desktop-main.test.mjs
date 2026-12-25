import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DesktopRuntimeLauncher,loadGatewayEnvFromRepo,parseDotEnv,resolvePreferredPort} from '../main/runtime-launcher.mjs';
import {DesktopActivityTracker,detectActiveWindow} from '../main/activity-tracker.mjs';

const __dirname=dirname(fileURLToPath(import.meta.url));
const repoRoot=resolve(__dirname,'..','..');

test('parseDotEnv and loadGatewayEnvFromRepo handle quotes, comments, and parent env precedence',()=>{
  const parsed=parseDotEnv(`
# comment
BECOMING_MODEL='gpt-test'
BECOMING_BASE_URL="https://example.com/v1"
INVALID LINE
BECOMING_IMAGE_MODEL=img-1
`);
  assert.deepEqual(parsed,{
    BECOMING_MODEL:'gpt-test',
    BECOMING_BASE_URL:'https://example.com/v1',
    BECOMING_IMAGE_MODEL:'img-1'
  });

  const tmp=mkdtempSync(join(tmpdir(),'becoming-env-test-'));
  try{
    writeFileSync(join(tmp,'.env.local'),"BECOMING_MODEL='from-file'\nBECOMING_BASE_URL='https://file.test/v1'\n");
    const merged=loadGatewayEnvFromRepo(tmp,{BECOMING_MODEL:'from-parent'});
    assert.equal(merged.BECOMING_MODEL,'from-parent');
    assert.equal(merged.BECOMING_BASE_URL,'https://file.test/v1');
  }finally{
    rmSync(tmp,{recursive:true,force:true});
  }
});

test('DesktopActivityTracker filters idle time, sensitive apps, self HUD, and emits sanitized samples',async()=>{
  let idle=0;
  let activeWin={app_name:'VS Code',window_title:'becoming/desktop/index.mjs'};
  const samples=[];
  const tracker=new DesktopActivityTracker({
    pollIntervalMs:10_000,
    idleThresholdSeconds:120,
    getIdleSeconds:()=>idle,
    detectWindow:async()=>activeWin,
    onSample:async s=>{samples.push(s);},
    blockedApps:['Steam']
  });

  const t1=Date.parse('2026-12-24T04:00:00Z');
  const r1=await tracker.tickOnce(t1);
  assert.equal(r1.skipped,false);
  assert.equal(r1.sample.app_name,'VS Code');
  assert.equal(r1.sample.category,'coding');
  assert.equal(samples.length,1);

  // Idle user skipped
  idle=200;
  const r2=await tracker.tickOnce(t1+20_000);
  assert.equal(r2.skipped,true);
  assert.equal(r2.reason,'user_idle');

  // Self Quick Companion HUD skipped
  idle=0;
  activeWin={app_name:'Electron',window_title:'Becoming Quick Companion · 快捷陪伴'};
  const r3=await tracker.tickOnce(t1+30_000);
  assert.equal(r3.skipped,true);
  assert.equal(r3.reason,'self_hud_window');

  // Blocked & sensitive apps skipped
  activeWin={app_name:'Steam',window_title:'Library'};
  const r4=await tracker.tickOnce(t1+40_000);
  assert.equal(r4.skipped,true);
  assert.equal(r4.reason,'blocked_app');

  activeWin={app_name:'1Password',window_title:'Personal Vault'};
  const r5=await tracker.tickOnce(t1+50_000);
  assert.equal(r5.skipped,true);
  assert.equal(r5.reason,'sensitive_app');

  // Paused tracker emits nothing
  tracker.setEnabled(false);
  activeWin={app_name:'Obsidian',window_title:'Daily Notes'};
  const r6=await tracker.tickOnce(t1+60_000);
  assert.equal(r6.skipped,true);
  assert.equal(r6.reason,'paused');
  assert.equal(samples.length,1);

  // detectActiveWindow handles mocked linux xdotool output
  const linuxWin=await detectActiveWindow({
    platform:'linux',
    runner:async(_cmd,args)=>{
      if(args[0]==='getactivewindow')return {stdout:'12345\n'};
      if(args[0]==='getwindowclassname')return {stdout:'Code\n'};
      return {stdout:'becoming - Visual Studio Code\n'};
    }
  });
  assert.deepEqual(linuxWin,{app_name:'Code',window_title:'becoming - Visual Studio Code'});
});

test('DesktopRuntimeLauncher orchestrates local agent-runtime cleanly against stub gateway and shuts down without orphans',async()=>{
  const tmp=mkdtempSync(join(tmpdir(),'becoming-launcher-test-'));
  const stubGw=createServer((req,res)=>{
    if(req.url==='/health'){
      res.writeHead(200,{'Content-Type':'application/json'});
      return res.end(JSON.stringify({ok:true,model_configured:true}));
    }
    res.writeHead(404);res.end();
  });
  await new Promise(r=>stubGw.listen(0,'127.0.0.1',r));
  const gwPort=stubGw.address().port;

    const launcher=new DesktopRuntimeLauncher({
      repoRoot,
      dataDir:tmp,
      gatewayUrl:`http://127.0.0.1:${gwPort}`,
      preferredPort:0,
      nodeBinary:process.execPath,
      env:{...process.env,BECOMING_API_KEY:'should-not-leak-to-node',BECOMING_DISABLE_SCHEDULER:'1'}
    });
    try{
      const {webUrl,webPort}=await launcher.start();
      assert.match(webUrl,/^http:\/\/127\.0\.0\.1:\d+$/);
      assert.equal(webUrl,`http://127.0.0.1:${webPort}`);

      const statusBefore=await launcher.getDesktopStatus();
      assert.equal(statusBefore.desktop_mode,true);
      assert.equal(statusBefore.local_service_url,webUrl);
      assert.equal(statusBefore.browser_bridge.connected,false);
      assert.equal(statusBefore.settings.tracking_enabled,true);

      const bridgeBefore=await launcher.getBrowserBridgeStatus();
      assert.equal(bridgeBefore.connected,false);
      assert.equal(bridgeBefore.desktop_mode,true);
      assert.equal(bridgeBefore.local_service_url,webUrl);
      assert.equal(bridgeBefore.surfaces.web.browser_tools_enabled,false);
      assert.equal(bridgeBefore.surfaces.desktop.browser_tools_enabled,false);
      assert.equal(bridgeBefore.surfaces.browser_extension.browser_tools_enabled,true);

      // Connect Chrome extension bridge directly to desktop's local service
      const extOrigin='chrome-extension://abcdefghijklmnopabcdefghijklmnop';
      const controller=new AbortController();
      const sseRes=await fetch(`${webUrl}/api/browser-bridge/stream?session_id=ext_desktoptest01&version=0.1.0`,{
        headers:{Accept:'text/event-stream',Origin:extOrigin,'X-Becoming-Client':'browser-extension'},
        signal:controller.signal
      });
      assert.equal(sseRes.status,200);
      const reader=sseRes.body.getReader();
      await reader.read(); // read ready frame

      const bridgeConnected=await launcher.getBrowserBridgeStatus();
      assert.equal(bridgeConnected.connected,true);
      assert.equal(bridgeConnected.session_count,1);
      assert.equal(bridgeConnected.surfaces.desktop.browser_tools_enabled,true);
      assert.equal(bridgeConnected.surfaces.web.browser_tools_enabled,false);

      const statusConnected=await launcher.getDesktopStatus();
      assert.equal(statusConnected.browser_bridge.connected,true);
      controller.abort();

      const ing=await launcher.postActivitySample({
        app_name:'Cursor',
        window_title:'becoming/desktop',
        category:'coding',
        duration_seconds:900,
        source:'desktop_observer'
      });
      assert.equal(ing.recorded,true);

      const statusAfter=await launcher.getDesktopStatus();
      assert.equal(statusAfter.today.total_active_minutes,15);

      const toggled=await launcher.setTracking(false);
      assert.equal(toggled.settings.tracking_enabled,false);
    }finally{
      await launcher.stop();
      await new Promise(r=>stubGw.close(r));
      rmSync(tmp,{recursive:true,force:true});
    }
});

test('resolvePreferredPort binds requested port when free and falls back when occupied',async()=>{
  const blocker=createServer();
  await new Promise(r=>blocker.listen(0,'127.0.0.1',r));
  const occupiedPort=blocker.address().port;
  try{
    const fallbackPort=await resolvePreferredPort(occupiedPort);
    assert.notEqual(fallbackPort,occupiedPort);
    assert.ok(fallbackPort>0);
  }finally{
    await new Promise(r=>blocker.close(r));
  }
  const acquired=await resolvePreferredPort(occupiedPort);
  assert.equal(acquired,occupiedPort);
});
