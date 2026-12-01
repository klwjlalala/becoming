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
  const response=await fetch(path,{...options,headers:{...(options.body?{'Content-Type':'application/json'}:{}),...(options.headers||{})}});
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
function openChat(prompt='',send=false,context=null){
  completeFirstRun();
  state.chatOpen=true;
  $('product-stage').hidden=true;$('chat-stage').hidden=false;
  $('global-chat-button').textContent='返回'+labels[state.section];
  $('search-open').hidden=false;$('exploration-open').hidden=false;
  document.querySelector('.heading-line h1').textContent=new URLSearchParams(location.search).has('exploration')?'人生意义探索':'AI 对话';
  if(prompt&&send){
    window.dispatchEvent(new CustomEvent('becoming:send-message',{detail:{text:prompt,context}}));
  }else if(prompt){
    $('message').value=prompt;
    $('message').dispatchEvent(new Event('input',{bubbles:true}));
    $('message').focus();
  }else $('message').focus();
}
function showSection(section){
  if(!Object.hasOwn(labels,section))return;
  if(new URLSearchParams(location.search).has('exploration')){location.href='/?section='+encodeURIComponent(section);return;}
  state.section=section;state.chatOpen=false;state.selectedGoal=null;
  localStorage.setItem('becoming-section',section);
  $('chat-stage').hidden=true;$('product-stage').hidden=false;
  $('global-chat-button').textContent='聊聊';$('search-open').hidden=true;$('exploration-open').hidden=section!=='future';
  document.querySelector('.heading-line h1').textContent=labels[section];
  document.querySelectorAll('[data-nav]').forEach(button=>{
    const active=button.dataset.nav===section;
    button.classList.toggle('active',active);
    if(active)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');
  });
  stage.innerHTML='<div class="product-loading">正在打开你的个人空间…</div>';
  if(section==='future')renderFuture();
  else if(section==='now')renderNow();
  else renderPast();
}
function statusLabel(status){
  return ({active:'进行中',paused:'已暂停',completed:'已完成',pending:'待开始',done:'已完成',skipped:'已跳过',recorded:'已记录'})[status]||status||'';
}
function renderFuture(){
  stage.innerHTML=`
    <div class="product-page">
      ${state.firstRunIntro?`<section class="first-run-intro" aria-labelledby="first-run-title">
        <div class="first-run-copy"><h2 id="first-run-title">这里，围绕你自己的生活展开</h2><p>你可以梳理人生方向，推进真正想做的事，学习感兴趣的知识，或只是停下来聊聊。没有固定的成长路线，按自己的节奏来。</p></div>
        <div class="first-run-actions"><button class="first-run-primary" data-action="first-run-explore" type="button">探索人生意义</button><button class="first-run-secondary" data-action="first-run-chat" type="button">自由聊聊</button><button class="first-run-dismiss" data-action="first-run-dismiss" type="button">先看看空间</button></div>
      </section>`:''}
      <section class="module-intro"><h2>你想把人生带向哪里？</h2><p>从一个想法或目标开始。</p></section>
      <div class="product-grid two-columns">
        <section class="product-card"><div class="card-heading">${cardIcon('compass','blue')}<h3>人生意义探索</h3></div><p>梳理你在意的事、期待的生活和人生方向。</p><button class="primary-button" data-action="meaning" type="button">开始 / 继续探索</button></section>
        <section class="product-card"><div class="card-heading">${cardIcon('target','blue')}<h3>想实现什么？</h3></div><p>先记下想实现的事，再逐步理清路径。</p><form id="goal-create-form" class="stack-form"><label for="goal-text">写下一个你想实现的目标</label><input id="goal-text" name="text" maxlength="2000" required placeholder="例如：做出一款自己喜欢的游戏"><button class="primary-button" type="submit">创建目标</button></form></section>
      </div>
      <section class="product-section"><div class="section-heading"><h3>我的目标</h3><span class="section-description">按自己的节奏推进</span></div><div id="goal-list" class="goal-list"><div class="empty-state">正在读取目标…</div></div></section>
    </div>`;
  $('goal-create-form').addEventListener('submit',createGoal);
  loadGoals();
}
async function loadGoals(){
  const list=$('goal-list');if(!list)return;
  try{
    const {goals=[]}=await api('/api/goals');
    if(!goals.length){list.innerHTML='<div class="empty-state"><strong>还没有创建目标</strong><span>无论是一个小愿望，还是一件长期想做的事，都可以从这里开始。</span></div>';return;}
    list.innerHTML=goals.map(goal=>`<article class="goal-row"><button class="goal-open" type="button" data-action="open-goal" data-id="${goal.id}"><span class="goal-row-main"><strong>${esc(goal.text)}</strong><small>${dateText(goal.created_at)}</small></span><span class="status-pill ${esc(goal.status)}">${statusLabel(goal.status)}</span><span class="goal-arrow" aria-hidden="true">${iconSvg('arrow')}</span></button></article>`).join('');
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
    state.selectedGoal=goal;
    const actions=items.filter(item=>item.kind==='action'),reflections=items.filter(item=>item.kind==='reflection');
    stage.innerHTML=`
      <div class="product-page">
        <button class="back-link" data-action="goal-back" type="button">${iconSvg('arrowLeft')} 返回目标列表</button>
        <section class="goal-detail-header"><div><h2>${esc(goal.text)}</h2><p>可以根据实际情况随时调整。</p></div><select id="goal-status" aria-label="目标状态"><option value="active" ${goal.status==='active'?'selected':''}>进行中</option><option value="paused" ${goal.status==='paused'?'selected':''}>已暂停</option><option value="completed" ${goal.status==='completed'?'selected':''}>已完成</option></select></section>
        <div class="detail-actions"><button class="primary-button" data-action="goal-ai" type="button">和智能体一起规划</button><button class="text-button danger-text" data-action="goal-delete" type="button">删除目标</button></div>
        <section class="product-card"><div class="section-heading compact-heading"><h3>推进过程</h3></div><p class="card-muted">需要时添加下一步行动。</p><form id="goal-action-form" class="inline-form"><input name="text" maxlength="2000" required placeholder="添加一个行动或下一步尝试"><button class="primary-button" type="submit">添加</button></form><div class="record-list">${actions.length?actions.map(item=>`<div class="record-row"><label class="action-check"><input type="checkbox" data-action="toggle-action" data-id="${item.id}" ${item.status==='done'?'checked':''}><span>${esc(item.text)}</span></label><span class="status-pill ${esc(item.status)}">${statusLabel(item.status)}</span></div>`).join(''):'<div class="empty-inline">还没有行动记录。需要时再添加即可。</div>'}</div></section>
        <section class="product-card"><div class="section-heading compact-heading"><h3>过程中的想法</h3></div><form id="goal-reflection-form" class="stack-form"><textarea name="text" rows="3" maxlength="2000" required placeholder="记录一次尝试、发现或新的想法（可选）"></textarea><button class="secondary-button" type="submit">保存一条记录</button></form><div class="record-list">${reflections.length?reflections.map(item=>`<article class="reflection-row"><p>${esc(item.text)}</p><small>${dateText(item.created_at)}</small><button class="text-button danger-text" data-action="delete-item" data-id="${item.id}" type="button">删除</button></article>`).join(''):'<div class="empty-inline">还没有过程记录。</div>'}</div></section>
      </div>`;
    $('goal-action-form').addEventListener('submit',event=>addGoalChild(event,state.selectedGoal.id,'actions'));
    $('goal-reflection-form').addEventListener('submit',event=>addGoalChild(event,state.selectedGoal.id,'reflections'));
  }catch(error){stage.innerHTML='<div class="product-page"><button class="back-link" data-action="goal-back" type="button">'+iconSvg('arrowLeft')+' 返回目标列表</button><div class="empty-state error-state">'+esc(error.message)+'</div></div>';}
}
async function updateGoalItem(id,patch){
  try{await api('/api/goals/items/'+id,{method:'PATCH',body:json(patch)});toast('已更新');await renderGoalDetail(state.selectedGoal.id);}
  catch(error){toast(error.message);if(state.selectedGoal)await renderGoalDetail(state.selectedGoal.id);}
}
async function addGoalChild(event,id,kind){
  event.preventDefault();const form=event.currentTarget,text=form.querySelector('[name="text"]').value.trim();if(!text)return;
  const button=form.querySelector('button[type="submit"]');button.disabled=true;
  try{await api('/api/goals/'+id+'/'+kind,{method:'POST',body:json({text})});await renderGoalDetail(id);toast('已保存');}
  catch(error){toast(error.message);button.disabled=false;}
}
async function deleteGoal(id){
  if(!confirm('确定删除这个目标及其行动和记录吗？此操作无法撤销。'))return;
  try{await api('/api/goals/items/'+id,{method:'DELETE'});toast('目标已删除');showSection('future');}
  catch(error){toast(error.message);}
}
async function deleteGoalItem(id){
  if(!confirm('确定删除这条记录吗？'))return;
  try{await api('/api/goals/items/'+id,{method:'DELETE'});await renderGoalDetail(state.selectedGoal.id);toast('记录已删除');}
  catch(error){toast(error.message);}
}

