const $ = id => document.getElementById(id);
const stage = $('product-stage');
const labels = {future:'未来',now:'现在',past:'过去'};
const state = {section:'future',chatOpen:false,selectedGoal:null,learning:[],past:null,practice:null,firstRunIntro:false};

function esc(value){
  return String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
}
function dateValue(value){
  if(!value)return 0;
  const normalized=typeof value==='string'&&/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)?value.replace(' ','T')+'Z':value;
  const timestamp=new Date(normalized).getTime();
  return Number.isNaN(timestamp)?0:timestamp;
}
function dateText(value){
  if(!value)return '时间未知';
  const normalized=typeof value==='string'&&/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)?value.replace(' ','T')+'Z':value;
  const date=new Date(normalized);
  return Number.isNaN(date.getTime())?'时间未知':new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'short',day:'numeric'}).format(date);
}
function durationText(seconds){
  const n=Number(seconds||0),m=Math.floor(n/60),s=n%60;
  return m?m+' 分钟'+(s?' '+s+' 秒':''):s+' 秒';
}
function clock(seconds){
  return String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0');
}
function toast(message){
  const node=$('toast');if(!node)return;
  node.textContent=message;node.classList.add('visible');
  clearTimeout(toast.timer);toast.timer=setTimeout(()=>node.classList.remove('visible'),2600);
}
async function api(path,options={}){
  const {idempotencyKey,...fetchOptions}=options;
  const headers={...(fetchOptions.body?{'Content-Type':'application/json'}:{}),...(fetchOptions.headers||{})};
  if(idempotencyKey)headers['Idempotency-Key']=idempotencyKey;
  const response=await fetch(path,{...fetchOptions,headers});
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.error||'请求失败，请稍后重试');
  return data;
}
const json=value=>JSON.stringify(value);
const iconPaths={
  sprout:'<path d="M12 21v-8"/><path d="M12 13C6 13 4 9 4 5c4 0 8 2 8 8Z"/><path d="M12 15c0-5 3-8 8-9 0 5-2 9-8 9Z"/>',
  target:'<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  compass:'<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2.2 4.8-4.8 2.2 2.2-4.8 4.8-2.2Z"/>',
  sun:'<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/>',
  book:'<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21.5v-16Z"/><path d="M4 5.5v16M8 7h8m-8 4h8"/>',
  wind:'<path d="M3 8h12a3 3 0 1 0-3-3"/><path d="M2 12h17a3 3 0 1 1-3 3"/><path d="M4 16h7"/>',
  clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  leaf:'<path d="M20.5 3.5C11 3 5 6.5 5 13a6 6 0 0 0 6 6c6.5 0 10-6 9.5-15.5Z"/><path d="M3 21c3-5 7-8 13-11"/>',
  search:'<circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 5 5"/>',
  moon:'<path d="M20.5 15.5A8.5 8.5 0 0 1 8.5 3.5 8.5 8.5 0 1 0 20.5 15.5Z"/>',
  settings:'<circle cx="12" cy="12" r="3"/><path d="m19.4 15 .1.1 1.4 1.1-1.4 2.4-1.7-.7a8 8 0 0 1-1.7 1l-.3 1.8h-2.8l-.3-1.8a8 8 0 0 1-1.7-1l-1.7.7-1.4-2.4 1.4-1.1a8 8 0 0 1 0-2l-1.4-1.1 1.4-2.4 1.7.7a8 8 0 0 1 1.7-1l.3-1.8h2.8l.3 1.8a8 8 0 0 1 1.7 1l1.7-.7 1.4 2.4-1.4 1.1a8 8 0 0 1 0 2Z"/>',
  arrow:'<path d="M5 12h14M13 6l6 6-6 6"/>',
  arrowLeft:'<path d="M19 12H5m6 6-6-6 6-6"/>',
  chevronDown:'<path d="m6 9 6 6 6-6"/>',
  message:'<path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5 9 9 0 0 1-4-.9L3 21l1.9-4.6a9 9 0 0 1-.9-4A8.5 8.5 0 0 1 12.5 4H13a8.5 8.5 0 0 1 8 7.5Z"/>'
};
function iconSvg(name){
  return '<svg class="line-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+(iconPaths[name]||iconPaths.leaf)+'</svg>';
}
function cardIcon(name,tone='green'){
  return '<span class="card-icon '+tone+'" aria-hidden="true">'+iconSvg(name)+'</span>';
}

function completeFirstRun(){
  state.firstRunIntro=false;
  localStorage.setItem('becoming-intro-seen','1');
  localStorage.removeItem('becoming-intro-pending');
}
function setChat(active,label=''){
  state.chatOpen=active;
  document.documentElement.dataset.space=active?'chat':state.section;
  stage.hidden=active;$('chat-stage').hidden=!active;
  document.querySelector('.brand').hidden=active;
  document.querySelector('.primary-nav').hidden=active;
  document.querySelector('.chat-back-area').hidden=!active;
  $('chat-return').hidden=!active;
  $('chat-return').textContent='← 返回'+(state.selectedGoal?'目标画布':state.selectedLearning?'学习工作台':state.selfOpen?'认识自己':labels[state.section]);
  $('exploration-back').hidden=true;
  $('chat-context-label').textContent=label;
  $('chat-context-label').hidden=!active;
  $('global-chat-button').hidden=active;$('settings-button').hidden=active;
  $('search-open').hidden=!active;$('exploration-open').hidden=!active;
  document.querySelectorAll('[data-nav]').forEach(button=>{
    const selected=!active&&button.dataset.nav===state.section;
    button.classList.toggle('active',selected);
    if(selected)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');
  });
}
async function openChat(prompt='',send=false,context=null,label='',scene=null){
  const detail={scene,context,promise:null};window.dispatchEvent(new CustomEvent('becoming:select-chat',{detail}));
  if(detail.promise&&!await detail.promise)return false;
  completeFirstRun();
  stage.querySelector('.first-run-intro')?.remove();
  if(!state.chatOpen)state.returnScroll=stage.scrollTop;
  setChat(true,label||(new URLSearchParams(location.search).has('exploration')?'人生意义探索':''));
  if(prompt&&send){
    window.dispatchEvent(new CustomEvent('becoming:send-message',{detail:{text:prompt,context}}));
  }else if(prompt){
    $('message').value=prompt;$('message').dispatchEvent(new Event('input',{bubbles:true}));
  }
  $('message').focus({preventScroll:true});
  window.dispatchEvent(new Event('becoming:chat-visible'));
  return true;
}
function closeChat(){
  if(new URLSearchParams(location.search).has('exploration')){window.dispatchEvent(new Event('becoming:return-exploration'));return;}
  setChat(false);stage.scrollTop=state.returnScroll||0;
}
function showSection(section){
  if(state.practice?.immersive){state.practice.immersive=false;syncImmersion();}
  if(!Object.hasOwn(labels,section))section='future';
  if(new URLSearchParams(location.search).has('exploration')){location.href='/?section='+encodeURIComponent(section);return;}
  state.section=section;state.selectedGoal=null;state.selectedLearning=null;state.selfOpen=false;state.returnTo=null;
  const url=new URL(location.href);url.searchParams.set('section',section);url.searchParams.delete('chat');history.replaceState(null,'',url.pathname+url.search+url.hash);
  localStorage.setItem('becoming-section',section);
  setChat(false);
  if(section==='future')renderFuture();
  else if(section==='now')renderNow();
  else renderPast();
  stage.scrollTop=0;
}
function quietInput(){
  return '<form class="quiet-input" id="quiet-form"><span class="quiet-dot" aria-hidden="true"></span><input id="quiet-message" maxlength="16000" aria-label="聊聊此刻的想法" placeholder="聊聊此刻的想法…" autocomplete="off"><button type="submit" aria-label="进入聊聊">↑</button></form>';
}
function bindPorch(){
  $('quiet-form').addEventListener('submit',event=>{event.preventDefault();const input=$('quiet-message'),text=input.value.trim();void openChat(text).then(ok=>{if(ok)input.value='';});});
  stage.querySelectorAll('.quick-create').forEach(form=>form.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();cancelCreate(form);}}));
}
function cancelCreate(form){
  if(!form||form.querySelector('[type=submit]').disabled)return;
  form.reset();form.hidden=true;const trigger=form.previousElementSibling;trigger.hidden=false;trigger.focus();
}
function backTo(fallback){showSection(state.returnTo||fallback);}
function backLabel(fallback){return '← 返回'+labels[state.returnTo||fallback];}
function intro(){
  return state.firstRunIntro?'<section class="first-run-intro"><div class="first-run-copy"><h2>成为更好的自己</h2><p>梳理人生方向、学习、实践、回顾，也可以随时聊聊。对话保存在本地；生成回复时，相关内容会发送至你配置的模型服务。</p></div><div class="first-run-actions"><button class="first-run-primary" data-action="first-run-explore" type="button">探索人生意义</button><button class="first-run-secondary" data-action="first-run-chat" type="button">自由聊聊</button><button class="first-run-dismiss" data-action="first-run-dismiss" type="button">先看看空间</button></div></section>':'';
}

