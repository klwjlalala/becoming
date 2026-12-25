const $=id=>document.getElementById(id);
let busy=false;
let checkinBusy=false;
let controller=null;

function syncTheme(){
  try{
    const saved=localStorage.getItem('becoming-theme');
    const prefersDark=window.matchMedia?.('(prefers-color-scheme: dark)').matches;
    const theme=(saved==='dark'||saved==='light')?saved:(prefersDark?'dark':'light');
    document.documentElement.dataset.theme=theme;
  }catch{}
}
syncTheme();
window.addEventListener('storage',e=>{if(e.key==='becoming-theme')syncTheme();});

if(!window.becomingDesktop?.isDesktop&&$('hud-hide'))$('hud-hide').hidden=true;

function formatMins(m){
  const n=Math.max(0,Math.round(Number(m)||0));
  if(n<60)return `${n} 分钟`;
  const h=Math.floor(n/60),r=n%60;
  return r?`${h}h ${r}m`:`${h} 小时`;
}

function cleanDisplayText(raw){
  return String(raw||'')
    .replace(/^\s*\[\[visual:[A-Za-z0-9_-]{3,40}\]\]\s*$/gm,'')
    .replace(/\[\[visual:[A-Za-z0-9_-]{3,40}\]\]/g,'')
    .replace(/\n{3,}/g,'\n\n')
    .trim();
}

function summarizeBlocksForHud(blocks){
  if(!Array.isArray(blocks)||!blocks.length)return '';
  const notes=[];
  for(const b of blocks){
    if(b?.type==='goal_plan')notes.push(`📋 已生成「${b.goal_title||'目标推进路线'}」交互卡片（点击右上角「主窗口」可一键采纳落盘）`);
    else if(b?.type==='archive_suggestion')notes.push(`🗂 已附带「${b.title||'归档建议'}」卡片（可在主窗口确认保存）`);
    else if(b?.type==='chart'||b?.type==='diagram'||b?.type==='concept_diagram')notes.push(`📊 已生成「${b.title||'结构图表'}」（可在主窗口查看完整视图）`);
  }
  return notes.length?'\n\n'+notes.join('\n'):'';
}

async function refreshHudStatus(){
  try{
    const res=await fetch('/api/desktop/status',{cache:'no-store'});
    if(res.status===401){location.href='/login';return;}
    if(!res.ok)return;
    const data=await res.json();
    const enabled=data.settings?.tracking_enabled!==false;
    const mins=data.today?.total_active_minutes||0;
    $('hud-dot')?.classList.toggle('is-paused',!enabled);
    if($('hud-status')){
      $('hud-status').textContent=!enabled?'感知已暂停':(mins>0?`今日专注 ${formatMins(mins)}`:'桌面陪伴中');
    }
  }catch{}
}

function setOutputText(text){
  const out=$('hud-output');
  if(!out)return;
  out.textContent=text;
  out.scrollTop=out.scrollHeight;
}