function renderNow(){
  stage.innerHTML=`
    <div class="product-page">
      <section class="module-intro"><h2>此刻，你想投入什么？</h2><p>学习、练习，或聊聊最近的自己。</p></section>
      <section class="product-section"><div class="section-heading"><h3>我的学习</h3><span class="section-description">学习主题与笔记</span></div><div id="learning-list" class="learning-list"><div class="empty-state">正在读取学习记录…</div></div></section>
      <div class="product-grid two-columns">
        <section class="product-card"><div class="card-heading">${cardIcon('book')}<h3>知识学习</h3></div><p>让智能体帮你解释概念、梳理知识、举例并练习。</p><form id="learning-create-form" class="stack-form"><label for="learning-topic">你想学习什么？</label><input id="learning-topic" name="topic" maxlength="160" required placeholder="例如：心理学、哲学、Python、AI Agent"><label for="learning-intention">想学到什么程度？（可选）</label><input id="learning-intention" name="intention" maxlength="1000" placeholder="例如：建立整体认识，能独立做一个小项目"><button class="primary-button" type="submit">开始学习</button></form></section>
        <section class="product-card meditation-card"><div class="card-heading">${cardIcon('wind')}<h3>呼吸觉察</h3></div><p>用几分钟练习自然呼吸，留意此刻的身体和感受。不适时随时停止。</p><div class="practice-controls"><label for="practice-duration">练习时长</label><select id="practice-duration"><option value="60">1 分钟</option><option value="180" selected>3 分钟</option><option value="300">5 分钟</option><option value="600">10 分钟</option></select></div><div class="breath-orb" id="breath-orb"><span id="breath-phase">准备好后开始</span></div><div class="practice-clock" id="practice-clock">03:00</div><div class="practice-actions"><button class="primary-button" id="practice-start" data-action="practice-start" type="button">开始练习</button><button class="secondary-button" id="practice-finish" data-action="practice-finish" type="button" hidden>结束并保存</button><button class="text-button" id="practice-cancel" data-action="practice-cancel" type="button" hidden>取消</button></div><div class="practice-hint" id="practice-hint">跟随呼吸的节奏即可。</div></section>
      </div>
      <section class="product-section"><div class="section-heading"><h3>认识自己</h3><span class="section-description">从真实经历中寻找线索</span></div><div class="product-grid three-columns">
        <button class="prompt-card" data-action="prompt" data-prompt="我想聊聊自己的性格特点和行为模式。" type="button"><strong>性格与行为模式</strong><span>看看自己习惯如何思考和行动</span><i>开始交流</i></button>
        <button class="prompt-card" data-action="prompt" data-prompt="我想梳理自己的优势、兴趣和擅长的事情。" type="button"><strong>优势与兴趣</strong><span>发现让自己投入的事情</span><i>开始交流</i></button>
        <button class="prompt-card" data-action="prompt" data-prompt="你觉得我最近的状态怎么样？" type="button"><strong>最近的自己</strong><span>回看近期状态的变化</span><i>开始交流</i></button>
      </div></section>
    </div>`;
  $('learning-create-form').addEventListener('submit',createLearning);
  loadLearning();syncPracticeUI();
}
async function createLearning(event){
  event.preventDefault();const form=event.currentTarget,topic=form.querySelector('[name="topic"]').value.trim(),intention=form.querySelector('[name="intention"]').value.trim();if(!topic)return;
  const button=form.querySelector('button[type="submit"]');button.disabled=true;
  try{
    const {record}=await api('/api/learning',{method:'POST',body:json({topic,intention})});form.reset();toast('已创建学习记录');
    openChat('我想开始学习「'+record.topic+'」。',true,{instruction:'作为学习伙伴，先了解用户已有基础和当前问题，再选择合适的解释、案例、图示或互动练习。不要默认安排课程或打卡计划。',data:{topic:record.topic,intention:record.intention||''}});
  }catch(error){toast(error.message);}finally{button.disabled=false;}
}
async function loadLearning({openIds=[]}={}){
  const list=$('learning-list');if(!list)return;
  try{
    const {records=[]}=await api('/api/learning');state.learning=records;
    if(!records.length){list.innerHTML='<div class="empty-state"><strong>还没有学习记录</strong><span>开始一个你感兴趣的主题，它就会出现在这里。</span></div>';return;}
    list.innerHTML=records.map(record=>`<details class="learning-record" data-id="${esc(record.id)}"><summary><span><strong>${esc(record.topic)}</strong><small>${dateText(record.created_at)} · ${statusLabel(record.status)}</small></span><span class="record-chevron" aria-hidden="true">${iconSvg('chevronDown')}</span></summary><div class="learning-record-body">${record.intention?'<p class="record-intention">'+esc(record.intention)+'</p>':''}<form class="learning-update-form" data-id="${esc(record.id)}"><label>学习笔记（可选）</label><textarea name="notes" rows="3" maxlength="4000" placeholder="记录重要概念、问题或自己的理解…">${esc(record.notes)}</textarea><div class="inline-form"><select name="status"><option value="active" ${record.status==='active'?'selected':''}>进行中</option><option value="paused" ${record.status==='paused'?'selected':''}>已暂停</option><option value="completed" ${record.status==='completed'?'selected':''}>已完成</option></select><button class="secondary-button" type="submit">保存记录</button></div></form><button class="text-button" data-action="continue-learning" data-id="${esc(record.id)}" type="button">继续和智能体学习</button></div></details>`).join('');
    list.querySelectorAll('.learning-update-form').forEach(form=>form.addEventListener('submit',updateLearning));
    list.querySelectorAll('.learning-record').forEach(item=>{item.open=openIds.includes(item.dataset.id);});
  }catch(error){list.innerHTML='<div class="empty-state error-state">'+esc(error.message)+'</div>';}
}
async function updateLearning(event){
  event.preventDefault();const form=event.currentTarget,list=$('learning-list');
  const openIds=[...list.querySelectorAll('.learning-record[open]')].map(item=>item.dataset.id);
  try{await api('/api/learning/'+encodeURIComponent(form.dataset.id),{method:'PATCH',body:json({notes:form.querySelector('[name="notes"]').value,status:form.querySelector('[name="status"]').value})});toast('学习记录已更新');await loadLearning({openIds});}
  catch(error){toast(error.message);}
}
function continueLearning(id){
  const record=state.learning.find(item=>item.id===id);if(!record)return;
  openChat('我们继续学习「'+record.topic+'」。',true,{instruction:'请根据用户之前的学习目标和笔记，从已有理解出发继续。避免重复已掌握内容；先确认当前疑问，再进行讲解或练习。',data:{topic:record.topic,intention:record.intention||'',previous_notes:record.notes||''}});
}
function startPractice(){
  if(state.practice?.running)return;
  const duration=Number($('practice-duration').value);
  if(!Number.isSafeInteger(duration)||duration<1)return;
  state.practice={duration,startedAt:Date.now(),running:true,interval:setInterval(updatePractice,250)};
  $('practice-duration').disabled=true;$('practice-start').hidden=true;$('practice-finish').hidden=false;$('practice-cancel').hidden=false;
  $('practice-hint').textContent='跟随圆形的缓慢变化，自然地吸气与呼气。';updatePractice();
}
function updatePractice(){
  const practice=state.practice;if(!practice?.running)return;
  const elapsed=Math.min(practice.duration,Math.floor((Date.now()-practice.startedAt)/1000)),remaining=Math.max(0,practice.duration-elapsed);
  const phase=elapsed%10<5?'吸气':'呼气';
  if($('breath-orb')&&$('breath-phase')&&$('practice-clock')){
    $('breath-orb').classList.toggle('inhale',phase==='吸气');$('breath-orb').classList.toggle('exhale',phase==='呼气');
    $('breath-phase').textContent=elapsed===0?'自然吸气':phase;$('practice-clock').textContent=clock(remaining);
  }
  if(remaining===0)finishPractice(true);
}
async function finishPractice(save){
  const practice=state.practice;if(!practice?.running)return;
  practice.running=false;clearInterval(practice.interval);
  const completed=Math.min(practice.duration,Math.max(0,Math.floor((Date.now()-practice.startedAt)/1000)));state.practice=null;
  if($('practice-duration'))$('practice-duration').disabled=false;
  if($('practice-start'))$('practice-start').hidden=false;
  if($('practice-finish'))$('practice-finish').hidden=true;
  if($('practice-cancel'))$('practice-cancel').hidden=true;
  if($('breath-orb'))$('breath-orb').classList.remove('inhale','exhale');
  if($('breath-phase'))$('breath-phase').textContent=save&&completed?'练习完成':'准备好后开始';
  if($('practice-clock'))$('practice-clock').textContent=clock(Number($('practice-duration')?.value||180));
  if($('practice-hint'))$('practice-hint').textContent='跟随呼吸的节奏即可。';
  if(save&&completed){
    try{await api('/api/practice',{method:'POST',body:json({kind:'meditation',title:'呼吸觉察',duration_seconds:practice.duration,completed_seconds:completed})});toast('练习已记录');}
    catch(error){toast('练习已结束，但记录未能保存：'+error.message);}
  }else toast('已结束练习，没有保存记录');
}
function syncPracticeUI(){
  if(!state.practice?.running)return;
  $('practice-duration').disabled=true;$('practice-start').hidden=true;$('practice-finish').hidden=false;$('practice-cancel').hidden=false;updatePractice();
}

