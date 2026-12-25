import {app,BrowserWindow,Tray,Menu,Notification,dialog,globalShortcut,ipcMain,nativeImage,powerMonitor,session,shell} from 'electron';
import {appendFileSync,existsSync,readFileSync,statSync,writeFileSync,mkdirSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DesktopRuntimeLauncher} from './runtime-launcher.mjs';
import {DesktopActivityTracker} from './activity-tracker.mjs';
import {DesktopConfigStore,DesktopUpdater,testCloudGatewayConnection} from './updater.mjs';

const __dirname=dirname(fileURLToPath(import.meta.url));
const repoRoot=resolve(__dirname,'..','..');
const preloadPath=join(__dirname,'..','preload','index.cjs');
function resolveBrowserExtensionDir(){
  if(process.resourcesPath){
    const packaged=join(process.resourcesPath,'browser-extension');
    if(existsSync(packaged))return packaged;
  }
  return join(repoRoot,'browser-extension');
}
const appVersion=(()=>{
  try{return JSON.parse(readFileSync(join(__dirname,'..','package.json'),'utf8')).version||'0.2.0';}
  catch{return '0.2.0';}
})();

const ALLOW_MULTI=process.env.BECOMING_DESKTOP_ALLOW_MULTI_INSTANCE==='1';
const SMOKE_OUT=(process.env.BECOMING_DESKTOP_SMOKE_OUT||'').trim();
const SMOKE_SHOT_DIR=(process.env.BECOMING_DESKTOP_SMOKE_SHOT_DIR||'').trim();
const SHORTCUT_ACCEL=process.env.BECOMING_DESKTOP_SHORTCUT||'CommandOrControl+Shift+B';

if(!ALLOW_MULTI){
  const gotLock=app.requestSingleInstanceLock();
  if(!gotLock){
    app.quit();
    process.exit(0);
  }
}

let launcher=null;
let tracker=null;
let configStore=null;
let updater=null;
let updateCheckTimer=null;
let availableUpdate=null;
let mainWindow=null;
let quickWindow=null;
let tray=null;
let isQuitting=false;
let trackingEnabled=true;
let latestTodayMinutes=0;
let runtimeHealthy=true;

function createTrayIcon(){
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#1677FF"/><g fill="none" stroke="#FFFFFF" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" transform="translate(4 4)"><path d="M12 21v-8"/><path d="M12 13C6 13 4 9 4 5c4 0 8 2 8 8Z"/><path d="M12 15c0-5 3-8 8-9 0 5-2 9-8 9Z"/></g></svg>`;
  return nativeImage.createFromDataURL('data:image/svg+xml;base64,'+Buffer.from(svg).toString('base64'));
}

function isTrustedSender(event){
  if(!launcher?.webUrl||!event?.senderFrame||!event?.sender)return false;
  if(event.senderFrame!==event.sender.mainFrame)return false;
  try{
    const frameOrigin=new URL(event.senderFrame.url).origin;
    const expectedOrigin=new URL(launcher.webUrl).origin;
    return frameOrigin===expectedOrigin;
  }catch{
    return false;
  }
}

function sendEventToMain(payload){
  if(!mainWindow||mainWindow.isDestroyed())return;
  try{mainWindow.webContents.send('desktop:event',payload);}catch{}
}

function showMainWindow(action=null){
  if(!mainWindow||mainWindow.isDestroyed())return;
  if(mainWindow.isMinimized())mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if(action)sendEventToMain({type:action});
}

function toggleQuickWindow(){
  if(!quickWindow||quickWindow.isDestroyed())return;
  if(quickWindow.isVisible()){
    quickWindow.hide();
    return;
  }
  quickWindow.center();
  quickWindow.show();
  quickWindow.focus();
}