function statusLabel(status){
  return ({exploring:'探索中',abandoned:'放下',active:'进行中',paused:'已暂停',completed:'已完成',pending:'待开始',done:'已完成',skipped:'已跳过',recorded:'已记录'})[status]||status||'';
}
function renderFuture(){
  stage.innerHTML=`<div class="porch">${intro()}<div class="porch-grid"><section class="porch-list"><h1>未来</h1><div id="goal-list" class="goal-list"><p class="empty-inline">读取中…</p></div>
    <button class="new-link" data-action="new-goal" type="button">+ 新目标</button><form id="goal-create-form" class="quick-create" hidden><input id="goal-text" name="text" maxlength="2000" required placeholder="目标名称" aria-label="目标名称"><button type="submit">创建</button><button type="button" data-action="cancel-create">取消</button></form></section>
    <section class="porch-focus"><div id="life-compass" class="life-compass"><p class="empty-inline">读取生命罗盘…</p></div><button class="focus-link" data-action="meaning" type="button">人生意义 · 继续探索 →</button><button class="focus-link secondary" data-action="self" type="button">认识自己 →</button></section></div>${quietInput()}</div>`;
  $('goal-create-form').addEventListener('submit',createGoal);bindPorch();loadGoals();void loadCompass();
}
const compassLevels=['少量','适中','较多','重心'];
let compassSelected=1,compassDraft=null;
function compassPoint(i,ratio=1){
  const angle=-Math.PI/2+i*2*Math.PI/5;
  return [180+103*ratio*Math.cos(angle),136+103*ratio*Math.sin(angle)];
}
function compassPoints(ratio){return Array.from({length:5},(_,i)=>compassPoint(i,ratio).join(',')).join(' ');}
function compassLayer(dimensions,key){
  const points=dimensions.map((d,i)=>d[key]===null?null:compassPoint(i,(compassLevels.indexOf(d[key])+1)/4));
  const css=key==='aspiration'?'compass-aspiration':'compass-current';
  const lines=points.every(Boolean)?'<polygon class="'+css+'" points="'+points.map(p=>p.join(',')).join(' ')+'"/>':points.map((p,i)=>p&&points[(i+1)%5]?'<line class="'+css+'" x1="'+p[0]+'" y1="'+p[1]+'" x2="'+points[(i+1)%5][0]+'" y2="'+points[(i+1)%5][1]+'"/>':'').join('');
  return lines+points.map(p=>p?'<circle class="'+css+' compass-dot" cx="'+p[0]+'" cy="'+p[1]+'" r="3.5"/>':'').join('');
}
function renderCompassChart(){
  const target=$('compass-chart');if(!target||!compassDraft)return;
  const dims=compassDraft;
  target.innerHTML='<svg viewBox="-30 0 420 272" role="group" aria-label="生命罗盘：自己定义的投入与向往，不是成长评分">'+
    [0.25,0.5,0.75,1].map(r=>'<polygon class="compass-grid" points="'+compassPoints(r)+'"/>').join('')+
    dims.map((d,i)=>{const [x,y]=compassPoint(i);return '<line class="compass-axis" x1="180" y1="136" x2="'+x+'" y2="'+y+'"/>';}).join('')+
    compassLayer(dims,'current')+compassLayer(dims,'aspiration')+
    dims.map((d,i)=>{const [x,y]=compassPoint(i,1.16),[vx,vy]=compassPoint(i);return '<g class="compass-vertex'+(d.id===compassSelected?' selected':'')+'" data-action="compass-select" data-id="'+d.id+'" role="button" tabindex="0" aria-label="'+esc(d.name)+'"><circle cx="'+vx+'" cy="'+vy+'" r="5"/><text x="'+x+'" y="'+y+'" text-anchor="'+(i===0?'middle':i<3?'start':'end')+'" dominant-baseline="middle">'+esc(d.name.length>8?d.name.slice(0,7)+'…':d.name)+'</text></g>';}).join('')+'</svg>';
}
function compassOptions(value){return '<option value="">未设定</option>'+compassLevels.map(x=>'<option value="'+x+'" '+(x===value?'selected':'')+'>'+x+'</option>').join('');}
function renderCompassEditor(){
  const editor=$('compass-editor');if(!editor||!compassDraft)return;
  const d=compassDraft.find(d=>d.id===compassSelected)||compassDraft[0];
  editor.innerHTML='<div class="compass-tabs" role="group" aria-label="选择生命维度">'+compassDraft.map(x=>'<button type="button" data-action="compass-select" data-id="'+x.id+'" aria-pressed="'+(x.id===d.id)+'">'+esc(x.name)+'</button>').join('')+'</div><form id="compass-form" class="stack-form"><label>维度名称<input id="compass-name" maxlength="24" required value="'+esc(d.name)+'"></label><div class="compass-inputs"><label>向往的投入<select id="compass-aspiration">'+compassOptions(d.aspiration)+'</select></label><label>当下的投入<select id="compass-current">'+compassOptions(d.current)+'</select></label></div><label>自己的感悟（可选）<textarea id="compass-note" maxlength="1000" rows="2" placeholder="这个维度对我意味着什么？">'+esc(d.note)+'</textarea></label><button type="submit" class="secondary-button">保存罗盘</button><small>轮廓由你自己填写，不表示好坏或完成度。</small></form>';
  $('compass-form').addEventListener('input',()=>{
    const row=compassDraft.find(x=>x.id===compassSelected);
    row.name=$('compass-name').value;row.aspiration=$('compass-aspiration').value||null;row.current=$('compass-current').value||null;row.note=$('compass-note').value;
    renderCompassChart();
  });
  $('compass-form').addEventListener('submit',async event=>{
    event.preventDefault();const form=event.currentTarget,button=form.querySelector('[type=submit]');button.disabled=true;
    try{state.compass=await api('/api/life-compass',{method:'PUT',body:json({dimensions:compassDraft})});compassDraft=state.compass.dimensions.map(x=>({...x}));if(form.isConnected){renderCompassChart();renderCompassEditor();syncGoalDimensions();}toast('罗盘已保存');}
    catch(error){toast('请填写五个不同的维度名称，并检查内容长度');}finally{button.disabled=false;}
  });
}
async function loadCompass(){
  const target=$('life-compass');if(!target)return;
  try{
    const data=await api('/api/life-compass');if(!target.isConnected)return;
    state.compass=data;compassDraft=data.dimensions.map(x=>({...x}));
    target.innerHTML='<h2>生命罗盘</h2><div id="compass-chart"></div><div class="compass-legend"><span>当下的投入</span><span>向往的投入</span></div><button class="text-button" data-action="compass-toggle" type="button" aria-expanded="false">调整我的罗盘</button><div id="compass-editor" hidden></div>';
    renderCompassChart();renderCompassEditor();syncGoalDimensions();
  }catch(error){if(target.isConnected)target.textContent='暂时无法读取生命罗盘';}
}
function syncGoalDimensions(){
  if(!state.compass)return;
  for(const row of stage.querySelectorAll('.goal-row')){
    const id=Number(row.querySelector('[data-action="open-goal"]')?.dataset.id);
    const link=state.compass.links.find(l=>l.goal_id===id),d=state.compass.dimensions.find(x=>x.id===link?.dimension_id);
    row.dataset.dimension=String(d?.id||'');
    const label=row.querySelector('.goal-dimension-tag');if(label)label.textContent=d?.name||'';
  }
}
function setCompassHighlight(id){
  for(const vertex of stage.querySelectorAll('.compass-vertex'))vertex.classList.toggle('goal-highlight',Number(vertex.dataset.id)===Number(id));
}
async function loadGoalDimension(id){
  const select=$('goal-dimension');if(!select)return;
  try{
    const data=await api('/api/life-compass');if(!select.isConnected||state.selectedGoal?.id!==id)return;
    state.compass=data;const current=data.links.find(l=>l.goal_id===id)?.dimension_id;
    select.innerHTML='<option value="">暂不归属</option>'+data.dimensions.map(d=>'<option value="'+d.id+'" '+(d.id===current?'selected':'')+'>'+esc(d.name)+'</option>').join('');
    select.disabled=false;
    select.addEventListener('change',async()=>{
      const selected=select.value;select.disabled=true;
      try{state.compass=await api('/api/goals/'+id+'/dimension',{method:'PUT',body:json({dimension_id:selected?Number(selected):null})});toast('目标归属已更新');}
      catch(error){toast(error.message);select.value=String(state.compass.links.find(l=>l.goal_id===id)?.dimension_id||'');}finally{select.disabled=false;}
    });
  }catch(error){if(select.isConnected)select.innerHTML='<option>暂时无法读取</option>';}
}
function renderSelf(){
  state.selfOpen=true;state.selectedGoal=null;state.selectedLearning=null;
  stage.innerHTML=`<div class="product-page workbench"><button class="back-link" data-action="goal-back" type="button">← 返回未来</button><h1>认识自己</h1><div class="workbench-columns"><section><h2>探索视角</h2><button class="plain-row" data-action="meaning" type="button">人生意义探索 <small>深度引导 →</small></button><button class="plain-row" data-action="prompt" data-prompt="我想聊聊自己的性格特点和行为模式。" type="button">性格与行为模式 <small>自我观察 →</small></button><button class="plain-row" data-action="prompt" data-prompt="我想梳理自己的优势、兴趣和擅长的事情。" type="button">优势与兴趣 <small>自我观察 →</small></button><button class="plain-row" data-action="prompt" data-prompt="你觉得我最近的状态怎么样？" type="button">最近的自己 <small>回顾 →</small></button></section><section><h2>我对自己的理解</h2><div id="self-claims" aria-live="polite"><p class="empty-inline">读取中…</p></div></section></div></div>`;
  void loadSelfClaims();
}