async function sendQuickMessage(text){
  const clean=String(text||'').trim();
  if(!clean||busy)return;
  busy=true;
  if($('hud-send'))$('hud-send').disabled=true;
  controller=new AbortController();
  setOutputText('正在思考…');
  try{
    const res=await fetch('/api/chat/stream',{
      method:'POST',
      headers:{'Content-Type':'application/json','Accept':'text/event-stream'},
      body:JSON.stringify({text:clean,request_id:crypto.randomUUID(),...(window.becomingDesktop?.isDesktop?{client_surface:'desktop'}:{})}),
      signal:controller.signal
    });
    if(res.status===401){location.href='/login';return;}
    if(!res.ok||!res.body)throw Error(`HTTP ${res.status}`);
    if($('hud-input')&&$('hud-input').value.trim()===clean)$('hud-input').value='';
    const reader=res.body.getReader();
    const decoder=new TextDecoder();
    let buffer='',accum='';
    while(true){
      const {value,done}=await reader.read();
      if(done)break;
      buffer+=decoder.decode(value,{stream:true});
      let idx;
      while((idx=buffer.indexOf('\n\n'))!==-1){
        const frame=buffer.slice(0,idx);
        buffer=buffer.slice(idx+2);
        let ev='message';const lines=[];
        for(const line of frame.split(/\r?\n/)){
          if(line.startsWith('event:'))ev=line.slice(6).trim();
          else if(line.startsWith('data:'))lines.push(line.slice(5).trim());
        }
        if(!lines.length)continue;
        let payload;try{payload=JSON.parse(lines.join('\n'));}catch{continue;}
        if(ev==='status'&&!accum){
          setOutputText(payload.tool?`正在执行 ${payload.tool}…`:'正在思考…');
        }else if(ev==='token'&&typeof payload.text==='string'){
          accum+=payload.text;
          setOutputText(cleanDisplayText(accum));
        }else if(ev==='done'&&payload.turn?.assistant){
          setOutputText(cleanDisplayText(payload.turn.assistant)+summarizeBlocksForHud(payload.turn.content_blocks));
        }else if(ev==='error'){
          setOutputText(payload.message||'暂时无法获取回复');
        }
      }
    }
    void refreshHudStatus();
  }catch(err){
    if(err?.name==='AbortError')setOutputText('已取消本次对话。');
    else setOutputText('请求失败：'+(err?.message||'请检查本地模型服务'));
  }finally{
    busy=false;
    controller=null;
    if($('hud-send'))$('hud-send').disabled=false;
    $('hud-input')?.focus();
  }
}

function hideHud(){
  if(controller){try{controller.abort();}catch{}}
  void window.becomingDesktop?.hideQuickWindow?.();
}

$('hud-form')?.addEventListener('submit',e=>{
  e.preventDefault();
  void sendQuickMessage($('hud-input')?.value);
});
$('chip-today')?.addEventListener('click',()=>{
  void sendQuickMessage('帮我看看我今天做了什么，用简短清晰的要点做个复盘，并告诉我下一步最小行动。');
});
$('chip-plan')?.addEventListener('click',()=>{
  if(window.becomingDesktop?.openMainWindow){
    void window.becomingDesktop.openMainWindow('goal-plan');
  }else if($('hud-input')){
    $('hud-input').value='帮我规划一个目标的达成路线：';
    $('hud-input').focus();
  }
});
$('chip-checkin')?.addEventListener('click',()=>{
  const form=$('hud-checkin-form');
  if(form){form.hidden=!form.hidden;if(!form.hidden)$('hud-checkin-title')?.focus();}
});
$('hud-checkin-form')?.addEventListener('submit',async e=>{
  e.preventDefault();
  if(checkinBusy)return;
  const title=$('hud-checkin-title')?.value.trim();
  const mins=Number($('hud-checkin-mins')?.value||25);
  if(!title)return;
  checkinBusy=true;
  if($('hud-checkin-submit'))$('hud-checkin-submit').disabled=true;
  try{
    const res=await fetch('/api/desktop/activity/checkin',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({title,category:'life',duration_minutes:mins})
    });
    if(res.status===401){location.href='/login';return;}
    if(!res.ok)throw Error(`HTTP ${res.status}`);
    $('hud-checkin-title').value='';
    $('hud-checkin-form').hidden=true;
    if(!busy)setOutputText(`已记入今日动态：「${title}」（${mins} 分钟）。`);
    void refreshHudStatus();
  }catch(err){
    if(!busy)setOutputText('记录失败：'+(err?.message||'未知错误'));
  }finally{
    checkinBusy=false;
    if($('hud-checkin-submit'))$('hud-checkin-submit').disabled=false;
  }
});
$('hud-open-main')?.addEventListener('click',()=>{
  if(window.becomingDesktop?.openMainWindow){
    void window.becomingDesktop.openMainWindow('open-chat');
  }else{
    location.href='/';
  }
});
$('hud-hide')?.addEventListener('click',hideHud);
window.addEventListener('keydown',e=>{
  if(e.key==='Escape')hideHud();
});

void refreshHudStatus();
$('hud-input')?.focus();
setInterval(()=>{if(document.visibilityState==='visible')void refreshHudStatus();},15000);