function updateTrayMenu(){
  if(!tray)return;
  const cur=tracker?.getCurrentActivity();
  const statusLine=!runtimeHealthy
    ?'本地服务已断开（请重启）'
    :trackingEnabled
      ?(cur?`陪伴感知中 · ${cur.app_name}（今日 ${latestTodayMinutes}m）`:`陪伴感知中（今日 ${latestTodayMinutes}m）`)
      :'桌面感知已暂停';
  tray.setToolTip(`Becoming 桌面陪伴助手 — ${statusLine}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    {label:statusLine,enabled:false},
    {type:'separator'},
    {label:'打开 Becoming 主窗口',click:()=>showMainWindow('open-chat')},
    {label:`快捷陪伴浮窗 (${SHORTCUT_ACCEL})`,click:()=>toggleQuickWindow()},
    {type:'separator'},
    {label:'复盘我今天做了什么',click:()=>showMainWindow('today-review')},
    {label:'帮我规划一个目标达成路线',click:()=>showMainWindow('goal-plan')},
    {label:'查看今日动态与授权目录',click:()=>showMainWindow('open-companion')},
    {
      label:launcher?.webUrl?`打开浏览器扩展目录（本地服务 ${launcher.webUrl}）`:'打开浏览器扩展目录',
      click:()=>{
        const extDir=resolveBrowserExtensionDir();
        if(existsSync(extDir))void shell.openPath(extDir);
      }
    },
    {type:'separator'},
    {
      label:trackingEnabled?'暂停桌面活动感知':'恢复桌面活动感知',
      click:async()=>{
        const next=!trackingEnabled;
        try{
          const res=await launcher?.setTracking(next);
          trackingEnabled=res?.settings?.tracking_enabled!==false;
          tracker?.setEnabled(trackingEnabled);
          if(Array.isArray(res?.settings?.blocked_apps))tracker?.setBlockedApps(res.settings.blocked_apps);
          sendEventToMain({type:'tracking-changed',enabled:trackingEnabled});
          updateTrayMenu();
        }catch{}
      }
    },
    {type:'separator'},
    {
      label:availableUpdate?.update_available?`发现新版本 v${availableUpdate.latest_version}（点击查看）`:`检查更新（当前 v${appVersion}）`,
      click:()=>showMainWindow('open-companion')
    },
    {
      label:'打开线上下载中心',
      enabled:Boolean(updater?._resolveServerUrl?.()),
      click:()=>{
        const url=updater?._resolveServerUrl?.();
        if(url)void shell.openExternal(url+'/download');
      }
    },
    {type:'separator'},
    {label:'退出 Becoming',click:()=>{isQuitting=true;app.quit();}}
  ]));
}

function isAllowedLocalUrl(rawUrl,allowedOrigin){
  try{
    return new URL(rawUrl).origin===allowedOrigin;
  }catch{
    return false;
  }
}

function attachWindowSecurityGuards(win,webUrl){
  const allowedOrigin=new URL(webUrl).origin;
  win.webContents.setWindowOpenHandler(({url})=>{
    try{
      const parsed=new URL(url);
      if(parsed.protocol==='https:'||parsed.protocol==='http:'){
        void shell.openExternal(parsed.href);
      }
    }catch{}
    return {action:'deny'};
  });
  win.webContents.on('will-navigate',(event,navUrl)=>{
    if(!isAllowedLocalUrl(navUrl,allowedOrigin)){
      event.preventDefault();
    }
  });
  win.webContents.on('will-redirect',(event,navUrl)=>{
    if(!isAllowedLocalUrl(navUrl,allowedOrigin)){
      event.preventDefault();
    }
  });
  win.webContents.on('will-frame-navigate',event=>{
    if(!isAllowedLocalUrl(event.url,allowedOrigin)){
      event.preventDefault();
    }
  });
  win.webContents.on('will-attach-webview',event=>{
    event.preventDefault();
  });
}

function createMainWindow(webUrl){
  const isMac=process.platform==='darwin';
  const win=new BrowserWindow({
    width:1280,
    height:840,
    minWidth:920,
    minHeight:620,
    show:Boolean(SMOKE_OUT),
    frame:isMac,
    titleBarStyle:isMac?'hiddenInset':'default',
    ...(isMac?{trafficLightPosition:{x:14,y:16}}:{}),
    autoHideMenuBar:true,
    title:'Becoming · 本地陪伴助手',
    icon:createTrayIcon(),
    backgroundColor:'#f7f9fc',
    webPreferences:{
      preload:preloadPath,
      contextIsolation:true,
      nodeIntegration:false,
      sandbox:true,
      spellcheck:false
    }
  });
  if(!isMac){
    win.setMenuBarVisibility(false);
    win.removeMenu();
  }
  attachWindowSecurityGuards(win,webUrl);
  win.on('maximize',()=>sendEventToMain({type:'window-maximized',maximized:true}));
  win.on('unmaximize',()=>sendEventToMain({type:'window-maximized',maximized:false}));
  win.on('ready-to-show',()=>{
    if(!SMOKE_OUT)win.show();
  });
  win.on('close',event=>{
    if(!isQuitting&&!SMOKE_OUT&&tray){
      event.preventDefault();
      win.hide();
    }
  });
  return win;
}

function createQuickWindow(webUrl){
  const win=new BrowserWindow({
    width:540,
    height:480,
    frame:false,
    transparent:false,
    resizable:false,
    alwaysOnTop:true,
    skipTaskbar:true,
    show:false,
    title:'Becoming Quick Companion',
    backgroundColor:'#f8fafe',
    webPreferences:{
      preload:preloadPath,
      contextIsolation:true,
      nodeIntegration:false,
      sandbox:true,
      spellcheck:false
    }
  });
  attachWindowSecurityGuards(win,webUrl);
  win.on('blur',()=>{
    if(!SMOKE_OUT&&win.isVisible())win.hide();
  });
  return win;
}

function registerIpcHandlers(){
  ipcMain.handle('desktop:get-status',async event=>{
    if(!isTrustedSender(event))throw Error('Untrusted IPC sender');
    return launcher.getDesktopStatus();
  });

  ipcMain.handle('desktop:set-tracking',async(event,enabled)=>{
    if(!isTrustedSender(event))throw Error('Untrusted IPC sender');
    const res=await launcher.setTracking(Boolean(enabled));
    trackingEnabled=res?.settings?.tracking_enabled!==false;
    tracker?.setEnabled(trackingEnabled);
    if(Array.isArray(res?.settings?.blocked_apps))tracker?.setBlockedApps(res.settings.blocked_apps);
    updateTrayMenu();
    sendEventToMain({type:'tracking-changed',enabled:trackingEnabled});
    return res;
  });

  ipcMain.handle('desktop:select-workspace',async event=>{
    if(!isTrustedSender(event))throw Error('Untrusted IPC sender');
    const targetWin=BrowserWindow.fromWebContents(event.sender)||mainWindow;
    const picked=await dialog.showOpenDialog(targetWin,{
      title:'选择要授权给 Becoming 查看的本地项目目录',
      properties:['openDirectory']
    });
    if(picked.canceled||!picked.filePaths?.length)return null;
    return picked.filePaths[0];
  });

  ipcMain.handle('desktop:open-main',async(event,action)=>{
    if(!isTrustedSender(event))throw Error('Untrusted IPC sender');
    if(quickWindow&&!quickWindow.isDestroyed()&&quickWindow.isVisible())quickWindow.hide();
    showMainWindow(typeof action==='string'?action:null);
    return {ok:true};
  });

  ipcMain.handle('desktop:hide-quick',async event=>{
    if(!isTrustedSender(event))throw Error('Untrusted IPC sender');
    if(quickWindow&&!quickWindow.isDestroyed())quickWindow.hide();
    return {ok:true};
  });

  ipcMain.handle('desktop:window-minimize',async event=>{
    if(!isTrustedSender(event))throw Error('Untrusted IPC sender');
    const win=BrowserWindow.fromWebContents(event.sender)||mainWindow;
    if(win&&!win.isDestroyed())win.minimize();
    return {ok:true};
  });

  ipcMain.handle('desktop:window-toggle-maximize',async event=>{
    if(!isTrustedSender(event))throw Error('Untrusted IPC sender');
    const win=BrowserWindow.fromWebContents(event.sender)||mainWindow;
    if(!win||win.isDestroyed())return {ok:false,maximized:false};
    if(win.isMaximized())win.unmaximize();
    else win.maximize();
    return {ok:true,maximized:win.isMaximized()};
  });

  ipcMain.handle('desktop:window-close',async event=>{
    if(!isTrustedSender(event))throw Error('Untrusted IPC sender');
    const win=BrowserWindow.fromWebContents(event.sender)||mainWindow;
    if(win&&!win.isDestroyed())win.close();
    return {ok:true};
  });

  ipcMain.handle('desktop:window-state',async event=>{
    if(!isTrustedSender(event))throw Error('Untrusted IPC sender');
    const win=BrowserWindow.fromWebContents(event.sender)||mainWindow;
    return {maximized:Boolean(win&&!win.isDestroyed()&&win.isMaximized())};
  });

  ipcMain.handle('desktop:open-external',async(event,rawUrl)=>{
    if(!isTrustedSender(event))throw Error('Untrusted IPC sender');
    const parsed=new URL(String(rawUrl||''));
    if(parsed.protocol!=='https:'&&parsed.protocol!=='http:')throw Error('Blocked external protocol');
    await shell.openExternal(parsed.href);
    return {ok:true};
  });

  ipcMain.handle('desktop:get-cloud-config',async event=>{
    if(!isTrustedSender(event))throw Error('Untrusted IPC sender');
    return configStore.toPublicView({
      currentVersion:appVersion,
      usingRemoteGateway:Boolean(launcher?.usingRemoteGateway)
    });
  });

  ipcMain.handle('desktop:save-cloud-config',async(event,patch)=>{
    if(!isTrustedSender(event))throw Error('Untrusted IPC sender');
    if(!patch||typeof patch!=='object'||Array.isArray(patch))throw Error('Invalid cloud config');
    const current=configStore.read();
    const nextUrl=Object.hasOwn(patch,'remote_gateway_url')?String(patch.remote_gateway_url||'').trim():current.remote_gateway_url;
    const nextToken=patch.clear_token===true
      ?''
      :(typeof patch.gateway_token==='string'&&patch.gateway_token.trim()?patch.gateway_token.trim():current.gateway_token);
    if(nextUrl){
      await testCloudGatewayConnection(nextUrl,nextToken||null);
    }
    const saved=configStore.update(patch);
    const {webUrl}=await launcher.restartWithGateway({
      gatewayUrl:saved.remote_gateway_url||null,
      gatewayToken:saved.gateway_token||null
    });
    runtimeHealthy=true;
    // Reload renderer windows onto the restarted local server port so all fetch calls stay connected.
    if(mainWindow&&!mainWindow.isDestroyed()){
      attachWindowSecurityGuards(mainWindow,webUrl);
      await mainWindow.loadURL(webUrl+'/');
    }
    if(quickWindow&&!quickWindow.isDestroyed()){
      attachWindowSecurityGuards(quickWindow,webUrl);
      await quickWindow.loadURL(webUrl+'/desktop-quick');
    }
    updateTrayMenu();
    return configStore.toPublicView({
      currentVersion:appVersion,
      usingRemoteGateway:Boolean(launcher?.usingRemoteGateway)
    });
  });

  ipcMain.handle('desktop:check-update',async event=>{
    if(!isTrustedSender(event))throw Error('Untrusted IPC sender');
    const result=await updater.checkForUpdate();
    availableUpdate=result.update_available?result:null;
    updateTrayMenu();
    return result;
  });

  ipcMain.handle('desktop:download-update',async(event,asset)=>{
    if(!isTrustedSender(event))throw Error('Untrusted IPC sender');
    return updater.downloadUpdate(asset);
  });

  ipcMain.handle('desktop:open-downloaded-file',async(event,filePath)=>{
    if(!isTrustedSender(event))throw Error('Untrusted IPC sender');
    if(!updater.isSafeDownloadedPath(filePath))throw Error('Refused to open file outside verified update directory');
    shell.showItemInFolder(filePath);
    return {ok:true};
  });

  ipcMain.handle('desktop:get-browser-bridge-info',async event=>{
    if(!isTrustedSender(event))throw Error('Untrusted IPC sender');
    const extDir=resolveBrowserExtensionDir();
    const bridge=await launcher.getBrowserBridgeStatus();
    return {
      local_service_url:launcher.webUrl,
      extension_dir:existsSync(extDir)?extDir:null,
      bridge
    };
  });

  ipcMain.handle('desktop:open-extension-folder',async event=>{
    if(!isTrustedSender(event))throw Error('Untrusted IPC sender');
    const extDir=resolveBrowserExtensionDir();
    if(!existsSync(extDir))throw Error('Browser extension directory not found');
    const errMsg=await shell.openPath(extDir);
    if(errMsg)throw Error(errMsg);
    return {ok:true,path:extDir};
  });
}

async function runSmokeVerification(){
  const report={
    ok:false,
    webUrl:launcher.webUrl,
    mainLoaded:false,
    quickLoaded:false,
    preloadExposed:false,
    nodeNotExposed:false,
    companionPillHidden:false,
    companionDialogOpened:false,
    manualCheckinWorked:false,
    goalPlanCardRendered:false,
    goalPlanAdoptWorked:false,
    consoleErrors:[],
    screenshots:[]
  };
  try{
    mainWindow.webContents.on('console-message',(_e,level,msg)=>{
      if(level>=2)report.consoleErrors.push(String(msg));
    });

    await launcher.postActivitySample({
      app_name:'VS Code',
      window_title:'becoming — desktop/main/index.mjs',
      category:'coding',
      duration_seconds:2700,
      source:'desktop_observer'
    });
    await launcher.postActivitySample({
      app_name:'Obsidian',
      window_title:'2026 年度目标拆解笔记',
      category:'writing',
      duration_seconds:1200,
      source:'desktop_observer'
    });

    await mainWindow.loadURL(launcher.webUrl+'/');
    await new Promise(r=>setTimeout(r,1200));
    report.mainLoaded=true;

    // 1. Verify header activity pill stays hidden (silent background tracking), open Companion Dialog via Settings, & test manual check-in
    const mainChecks=await mainWindow.webContents.executeJavaScript(`(async()=>{
      const hasBridge=Boolean(window.becomingDesktop&&window.becomingDesktop.isDesktop===true);
      const noNode=typeof window.require==='undefined'&&typeof window.process==='undefined';
      const pill=document.getElementById('companion-pulse-pill');
      document.getElementById('settings-button')?.click();
      await new Promise(r=>setTimeout(r,250));
      document.getElementById('settings-open-companion')?.click();
      await new Promise(r=>setTimeout(r,500));
      const dialogOpen=Boolean(document.getElementById('companion-dialog')?.open);
      const titleInput=document.getElementById('companion-checkin-title');
      const minsInput=document.getElementById('companion-checkin-minutes');
      const form=document.getElementById('companion-checkin-form');
      if(titleInput&&minsInput&&form){
        titleInput.value='午后散步 20 分钟';
        minsInput.value='20';
        form.requestSubmit();
        await new Promise(r=>setTimeout(r,500));
      }
      const statMinutes=document.getElementById('companion-stat-minutes')?.textContent||'';
      const timelineText=document.getElementById('companion-timeline')?.textContent||'';
      return {
        hasBridge,
        noNode,
        pillHidden:!pill||pill.hidden,
        dialogOpen,
        statMinutes,
        manualCheckinWorked:timelineText.includes('午后散步 20 分钟')
      };
    })()`);
    report.preloadExposed=mainChecks.hasBridge;
    report.nodeNotExposed=mainChecks.noNode;
    report.companionPillHidden=mainChecks.pillHidden;
    report.companionDialogOpened=mainChecks.dialogOpen;
    report.manualCheckinWorked=mainChecks.manualCheckinWorked;
    report.mainChecks=mainChecks;

    if(SMOKE_SHOT_DIR){
      mkdirSync(SMOKE_SHOT_DIR,{recursive:true});
      const mainImg=await mainWindow.webContents.capturePage();
      const mainShot=join(SMOKE_SHOT_DIR,'electron-main-companion.png');
      writeFileSync(mainShot,mainImg.toPNG());
      report.screenshots.push(mainShot);
    }

    // 2. Close companion dialog, open Chat, trigger stubbed goal_plan response, and verify interactive card + 1-click adoption!
    const chatChecks=await mainWindow.webContents.executeJavaScript(`(async()=>{
      document.getElementById('companion-close')?.click();
      await new Promise(r=>setTimeout(r,350));
      document.getElementById('global-chat-button')?.click();
      await new Promise(r=>setTimeout(r,450));
      const input=document.getElementById('message');
      const form=document.getElementById('chat-form');
      if(input&&form){
        input.value='帮我规划一个 4 周掌握 Rust 的目标路线';
        form.requestSubmit();
      }
      for(let i=0;i<30;i++){
        await new Promise(r=>setTimeout(r,200));
        if(document.querySelector('.goal-plan-card'))break;
      }
      const card=document.querySelector('.goal-plan-card');
      let adopted=false;
      if(card){
        const btn=card.querySelector('.goal-plan-adopt-btn');
        if(btn){
          btn.click();
          for(let i=0;i<20;i++){
            await new Promise(r=>setTimeout(r,150));
            if(btn.classList.contains('is-adopted')){adopted=true;break;}
          }
        }
      }
      return {goalPlanCardRendered:Boolean(card),goalPlanAdoptWorked:adopted};
    })()`);
    report.goalPlanCardRendered=chatChecks.goalPlanCardRendered;
    report.goalPlanAdoptWorked=chatChecks.goalPlanAdoptWorked;

    if(SMOKE_SHOT_DIR){
      const planImg=await mainWindow.webContents.capturePage();
      const planShot=join(SMOKE_SHOT_DIR,'electron-goal-plan.png');
      writeFileSync(planShot,planImg.toPNG());
      report.screenshots.push(planShot);
    }

    // 3. Test Quick Companion HUD window
    await quickWindow.loadURL(launcher.webUrl+'/desktop-quick');
    quickWindow.show();
    await new Promise(r=>setTimeout(r,700));
    report.quickLoaded=true;
    const quickChecks=await quickWindow.webContents.executeJavaScript(`({
      hasBridge:Boolean(window.becomingDesktop&&window.becomingDesktop.isDesktop===true),
      noNode:typeof window.require==='undefined',
      statusText:document.getElementById('hud-status')?.textContent||'',
      chipCount:document.querySelectorAll('.hud-chip').length
    })`);
    report.quickChecks=quickChecks;

    if(SMOKE_SHOT_DIR){
      const quickImg=await quickWindow.webContents.capturePage();
      const quickShot=join(SMOKE_SHOT_DIR,'electron-quick-hud.png');
      writeFileSync(quickShot,quickImg.toPNG());
      report.screenshots.push(quickShot);
    }

    report.ok=Boolean(
      report.mainLoaded&&
      report.quickLoaded&&
      report.preloadExposed&&
      report.nodeNotExposed&&
      report.companionPillHidden&&
      report.companionDialogOpened&&
      report.manualCheckinWorked&&
      report.goalPlanCardRendered&&
      report.goalPlanAdoptWorked&&
      report.consoleErrors.length===0&&
      quickChecks.hasBridge&&
      quickChecks.noNode&&
      quickChecks.chipCount===3
    );
  }catch(err){
    report.error=err?.message||String(err);
  }finally{
    mkdirSync(dirname(SMOKE_OUT),{recursive:true});
    writeFileSync(SMOKE_OUT,JSON.stringify(report,null,2)+'\n');
    isQuitting=true;
    app.quit();
  }
}

app.on('second-instance',()=>{
  showMainWindow();
});

for(const sig of ['SIGINT','SIGTERM']){
  process.on(sig,()=>{
    isQuitting=true;
    app.quit();
  });
}

app.whenReady().then(async()=>{
  if(process.platform!=='darwin'){
    Menu.setApplicationMenu(null);
  }
  // Deny dangerous default Electron browser permissions (mic/camera/geolocation/etc.).
  try{
    session.defaultSession.setPermissionRequestHandler((_wc,_perm,cb)=>cb(false));
    session.defaultSession.setPermissionCheckHandler(()=>false);
  }catch{}

  const dataDir=process.env.BECOMING_DESKTOP_DATA_DIR||join(app.getPath('userData'),'becoming-companion');
  configStore=new DesktopConfigStore(join(dataDir,'desktop-config.json'));
  const savedCloud=configStore.read();
  const externalGw=(process.env.BECOMING_REMOTE_GATEWAY_URL||process.env.BECOMING_GATEWAY||savedCloud.remote_gateway_url||'').trim()||null;
  const gatewayToken=(process.env.BECOMING_GATEWAY_TOKEN||savedCloud.gateway_token||'').trim()||null;

  updater=new DesktopUpdater({
    currentVersion:appVersion,
    downloadDir:join(dataDir,'updates'),
    getServerUrl:()=>{
      const cur=configStore.read();
      return (process.env.BECOMING_UPDATE_SERVER_URL||cur.update_server_url||cur.remote_gateway_url||process.env.BECOMING_REMOTE_GATEWAY_URL||'').trim();
    }
  });

  launcher=new DesktopRuntimeLauncher({
    repoRoot,
    dataDir,
    gatewayUrl:externalGw,
    gatewayToken,
    preferredPort:SMOKE_OUT?0:undefined,
    nodeBinary:process.env.BECOMING_NODE_BIN||'node',
    onLog:({source,text})=>{
      if(process.env.BECOMING_DESKTOP_DEBUG==='1')console.error(`[${source}] ${text}`);
      if(/failed|error|exception|timeout|413|502|503|429/i.test(text)){
        try{
          const logFile=join(dataDir,'runtime-errors.log');
          if(existsSync(logFile)&&statSync(logFile).size>262144)writeFileSync(logFile,'');
          appendFileSync(logFile,`[${new Date().toISOString()}] [${source}] ${text}\n`);
        }catch{}
      }
    },
    onChildExit:({source})=>{
      if(!isQuitting){
        runtimeHealthy=false;
        updateTrayMenu();
        console.error(`[Becoming Desktop] Child process (${source}) exited unexpectedly`);
      }
    }
  });

  try{
    await launcher.start();
  }catch(err){
    console.error('Failed to launch Becoming local runtime:',err?.message||err);
    if(SMOKE_OUT){
      mkdirSync(dirname(SMOKE_OUT),{recursive:true});
      writeFileSync(SMOKE_OUT,JSON.stringify({ok:false,error:err?.message||String(err)},null,2)+'\n');
    }
    app.exit(1);
    return;
  }

  let initialBlockedApps=[];
  try{
    const initialStatus=await launcher.getDesktopStatus();
    trackingEnabled=initialStatus.settings?.tracking_enabled!==false;
    initialBlockedApps=initialStatus.settings?.blocked_apps||[];
    latestTodayMinutes=initialStatus.today?.total_active_minutes||0;
  }catch{}

  registerIpcHandlers();
  mainWindow=createMainWindow(launcher.webUrl);
  quickWindow=createQuickWindow(launcher.webUrl);

  if(!SMOKE_OUT){
    try{
      tray=new Tray(createTrayIcon());
      tray.on('click',()=>showMainWindow());
      updateTrayMenu();
    }catch{}

    try{
      globalShortcut.register(SHORTCUT_ACCEL,()=>toggleQuickWindow());
    }catch{}

    tracker=new DesktopActivityTracker({
      pollIntervalMs:Math.max(5000,Number(process.env.BECOMING_TRACK_INTERVAL_MS||20_000)),
      idleThresholdSeconds:Math.max(30,Number(process.env.BECOMING_IDLE_SECONDS||180)),
      blockedApps:initialBlockedApps,
      getIdleSeconds:()=>{
        try{return powerMonitor.getSystemIdleTime();}catch{return 0;}
      },
      onSample:async sample=>{
        try{
          await launcher.postActivitySample(sample);
          const status=await launcher.getDesktopStatus();
          trackingEnabled=status.settings?.tracking_enabled!==false;
          tracker.setEnabled(trackingEnabled);
          if(Array.isArray(status.settings?.blocked_apps))tracker.setBlockedApps(status.settings.blocked_apps);
          latestTodayMinutes=status.today?.total_active_minutes||latestTodayMinutes;
          updateTrayMenu();
          sendEventToMain({type:'activity-updated'});
        }catch{}
      }
    });
    tracker.setEnabled(trackingEnabled);
    tracker.start();

    launcher.startProactiveEventBridge((evName,payload)=>{
      if(evName!=='proactive_message'||!payload)return;
      if(Notification.isSupported()){
        const n=new Notification({
          title:payload.title||'Becoming 陪伴提醒',
          body:String(payload.body||payload.preview||'你有一条新的进展与建议').slice(0,180)
        });
        n.on('click',()=>showMainWindow('open-chat'));
        n.show();
      }
    });

    await mainWindow.loadURL(launcher.webUrl+'/');
    await quickWindow.loadURL(launcher.webUrl+'/desktop-quick');

    // Non-blocking background update check (5s after start, then every 6h) when a cloud server URL is configured.
    const runBgUpdateCheck=async()=>{
      try{
        const cfg=configStore.read();
        if(!cfg.auto_check_updates)return;
        const res=await updater.checkForUpdate();
        if(res?.update_available){
          availableUpdate=res;
          updateTrayMenu();
          sendEventToMain({type:'update-available',latest_version:res.latest_version,notes:res.notes||''});
          if(Notification.isSupported()){
            const n=new Notification({
              title:`Becoming 新版本 v${res.latest_version} 已发布`,
              body:String(res.notes||'点击查看更新说明并下载安装包').slice(0,140)
            });
            n.on('click',()=>showMainWindow('open-companion'));
            n.show();
          }
        }
      }catch{}
    };
    const initTimer=setTimeout(()=>void runBgUpdateCheck(),5000);
    initTimer.unref?.();
    updateCheckTimer=setInterval(()=>void runBgUpdateCheck(),6*3600*1000);
    updateCheckTimer.unref?.();
  }else{
    await runSmokeVerification();
  }
});

app.on('window-all-closed',()=>{
  if(SMOKE_OUT||isQuitting)app.quit();
});

let quitCleaned=false;
app.on('before-quit',async event=>{
  if(quitCleaned||!launcher)return;
  event.preventDefault();
  isQuitting=true;
  quitCleaned=true;
  try{if(updateCheckTimer)clearInterval(updateCheckTimer);}catch{}
  try{globalShortcut.unregisterAll();}catch{}
  try{tracker?.stop();}catch{}
  try{await launcher.stop();}catch{}
  app.exit(0);
});