async function loadSelfClaims(){
  const list=$('self-claims');if(!list)return;
  try{
    const {enabled,claims=[]}=await api('/api/self-understanding');state.claims=claims;
    if(!enabled){list.textContent='个人理解尚未启用';return;}
    const basis={explicit_statement:'你的明确表达',self_interpretation:'你的自我理解',ai_inference:'推测 · 待确认',repeated_expression:'多次表达',reported_outcome:'你记录的经历'};
    list.innerHTML=claims.length?claims.map(claim=>'<article class="self-claim"><p class="claim-basis">'+esc(claim.status==='disputed'?'存在不同线索':claim.user_validation==='confirmed'?'你已认同':basis[claim.basis]||'待确认')+'</p><p class="claim-content">'+esc(claim.content)+'</p>'+(claim.evidence||[]).map(e=>'<blockquote>'+esc(e.quote)+'<small>'+dateText(e.recorded_at)+'</small></blockquote>').join('')+'<div class="claim-actions">'+(claim.user_validation==='confirmed'?'':'<button class="text-button" data-action="claim-confirm" data-claim="'+esc(claim.claim_id)+'">认同</button>')+'<button class="text-button" data-action="claim-revise" data-claim="'+esc(claim.claim_id)+'">修订</button><button class="text-button" data-action="claim-reject" data-claim="'+esc(claim.claim_id)+'">不准确</button><button class="text-button danger-text" data-action="claim-delete" data-claim="'+esc(claim.claim_id)+'">删除</button></div></article>').join(''):'<p class="empty-inline">尚无已形成的个人理解。</p>';
  }catch(error){list.textContent=error.message;}
}
async function reviewClaim(claim,action,content){
  try{await api('/api/self-understanding/'+encodeURIComponent(claim.claim_id),{method:'PATCH',body:json({version:claim.version,action,...(content===undefined?{}:{content})})});await loadSelfClaims();return true;}
  catch(error){toast(error.message);await loadSelfClaims();return false;}
}
function claimAction(button,action){
  const claim=(state.claims||[]).find(item=>item.claim_id===button.dataset.claim);if(!claim)return;
  if(action==='delete'&&!confirm('删除这条个人理解？原始对话仍保留，未来可能根据新的表达重新形成理解。'))return;
  if(action!=='revise'){void reviewClaim(claim,action);return;}
  const dialog=$('record-edit-dialog'),form=$('record-edit-form'),input=$('record-edit-text');
  input.value=claim.content;input.maxLength=500;dialog.querySelector('h2').textContent='修订个人理解';dialog.showModal();input.focus();
  form.onsubmit=async event=>{event.preventDefault();const content=input.value.trim();if(!content)return;const submit=form.querySelector('[type=submit]');submit.disabled=true;try{if(await reviewClaim(claim,'revise',content))dialog.close();}finally{submit.disabled=false;}};
}
async function loadGoals(){
  const list=$('goal-list');if(!list)return;
  try{
    const {goals=[]}=await api('/api/goals');
    if(!goals.length){list.innerHTML='<p class="empty-inline">暂无目标</p>';return;}
    list.innerHTML=goals.map(goal=>`<article class="goal-row"><button class="goal-open" type="button" data-action="open-goal" data-id="${goal.id}"><span class="goal-row-main"><strong>${esc(goal.text)}</strong><small class="goal-dimension-tag"></small></span><span class="status-pill ${esc(goal.status)}">${(goal.status==='completed'?'已实现':statusLabel(goal.status))}</span><span class="goal-arrow" aria-hidden="true">${iconSvg('arrow')}</span></button></article>`).join('');
    syncGoalDimensions();
  }catch(error){list.innerHTML='<div class="empty-state error-state">'+esc(error.message)+'</div>';}
}
async function createGoal(event){
  event.preventDefault();const form=event.currentTarget,text=form.querySelector('[name="text"]').value.trim();if(!text)return;
  const button=form.querySelector('button[type="submit"]');button.disabled=true;
  try{const {goal}=await api('/api/goals',{method:'POST',body:json({text})});form.reset();toast('目标已创建');await renderGoalDetail(goal.id);}
  catch(error){toast(error.message);}
  finally{button.disabled=false;}
}
async function renderGoalDetail(id){
  try{
    const data=await api('/api/goals/'+id),goal=data.goal,items=data.items||[];
    const draft=state.selectedGoal?.id===id?{action:$('goal-action-form')?.elements.text.value,reflection:$('goal-reflection-form')?.elements.text.value,motivation:$('goal-motivation')?.value,conclusion:$('goal-conclusion-text')?.value,conclusionHidden:$('goal-conclusion-form')?.hidden}:null;
    if(state.section!=='future'&&state.section!=='past')return;
    state.selectedGoal={...goal,items};state.selectedLearning=null;state.selfOpen=false;
    const actions=items.filter(item=>item.kind==='action').sort((a,b)=>Number(a.status!=='pending')-Number(b.status!=='pending')||a.id-b.id),reflections=items.filter(item=>item.kind==='reflection');
    stage.innerHTML=`
      <div class="product-page workbench">
        <div class="workbench-toolbar"><button class="back-link" data-action="goal-back" type="button">${backLabel('future')}</button><button class="focus-link" data-action="goal-ai" type="button">聊聊这个目标 →</button></div>
        <section class="goal-detail-header"><div><h2>${esc(goal.text)}</h2><button class="text-button" data-action="edit-item" data-id="${goal.id}" type="button">编辑标题</button></div><select id="goal-status" aria-label="目标状态"><option value="exploring" ${goal.status==='exploring'?'selected':''}>探索中</option><option value="active" ${goal.status==='active'?'selected':''}>进行中</option><option value="paused" ${goal.status==='paused'?'selected':''}>已暂停</option><option value="completed" ${goal.status==='completed'?'selected':''}>已实现</option><option value="abandoned" ${goal.status==='abandoned'?'selected':''}>放下</option></select></section><div class="goal-dimension-field"><label for="goal-dimension">归属生命维度（可选）</label><select id="goal-dimension" disabled><option>读取中…</option></select></div><form id="goal-motivation-form" class="goal-motivation"><label for="goal-motivation">初心（可选）</label><textarea id="goal-motivation" name="motivation" rows="2" maxlength="1000" placeholder="为什么想做这件事？">${esc(goal.motivation||'')}</textarea><button class="text-button" type="submit">保存初心</button></form>
        <div class="workbench-columns"><section class="product-card"><div class="section-heading compact-heading"><h3>下一步</h3></div><form id="goal-action-form" class="inline-form"><input name="text" maxlength="2000" required placeholder="添加一个行动或下一步尝试"><button class="primary-button" type="submit">添加</button></form><div class="record-list" id="goal-action-list">${actions.length?actions.map(item=>`<div class="record-row ${item.status==='pending'?'action-pending':'action-settled'}" data-item-id="${item.id}"><label class="action-check"><input type="checkbox" data-action="toggle-action" data-id="${item.id}" ${item.status==='done'?'checked':''}><span>${esc(item.text)}</span></label><span class="status-pill ${esc(item.status)}">${statusLabel(item.status)}</span><span class="record-controls"><button class="text-button" data-action="edit-item" data-id="${item.id}" type="button">编辑</button><button class="text-button danger-text" data-action="delete-item" data-id="${item.id}" type="button">删除</button></span></div>`).join(''):'<div class="empty-inline">还没有行动记录。需要时再添加即可。</div>'}</div></section>
        <section class="product-card"><div class="section-heading compact-heading"><h3>过程记录</h3></div><form id="goal-reflection-form" class="stack-form"><textarea name="text" rows="3" maxlength="2000" required placeholder="记录一次尝试、发现或新的想法（可选）"></textarea><button class="secondary-button" type="submit">保存一条记录</button></form><div class="record-list">${reflections.length?reflections.map(item=>`<article class="reflection-row"><p>${esc(item.text)}</p><small>${dateText(item.created_at)}</small><button class="text-button" data-action="edit-item" data-id="${item.id}" type="button">编辑</button><button class="text-button danger-text" data-action="delete-item" data-id="${item.id}" type="button">删除</button></article>`).join(''):'<div class="empty-inline">还没有过程记录。</div>'}</div></section></div>
        <section id="goal-conclusion" class="goal-conclusion" hidden><h3>留下一句结语（可选）</h3><form id="goal-conclusion-form" class="stack-form"><textarea id="goal-conclusion-text" name="text" rows="3" maxlength="2000" aria-label="目标结语" placeholder="这件事带给了我什么，或为什么决定放下？"></textarea><div class="conclusion-actions"><button class="secondary-button" type="submit">记入过去</button><button type="button" class="text-button" data-action="skip-conclusion">暂不记录</button></div></form><button type="button" class="text-button" data-action="show-conclusion" hidden>写一段结语</button></section>
        <div class="workbench-footer"><button class="text-button danger-text" data-action="goal-delete" type="button">删除目标</button></div>
      </div>`;
    if(draft){if(draft.action!==undefined)$('goal-action-form').elements.text.value=draft.action;if(draft.reflection!==undefined)$('goal-reflection-form').elements.text.value=draft.reflection;if(draft.motivation!==undefined)$('goal-motivation').value=draft.motivation;}
    if(draft?.conclusion!==undefined)$('goal-conclusion-text').value=draft.conclusion;
    if(draft?.conclusionHidden){$('goal-conclusion-form').hidden=true;stage.querySelector('[data-action="show-conclusion"]').hidden=false;}
    syncGoalConclusion();arrangeGoalActions();void loadGoalDimension(goal.id);
    $('goal-conclusion-form').addEventListener('submit',saveGoalConclusion);
    $('goal-motivation-form').addEventListener('submit',event=>{event.preventDefault();void updateGoalItem(goal.id,{motivation:$('goal-motivation').value});});
    $('goal-action-form').addEventListener('submit',event=>addGoalChild(event,state.selectedGoal.id,'actions'));
    $('goal-reflection-form').addEventListener('submit',event=>addGoalChild(event,state.selectedGoal.id,'reflections'));
  }catch(error){stage.innerHTML='<div class="product-page"><button class="back-link" data-action="goal-back" type="button">'+iconSvg('arrowLeft')+' 返回目标列表</button><div class="empty-state error-state">'+esc(error.message)+'</div></div>';}
}
function arrangeGoalActions(){
  const list=$('goal-action-list');if(!list)return;
  const rows=[...list.querySelectorAll('.record-row')].sort((a,b)=>Number(a.classList.contains('action-settled'))-Number(b.classList.contains('action-settled'))||Number(a.dataset.itemId)-Number(b.dataset.itemId));
  let active=0;
  for(const row of rows){
    row.classList.toggle('action-next',row.classList.contains('action-pending')&&active++<3);
    list.append(row);
  }
}
function syncGoalConclusion(reopen=false){
  const section=$('goal-conclusion');if(!section)return;
  const terminal=['completed','abandoned'].includes(state.selectedGoal?.status);
  section.hidden=!terminal;
  if(reopen){$('goal-conclusion-form').hidden=false;section.querySelector('[data-action="show-conclusion"]').hidden=true;}
}
function collapseConclusion(){
  $('goal-conclusion-form').hidden=true;stage.querySelector('[data-action="show-conclusion"]').hidden=false;
}
async function saveGoalConclusion(event){
  event.preventDefault();
  const form=event.currentTarget,goalId=state.selectedGoal?.id,text=form.elements.text.value.trim();
  if(!goalId||!text)return;
  const button=form.querySelector('[type=submit]');button.disabled=true;
  try{
    await goalPatchTail;
    await api('/api/goals/'+goalId+'/conclusion',{method:'POST',body:json({text})});
    if(form.isConnected&&state.selectedGoal?.id===goalId){form.reset();collapseConclusion();}
    toast('结语已记入过去');
  }catch(error){toast(error.message);}finally{button.disabled=false;}
}
let goalPatchTail=Promise.resolve();
function updateGoalItem(id,patch){
  const goalId=state.selectedGoal?.id;if(!goalId)return;
  const run=async()=>{
    try{
      const {record}=await api('/api/goals/items/'+id,{method:'PATCH',body:json(patch)});
      if(state.selectedGoal?.id!==goalId)return;
      if(id===goalId){
        // Updating goal metadata should not replace the active select or textarea.
        const was=state.selectedGoal.status;state.selectedGoal={...state.selectedGoal,...record};
        syncGoalConclusion(was!==record.status);
      }else{
        state.selectedGoal.items=state.selectedGoal.items.map(item=>item.id===id?record:item);
        const badge=stage.querySelector('[data-action="toggle-action"][data-id="'+id+'"]')?.closest('.record-row')?.querySelector('.status-pill');
        if(badge){badge.className='status-pill '+record.status;badge.textContent=statusLabel(record.status);const row=badge.closest('.record-row');row.classList.toggle('action-pending',record.status==='pending');row.classList.toggle('action-settled',record.status!=='pending');arrangeGoalActions();}
      }
      toast('已更新');
    }catch(error){
      toast(error.message);if(state.selectedGoal?.id===goalId)await renderGoalDetail(goalId);
    }
  };
  goalPatchTail=goalPatchTail.catch(()=>{}).then(run);
  return goalPatchTail;
}
async function addGoalChild(event,id,kind){
  event.preventDefault();const form=event.currentTarget,text=form.querySelector('[name="text"]').value.trim();if(!text)return;
  const button=form.querySelector('button[type="submit"]');button.disabled=true;
  try{await api('/api/goals/'+id+'/'+kind,{method:'POST',body:json({text})});form.reset();await renderGoalDetail(id);toast('已保存');}
  catch(error){toast(error.message);button.disabled=false;}
}
async function deleteGoal(id){
  if(!confirm('确定删除这个目标及其行动和记录吗？此操作无法撤销。'))return;
  try{await api('/api/goals/items/'+id,{method:'DELETE'});toast('目标已删除');backTo('future');}
  catch(error){toast(error.message);}
}
function editGoalItem(id){
  const goal=state.selectedGoal,item=goal?.id===id?goal:goal?.items.find(i=>i.id===id);if(!item)return;
  const dialog=$('record-edit-dialog'),form=$('record-edit-form'),input=$('record-edit-text');
  input.maxLength=2000;input.value=item.text;dialog.querySelector('h2').textContent='编辑记录';dialog.showModal();input.focus();
  form.onsubmit=async event=>{event.preventDefault();const text=input.value.trim();if(!text)return;const submit=form.querySelector('[type=submit]');submit.disabled=true;try{await api('/api/goals/items/'+id,{method:'PATCH',body:json({text})});dialog.close();if(state.selectedGoal?.id===goal.id)await renderGoalDetail(goal.id);}catch(error){toast(error.message);}finally{submit.disabled=false;}};
}
async function deleteGoalItem(id){
  if(!confirm('确定删除这条记录吗？'))return;
  try{await api('/api/goals/items/'+id,{method:'DELETE'});await renderGoalDetail(state.selectedGoal.id);toast('记录已删除');}
  catch(error){toast(error.message);}
}

