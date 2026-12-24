import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {classifyActivity,sanitizeActivityInput} from '../../agent-runtime/desktop-activity.mjs';

const execFileAsync=promisify(execFile);

const SELF_WINDOW_RE=/becoming\s*quick\s*companion|快捷陪伴/i;

export async function detectActiveWindow({platform=process.platform,runner=execFileAsync}={}){
  try{
    if(platform==='linux'){
      // Try xdotool first (fast, lightweight on X11/XWayland).
      try{
        const {stdout:winIdRaw}=await runner('xdotool',['getactivewindow'],{timeout:1500});
        const winId=String(winIdRaw||'').trim();
        if(winId&&/^\d+$/.test(winId)){
          const [{stdout:clsOut},{stdout:nameOut}]=await Promise.all([
            runner('xdotool',['getwindowclassname',winId],{timeout:1500}).catch(()=>({stdout:''})),
            runner('xdotool',['getwindowname',winId],{timeout:1500}).catch(()=>({stdout:''}))
          ]);
          const appName=String(clsOut||'').trim();
          const windowTitle=String(nameOut||'').trim();
          if(appName||windowTitle)return {app_name:appName||'Desktop App',window_title:windowTitle};
        }
      }catch{}
      return null;
    }
    if(platform==='darwin'){
      const script=[
        'tell application "System Events"',
        '  set fp to first application process whose frontmost is true',
        '  set appName to name of fp',
        '  set winTitle to ""',
        '  try',
        '    set winTitle to name of front window of fp',
        '  end try',
        '  return appName & linefeed & winTitle',
        'end tell'
      ].join('\n');
      const {stdout}=await runner('osascript',['-e',script],{timeout:2000});
      const [appName='',windowTitle='']=String(stdout||'').split(/\r?\n/);
      if(appName.trim())return {app_name:appName.trim(),window_title:windowTitle.trim()};
      return null;
    }
    if(platform==='win32'){
      const ps=`
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class WinProbe {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint procId);
}
"@
$h = [WinProbe]::GetForegroundWindow()
$sb = New-Object System.Text.StringBuilder 256
[void][WinProbe]::GetWindowText($h, $sb, 256)
$procId = 0
[void][WinProbe]::GetWindowThreadProcessId($h, [ref]$procId)
$p = Get-Process -Id $procId -ErrorAction SilentlyContinue
Write-Output ($p.ProcessName + "\`n" + $sb.ToString())
`;
      const {stdout}=await runner('powershell.exe',['-NoProfile','-NonInteractive','-Command',ps],{timeout:2500});
      const [appName='',windowTitle='']=String(stdout||'').split(/\r?\n/);
      if(appName.trim())return {app_name:appName.trim(),window_title:windowTitle.trim()};
      return null;
    }
  }catch{}
  return null;
}

export class DesktopActivityTracker{
  constructor({
    pollIntervalMs=20_000,
    idleThresholdSeconds=180,
    detectWindow=detectActiveWindow,
    getIdleSeconds=()=>0,
    onSample=null,
    blockedApps=[]
  }={}){
    this.pollIntervalMs=Math.max(1000,Number(pollIntervalMs)||20_000);
    this.idleThresholdSeconds=Math.max(15,Number(idleThresholdSeconds)||180);
    this.detectWindow=detectWindow;
    this.getIdleSeconds=getIdleSeconds;
    this.onSample=onSample;
    this.blockedApps=Array.isArray(blockedApps)?blockedApps:[];
    this.enabled=true;
    this.timer=null;
    this.current=null;
    this._polling=false;
    this._lastPollAt=null;
  }

  setEnabled(enabled){
    this.enabled=Boolean(enabled);
    if(!this.enabled){
      this.current=null;
      this._lastPollAt=null;
    }
  }

  setBlockedApps(list){
    this.blockedApps=Array.isArray(list)?list:[];
  }

  getCurrentActivity(){
    return this.current;
  }

  async tickOnce(now=Date.now()){
    if(!this.enabled||this._polling)return {skipped:true,reason:this.enabled?'busy':'paused'};
    this._polling=true;
    try{
      const idleSec=Number(await this.getIdleSeconds())||0;
      if(idleSec>=this.idleThresholdSeconds){
        this._lastPollAt=now;
        this.current=null;
        return {skipped:true,reason:'user_idle',idle_seconds:idleSec};
      }
      const raw=await this.detectWindow();
      const elapsedSec=this._lastPollAt
        ?Math.max(1,Math.min(Math.round((now-this._lastPollAt)/1000),Math.ceil(this.pollIntervalMs/1000)*3))
        :Math.max(1,Math.round(this.pollIntervalMs/1000));
      this._lastPollAt=now;

      if(!raw||!raw.app_name)return {skipped:true,reason:'no_active_window'};
      if(SELF_WINDOW_RE.test(raw.window_title||''))return {skipped:true,reason:'self_hud_window'};

      const sanitized=sanitizeActivityInput({
        appName:raw.app_name,
        windowTitle:raw.window_title||'',
        blockedApps:this.blockedApps
      });
      if(sanitized.skip){
        this.current=null;
        return {skipped:true,reason:sanitized.reason};
      }

      const category=classifyActivity(sanitized.app_name,sanitized.window_title);
      const sample={
        app_name:sanitized.app_name,
        window_title:sanitized.window_title,
        category,
        duration_seconds:elapsedSec,
        started_at:new Date(now-elapsedSec*1000).toISOString(),
        ended_at:new Date(now).toISOString(),
        source:'desktop_observer'
      };
      this.current=sample;
      if(this.onSample)await this.onSample(sample);
      return {skipped:false,sample};
    }finally{
      this._polling=false;
    }
  }

  start(){
    if(this.timer)return;
    this._lastPollAt=Date.now();
    this.timer=setInterval(()=>{void this.tickOnce().catch(()=>{});},this.pollIntervalMs);
    this.timer.unref?.();
  }

  stop(){
    if(this.timer){
      clearInterval(this.timer);
      this.timer=null;
    }
    this._lastPollAt=null;
  }
}