async function renderPast(){
  stage.innerHTML=`
    <div class="product-page">
      <section class="module-intro"><h2>一路走来的记录</h2><p>回看留下的想法、学习、练习与尝试。</p></section>
      <section class="product-section"><div class="section-heading"><h3>最近的片段</h3><span class="section-description">留下来的笔记与过程记录</span></div><div id="past-timeline" class="history-timeline"><div class="empty-inline">正在整理记录…</div></div></section>
      <section class="product-card analysis-card"><div class="card-heading">${cardIcon('message','blue')}<h3>从经历中发现线索</h3></div><p>提出一个问题，让智能体结合你的记录一起回顾。</p><form id="past-analysis-form" class="stack-form"><label for="past-analysis-question">你想分析的问题</label><textarea id="past-analysis-question" rows="2" maxlength="1000" placeholder="例如：回顾最近的学习和修炼，我有哪些变化？"></textarea><button class="primary-button" type="submit">结合我的记录进行分析</button></form></section>
      <section class="product-section"><div class="section-heading"><h3>学习记录</h3></div><div id="past-learning" class="history-list"></div></section>
      <section class="product-section"><div class="section-heading"><h3>修炼记录</h3></div><div id="past-practice" class="history-list"></div></section>
      <section class="product-section"><div class="section-heading"><h3>目标与成长</h3></div><div id="past-goals" class="history-list"></div></section>
      <section class="product-section"><div class="section-heading"><h3>人生意义探索</h3></div><div id="past-explorations" class="history-list"></div></section>
    </div>`;
  $('past-analysis-form').addEventListener('submit',analyzePast);
  try{
    const data=await api('/api/past');state.past=data;
    const learning=data.learning_records||[],practice=data.practice_records||[],goals=data.goals||[],explorations=data.meaning_explorations||[];
    const moments=[];
    for(const item of learning){
      const note=(item.notes||'').trim(),intention=(item.intention||'').trim();
      if(note||intention)moments.push({at:item.created_at,kind:'学习',title:item.topic,text:note||intention});
    }
    for(const item of practice)moments.push({at:item.completed_at||item.created_at,kind:'练习',title:item.title,text:'完成 '+durationText(item.completed_seconds)+' 的练习'});
    for(const goal of goals){
      for(const item of goal.entries||[]){
        if(item.kind==='reflection'||item.status==='done')moments.push({at:item.created_at,kind:item.kind==='reflection'?'反思':'行动',title:goal.text,text:item.text});
      }
    }
    for(const item of explorations)moments.push({at:item.created_at,kind:'探索',title:'人生意义探索',text:item.turn_count+' 轮交流'});
    moments.sort((a,b)=>dateValue(b.at)-dateValue(a.at));
    $('past-timeline').innerHTML=moments.length?moments.slice(0,12).map(item=>`<article class="history-moment"><div class="history-moment-meta"><span>${esc(item.kind)}</span><time>${dateText(item.at)}</time></div><strong>${esc(item.title)}</strong><p>${esc(item.text)}</p></article>`).join(''):'<div class="empty-inline">留下的学习笔记、练习和过程反思会出现在这里。</div>';
    $('past-learning').innerHTML=learning.length?learning.map(item=>`<details class="history-goal history-learning"><summary><span><strong>${esc(item.topic)}</strong><small>${statusLabel(item.status)} · ${dateText(item.created_at)}</small></span><span class="history-goal-count">查看详情</span></summary><div class="history-goal-body"><div><b>学习目标</b><p>${esc(item.intention||'未设置')}</p></div><div><b>学习笔记</b><p>${esc(item.notes||'尚未记录')}</p></div></div></details>`).join(''):'<div class="empty-inline">还没有学习记录。</div>';
    $('past-practice').innerHTML=practice.length?practice.map(item=>`<article class="history-row"><div><strong>${esc(item.title)}</strong><p>完成 ${durationText(item.completed_seconds)} · 计划 ${durationText(item.duration_seconds)}</p></div><small>${dateText(item.completed_at)}</small></article>`).join(''):'<div class="empty-inline">还没有修炼记录。</div>';
    $('past-goals').innerHTML=goals.length?goals.map(goal=>{
      const entries=goal.entries||[],actions=entries.filter(item=>item.kind==='action'),reflections=entries.filter(item=>item.kind==='reflection');
      return `<details class="history-goal"><summary><span><strong>${esc(goal.text)}</strong><small>${statusLabel(goal.status)} · ${dateText(goal.updated_at||goal.created_at)}</small></span><span class="history-goal-count">${actions.filter(item=>item.status==='done').length} / ${actions.length} 项行动 · ${reflections.length} 条反思</span></summary><div class="history-goal-body"><div><b>行动</b>${actions.length?actions.map(item=>`<p>${esc(item.text)} <small>${statusLabel(item.status)}</small></p>`).join(''):'<p>没有行动记录</p>'}</div><div><b>过程记录</b>${reflections.length?reflections.map(item=>`<p>${esc(item.text)} <small>${dateText(item.created_at)}</small></p>`).join(''):'<p>没有过程记录</p>'}</div></div></details>`;
    }).join(''):'<div class="empty-inline">还没有目标成长记录。</div>';
    $('past-explorations').innerHTML=explorations.length?explorations.map(item=>`<article class="history-row"><div><strong>人生意义探索</strong><p>${item.turn_count} 轮交流</p></div><small>${dateText(item.created_at)}</small></article>`).join(''):'<div class="empty-inline">还没有人生意义探索记录。</div>';
  }catch(error){stage.insertAdjacentHTML('beforeend','<div class="empty-state error-state">'+esc(error.message)+'</div>');}
}
async function analyzePast(event){
  event.preventDefault();
  try{
    const data=state.past||await api('/api/past'),question=$('past-analysis-question').value.trim()||'回顾这些记录，我有哪些值得注意的变化、优势或尚未解决的问题？';
    const history={
      learning_records:(data.learning_records||[]).slice(0,6).map(({topic,intention,notes,status,created_at})=>({topic,intention:(intention||'').slice(0,180),notes:(notes||'').slice(0,240),status,created_at})),
      practice_records:(data.practice_records||[]).slice(0,8).map(({title,duration_seconds,completed_seconds,created_at})=>({title,duration_seconds,completed_seconds,created_at})),
      goals:(data.goals||[]).slice(0,4).map(({text,status,created_at,updated_at,entries})=>({text:(text||'').slice(0,240),status,created_at,updated_at,entries:(entries||[]).slice(0,3).map(({kind,text,status,created_at})=>({kind,text:(text||'').slice(0,220),status,created_at}))})),
      meaning_explorations:(data.meaning_explorations||[]).slice(0,8).map(({created_at,turn_count})=>({created_at,turn_count}))
    };
    openChat(question,true,{instruction:'请结合用户主动保存的历史记录分析当前问题。区分明确事实与推测；不要按记录数量评分，不要把缺少记录解释为没有发生，也不要为了得出成长结论而过度解读。证据不足时直接说明。',data:history});
  }catch(error){toast(error.message);}
}