function renderNow(){
  stage.innerHTML=`<div class="porch"><div class="porch-grid"><section class="porch-list"><h1>现在</h1><div id="learning-list" class="learning-list"><p class="empty-inline">读取中…</p></div><button class="new-link" data-action="new-learning" type="button">+ 新学习主题</button><form id="learning-create-form" class="quick-create" hidden><input id="learning-topic" name="topic" maxlength="160" required placeholder="学习主题" aria-label="学习主题"><button type="submit">创建</button><button type="button" data-action="cancel-create">取消</button></form></section>
    <section class="porch-focus practice-focus" id="practice-space" aria-label="身心复位空间"><button class="text-button practice-minimize" data-action="practice-minimize" type="button" hidden>← 返回空间（继续计时）</button><div class="practice-modes" role="group" aria-label="练习方式"><button data-action="practice-mode" data-mode="breathing" aria-pressed="true" type="button">呼吸觉察</button><button data-action="practice-mode" data-mode="focus" aria-pressed="false" type="button">安静专注</button><button data-action="practice-mode" data-mode="reset" aria-pressed="false" type="button">2 分钟重启</button><button data-action="practice-mode" data-mode="grounding" aria-pressed="false" type="button">3 分钟情绪着陆</button></div><div class="breath-orb" id="breath-orb"><svg class="practice-flower" viewBox="0 0 240 240" aria-hidden="true"><g class="flower-petals"><ellipse cx="120" cy="80" rx="39" ry="71" transform="rotate(0 120 120)"/><ellipse cx="120" cy="80" rx="39" ry="71" transform="rotate(45 120 120)"/><ellipse cx="120" cy="80" rx="39" ry="71" transform="rotate(90 120 120)"/><ellipse cx="120" cy="80" rx="39" ry="71" transform="rotate(135 120 120)"/><ellipse cx="120" cy="80" rx="39" ry="71" transform="rotate(180 120 120)"/><ellipse cx="120" cy="80" rx="39" ry="71" transform="rotate(225 120 120)"/><ellipse cx="120" cy="80" rx="39" ry="71" transform="rotate(270 120 120)"/><ellipse cx="120" cy="80" rx="39" ry="71" transform="rotate(315 120 120)"/></g><circle class="flower-ring" cx="120" cy="120" r="104"/><circle class="practice-progress-track" cx="120" cy="120" r="105"/><circle id="practice-progress" class="practice-progress" cx="120" cy="120" r="105" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" transform="rotate(-90 120 120)"/></svg><span id="breath-phase">准备</span><div class="practice-clock" id="practice-clock">03:00</div></div><div class="practice-controls"><label for="practice-duration">时长</label><select id="practice-duration"><option value="60">1 分钟</option><option value="180" selected>3 分钟</option><option value="300">5 分钟</option><option value="600">10 分钟</option></select></div><div class="practice-pattern-controls" id="practice-pattern-controls"><label for="practice-pattern">呼吸节奏</label><select id="practice-pattern"><option value="natural">自然 5-5</option><option value="box">盒式 4-4-4-4</option><option value="rest">4-7-8 放松</option></select><small>按舒适程度呼吸，不必强撑或屏息。</small></div><div class="practice-audio-controls"><label><input type="checkbox" id="practice-sound" checked> 提示音</label><label id="practice-rhythm-option"><input type="checkbox" id="practice-rhythm"> 呼吸节律音</label><label>音景 <select id="practice-ambience"><option value="silent">纯净静音</option><option value="rain">雨声</option><option value="sea">海风</option><option value="harmonic">轻泛音</option></select></label></div><p id="practice-guide" class="practice-guide" hidden></p><label id="practice-note-wrap" class="practice-note-wrap" hidden>此刻感受（可选）<textarea id="practice-note" rows="2" maxlength="1000" placeholder="留下此刻的感受，也可以直接离开。"></textarea></label><div class="practice-actions"><button class="primary-button" id="practice-start" data-action="practice-start" type="button">开始练习</button><button class="secondary-button" id="practice-finish" data-action="practice-finish" type="button" hidden>结束</button><button class="text-button" id="practice-save" data-action="practice-save" type="button" hidden>记入过去</button><button class="text-button" id="practice-cancel" data-action="practice-cancel" type="button" hidden>不保存 · 平静离开</button><button class="text-button" id="practice-reopen" data-action="practice-reopen" type="button" hidden>回到沉浸空间</button><button class="text-button" id="practice-next" data-action="practice-next" type="button" hidden>不记录，转入 15 分钟专注</button></div><div id="practice-hint" hidden></div><button class="text-button emotion-paper-link" data-action="emotion-paper" type="button">情绪拆解纸面 →</button></section></div>${quietInput()}</div>`;
  $('learning-create-form').addEventListener('submit',createLearning);bindPorch();loadLearning();syncPracticeUI();
}
function renderEmotionPaper(){
  state.selectedLearning=null;state.selectedGoal=null;state.selfOpen=false;
  stage.innerHTML='<div class="product-page workbench emotion-paper"><button class="back-link" type="button" data-action="emotion-back">← 返回现在</button><h1>情绪拆解纸面</h1><p>不用急着找到答案，只把发生的事、感受和需要分开写下来。内容不会自动保存。</p><form id="emotion-paper-form" class="stack-form"><label>发生了什么？<textarea name="fact" rows="3" maxlength="1000" placeholder="尽量写具体发生的事，不急着评价自己或他人。"></textarea></label><label>真实感受是什么？<textarea name="feeling" rows="3" maxlength="1000" placeholder="也许是委屈、疲惫、失落，或说不清楚的感觉。"></textarea></label><label>此刻需要什么？<textarea name="need" rows="3" maxlength="1000" placeholder="也许是休息、理解、边界，或一点自己的空间。"></textarea></label><div class="emotion-paper-actions"><button class="secondary-button" data-action="emotion-save" type="button">留存为片段</button><button class="text-button" data-action="emotion-chat" type="button">带着这些想法聊聊 →</button><button class="text-button" data-action="emotion-release" type="button">不保存，平静离开</button></div></form></div>';
}
function emotionPaperText(){
  const form=$('emotion-paper-form');if(!form)return '';
  const fields=[['发生的事','fact'],['真实感受','feeling'],['此刻需要','need']];
  return fields.map(([label,key])=>{const value=form.elements[key].value.trim();return value?label+'：\n'+value:'';}).filter(Boolean).join('\n\n');
}
async function createLearning(event){
  event.preventDefault();const form=event.currentTarget,topic=form.querySelector('[name="topic"]').value.trim();if(!topic)return;
  const button=form.querySelector('button[type="submit"]');button.disabled=true;
  const idempotencyKey=form.dataset.idempotencyKey||(form.dataset.idempotencyKey=crypto.randomUUID());
  try{const {record}=await api('/api/learning',{method:'POST',body:json({topic,intention:''}),idempotencyKey});state.learning.push(record);renderLearningDetail(record.id);}
  catch(error){toast(error.message);}finally{button.disabled=false;}
}
async function loadLearning(){
  const list=$('learning-list');if(!list)return;
  try{
    const {records=[]}=await api('/api/learning');state.learning=records;
    list.innerHTML=records.length?records.map(record=>`<button class="plain-row learning-open" data-action="open-learning" data-id="${esc(record.id)}" type="button"><span>${esc(record.topic)}</span><small>${esc(statusLabel(record.status))}</small><span class="row-arrow" aria-hidden="true">→</span></button>`).join(''):'<p class="empty-inline">暂无学习主题</p>';
  }catch(error){list.innerHTML='<p class="empty-state error-state">'+esc(error.message)+'</p>';}
}
function renderLearningDetail(id){
  const record=state.learning.find(item=>item.id===id);if(!record)return;
  state.selectedLearning=record;state.selectedGoal=null;state.selfOpen=false;
  stage.innerHTML=`<div class="product-page workbench learning-workbench"><div class="workbench-toolbar"><button class="back-link" data-action="learning-back" type="button">${backLabel('now')}</button><button class="focus-link" data-action="continue-learning" data-id="${esc(id)}" type="button">探讨这个主题 →</button></div><h1>${esc(record.topic)}</h1><div class="save-indicator" id="learning-save-state" role="status">已保存</div><form class="learning-update-form" data-id="${esc(id)}"><label>学习状态 <select name="status"><option value="active" ${record.status==='active'?'selected':''}>进行中</option><option value="paused" ${record.status==='paused'?'selected':''}>暂停</option><option value="completed" ${record.status==='completed'?'selected':''}>已告一段落</option></select></label><label>学习意图<input name="intention" maxlength="1000" value="${esc(record.intention||'')}" placeholder="想学到什么程度？"></label><div class="notes-heading"><label for="learning-notes">个人笔记</label><div class="notes-mode" role="group" aria-label="笔记视图"><button type="button" data-action="notes-edit" aria-pressed="true">编辑</button><button type="button" data-action="notes-read" aria-pressed="false">阅读</button></div></div><textarea id="learning-notes" aria-label="个人笔记" name="notes" rows="12" maxlength="4000" placeholder="写下自己的理解…">${esc(record.notes||'')}</textarea><div id="learning-preview" class="learning-preview" hidden></div></form><div class="workbench-footer"><button class="text-button danger-text" data-action="learning-delete" type="button">删除学习主题</button></div></div>`;
  const form=stage.querySelector('.learning-update-form');form.addEventListener('submit',event=>{event.preventDefault();void saveLearning(form);});
  form.addEventListener('input',()=>{clearTimeout(form.saveTimer);$('learning-save-state').textContent='待保存';form.saveTimer=setTimeout(()=>void saveLearning(form),700);});
}
function refreshLearningPreview(){
  const preview=$('learning-preview'),notes=$('learning-notes');if(!preview||preview.hidden||!notes)return;
  if(!notes.value.trim()){preview.textContent='还没有笔记。';return;}
  window.dispatchEvent(new CustomEvent('becoming:render-markdown',{detail:{target:preview,text:notes.value}}));
}
function setNotesMode(read){
  $('learning-notes').hidden=read;$('learning-preview').hidden=!read;
  stage.querySelector('[data-action="notes-edit"]').setAttribute('aria-pressed',String(!read));
  stage.querySelector('[data-action="notes-read"]').setAttribute('aria-pressed',String(read));
  if(read)refreshLearningPreview();else $('learning-notes').focus();
}
let learningSave=Promise.resolve();
function saveLearning(form){
  clearTimeout(form.saveTimer);
  const id=form.dataset.id,patch={notes:form.elements.notes.value,intention:form.elements.intention.value,status:form.elements.status.value};
  const run=async()=>{const previous=state.learning.find(item=>item.id===id);if(previous&&Object.keys(patch).every(k=>patch[k]===previous[k])){if(form.isConnected&&$('learning-save-state'))$('learning-save-state').textContent='已保存';return previous;}const {record}=await api('/api/learning/'+encodeURIComponent(id),{method:'PATCH',body:json(patch)});state.learning=state.learning.map(item=>item.id===id?record:item);if(state.selectedLearning?.id===id)state.selectedLearning=record;if(form.isConnected)refreshLearningPreview();if(form.isConnected&&$('learning-save-state'))$('learning-save-state').textContent='已保存';return record;};
  const next=learningSave.catch(()=>{}).then(run);learningSave=next;
  return next.catch(error=>{if(form.isConnected&&$('learning-save-state'))$('learning-save-state').textContent='保存失败，请重试';toast(error.message);return null;});
}
async function deleteLearning(){
  const record=state.selectedLearning,form=stage.querySelector('.learning-update-form');if(!record||!form||!confirm('确定删除这个学习主题及笔记吗？此操作无法撤销。'))return;
  clearTimeout(form.saveTimer);try{await learningSave.catch(()=>{});await api('/api/learning/'+encodeURIComponent(record.id),{method:'DELETE'});toast('学习主题已删除');backTo('now');}catch(error){toast(error.message);}
}
async function continueLearning(id){
  const form=stage.querySelector('.learning-update-form');const record=form?await saveLearning(form):state.learning.find(item=>item.id===id);if(!record)return;
  openChat('我们继续学习「'+record.topic+'」。',true,{instruction:'请根据用户之前的学习目标和笔记，从已有理解出发继续。避免重复已掌握内容；先确认当前疑问，再进行讲解或练习。',data:{topic:record.topic,intention:record.intention||'',previous_notes:record.notes||''}},record.topic,'learning:'+record.id);
}

