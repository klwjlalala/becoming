import {randomUUID} from 'node:crypto';
import {existsSync,lstatSync,readdirSync,realpathSync,statSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {execFileSync} from 'node:child_process';

export const ACTIVITY_CATEGORIES=Object.freeze({
  coding:'编程开发',
  writing:'写作文档',
  reading:'阅读学习',
  research:'检索调研',
  communication:'沟通协作',
  design:'设计创作',
  planning:'规划思考',
  media:'影音休闲',
  life:'现实生活',
  other:'其他活动'
});

export const VALID_ACTIVITY_CATEGORIES=Object.freeze(Object.keys(ACTIVITY_CATEGORIES));

const DATE_RE=/^\d{4}-\d{2}-\d{2}$/;
const SQLITE_UTC_RE=/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const SENSITIVE_APP_RE=/1password|bitwarden|keepass|keychain|lastpass|dashlane|enpass|authenticator|metamask|ledger\s*live|alipay|wechat\s*pay|支付宝|网银|银行/i;
const INCOGNITO_TITLE_RE=/incognito|inprivate|private\s+browsing|无痕|隐私浏览/i;
const SENSITIVE_TITLE_RE=/password|passwd|secret|api[\s_-]?key|access[\s_-]?token|private[\s_-]?key|sign\s*in|log\s*in|登录|验证码|付款|支付|信用卡|银行卡|otp|2fa/i;
const QUERY_SECRET_RE=/([?&#](?:token|key|api_key|access_token|secret|auth|password|code|session)=)[^&#\s]+/gi;
const LONG_TOKEN_RE=/\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|eyJ[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[0-9A-Za-z-]{10,})\b/g;

const SKIP_DIRS=new Set([
  '.git','node_modules','.venv','venv','__pycache__','dist','build','.next','.nuxt',
  '.cache','target','.idea','.vscode','coverage','.turbo','.parcel-cache','out',
  '.ssh','.gnupg','.aws','.kube','.docker','.config','secrets','credentials'
]);
const SENSITIVE_DIR_RE=/^(?:\.ssh|\.gnupg|\.aws|\.kube|\.docker|.*secret.*|.*credential.*|.*private.*key.*)$/i;
const SENSITIVE_FILE_RE=/^(?:\.env(?:\..+)?|\.npmrc|\.netrc|\.pypirc|id_rsa.*|id_ed25519.*|id_ecdsa.*|.*secret.*|.*credential.*|.*password.*)$|\.(?:pem|key|p12|pfx|jks|keystore|ovpn|kdbx|sqlite|sqlite3|db|sqlite-wal|sqlite-shm|sqlite3-wal|sqlite3-shm|db-wal|db-shm)$/i;

function parseTimestamp(iso){
  if(!iso||typeof iso!=='string')return null;
  const normalized=SQLITE_UTC_RE.test(iso)?iso.replace(' ','T')+'Z':iso;
  const d=new Date(normalized);
  return Number.isNaN(d.getTime())?null:d;
}

export function scrubSecrets(text=''){
  return String(text||'').replace(QUERY_SECRET_RE,'$1[REDACTED]').replace(LONG_TOKEN_RE,'[REDACTED]');
}

export function formatDateKey(date=new Date(),timeZone='Asia/Shanghai'){
  try{
    const parts=new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(date);
    const y=parts.find(p=>p.type==='year')?.value;
    const m=parts.find(p=>p.type==='month')?.value;
    const d=parts.find(p=>p.type==='day')?.value;
    if(y&&m&&d)return `${y}-${m}-${d}`;
  }catch{}
  return date.toISOString().slice(0,10);
}

export function isValidDateKey(value){
  if(typeof value!=='string'||!DATE_RE.test(value))return false;
  const [y,m,d]=value.split('-').map(Number);
  const dt=new Date(Date.UTC(y,m-1,d));
  return dt.getUTCFullYear()===y&&dt.getUTCMonth()===m-1&&dt.getUTCDate()===d;
}

export function classifyActivity(appName='',windowTitle=''){
  const text=`${appName} ${windowTitle}`.toLowerCase();
  if(/code|vscode|cursor|zed|webstorm|pycharm|intellij|neovim|vim|emacs|terminal|iterm|kitty|alacritty|wezterm|warp|konsole|gnome-terminal|powershell|cmd|github|gitlab|postman|insomnia|docker|dbeaver/.test(text))return 'coding';
  if(/obsidian|notion|typora|logseq|word|wps|pages|libreoffice\s*writer|google\s*docs|feishu\s*doc|飞书文档|语雀|石墨|markdown|笔记/.test(text))return 'writing';
  if(/figma|sketch|photoshop|illustrator|blender|canva|excalidraw|miro|剪映|premiere|davinci/.test(text))return 'design';
  if(/kindle|calibre|zotero|pdf|epub|readwise|微信读书|知乎|substack|medium|arxiv|wikipedia|维基百科|文档|docs/.test(text))return 'reading';
  if(/slack|discord|wechat|微信|feishu|飞书|dingtalk|钉钉|teams|zoom|telegram|mail|outlook|thunderbird|gmail/.test(text))return 'communication';
  if(/calendar|日历|todoist|things|ticktick|滴答|linear|jira|trello|becoming|成为更好的自己/.test(text))return 'planning';
  if(/youtube|bilibili|b站|netflix|spotify|music|网易云|qq音乐|steam|vlc|mpv|抖音|小红书|weibo|twitter|x\.com/.test(text))return 'media';
  if(/chrome|firefox|edge|safari|arc|brave|chromium|browser/.test(text))return 'research';
  return 'other';
}

export function sanitizeActivityInput({appName,windowTitle='',blockedApps=[],isManual=false}){
  // Run all privacy/incognito checks on FULL untruncated strings first so suffix markers like "(Incognito)" cannot bypass via truncation.
  const fullApp=String(appName||'').trim().replace(/\s+/g,' ');
  const fullTitle=String(windowTitle||'').trim().replace(/\s+/g,' ');
  if(!fullApp)return {skip:true,reason:'empty_app'};
  if(!isManual){
    const lowerApp=fullApp.toLowerCase();
    if(blockedApps.some(b=>b&&lowerApp.includes(String(b).toLowerCase()))){
      return {skip:true,reason:'blocked_app'};
    }
    if(SENSITIVE_APP_RE.test(fullApp)||SENSITIVE_APP_RE.test(fullTitle)){
      return {skip:true,reason:'sensitive_app'};
    }
    if(INCOGNITO_TITLE_RE.test(fullTitle)){
      return {skip:true,reason:'incognito_window'};
    }
  }
  let safeTitle=fullTitle;
  let redacted=false;
  if(!isManual&&SENSITIVE_TITLE_RE.test(safeTitle)){
    safeTitle='';
    redacted=true;
  }else{
    const cleaned=scrubSecrets(safeTitle);
    if(cleaned!==safeTitle){
      safeTitle=cleaned;
      redacted=true;
    }
  }
  const safeApp=scrubSecrets(fullApp).slice(0,80);
  if(safeApp!==fullApp.slice(0,80))redacted=true;
  return {skip:false,app_name:safeApp,window_title:safeTitle.slice(0,180),redacted};
}

function isRestrictedWorkspacePath(targetPath,{extraDeniedRoots=[]}={}){
  const resolved=resolve(targetPath);
  const norm=process.platform==='win32'?resolved.toLowerCase():resolved;
  // Block filesystem root (/ or C:\)
  if(norm===sep||/^[a-z]:\\?$/i.test(norm))return true;
  const home=resolve(homedir());
  const denied=[
    '/etc','/root','/proc','/sys','/dev','/var','/boot','/run','/sbin','/usr/sbin',
    'c:\\windows','c:\\programdata','c:\\system volume information',
    join(home,'.ssh'),join(home,'.gnupg'),join(home,'.aws'),join(home,'.kube'),join(home,'.docker'),
    ...extraDeniedRoots.filter(Boolean).map(p=>resolve(p))
  ];
  for(const raw of denied){
    const d=process.platform==='win32'?raw.toLowerCase():raw;
    if(norm===d||norm.startsWith(d+sep))return true;
  }
  // Never authorize the bare home directory itself (too broad; user must select specific project folders).
  const homeNorm=process.platform==='win32'?home.toLowerCase():home;
  if(norm===homeNorm)return true;
  return false;
}

function parseJsonArray(raw){
  try{
    const parsed=JSON.parse(raw||'[]');
    return Array.isArray(parsed)?parsed:[];
  }catch{
    return [];
  }
}

export class DesktopCompanionStore{
  constructor(store,{allowLocalWorkspace=true,deniedWorkspaceRoots=[]}={}){
    if(!store?.db)throw Error('Store with SQLite db is required');
    this.store=store;
    this.db=store.db;
    this.allowLocalWorkspace=Boolean(allowLocalWorkspace);
    this.deniedWorkspaceRoots=Array.isArray(deniedWorkspaceRoots)?deniedWorkspaceRoots:[];
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS desktop_activity_sessions(
        id TEXT PRIMARY KEY,
        date_key TEXT NOT NULL,
        app_name TEXT NOT NULL CHECK(length(trim(app_name)) BETWEEN 1 AND 80),
        window_title TEXT NOT NULL DEFAULT '' CHECK(length(window_title)<=180),
        category TEXT NOT NULL CHECK(category IN ('coding','writing','reading','research','communication','design','planning','media','life','other')),
        started_at TEXT NOT NULL,
        ended_at TEXT NOT NULL,
        duration_seconds INTEGER NOT NULL CHECK(duration_seconds BETWEEN 1 AND 43200),
        source TEXT NOT NULL DEFAULT 'desktop_observer' CHECK(source IN ('desktop_observer','manual','workspace')),
        note TEXT NOT NULL DEFAULT '' CHECK(length(note)<=400),
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS desktop_activity_date_started ON desktop_activity_sessions(date_key, started_at DESC);
      CREATE TABLE IF NOT EXISTS desktop_settings(
        id INTEGER PRIMARY KEY CHECK(id=1),
        tracking_enabled INTEGER NOT NULL DEFAULT 1 CHECK(tracking_enabled IN (0,1)),
        blocked_apps TEXT NOT NULL DEFAULT '[]',
        workspace_roots TEXT NOT NULL DEFAULT '[]',
        timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
        local_fs_access_mode TEXT NOT NULL DEFAULT 'full',
        updated_at TEXT NOT NULL
      );
    `);
    const settingCols=this.db.prepare('PRAGMA table_info(desktop_settings)').all().map(c=>c.name);
    if(!settingCols.includes('local_fs_access_mode')){
      this.db.exec("ALTER TABLE desktop_settings ADD COLUMN local_fs_access_mode TEXT NOT NULL DEFAULT 'full'");
    }
  }

  getSettings(){
    const row=this.db.prepare('SELECT tracking_enabled,blocked_apps,workspace_roots,timezone,local_fs_access_mode,updated_at FROM desktop_settings WHERE id=1').get();
    if(!row){
      return {
        tracking_enabled:true,
        blocked_apps:[],
        workspace_roots:[],
        timezone:'Asia/Shanghai',
        local_fs_access_mode:this.allowLocalWorkspace?'full':'off',
        updated_at:null
      };
    }
    const rawMode=typeof row.local_fs_access_mode==='string'?row.local_fs_access_mode.trim():'full';
    const localFsMode=!this.allowLocalWorkspace?'off':(['full','workspace','off'].includes(rawMode)?rawMode:'full');
    return {
      tracking_enabled:Boolean(row.tracking_enabled),
      blocked_apps:parseJsonArray(row.blocked_apps).filter(x=>typeof x==='string'&&x.trim()).slice(0,50),
      workspace_roots:this.allowLocalWorkspace
        ?parseJsonArray(row.workspace_roots).filter(x=>typeof x==='string'&&x.trim()).slice(0,12)
        :[],
      timezone:typeof row.timezone==='string'&&row.timezone.trim()?row.timezone:'Asia/Shanghai',
      local_fs_access_mode:localFsMode,
      updated_at:row.updated_at
    };
  }

  updateSettings(patch={}){
    if(!patch||typeof patch!=='object'||Array.isArray(patch))throw Error('Invalid desktop settings');
    const current=this.getSettings();
    const tracking_enabled=Object.hasOwn(patch,'tracking_enabled')
      ?(typeof patch.tracking_enabled==='boolean'?patch.tracking_enabled:(()=>{throw Error('Invalid tracking_enabled');})())
      :current.tracking_enabled;

    let blocked_apps=current.blocked_apps;
    if(Object.hasOwn(patch,'blocked_apps')){
      if(!Array.isArray(patch.blocked_apps)||patch.blocked_apps.length>50)throw Error('Invalid blocked_apps');
      blocked_apps=[...new Set(patch.blocked_apps.map(v=>{
        if(typeof v!=='string')throw Error('Invalid blocked app entry');
        return v.trim().toLowerCase().slice(0,60);
      }).filter(Boolean))];
    }

    let workspace_roots=current.workspace_roots;
    if(Object.hasOwn(patch,'workspace_roots')){
      if(!this.allowLocalWorkspace)throw Error('Local workspace authorization is only available in single-user desktop mode');
      if(!Array.isArray(patch.workspace_roots)||patch.workspace_roots.length>12)throw Error('Invalid workspace_roots');
      const cleaned=[];
      for(const raw of patch.workspace_roots){
        if(typeof raw!=='string'||!raw.trim()||raw.length>400)throw Error('Invalid workspace root path');
        const trimmed=raw.trim();
        if(!isAbsolute(trimmed))throw Error('Workspace root must be an absolute path');
        const resolved=resolve(trimmed);
        if(isRestrictedWorkspacePath(resolved,{extraDeniedRoots:this.deniedWorkspaceRoots})){
          throw Error('Restricted system or sensitive directory cannot be authorized');
        }
        let canonical=resolved;
        if(existsSync(resolved)){
          const st=statSync(resolved);
          if(!st.isDirectory())throw Error('Workspace root must be a directory');
          canonical=realpathSync(resolved);
          if(isRestrictedWorkspacePath(canonical,{extraDeniedRoots:this.deniedWorkspaceRoots})){
            throw Error('Restricted system or sensitive directory cannot be authorized');
          }
        }
        if(!cleaned.includes(canonical))cleaned.push(canonical);
      }
      workspace_roots=cleaned;
    }

    let timezone=current.timezone;
    if(Object.hasOwn(patch,'timezone')){
      if(typeof patch.timezone!=='string'||!patch.timezone.trim()||patch.timezone.length>64)throw Error('Invalid timezone');
      try{new Intl.DateTimeFormat('en-US',{timeZone:patch.timezone.trim()});}catch{throw Error('Invalid timezone');}
      timezone=patch.timezone.trim();
    }

    let local_fs_access_mode=current.local_fs_access_mode;
    if(Object.hasOwn(patch,'local_fs_access_mode')){
      if(!this.allowLocalWorkspace)throw Error('Local filesystem access is only available in single-user desktop mode');
      if(typeof patch.local_fs_access_mode!=='string'||!['full','workspace','off'].includes(patch.local_fs_access_mode)){
        throw Error('Invalid local_fs_access_mode');
      }
      local_fs_access_mode=patch.local_fs_access_mode;
    }

    const now=new Date().toISOString();
    this.db.prepare(`
      INSERT INTO desktop_settings(id,tracking_enabled,blocked_apps,workspace_roots,timezone,local_fs_access_mode,updated_at)
      VALUES(1,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET
        tracking_enabled=excluded.tracking_enabled,
        blocked_apps=excluded.blocked_apps,
        workspace_roots=excluded.workspace_roots,
        timezone=excluded.timezone,
        local_fs_access_mode=excluded.local_fs_access_mode,
        updated_at=excluded.updated_at
    `).run(tracking_enabled?1:0,JSON.stringify(blocked_apps),JSON.stringify(workspace_roots),timezone,local_fs_access_mode,now);
    return this.getSettings();
  }

  recordSession(input={}){
    if(!input||typeof input!=='object'||Array.isArray(input))throw Error('Invalid activity session');
    const settings=this.getSettings();
    const source=input.source||'desktop_observer';
    if(!['desktop_observer','manual','workspace'].includes(source))throw Error('Invalid activity source');
    if(source==='desktop_observer'&&!settings.tracking_enabled){
      return {recorded:false,skipped:true,reason:'tracking_paused'};
    }
    const sanitized=sanitizeActivityInput({
      appName:input.app_name??input.title??'',
      windowTitle:input.window_title??'',
      blockedApps:source==='desktop_observer'?settings.blocked_apps:[],
      isManual:source==='manual'
    });
    if(sanitized.skip){
      return {recorded:false,skipped:true,reason:sanitized.reason};
    }
    const duration=Number(input.duration_seconds);
    if(!Number.isFinite(duration)||duration<1||duration>43200)throw Error('Invalid duration_seconds');
    const durationSec=Math.round(duration);
    const endedAt=input.ended_at?new Date(input.ended_at):new Date();
    if(Number.isNaN(endedAt.getTime()))throw Error('Invalid ended_at');
    const startedAt=input.started_at?new Date(input.started_at):new Date(endedAt.getTime()-durationSec*1000);
    if(Number.isNaN(startedAt.getTime()))throw Error('Invalid started_at');
    const dateKey=input.date_key&&isValidDateKey(input.date_key)
      ?input.date_key
      :formatDateKey(startedAt,settings.timezone);
    const category=VALID_ACTIVITY_CATEGORIES.includes(input.category)
      ?input.category
      :(source==='manual'?'life':classifyActivity(sanitized.app_name,sanitized.window_title));
    const note=typeof input.note==='string'?scrubSecrets(input.note.trim()).slice(0,400):'';

    // Coalesce consecutive desktop_observer heartbeats for the same app/window within 120s.
    if(source==='desktop_observer'){
      const latest=this.db.prepare(`
        SELECT * FROM desktop_activity_sessions
        WHERE date_key=? AND source='desktop_observer'
        ORDER BY ended_at DESC, rowid DESC LIMIT 1
      `).get(dateKey);
      if(latest&&latest.app_name===sanitized.app_name&&latest.window_title===sanitized.window_title&&latest.category===category){
        const prevEnd=Date.parse(latest.ended_at);
        const gapMs=startedAt.getTime()-prevEnd;
        const mergedDuration=latest.duration_seconds+durationSec;
        if(Number.isFinite(prevEnd)&&gapMs>=-5000&&gapMs<=120_000&&mergedDuration<=43200){
          const nextEnd=endedAt.getTime()>prevEnd?endedAt.toISOString():latest.ended_at;
          this.db.prepare('UPDATE desktop_activity_sessions SET ended_at=?,duration_seconds=? WHERE id=?')
            .run(nextEnd,mergedDuration,latest.id);
          return {
            recorded:true,
            merged:true,
            redacted:sanitized.redacted,
            session:this.db.prepare('SELECT * FROM desktop_activity_sessions WHERE id=?').get(latest.id)
          };
        }
      }
    }

    const id=randomUUID();
    const now=new Date().toISOString();
    this.db.prepare(`
      INSERT INTO desktop_activity_sessions(id,date_key,app_name,window_title,category,started_at,ended_at,duration_seconds,source,note,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)
    `).run(id,dateKey,sanitized.app_name,sanitized.window_title,category,startedAt.toISOString(),endedAt.toISOString(),durationSec,source,note,now);
    return {
      recorded:true,
      merged:false,
      redacted:sanitized.redacted,
      session:this.db.prepare('SELECT * FROM desktop_activity_sessions WHERE id=?').get(id)
    };
  }

  logManualCheckin({title,category='life',duration_minutes=15,note='',date_key=null}={}){
    const cleanTitle=typeof title==='string'?title.trim().slice(0,80):'';
    if(!cleanTitle)throw Error('Activity title is required');
    const mins=Number(duration_minutes);
    if(!Number.isFinite(mins)||mins<1||mins>720)throw Error('duration_minutes must be between 1 and 720');
    const safeCat=VALID_ACTIVITY_CATEGORIES.includes(category)?category:'life';
    return this.recordSession({
      app_name:cleanTitle,
      window_title:'',
      category:safeCat,
      duration_seconds:Math.round(mins*60),
      source:'manual',
      note:typeof note==='string'?note.trim().slice(0,400):'',
      date_key:date_key&&isValidDateKey(date_key)?date_key:null
    });
  }

  listSessions({dateKey=null,limit=2000}={}){
    const settings=this.getSettings();
    const targetDate=dateKey&&isValidDateKey(dateKey)?dateKey:formatDateKey(new Date(),settings.timezone);
    const safeLimit=Math.max(1,Math.min(2000,Number(limit)||2000));
    return this.db.prepare(`
      SELECT * FROM desktop_activity_sessions
      WHERE date_key=?
      ORDER BY started_at ASC, rowid ASC
      LIMIT ?
    `).all(targetDate,safeLimit);
  }

  deleteSession(id){
    if(typeof id!=='string'||!id.trim())return false;
    return this.db.prepare('DELETE FROM desktop_activity_sessions WHERE id=?').run(id.trim()).changes>0;
  }

  clearDay(dateKey=null){
    const settings=this.getSettings();
    const targetDate=dateKey&&isValidDateKey(dateKey)?dateKey:formatDateKey(new Date(),settings.timezone);
    return this.db.prepare('DELETE FROM desktop_activity_sessions WHERE date_key=?').run(targetDate).changes;
  }

  summarizeDay({dateKey=null,includeTimeline=true,growthStore=null}={}){
    const settings=this.getSettings();
    const targetDate=dateKey&&isValidDateKey(dateKey)?dateKey:formatDateKey(new Date(),settings.timezone);
    const sessions=this.listSessions({dateKey:targetDate,limit:2000});

    let totalSeconds=0;
    let contextSwitches=0;
    let prevApp=null;
    let longest=null;
    const byCategory=new Map();
    const byApp=new Map();
    const manualCheckins=[];

    for(const s of sessions){
      totalSeconds+=s.duration_seconds;
      if(s.source==='desktop_observer'){
        if(prevApp&&prevApp!==s.app_name)contextSwitches++;
        prevApp=s.app_name;
      }
      if(!longest||s.duration_seconds>longest.duration_seconds){
        longest=s;
      }
      byCategory.set(s.category,(byCategory.get(s.category)||0)+s.duration_seconds);
      const appKey=`${s.app_name}::${s.category}`;
      const appRow=byApp.get(appKey)||{app_name:s.app_name,category:s.category,seconds:0};
      appRow.seconds+=s.duration_seconds;
      byApp.set(appKey,appRow);
      if(s.source==='manual'){
        manualCheckins.push({
          id:s.id,
          title:s.app_name,
          category:s.category,
          category_label:ACTIVITY_CATEGORIES[s.category]||s.category,
          minutes:Math.max(1,Math.round(s.duration_seconds/60)),
          note:s.note,
          started_at:s.started_at
        });
      }
    }

    const totalMinutes=totalSeconds>0?Math.max(1,Math.round(totalSeconds/60)):0;
    const categories=[...byCategory.entries()]
      .sort((a,b)=>b[1]-a[1])
      .map(([cat,sec])=>({
        category:cat,
        label:ACTIVITY_CATEGORIES[cat]||cat,
        minutes:Math.max(1,Math.round(sec/60)),
        seconds:sec,
        share_pct:totalSeconds>0?Math.round((sec/totalSeconds)*1000)/10:0
      }));

    const topApps=[...byApp.values()]
      .sort((a,b)=>b.seconds-a.seconds)
      .slice(0,6)
      .map(item=>({
        app_name:item.app_name,
        category:item.category,
        category_label:ACTIVITY_CATEGORIES[item.category]||item.category,
        minutes:Math.max(1,Math.round(item.seconds/60))
      }));

    // Cross-reference Becoming's own records for the same date (handling SQLite UTC timestamps cleanly).
    const sameDay=iso=>{
      const d=parseTimestamp(iso);
      if(!d)return false;
      return formatDateKey(d,settings.timezone)===targetDate;
    };
    const learningTouched=this.store.learningRecords(50)
      .filter(r=>sameDay(r.updated_at)||sameDay(r.created_at))
      .slice(0,8)
      .map(r=>({id:r.id,topic:r.topic,status:r.status}));
    const practices=this.store.practiceRecords(50)
      .filter(r=>sameDay(r.completed_at)||sameDay(r.created_at))
      .slice(0,8);
    const practiceMinutes=Math.round(practices.reduce((sum,p)=>sum+(p.completed_seconds||0),0)/60);
    const fragmentsToday=this.store.fragments(50)
      .filter(f=>sameDay(f.created_at))
      .slice(0,6)
      .map(f=>({id:f.id,kind:f.record_kind,title:f.title||f.text.slice(0,40)}));

    let goalsSummary={active_count:0,pending_actions_today:[],completed_actions_today:[]};
    if(growthStore){
      try{
        const goals=growthStore.listGoals({limit:50});
        const activeGoals=goals.filter(g=>g.status==='active');
        const allItems=growthStore.db.prepare("SELECT id,goal_id,text,status,due_date,pinned_today,created_at,updated_at FROM growth_items WHERE kind='action' ORDER BY id DESC LIMIT 120").all();
        const pendingToday=allItems.filter(a=>a.status==='pending'&&(a.pinned_today||a.due_date===targetDate)).slice(0,8);
        const completedToday=allItems.filter(a=>a.status==='done'&&sameDay(a.updated_at||a.created_at)).slice(0,8);
        goalsSummary={
          active_count:activeGoals.length,
          active_goals:activeGoals.slice(0,6).map(g=>({id:g.id,text:g.text,action_done:g.action_done||0,action_total:g.action_total||0})),
          pending_actions_today:pendingToday.map(a=>({id:a.id,goal_id:a.goal_id,text:a.text,pinned_today:Boolean(a.pinned_today),due_date:a.due_date})),
          completed_actions_today:completedToday.map(a=>({id:a.id,goal_id:a.goal_id,text:a.text}))
        };
      }catch{}
    }

    const desktopObserverCount=sessions.filter(s=>s.source==='desktop_observer').length;
    const hasAnyData=sessions.length>0||learningTouched.length>0||practices.length>0||fragmentsToday.length>0||(goalsSummary.completed_actions_today?.length||0)>0;
    const honestyNote=!desktopObserverCount
      ?(settings.tracking_enabled
        ?'今日尚无桌面窗口自动采样记录（桌面助手可能刚启动或处于网页模式）；请只基于已存在的手动打卡与 Becoming 内部记录客观总结，切勿编造用户用过哪些软件。'
        :'用户当前已暂停桌面活动感知；请尊重隐私，仅基于手动打卡与 Becoming 内部记录总结，切勿猜测未记录的桌面活动。')
      :null;

    return {
      date:targetDate,
      timezone:settings.timezone,
      tracking_enabled:settings.tracking_enabled,
      total_active_minutes:totalMinutes,
      total_active_seconds:totalSeconds,
      session_count:sessions.length,
      desktop_observer_sessions:desktopObserverCount,
      context_switches:contextSwitches,
      longest_focus_block:longest?{
        app_name:longest.app_name,
        window_title:longest.window_title,
        category:longest.category,
        category_label:ACTIVITY_CATEGORIES[longest.category]||longest.category,
        minutes:Math.max(1,Math.round(longest.duration_seconds/60))
      }:null,
      categories,
      top_apps:topApps,
      manual_checkins:manualCheckins,
      ...(includeTimeline?{
        timeline:sessions.slice(-24).map(s=>({
          id:s.id,
          app_name:s.app_name,
          window_title:s.window_title,
          category:s.category,
          category_label:ACTIVITY_CATEGORIES[s.category]||s.category,
          minutes:Math.max(1,Math.round(s.duration_seconds/60)),
          started_at:s.started_at,
          ended_at:s.ended_at,
          source:s.source,
          note:s.note
        }))
      }:{}),
      becoming_activity:{
        learning_touched:learningTouched,
        practices_completed_count:practices.length,
        practices_completed_minutes:practiceMinutes,
        fragments_logged:fragmentsToday,
        goals:goalsSummary
      },
      has_any_data:hasAnyData,
      ...(honestyNote?{honesty_note:honestyNote}:{})
    };
  }

  scanAuthorizedWorkspaces({hours=24,maxFiles=20}={}){
    if(!this.allowLocalWorkspace){
      return {
        configured:false,
        roots:[],
        message:'本地项目目录扫描仅在单用户本地桌面助手模式下可用。'
      };
    }
    const settings=this.getSettings();
    const roots=settings.workspace_roots;
    if(!roots.length){
      return {
        configured:false,
        roots:[],
        local_fs_access_mode:settings.local_fs_access_mode,
        message:settings.local_fs_access_mode==='full'
          ?'未单独固定工作区列表，但当前已开启完整本地文件读写，你可以直接调用 local_find_files 或 local_list_dir 查看用户电脑上的项目目录与近期修改文件。'
          :'尚未授权任何本地工作目录。用户可在「设置 → 桌面陪伴与更新」中添加允许查看的项目文件夹或开启完整本地读写。'
      };
    }
    const safeHours=Math.max(1,Math.min(168,Number(hours)||24));
    const safeMax=Math.max(1,Math.min(40,Number(maxFiles)||20));
    const cutoffMs=Date.now()-safeHours*3600*1000;
    const reports=[];

    for(const rawRoot of roots.slice(0,6)){
      if(!existsSync(rawRoot)){
        reports.push({root:rawRoot,name:basename(rawRoot),available:false,error:'directory_not_found',recent_files:[],git_commits:[]});
        continue;
      }
      let rootReal;
      try{
        const st=statSync(rawRoot);
        if(!st.isDirectory())continue;
        rootReal=realpathSync(rawRoot);
        if(isRestrictedWorkspacePath(rootReal,{extraDeniedRoots:this.deniedWorkspaceRoots})){
          reports.push({root:rawRoot,name:basename(rawRoot),available:false,error:'restricted_directory',recent_files:[],git_commits:[]});
          continue;
        }
      }catch{
        reports.push({root:rawRoot,name:basename(rawRoot),available:false,error:'unreadable_directory',recent_files:[],git_commits:[]});
        continue;
      }

      const recentFiles=[];
      const queue=[{dir:rootReal,depth:0}];
      let inspected=0;
      const maxInspected=400;

      while(queue.length&&inspected<maxInspected){
        const {dir,depth}=queue.shift();
        let entries;
        try{entries=readdirSync(dir,{withFileTypes:true});}catch{continue;}
        for(const entry of entries){
          if(inspected>=maxInspected)break;
          inspected++;
          const name=entry.name;
          if(SKIP_DIRS.has(name)||name.startsWith('.env'))continue;
          const full=join(dir,name);
          let lstat;
          try{lstat=lstatSync(full);}catch{continue;}
          if(lstat.isSymbolicLink())continue; // Never follow symlinks out of authorized root
          let realPath;
          try{realPath=realpathSync(full);}catch{continue;}
          if(realPath!==rootReal&&!realPath.startsWith(rootReal+sep))continue;

          if(lstat.isDirectory()){
            if(SENSITIVE_DIR_RE.test(name))continue;
            if(depth<3)queue.push({dir:realPath,depth:depth+1});
          }else if(lstat.isFile()){
            if(SENSITIVE_FILE_RE.test(name))continue;
            if(lstat.mtimeMs>=cutoffMs){
              recentFiles.push({
                path:relative(rootReal,realPath).replace(/\\/g,'/'),
                modified_at:new Date(lstat.mtimeMs).toISOString(),
                size_bytes:lstat.size
              });
            }
          }
        }
      }

      recentFiles.sort((a,b)=>b.modified_at.localeCompare(a.modified_at));

      let gitCommits=[];
      const gitDir=join(rootReal,'.git');
      let hasSafeGitDir=false;
      try{
        const gst=lstatSync(gitDir);
        hasSafeGitDir=gst.isDirectory()&&!gst.isSymbolicLink();
      }catch{}
      if(hasSafeGitDir){
        try{
          const out=execFileSync('git',[
            '-c','core.fsmonitor=false',
            '-C',rootReal,'log',
            `--since=${safeHours} hours ago`,
            '--max-count=10',
            '--pretty=format:%h|%ad|%s',
            '--date=short'
          ],{
            encoding:'utf8',
            timeout:1500,
            env:{...process.env,GIT_TERMINAL_PROMPT:'0'},
            stdio:['ignore','pipe','ignore']
          });
          gitCommits=out.split('\n').filter(Boolean).map(line=>{
            const [hash,date,...rest]=line.split('|');
            return {hash,date,subject:scrubSecrets(rest.join('|')).slice(0,120)};
          });
        }catch{}
      }

      reports.push({
        root:rootReal,
        name:basename(rootReal),
        available:true,
        recent_files:recentFiles.slice(0,safeMax),
        git_commits:gitCommits,
        truncated:recentFiles.length>safeMax||inspected>=maxInspected
      });
    }

    return {
      configured:true,
      hours:safeHours,
      roots:reports
    };
  }
}