stage.addEventListener('click',event=>{
  const button=event.target.closest('[data-action]');if(!button)return;
  const action=button.dataset.action,id=Number(button.dataset.id);
  if(action==='first-run-explore'){completeFirstRun();$('meaning-first').click();}
  else if(action==='first-run-chat'){completeFirstRun();openChat();}
  else if(action==='first-run-dismiss'){completeFirstRun();button.closest('.first-run-intro')?.remove();}
  else if(action==='meaning')$('exploration-open').click();
  else if(action==='open-goal')renderGoalDetail(id);
  else if(action==='goal-back')showSection('future');
  else if(action==='goal-ai'&&state.selectedGoal)openChat('我想和你聊聊这个目标：'+state.selectedGoal.text,true,{instruction:'请结合你对用户的长期了解，先讨论目标背后的真实期待、现实约束和可行路径。不要默认生成严格任务清单，先交流，等用户需要时再规划。',data:{goal:state.selectedGoal.text}});
  else if(action==='goal-delete'&&state.selectedGoal)deleteGoal(state.selectedGoal.id);
  else if(action==='delete-item')deleteGoalItem(id);
  else if(action==='prompt')openChat(button.dataset.prompt,true);
  else if(action==='continue-learning')continueLearning(button.dataset.id);
  else if(action==='practice-start')startPractice();
  else if(action==='practice-finish')finishPractice(true);
  else if(action==='practice-cancel')finishPractice(false);
});
stage.addEventListener('change',event=>{
  const target=event.target;
  if(target.id==='goal-status'&&state.selectedGoal)updateGoalItem(state.selectedGoal.id,{status:target.value});
  else if(target.matches('[data-action="toggle-action"]'))updateGoalItem(Number(target.dataset.id),{status:target.checked?'done':'pending'});
  else if(target.id==='practice-duration'&&!state.practice?.running)$('practice-clock').textContent=clock(Number(target.value));
});