const practiceModes={
  breathing:{title:'呼吸觉察',kind:'breathing',durations:[60,180,300,600],defaultDuration:180},
  focus:{title:'安静专注',kind:'mindfulness',durations:[900,1500,2700],defaultDuration:1500},
  reset:{title:'2 分钟重启',kind:'mindfulness',durations:[120],defaultDuration:120},
  grounding:{title:'3 分钟情绪着陆',kind:'mindfulness',durations:[180],defaultDuration:180}
};
const breathingPatterns={
  natural:[['吸气',5],['呼气',5]],
  box:[['吸气',4],['停顿',4],['呼气',4],['停顿',4]],
  rest:[['吸气',4],['停顿',7],['呼气',8]]
};
const groundingSteps=['感受脚掌与地面的接触，自然呼吸。','看看周围，找到 5 样能看见的东西。','感受 4 种可以触及的质地。','留意 3 种听得见的声音。','留意 2 种气味；没有也没关系。','觉察 1 种味道或口腔里的感觉，回到此刻。'];
let practiceAudio=null,practiceVolume=null,ambienceNodes=[];
const practicePattern=()=>Object.hasOwn(breathingPatterns,localStorage.getItem('becoming-practice-pattern'))?localStorage.getItem('becoming-practice-pattern'):'natural';
const practiceAmbience=()=>['rain','sea','harmonic'].includes(localStorage.getItem('becoming-practice-ambience'))?localStorage.getItem('becoming-practice-ambience'):'silent';
function breathPhase(pattern,elapsed){
  const phases=breathingPatterns[pattern]||breathingPatterns.natural,total=phases.reduce((n,x)=>n+x[1],0),cycle=Math.floor(elapsed/total);
  let offset=elapsed%total;
  for(let i=0;i<phases.length;i++){const [label,length]=phases[i];if(offset<length)return {label,length,index:cycle*phases.length+i};offset-=length;}
  return {label:'自然呼吸',length:5,index:0};
}
function stopAmbience(){
  for(const node of ambienceNodes){try{node.stop?.();}catch{}try{node.disconnect();}catch{}}
  ambienceNodes=[];
}
function startAmbience(){
  stopAmbience();
  const mode=practiceAmbience();
  if(mode==='silent'||!soundEnabled()||!state.practice?.running||practiceAudio?.state!=='running'||!practiceVolume)return;
  try{
    const ctx=practiceAudio,volume=ctx.createGain();volume.gain.value=mode==='rain'?.024:mode==='sea'?.032:.009;volume.connect(practiceVolume);ambienceNodes.push(volume);
    if(mode==='harmonic'){
      for(const hz of [174,261,348]){const tone=ctx.createOscillator(),gain=ctx.createGain();tone.type='sine';tone.frequency.value=hz;gain.gain.value=.25;tone.connect(gain);gain.connect(volume);tone.start();ambienceNodes.push(tone,gain);}
    }else{
      const buffer=ctx.createBuffer(1,ctx.sampleRate*8,ctx.sampleRate),samples=buffer.getChannelData(0);
      let previous=0;
      for(let i=0;i<samples.length;i++){
        const white=Math.random()*2-1;previous=(previous+.08*white)/1.08;
        const envelope=mode==='sea'?.35+.65*(1+Math.cos(2*Math.PI*i/samples.length))/2:1;
        samples[i]=(mode==='sea'?previous*3:white*.45+previous)*envelope;
      }
      // Crossfade the loop edges to avoid a hard click.
      const edge=Math.min(1024,samples.length/2);
      for(let i=0;i<edge;i++){const mix=i/edge;const value=samples[i]*mix+samples[samples.length-edge+i]*(1-mix);samples[i]=value;}
      const source=ctx.createBufferSource(),filter=ctx.createBiquadFilter();source.buffer=buffer;source.loop=true;filter.type='lowpass';filter.frequency.value=mode==='rain'?2600:420;source.connect(filter);filter.connect(volume);source.start();ambienceNodes.push(source,filter);
    }
  }catch{stopAmbience();}
}
function syncImmersion(){
  const panel=$('practice-space'),p=state.practice,active=!!(panel&&p?.immersive);
  document.documentElement.classList.toggle('practice-immersive',active);
  if(panel){
    panel.classList.toggle('immersive',active);panel.setAttribute('aria-label',active?'沉浸练习空间':'身心复位空间');
    if(active){panel.setAttribute('role','dialog');panel.setAttribute('aria-modal','true');}else{panel.removeAttribute('role');panel.removeAttribute('aria-modal');}
    panel.querySelector('.practice-minimize').hidden=!active||!p?.running;
  }
  // Inert outside the focused space so Tab cannot enter hidden navigation.
  document.querySelector('.app-header').inert=active;
  for(const element of [stage.querySelector('.porch-list'),$('quiet-form')])if(element)element.inert=active;
  if($('practice-reopen'))$('practice-reopen').hidden=!p||active;
}
function setImmersion(active){
  if(!state.practice||!$('practice-space'))return;
  state.practice.immersive=active;syncImmersion();
  if(active)($('practice-finish').hidden?$('practice-cancel'):$('practice-finish')).focus({preventScroll:true});
  else $('practice-reopen')?.focus({preventScroll:true});
}
const soundEnabled=()=>localStorage.getItem('becoming-practice-sound')!=='off';
const rhythmEnabled=()=>localStorage.getItem('becoming-practice-rhythm')==='on';
function enablePracticeAudio(){
  // Called only from a user gesture; browser restrictions must never stop the timer.
  if(!soundEnabled())return Promise.resolve(false);
  try{
    const Audio=window.AudioContext||window.webkitAudioContext;if(!Audio)return Promise.resolve(false);
    if(!practiceAudio||practiceAudio.state==='closed'){
      practiceAudio=new Audio();practiceVolume=practiceAudio.createGain();
      practiceVolume.gain.value=1;practiceVolume.connect(practiceAudio.destination);
    }
    practiceVolume.gain.setValueAtTime(1,practiceAudio.currentTime);
    return Promise.resolve(practiceAudio.resume()).then(()=>practiceAudio.state==='running',()=>false);
  }catch{return Promise.resolve(false);}
}
function practiceTone(cue){
  if(!soundEnabled()||practiceAudio?.state!=='running'||!practiceVolume)return;
  try{
    const time=practiceAudio.currentTime,breath=cue==='inhale'||cue==='exhale',length=breath?.38:1.7;
    const base=cue==='end'?392:cue==='exhale'?330:440;
    for(const [ratio,volume] of breath?[[1,.012]]:[[1,.035],[2.01,.009],[3.02,.003]]){
      const oscillator=practiceAudio.createOscillator(),gain=practiceAudio.createGain();
      oscillator.type='sine';oscillator.frequency.value=base*ratio;
      gain.gain.setValueAtTime(.0001,time);gain.gain.exponentialRampToValueAtTime(volume,time+.07);
      gain.gain.exponentialRampToValueAtTime(.0001,time+length);
      oscillator.connect(gain);gain.connect(practiceVolume);oscillator.start(time);oscillator.stop(time+length+.02);
      oscillator.onended=()=>{oscillator.disconnect();gain.disconnect();};
    }
  }catch{/* Optional sound; visual timing remains available. */}
}
function syncPracticeAudioUI(){
  if(!$('practice-sound'))return;
  $('practice-sound').checked=soundEnabled();$('practice-rhythm').checked=rhythmEnabled();
  $('practice-rhythm').disabled=!soundEnabled();$('practice-rhythm-option').hidden=(state.practice?.mode||state.practiceMode||'breathing')!=='breathing';
  const mode=state.practice?.mode||state.practiceMode||'breathing';
  $('practice-pattern-controls').hidden=mode!=='breathing';
  $('practice-pattern').value=state.practice?.pattern||practicePattern();$('practice-pattern').disabled=!!state.practice;
  $('practice-ambience').value=practiceAmbience();$('practice-ambience').disabled=!soundEnabled();
  const guide=$('practice-guide');guide.hidden=!['reset','grounding'].includes(mode);
  guide.textContent=mode==='grounding'?groundingSteps[0]:mode==='reset'?'放松肩膀，自然呼吸，让注意力回到此刻。':'';
  $('practice-space').dataset.mode=mode;
}
function practiceMode(mode){
  if(state.practice)return;
  if(!Object.hasOwn(practiceModes,mode))return;
  state.practiceMode=mode;
  const {durations,defaultDuration}=practiceModes[mode];
  $('practice-duration').replaceChildren(...durations.map(n=>{const option=document.createElement('option');option.value=n;option.textContent=n/60+' 分钟';option.selected=n===defaultDuration;return option;}));
  syncPracticeAudioUI();
  stage.querySelectorAll('[data-mode]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.mode===mode)));
  $('practice-clock').textContent=clock(Number($('practice-duration').value));
}
function startPractice(){
  if(state.practice||!$('practice-duration'))return;
  const duration=Number($('practice-duration').value);
  if(!Number.isSafeInteger(duration)||duration<1)return;
  const p={duration,mode:state.practiceMode||'breathing',pattern:practicePattern(),startedAt:Date.now(),running:true,immersive:true,lastPhase:0,note:'',interval:setInterval(updatePractice,250)};
  state.practice=p;
  void enablePracticeAudio().then(ready=>{if(ready&&state.practice===p&&p.running){practiceTone('start');startAmbience();}});
  syncPracticeUI();updatePractice();setImmersion(true);
}
function updatePractice(){
  const p=state.practice;if(!p?.running)return;
  const elapsed=Math.min(p.duration,Math.max(0,Math.floor((Date.now()-p.startedAt)/1000))),remaining=p.duration-elapsed;
  if(remaining===0){endPractice(true);return;}
  const phase=breathPhase(p.pattern,elapsed);
  if(p.mode==='breathing'&&phase.index!==p.lastPhase){p.lastPhase=phase.index;if(rhythmEnabled()&&phase.label!=='停顿')practiceTone(phase.label==='吸气'?'inhale':'exhale');}
  if($('breath-orb')){
    const label=p.mode==='focus'?'专注中':p.mode==='breathing'?phase.label:'自然呼吸';
    const orb=$('breath-orb');orb.style.setProperty('--phase-length',phase.length+'s');
    orb.classList.toggle('inhale',label==='吸气');orb.classList.toggle('exhale',label==='呼气');orb.classList.toggle('hold',label==='停顿');
    orb.classList.toggle('hold-expanded',label==='停顿'&&phase.index%breathingPatterns[p.pattern].length===1);
    $('breath-phase').textContent=label;$('practice-clock').textContent=clock(remaining);
    $('practice-progress').setAttribute('stroke-dashoffset',String(100*(1-elapsed/p.duration)));
    if(p.mode==='grounding')$('practice-guide').textContent=groundingSteps[Math.min(5,Math.floor(elapsed/30))];
  }
}
function endPractice(natural=false){
  const p=state.practice;if(!p?.running)return;
  p.running=false;clearInterval(p.interval);p.completed=Math.min(p.duration,Math.max(0,Math.floor((Date.now()-p.startedAt)/1000)));
  stopAmbience();if(natural)practiceTone('end');syncPracticeUI();if(p.immersive&&$('practice-cancel'))$('practice-cancel').focus({preventScroll:true});
}
async function finishPractice(save){
  const p=state.practice;if(!p||p.saving)return;
  if(p.running)endPractice();
  if(save&&p.completed>0){
    p.saving=true;if($('practice-save'))$('practice-save').disabled=true;if($('practice-cancel'))$('practice-cancel').disabled=true;
    try{const idempotencyKey=p.idempotencyKey||(p.idempotencyKey=crypto.randomUUID());await api('/api/practice',{method:'POST',body:json({kind:practiceModes[p.mode].kind,title:practiceModes[p.mode].title,duration_seconds:p.duration,completed_seconds:p.completed,note:p.note||''}),idempotencyKey});toast('练习已记录');}
    catch(error){p.saving=false;if($('practice-save'))$('practice-save').disabled=false;if($('practice-cancel'))$('practice-cancel').disabled=false;toast(error.message);return;}
  }
  state.practice=null;stopAmbience();syncPracticeUI();$('practice-start')?.focus({preventScroll:true});
}
function syncPracticeUI(){
  const p=state.practice;if(!$('practice-duration')){syncImmersion();return;}
  if(!p){practiceMode(state.practiceMode||'breathing');}
  else{
    const durations=practiceModes[p.mode].durations;
    $('practice-duration').replaceChildren(...durations.map(n=>{const opt=document.createElement('option');opt.value=n;opt.textContent=n/60+' 分钟';opt.selected=n===p.duration;return opt;}));
    stage.querySelectorAll('[data-mode]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.mode===p.mode)));
  }
  syncPracticeAudioUI();
  const hint=$('practice-hint');hint.hidden=!(p&&!p.running&&!p.completed);hint.textContent=hint.hidden?'':'练习时长不足 1 秒，未生成记录';
  $('practice-duration').disabled=!!p;stage.querySelectorAll('[data-mode]').forEach(b=>b.disabled=!!p);
  $('practice-save').disabled=!!p?.saving;$('practice-cancel').disabled=!!p?.saving;
  $('practice-start').hidden=!!p;$('practice-finish').hidden=!p?.running;$('practice-save').hidden=!p||p.running||!p.completed;$('practice-cancel').hidden=!p||p.running;
  $('practice-note-wrap').hidden=!p||p.running||!p.completed;$('practice-note').value=p?.note||'';
  $('practice-next').hidden=!p||p.running||p.mode!=='reset'||!p.completed;
  syncImmersion();
  if(!p||!p.running){$('breath-orb').classList.remove('inhale','exhale','hold');$('practice-progress').setAttribute('stroke-dashoffset',String(p?100*(1-p.completed/p.duration):100));$('breath-phase').textContent=p?'练习结束':'准备';$('practice-clock').textContent=clock(p?p.duration-p.completed:Number($('practice-duration').value));}
  else updatePractice();
}

function renderTimeline(filter=state.pastFilter||'全部'){
  state.pastFilter=filter;
  const target=$('past-timeline');if(!target)return;
  const data=state.past||{},moments=[];
  for(const item of data.fragments||[])moments.push({at:item.created_at,kind:item.record_kind==='review'?'回顾':item.record_kind==='goal_closure'?'目标':'片段',title:item.title||(item.source_role==='assistant'?'来自回应':item.source_role==='user'?'我的表达':'随手一念'),text:item.text,id:item.id,fragment:true,review:item.record_kind==='review'});
  for(const item of data.learning_records||[])moments.push({at:item.updated_at||item.created_at,kind:'学习',title:item.topic,text:[item.intention,item.notes].filter(Boolean).join(' · '),action:'history-learning',id:item.id});
  for(const item of data.practice_records||[])moments.push({at:item.completed_at||item.created_at,kind:'修炼',title:item.title,text:[durationText(item.completed_seconds),item.note].filter(Boolean).join('\n')});
  for(const goal of data.goals||[]){
    moments.push({at:goal.created_at,kind:'目标',title:goal.text,text:'新建目标',action:'history-goal',id:goal.id,system:true});
    for(const item of goal.entries||[])moments.push({at:item.updated_at||item.created_at,kind:'目标',title:goal.text,text:item.text,action:'history-goal',id:goal.id});
  }
  for(const item of data.meaning_explorations||[])moments.push({at:item.updated_at||item.created_at,kind:'探索',title:'人生意义探索',text:'',action:'history-exploration',id:item.id});
  moments.sort((a,b)=>dateValue(b.at)-dateValue(a.at));
  const visible=moments.filter(item=>filter==='全部'||item.kind===filter);
  target.innerHTML=visible.length?visible.map(item=>`<article class="timeline-entry${item.fragment?' personal-fragment':item.system?' timeline-system':''}"><time>${dateText(item.at)} ${dateValue(item.at)?new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit'}).format(new Date(dateValue(item.at))):''} · ${esc(item.kind)}</time>${item.action?'<button class="timeline-title" data-action="'+item.action+'" data-id="'+esc(item.id)+'" type="button">'+esc(item.title)+' →</button>':'<strong>'+esc(item.title)+'</strong>'}${item.text?(item.review?'<div class="review-preview" data-review-id="'+esc(item.id)+'"></div>':'<p>'+esc(item.text)+'</p>'):''}${item.fragment?'<div class="fragment-actions"><button class="text-button" data-action="edit-fragment" data-id="'+esc(item.id)+'" type="button">编辑</button><button class="text-button danger-text" data-action="delete-fragment" data-id="'+esc(item.id)+'" type="button">删除</button></div>':''}</article>`).join(''):'<p class="empty-inline">暂无记录</p>';
  for(const preview of target.querySelectorAll('[data-review-id]')){
    const item=visible.find(record=>record.id===preview.dataset.reviewId);
    if(item)window.dispatchEvent(new CustomEvent('becoming:render-markdown',{detail:{target:preview,text:item.text}}));
  }
}
async function renderPast(){
  stage.innerHTML=`<div class="porch"><div class="porch-grid"><section class="porch-list"><div class="past-heading"><h1>过去</h1><button class="new-link" data-action="new-fragment" type="button">+ 随手一念</button></div><div class="timeline-filters" role="group" aria-label="记录筛选">${['全部','片段','回顾','学习','目标','探索','修炼'].map(item=>'<button type="button" data-action="filter-past" data-filter="'+item+'" aria-pressed="'+(item===(state.pastFilter||'全部'))+'">'+item+'</button>').join('')}</div><div id="past-timeline" class="history-timeline"><p class="empty-inline">读取中…</p></div></section><section class="porch-focus history-focus"><h2>历史回看</h2><form id="past-analysis-form" class="stack-form"><textarea id="past-analysis-question" rows="4" maxlength="1000" aria-label="历史回看问题" placeholder="想回看什么？"></textarea><button class="primary-button" type="submit">分析线索 →</button></form></section></div>${quietInput()}</div>`;
  $('past-analysis-form').addEventListener('submit',analyzePast);bindPorch();
  try{state.past=await api('/api/past');renderTimeline();}catch(error){if($('past-timeline'))$('past-timeline').textContent=error.message;}
}

async function refreshFragments(){
  if(!$('past-timeline'))return;
  try{
    const {records}=await api('/api/fragments');
    if(!$('past-timeline'))return;
    state.past={...(state.past||{}),fragments:records};renderTimeline();
  }catch(error){toast(error.message);}
}
window.addEventListener('becoming:fragments-changed',()=>void refreshFragments());
async function deleteFragment(id){
  if(!confirm('确定删除这条留存记录吗？原始对话和目标不会因此删除。'))return;
  try{await api('/api/fragments/'+encodeURIComponent(id),{method:'DELETE'});await refreshFragments();toast('片段已删除');}
  catch(error){toast(error.message);}
}
async function analyzePast(event){
  event.preventDefault();
  try{
    const question=$('past-analysis-question').value.trim()||'回顾这些记录，我有哪些值得注意的变化、优势或尚未解决的问题？';
    // Read the current database snapshot, not the porch cache from a prior visit.
    const data=await api('/api/past');if(!$('past-analysis-question'))return;
    state.past=data;
    const history={
      fragments:(data.fragments||[]).slice(0,8).map(({text,source_role,created_at,record_kind,title})=>({text:(text||'').slice(0,400),source_role,created_at,record_kind,title:(title||'').slice(0,180)})),
      learning_records:(data.learning_records||[]).slice(0,6).map(({topic,intention,notes,status,created_at})=>({topic,intention:(intention||'').slice(0,180),notes:(notes||'').slice(0,240),status,created_at})),
      practice_records:(data.practice_records||[]).slice(0,8).map(({title,duration_seconds,completed_seconds,created_at})=>({title,duration_seconds,completed_seconds,created_at})),
      goals:(data.goals||[]).slice(0,4).map(({text,motivation,status,created_at,updated_at,entries})=>({text:(text||'').slice(0,240),motivation:(motivation||'').slice(0,180),status,created_at,updated_at,entries:(entries||[]).slice(0,3).map(({kind,text,status,created_at})=>({kind,text:(text||'').slice(0,220),status,created_at}))})),
      meaning_explorations:(data.meaning_explorations||[]).slice(0,8).map(({created_at,turn_count})=>({created_at,turn_count}))
    };
    const opened=await openChat(question,true,{instruction:'请结合用户主动保存的历史记录与相关长期记忆、动态个人理解分析当前问题。如果不同时间或场景中有可相互印证的线索，可以提出至多一两个有具体依据的潜在模式或张力，并请用户判断是否准确；如果依据不足或用户只问事实，则不必提出。说明来自什么时期或情境、哪些是观察哪些是推测。片段或回顾来源为 assistant 时是用户选择留存的回应，不代表用户亲口陈述或确认其中的判断。历史结语只代表当时的状态，不证明目标仍然存在或正在推进。不要按记录数量评分，不要把缺少记录解释为没有发生，不贴人格标签，不替用户决策。',data:history},'历史回看','review:'+crypto.randomUUID());
    if(opened&&$('past-analysis-question'))$('past-analysis-question').value='';
  }catch(error){toast(error.message);}
}

stage.addEventListener('pointerover',event=>{const row=event.target.closest('.goal-row');if(row)setCompassHighlight(row.dataset.dimension);});
stage.addEventListener('pointerout',event=>{const row=event.target.closest('.goal-row');if(row&&!row.contains(event.relatedTarget))setCompassHighlight(null);});
stage.addEventListener('focusin',event=>{const row=event.target.closest('.goal-row');if(row)setCompassHighlight(row.dataset.dimension);});
stage.addEventListener('focusout',event=>{const row=event.target.closest('.goal-row');if(row&&!row.contains(event.relatedTarget))setCompassHighlight(null);});
stage.addEventListener('keydown',event=>{if(event.target.matches('.compass-vertex')&&(event.key==='Enter'||event.key===' ')){event.preventDefault();event.target.dispatchEvent(new MouseEvent('click',{bubbles:true}));}});
stage.addEventListener('click',event=>{
  const button=event.target.closest('[data-action]');if(!button)return;
  const action=button.dataset.action,id=Number(button.dataset.id);
  if(action==='first-run-explore'){window.dispatchEvent(new Event('becoming:start-exploration'));}
  else if(action==='first-run-chat'){completeFirstRun();openChat();}
  else if(action==='first-run-dismiss'){completeFirstRun();button.closest('.first-run-intro')?.remove();}
  else if(action==='meaning')$('exploration-open').click();
  else if(action==='new-goal'||action==='new-learning'){const form=$(action==='new-goal'?'goal-create-form':'learning-create-form');form.hidden=false;button.hidden=true;form.querySelector('input').focus();}
  else if(action==='cancel-create')cancelCreate(button.closest('form'));
  else if(action==='compass-toggle'){const editor=$('compass-editor');editor.hidden=!editor.hidden;button.setAttribute('aria-expanded',String(!editor.hidden));}
  else if(action==='compass-select'){compassSelected=id;$('compass-editor').hidden=false;stage.querySelector('[data-action="compass-toggle"]').setAttribute('aria-expanded','true');renderCompassChart();renderCompassEditor();}
  else if(action==='self')renderSelf();
  else if(action.startsWith('claim-'))claimAction(button,action.slice(6));
  else if(action==='open-learning')renderLearningDetail(button.dataset.id);
  else if(action==='learning-back'){const form=stage.querySelector('.learning-update-form');if(form)void saveLearning(form).then(record=>{if(record)backTo('now');});else backTo('now');}
  else if(action==='filter-past'){stage.querySelectorAll('[data-filter]').forEach(b=>b.setAttribute('aria-pressed',String(b===button)));renderTimeline(button.dataset.filter);}
  else if(action==='notes-edit'||action==='notes-read')setNotesMode(action==='notes-read');
  else if(action==='skip-conclusion')collapseConclusion();
  else if(action==='show-conclusion')syncGoalConclusion(true);
  else if(action==='new-fragment')window.dispatchEvent(new CustomEvent('becoming:edit-fragment',{detail:{}}));
  else if(action==='edit-fragment'){const fragment=state.past?.fragments?.find(item=>item.id===button.dataset.id);if(fragment)window.dispatchEvent(new CustomEvent('becoming:edit-fragment',{detail:fragment}));}
  else if(action==='delete-fragment')void deleteFragment(button.dataset.id);
  else if(action==='history-goal'){state.returnTo='past';void renderGoalDetail(id);}
  else if(action==='history-learning'){const record=state.past?.learning_records?.find(r=>r.id===button.dataset.id);if(record){state.returnTo='past';state.learning=[record];renderLearningDetail(record.id);}}
  else if(action==='history-exploration'){sessionStorage.setItem('becoming-exploration-return','past');location.href='/?exploration='+encodeURIComponent(button.dataset.id);}
  else if(action==='open-goal')renderGoalDetail(id);
  else if(action==='goal-back')backTo('future');
  else if(action==='edit-item')editGoalItem(id);
  else if(action==='learning-delete')void deleteLearning();
  else if(action==='goal-ai'&&state.selectedGoal)openChat('我想和你聊聊这个目标：'+state.selectedGoal.text,true,{instruction:'请结合与当前问题相关的长期了解，先讨论目标背后的真实期待、现实约束和可行路径。如果用户在探索反复出现的困惑，且不同情境有相互印证的依据，可以提出一两个有限的模式假设，交由用户判断；证据不足则不推断。不要默认生成严格任务清单，先交流，等用户需要时再规划。',data:{goal:state.selectedGoal.text,motivation:state.selectedGoal.motivation||'',status:state.selectedGoal.status,items:(state.selectedGoal.items||[]).map(({kind,text,status})=>({kind,text:String(text||'').slice(0,500),status})).slice(0,16)}},state.selectedGoal.text,'goal:'+state.selectedGoal.id);
  else if(action==='goal-delete'&&state.selectedGoal)deleteGoal(state.selectedGoal.id);
  else if(action==='delete-item')deleteGoalItem(id);
  else if(action==='prompt')openChat(button.dataset.prompt,true,null,'认识自己','self:'+(button.dataset.prompt.includes('性格')?'patterns':button.dataset.prompt.includes('优势')?'strengths':'recent'));
  else if(action==='continue-learning')continueLearning(button.dataset.id);
  else if(action==='emotion-paper')renderEmotionPaper();
  else if(action==='emotion-back'||action==='emotion-release')showSection('now');
  else if(action==='emotion-save'||action==='emotion-chat'){
    const text=emotionPaperText();if(!text){toast('可以先写下一点感受');return;}
    if(action==='emotion-save')window.dispatchEvent(new CustomEvent('becoming:edit-fragment',{detail:{text:'情绪拆解\n\n'+text}}));
    else void openChat('我想和你聊聊这些想法。\n\n'+text);
  }
  else if(action==='practice-start')startPractice();
  else if(action==='practice-mode')practiceMode(button.dataset.mode);
  else if(action==='practice-finish')endPractice();
  else if(action==='practice-minimize')setImmersion(false);
  else if(action==='practice-reopen')setImmersion(true);
  else if(action==='practice-next'){void finishPractice(false).then(()=>{if(state.practice||!$('practice-duration'))return;practiceMode('focus');$('practice-duration').value='900';startPractice();});}
  else if(action==='practice-save')void finishPractice(true);
  else if(action==='practice-cancel')void finishPractice(false);
});
stage.addEventListener('input',event=>{if(event.target.id==='practice-note'&&state.practice)state.practice.note=event.target.value;});
stage.addEventListener('keydown',event=>{if(event.key==='Escape'&&state.practice?.immersive){event.preventDefault();setImmersion(false);}});
stage.addEventListener('change',event=>{
  const target=event.target;
  if(target.id==='goal-status'&&state.selectedGoal)updateGoalItem(state.selectedGoal.id,{status:target.value});
  else if(target.matches('[data-action="toggle-action"]'))updateGoalItem(Number(target.dataset.id),{status:target.checked?'done':'pending'});
  else if(target.id==='practice-sound'){
    localStorage.setItem('becoming-practice-sound',target.checked?'on':'off');
    if(target.checked)void enablePracticeAudio().then(ready=>{if(ready)startAmbience();});else{stopAmbience();if(practiceAudio&&practiceVolume)practiceVolume.gain.setValueAtTime(0,practiceAudio.currentTime);}
    syncPracticeAudioUI();
  }else if(target.id==='practice-pattern'){localStorage.setItem('becoming-practice-pattern',target.value);}
  else if(target.id==='practice-ambience'){localStorage.setItem('becoming-practice-ambience',target.value);if(state.practice?.running)void enablePracticeAudio().then(ready=>{if(ready)startAmbience();});}
  else if(target.id==='practice-rhythm'){localStorage.setItem('becoming-practice-rhythm',target.checked?'on':'off');}
  else if(target.id==='practice-duration'&&!state.practice?.running)$('practice-clock').textContent=clock(Number(target.value));
});

window.addEventListener('becoming:navigate',event=>{const form=stage.querySelector('.learning-update-form');if(form)void saveLearning(form).then(record=>{if(record)showSection(event.detail?.section);});else showSection(event.detail?.section);});
window.addEventListener('becoming:toggle-chat',()=>{if(state.chatOpen){closeChat();return;}const form=stage.querySelector('.learning-update-form');if(form)void saveLearning(form).then(record=>{if(record)openChat();});else openChat();});
$('chat-return').addEventListener('click',closeChat);
window.addEventListener('becoming:open-chat',event=>openChat(event.detail?.prompt||'',!!event.detail?.send));
window.addEventListener('becoming:collect-reply',event=>{
  const {type,text,scene}=event.detail||{},goal=state.selectedGoal,learning=state.selectedLearning;
  if(typeof text!=='string'||!text.trim()||!((['action','reflection'].includes(type)&&goal&&scene==='goal:'+goal.id)||(type==='notes'&&learning&&scene==='learning:'+learning.id)))return;
  const dialog=$('record-edit-dialog'),form=$('record-edit-form'),input=$('record-edit-text'),heading=dialog.querySelector('h2');
  heading.textContent=type==='action'?'采纳为下一步':type==='reflection'?'收入过程记录':'收进笔记';
  input.maxLength=type==='notes'?4000:2000;input.value=text;dialog.showModal();input.focus();
  form.onsubmit=async e=>{
    e.preventDefault();const content=input.value.trim(),submit=form.querySelector('[type=submit]');if(!content||content.length>input.maxLength){toast('请先选择适当长度的内容');return;}submit.disabled=true;
    try{
      if(type==='notes'){
        const learningForm=stage.querySelector('.learning-update-form');if(!learningForm||learningForm.dataset.id!==learning.id)throw Error('学习工作台已变化');
        const previous=learningForm.elements.notes.value,combined=[previous,content].filter(Boolean).join('\n\n');
        if(combined.length>4000)throw Error('笔记总长度超过 4000 字，请缩短收录内容');
        learningForm.elements.notes.value=combined;
        if(!await saveLearning(learningForm)){learningForm.elements.notes.value=previous;return;}
      }else{
        await api('/api/goals/'+goal.id+'/'+(type==='action'?'actions':'reflections'),{method:'POST',body:json({text:content})});
        await renderGoalDetail(goal.id);
      }
      dialog.close();toast('已收录');
    }catch(error){toast(error.message);}finally{submit.disabled=false;}
  };
});

const params=new URLSearchParams(location.search);
const hadWorkspace=!!localStorage.getItem('becoming-section');
if(!hadWorkspace&&!params.has('section')&&!params.has('exploration')&&!params.has('chat')&&!localStorage.getItem('becoming-intro-seen')){
  localStorage.setItem('becoming-intro-pending','1');
}
state.firstRunIntro=localStorage.getItem('becoming-intro-pending')==='1'&&!localStorage.getItem('becoming-intro-seen');
if(params.has('exploration')){
  state.section=params.get('section')||localStorage.getItem('becoming-section')||'future';
  document.querySelectorAll('[data-nav]').forEach(button=>{
    const active=button.dataset.nav===state.section;
    button.classList.toggle('active',active);
    if(active)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');
  });
  openChat();
}else{
  const requested=params.get('section'),saved=localStorage.getItem('becoming-section');
  showSection(requested||saved||'future');
  if(params.has('chat'))openChat();
}
