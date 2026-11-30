const $=id=>document.getElementById(id);
const state={data:null,tab:'explore',filter:'',includeHistory:false,loading:false,detailSeq:0};
const labels={fact:'事实',experience:'经历',subjective:'感受与偏好',values:'价值观',motivation:'内在动机',needs:'需要',goals:'目标与向往',patterns:'反复出现的模式',cognition:'认知方式',self_concept:'自我认识',constraints:'现实约束',tensions:'内在张力',explicit_statement:'明确陈述',self_interpretation:'自我解释',ai_inference:'AI 推断',repeated_expression:'反复表达',reported_outcome:'用户反馈',confirmed:'已确认',unconfirmed:'尚未确认',rejected:'已否定',disputed:'存在冲突',active:'当前认识',superseded:'历史版本',expired:'已过时',support:'支持依据',counter:'不同或反向依据',qualifies:'限定条件'};
const label=x=>labels[x]||x;
const date=x=>{const d=new Date(x);return Number.isFinite(d.getTime())?d.toLocaleDateString('zh-CN'):'';};
function el(tag,cls,text){const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;}
function button(text,fn,cls='about-button'){const b=el('button',cls,text);b.type='button';b.addEventListener('click',fn);return b;}
function link(text,url){const a=el('a','about-link',text);a.href=url;return a;}
function toast(text){const t=$('toast');t.textContent=text;t.classList.add('visible');clearTimeout(toast.timer);toast.timer=setTimeout(()=>t.classList.remove('visible'),2600);}
async function api(path,opts){const res=await fetch(path,opts);const data=await res.json();if(!res.ok)throw Error(data.error||'读取失败');return data;}
function sourceLink(source,text='查看原始对话'){
  if(!source)return el('span','about-meta','原始记录不可用');
  const q=new URLSearchParams();if(source.conversation_id!=='default')q.set('exploration',source.conversation_id);q.set('around',source.turn_id);
  return link(text,'/?'+q.toString());
}
function correction(text){
  const draft='请更新你对我的理解。关于「'+text+'」，我想纠正的是：';
  sessionStorage.setItem('becoming-about-correction',draft);location.href='/';
}
function empty(text){return el('div','about-empty',text);}
function card(title,meta,body){
  const c=el('article','about-card');c.append(el('div','about-meta',meta),el('h3','',title));if(body)c.append(el('p','about-copy',body));return c;
}
function section(root,title,desc){const h=el('div','about-section-heading');h.append(el('h2','',title),el('p','',desc));root.append(h);}
function actions(c,...children){const row=el('div','about-actions');row.append(...children);c.append(row);}
async function unsave(item,b){
  b.disabled=true;
  try{await api('/api/about/saved-results',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({turn_id:item.turn_id,saved:false})});await load();toast('已取消收藏，原对话仍保留');}
  catch(e){toast(e.message);b.disabled=false;}
}
function renderExplore(root,d){
  section(root,'我的探索成果','在探索对话中收藏手册或任何有意义的回复，随时回来看。');
  const results=el('div','about-grid');
  for(const item of d.saved_results){const c=card('收藏的探索成果',date(item.created_at),item.preview);const remove=button('取消收藏',()=>unsave(item,remove));actions(c,sourceLink(item,'阅读原文'),remove);results.append(c);}
  root.append(results);if(!d.saved_results.length)root.append(empty('还没有收藏的成果。你可以在探索对话的回复下方点击「收藏到关于我」。'));
  section(root,'历次人生意义探索','每一次都是当时的你，不必覆盖过去。');
  const list=el('div','about-grid');
  for(const item of d.explorations){const c=card(item.title,date(item.created_at)+' · '+item.turn_count+' 轮交流','');actions(c,link('查看或继续探索','/?exploration='+encodeURIComponent(item.id)));list.append(c);}
  root.append(list);if(!d.explorations.length)root.append(empty('还没有开始探索。你可以从 AI 好友的「人生意义探索」入口发起。'));
  root.append(link('返回 AI 好友 →','/'));
}
function matches(...values){const q=state.filter.trim().toLowerCase();return !q||values.some(x=>String(x||'').toLowerCase().includes(q));}
function renderRecords(root,d){
  const isMemory=state.tab==='memories';
  section(root,isMemory?'我曾经表达过的':'AI 目前对我的认识',isMemory?'来自你的真实原话，记录日期不是事件发生日期。':'基于对话形成的暂时性理解，不是事实或人格定论。');
  if(!(isMemory?d.memory_enabled:d.understanding_enabled)){root.append(empty('当前服务未启用此项整理能力。'));return;}
  const filter=el('div','about-filter');const input=el('input');input.type='search';input.placeholder='搜索内容';input.value=state.filter;input.setAttribute('aria-label','搜索内容');
  filter.append(input);if(isMemory){const l=el('label','about-check');const check=el('input');check.type='checkbox';check.checked=state.includeHistory;check.addEventListener('change',()=>{state.includeHistory=check.checked;draw();});l.append(check,document.createTextNode('包含历史记录'));filter.append(l);}
  const grid=el('div','about-grid');root.append(filter,grid);
  function draw(){
    grid.replaceChildren();
    const rows=isMemory?d.memories.filter(m=>(m.active||state.includeHistory)&&matches(m.quote,label(m.category))):d.claims.filter(c=>matches(c.content,label(c.dimension),label(c.basis)));
    for(const item of rows){
      const c=isMemory?card(item.quote,label(item.category)+' · '+date(item.recorded_at)+(item.active?'':' · 历史记录'),''):card(item.content,label(item.dimension)+' · '+label(item.basis)+' · '+label(item.user_validation),item.status==='disputed'?'目前存在不同依据，仍有待厘清。':(item.temporal_scope==='unknown'?'':item.temporal_scope));
      if(isMemory)actions(c,sourceLink(item.source),button('去聊天中纠正',()=>correction(item.quote)));
      else actions(c,button('查看依据与历史',()=>showClaim(item)),button('去聊天中纠正',()=>correction(item.content)));
      grid.append(c);
    }
    if(!rows.length)grid.append(empty(state.filter?'没有符合条件的记录。':'暂时还没有记录。随着交流和后台整理完成，这里会逐渐丰富。'));
  }
  input.addEventListener('input',()=>{state.filter=input.value;draw();});draw();
}
async function showClaim(item){
  const seq=++state.detailSeq,body=$('about-detail-body');body.replaceChildren(el('p','about-meta','正在读取依据…'));$('about-detail').showModal();
  try{
    const data=await api('/api/about/claims/'+encodeURIComponent(item.id));if(seq!==state.detailSeq)return;body.replaceChildren();
    for(const v of [...data.versions].reverse()){
      const c=card(v.content,'版本 '+v.version+' · '+label(v.status)+' · '+date(v.created_at),v.revision_reason);
      c.append(el('p','about-meta',label(v.basis)+' · '+label(v.user_validation)+(v.temporal_scope==='unknown'?'':' · '+v.temporal_scope)));
      for(const e of v.evidence){const q=el('div','about-evidence');q.append(el('div','about-meta',label(e.relation)+' · '+date(e.recorded_at)),el('p','',e.quote),sourceLink(e.source));c.append(q);}
      body.append(c);
    }
    if(!data.versions.length)body.append(empty('没有可显示的历史依据。'));
  }catch(e){if(seq===state.detailSeq)body.replaceChildren(empty(e.message));}
}
function render(){
  const root=$('about-content');root.replaceChildren();if(!state.data)return;
  if(state.tab==='explore')renderExplore(root,state.data);else renderRecords(root,state.data);
}
async function load(){
  if(state.loading)return;state.loading=true;$('about-refresh').disabled=true;$('about-status').textContent='正在读取本地记录…';
  try{state.data=await api('/api/about');const j=state.data.jobs||{};$('about-status').textContent='本地记录 · '+((j.pending||0)+(j.running||0)?'后台仍在整理，稍后可刷新':'已读取当前记录')+(j.failed?' · 有整理任务失败':'');render();}
  catch(e){$('about-status').textContent='读取失败：'+e.message;if(!state.data)$('about-content').replaceChildren(empty('请检查本地服务后刷新。'));}
  finally{state.loading=false;$('about-refresh').disabled=false;}
}
function theme(t){document.documentElement.dataset.theme=t;localStorage.setItem('becoming-theme',t);}
theme(localStorage.getItem('becoming-theme')||'light');
for(const id of ['theme-toggle','about-theme'])$(id).addEventListener('click',()=>theme(document.documentElement.dataset.theme==='dark'?'light':'dark'));
$('settings-button').addEventListener('click',()=>toast('设置页面将在后续阶段开放'));
document.querySelectorAll('[data-nav]').forEach(b=>b.addEventListener('click',()=>{if(b.dataset.nav==='friend')location.href='/';if(b.dataset.nav==='actions')toast('我的行动将在后续阶段开放');}));
document.querySelectorAll('[data-tab]').forEach(b=>b.addEventListener('click',()=>{state.tab=b.dataset.tab;state.filter='';document.querySelectorAll('[data-tab]').forEach(n=>{const selected=n===b;n.classList.toggle('selected',selected);n.setAttribute('aria-pressed',String(selected));});render();}));
$('about-refresh').addEventListener('click',load);
$('about-close').addEventListener('click',()=>$('about-detail').close());
$('about-detail').addEventListener('close',()=>state.detailSeq++);
void load();