window.addEventListener('becoming:navigate',event=>showSection(event.detail?.section));
window.addEventListener('becoming:toggle-chat',()=>state.chatOpen?showSection(state.section):openChat());
window.addEventListener('becoming:open-chat',event=>openChat(event.detail?.prompt||'',!!event.detail?.send));

const params=new URLSearchParams(location.search);
const hadWorkspace=!!localStorage.getItem('becoming-section');
if(!hadWorkspace&&!params.has('section')&&!params.has('exploration')&&!params.has('chat')&&!localStorage.getItem('becoming-intro-seen')){
  localStorage.setItem('becoming-intro-pending','1');
}
state.firstRunIntro=localStorage.getItem('becoming-intro-pending')==='1'&&!localStorage.getItem('becoming-intro-seen');
if(params.has('exploration')){
  state.section=params.get('section')||localStorage.getItem('becoming-section')||'future';
  document.querySelectorAll('[data-nav]').forEach(button=>button.classList.toggle('active',button.dataset.nav===state.section));
  openChat();
}else{
  const requested=params.get('section'),saved=localStorage.getItem('becoming-section');
  showSection(requested||saved||'future');
  if(params.has('chat'))openChat();
}else{
  const requested=params.get('section'),saved=localStorage.getItem('becoming-section');
  if(requested||saved)showSection(requested||saved);
  else{
    state.section='future';
    localStorage.setItem('becoming-section','future');
    document.querySelectorAll('[data-nav]').forEach(button=>button.classList.toggle('active',button.dataset.nav==='future'));
    openChat();
    document.querySelector('.heading-line h1').textContent='AI 好友';
  }
}
