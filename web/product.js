import {
  prefersReducedMotion,
  scrollBehavior,
  openDialog,
  closeDialog,
  setPresence,
  smoothToggle,
  enhanceDetails,
  flipList,
  syncSlidingIndicator,
  rollNumber,
  shakeX,
  toast,
  confirmDialog
} from '/motion.js?v=20261223-2';

const $ = id => document.getElementById(id);
const stage = $('product-stage');
const labels = { future: '未来', now: '现在', past: '过去' };

const state = {
  section: 'future',
  sectionRendered: false,
  chatOpen: false,
  chatContextLabel: '',
  chatScene: null,
  returnScroll: 0,
  returnTo: null,

  // Future state
  futureTab: 'next', // 'next' | 'monitors'
  futureOverview: null,
  futureDraft: null,
  futureDraftLoading: false,
  justCreatedGoalId: null,
  selectedGoal: null,
  compass: null,
  compassSelected: 1,
  compassDraft: null,

  // Now state
  nowOverview: null,
  learning: [],
  justCreatedLearningId: null,
  selectedLearning: null,
  practice: null,
  practiceMode: 'focus',
  practiceBinding: null, // { type: 'action'|'learning', id, goalId?, label }
  emotionPaperOpen: false,

  // Past state
  pastSubView: 'timeline', // 'timeline' | 'self'
  past: null,
  pastFilter: '全部',
  pastSearch: '',
  pastDateScope: 'all', // '7' | '30' | 'all'
  reviewDays: 7,
  reviewSnapshot: null,
  reviewIncludeMemory: false,
  claims: [],
  memories: [],

  firstRunIntro: false
};

/* ---------- Utilities ---------- */
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[char]));
}

function dateValue(value) {
  if (!value) return 0;
  const normalized = typeof value === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
    ? value.replace(' ', 'T') + 'Z'
    : value;
  const timestamp = new Date(normalized).getTime();
  return Number.isNaN(timestamp) ? 0 : timestamp;
}

function dateText(value) {
  if (!value) return '时间未知';
  const ts = dateValue(value);
  if (!ts) return '时间未知';
  return new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' }).format(new Date(ts));
}

function shortDateTime(value) {
  const ts = dateValue(value);
  if (!ts) return '';
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(ts));
}

function dayGroupLabel(value) {
  const ts = dateValue(value);
  if (!ts) return '较早';
  const d = new Date(ts);
  const now = new Date();
  const key = x => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`;
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (key(d) === key(now)) return '今天';
  if (key(d) === key(yesterday)) return '昨天';
  return new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' }).format(d);
}

function durationText(seconds) {
  const n = Number(seconds || 0), m = Math.floor(n / 60), s = n % 60;
  return m ? `${m} 分钟${s ? ` ${s} 秒` : ''}` : `${s} 秒`;
}

function clock(seconds) {
  const safe = Math.max(0, Math.floor(Number(seconds || 0)));
  return String(Math.floor(safe / 60)).padStart(2, '0') + ':' + String(safe % 60).padStart(2, '0');
}

function localDateValue(date = new Date()) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')
  ].join('-');
}

function addDaysToDateStr(baseDateStr, days) {
  const base = baseDateStr && /^\d{4}-\d{2}-\d{2}$/.test(baseDateStr)
    ? new Date(`${baseDateStr}T00:00:00`)
    : new Date();
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const anchor = base < today ? today : base;
  anchor.setDate(anchor.getDate() + days);
  return localDateValue(anchor);
}

function dueBadgeMeta(dueDate) {
  if (!dueDate || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return null;
  const todayStr = localDateValue(new Date());
  const d1 = new Date(`${todayStr}T00:00:00`);
  const d2 = new Date(`${dueDate}T00:00:00`);
  const diffDays = Math.round((d2 - d1) / 86400000);
  if (diffDays < 0) return { label: `已逾 ${Math.abs(diffDays)} 天`, cls: 'is-overdue' };
  if (diffDays === 0) return { label: '今天截止', cls: 'is-soon' };
  if (diffDays === 1) return { label: '明天截止', cls: 'is-soon' };
  if (diffDays <= 3) return { label: `${diffDays} 天后`, cls: 'is-soon' };
  return { label: dueDate.slice(5), cls: '' };
}

function statusLabel(status) {
  return ({
    exploring: '探索中',
    abandoned: '放下',
    active: '进行中',
    paused: '已暂停',
    completed: '已完成',
    pending: '待开始',
    done: '已完成',
    skipped: '已跳过',
    recorded: '已记录'
  })[status] || status || '';
}

function archiveCatLabel(category) {
  return ({ idea: '想法', plan: '方案', insight: '洞察', decision: '结论', note: '笔记' })[category] || '成果';
}

function memoryCatLabel(category) {
  return ({ fact: '事实', experience: '经历', subjective: '偏好与感受' })[category] || '记忆';
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    }
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 && data?.code === 'auth_required') {
    location.replace('/login');
    throw new Error('请先登录');
  }
  if (!response.ok) throw new Error(data.error || '请求失败，请稍后重试');
  return data;
}

const json = value => JSON.stringify(value);

const iconPaths = {
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  arrowLeft: '<path d="M19 12H5m6 6-6-6 6-6"/>',
  spark: '<path d="M12 3l2.1 5.4L19.5 10.5l-5.4 2.1L12 18l-2.1-5.4-5.4-2.1 5.4-2.1L12 3Z"/>',
  search: '<circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 5 5"/>'
};

function iconSvg(name) {
  return `<svg class="line-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${iconPaths[name] || iconPaths.arrow}</svg>`;
}

function loadingMarkup(label = '正在读取…') {
  return `<div class="loading-state" role="status"><span class="loading-spinner" aria-hidden="true"></span><span>${esc(label)}</span></div>`;
}

function emptyMarkup(title, description, hint = '', action = '') {
  return `<div class="workspace-empty mod-empty-card"><strong>${esc(title)}</strong><p>${esc(description)}</p>${hint ? (action ? `<button class="mod-btn" data-action="${esc(action)}" type="button">${esc(hint)}</button>` : `<span class="empty-action-hint">${esc(hint)}</span>`) : ''}</div>`;
}

function errorMarkup(message, action, label = '重新读取') {
  return `<div class="empty-state error-state" role="alert"><strong>暂时无法读取</strong><span>${esc(message || '本地服务暂时没有响应，请稍后重试。')}</span><button class="mod-btn" data-action="${esc(action)}" type="button">${esc(label)}</button></div>`;
}

function setSaveIndicator(el, saveState, text) {
  if (!el) return;
  el.dataset.state = saveState;
  el.textContent = text;
}

function bindPorch() {
  stage.querySelectorAll('.quick-create').forEach(form => {
    form.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        cancelCreate(form);
      }
    });
  });
}

function restoreCreateTriggers(form, focus = false) {
  const actionName = form?.id === 'goal-create-form' ? 'new-goal' : 'new-learning';
  stage.querySelectorAll(`[data-action="${actionName}"]`).forEach(btn => { btn.hidden = false; });
  if (focus) {
    const trigger = form?._triggerButton?.isConnected
      ? form._triggerButton
      : (stage.querySelector(`.mod-section-bar [data-action="${actionName}"]`) || stage.querySelector(`[data-action="${actionName}"]`));
    trigger?.focus?.();
  }
  if (form) form._triggerButton = null;
}

function cancelCreate(form) {
  if (!form || form.querySelector('[type=submit]')?.disabled) return;
  form.reset();
  form.hidden = true;
  restoreCreateTriggers(form, true);
}

/* ---------- Navigation & Chat Switching ---------- */
function completeFirstRun() {
  state.firstRunIntro = false;
  localStorage.setItem('becoming-intro-seen', '1');
  localStorage.removeItem('becoming-intro-pending');
}

function syncSidebarNav() {
  document.querySelectorAll('[data-nav]').forEach(button => {
    const selected = !state.chatOpen && button.dataset.nav === state.section;
    button.classList.toggle('active', selected);
    if (selected) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  const chatBtn = $('global-chat-button');
  if (chatBtn) {
    chatBtn.classList.toggle('active', !!state.chatOpen);
    chatBtn.setAttribute('aria-pressed', String(!!state.chatOpen));
  }
}

function setChat(active, label = '', scene = null) {
  state.chatOpen = active;
  state.chatContextLabel = label;
  state.chatScene = active ? scene : null;
  document.documentElement.dataset.space = active ? 'chat' : state.section;
  stage.hidden = active;
  $('chat-stage').hidden = !active;
  document.querySelector('.brand').hidden = false;
  document.querySelector('.primary-nav').hidden = false;
  const isExploration = new URLSearchParams(location.search).has('exploration');
  const inSubContext = !!(label || scene || state.selectedGoal || state.selectedLearning || (state.section === 'past' && state.pastSubView === 'self') || isExploration);
  const backArea = document.querySelector('.chat-back-area');
  if (backArea) backArea.hidden = !active || !inSubContext;
  const retBtn = $('chat-return');
  if (retBtn) {
    retBtn.hidden = !active || !inSubContext;
    const targetName = state.selectedGoal
      ? '目标画布'
      : state.selectedLearning
        ? '学习工作台'
        : state.section === 'past' && state.pastSubView === 'self'
          ? '认识自己'
          : labels[state.section];
    retBtn.textContent = '← 返回' + targetName;
  }
  if ($('exploration-back')) $('exploration-back').hidden = !isExploration;
  if ($('chat-context-label')) {
    $('chat-context-label').textContent = label;
    $('chat-context-label').hidden = !active || !label;
  }
  if ($('global-chat-button')) $('global-chat-button').hidden = false;
  if ($('settings-button')) $('settings-button').hidden = false;
  if ($('search-open')) $('search-open').hidden = !active;
  if ($('exploration-open')) $('exploration-open').hidden = !active;
  if ($('schedule-open')) $('schedule-open').hidden = !active;
  syncSidebarNav();
  syncFocusMiniPill();
}

function syncModuleUrl(mode,section=state.section){
  if(new URLSearchParams(location.search).has('exploration'))return;
  const url=new URL(location.href);
  if(mode==='chat'){
    url.searchParams.set('chat','1');
    url.searchParams.delete('section');
    localStorage.setItem('becoming-space','chat');
  }else{
    const target=Object.hasOwn(labels,section)?section:'future';
    url.searchParams.set('section',target);
    url.searchParams.delete('chat');
    localStorage.setItem('becoming-section',target);
    localStorage.setItem('becoming-space',target);
  }
  history.replaceState(null,'',url.pathname+url.search+url.hash);
}

async function flushPendingEdits() {
  const learningForm = stage.querySelector('.learning-update-form');
  if (learningForm) {
    await saveLearning(learningForm);
  }
  if (motivationSaveTimer && state.selectedGoal && $('goal-motivation')) {
    clearTimeout(motivationSaveTimer);
    motivationSaveTimer = 0;
    await saveGoalMotivation(state.selectedGoal.id, $('goal-motivation').value);
  }
  if (compassSaveTimer && state.compassDraft) {
    clearTimeout(compassSaveTimer);
    compassSaveTimer = 0;
    await saveCompassDraft();
  }
}

async function openChat(prompt = '', send = false, context = null, label = '', scene = null) {
  await flushPendingEdits();
  const detail = { scene, context, promise: null };
  window.dispatchEvent(new CustomEvent('becoming:select-chat', { detail }));
  if (detail.promise && !(await detail.promise)) return false;
  completeFirstRun();
  stage.querySelector('.first-run-intro')?.remove();
  if (!state.chatOpen) state.returnScroll = stage.scrollTop;
  const isExploration = new URLSearchParams(location.search).has('exploration');
  if (!scene && !isExploration) syncModuleUrl('chat');
  setChat(true, label || (isExploration ? '人生意义探索' : ''), scene);
  if (prompt && send) {
    window.dispatchEvent(new CustomEvent('becoming:send-message', { detail: { text: prompt, context } }));
  } else if (prompt) {
    $('message').value = prompt;
    $('message').dispatchEvent(new Event('input', { bubbles: true }));
  }
  $('message')?.focus({ preventScroll: true });
  window.dispatchEvent(new Event('becoming:chat-visible'));
  return true;
}

function closeChat() {
  if (new URLSearchParams(location.search).has('exploration')) {
    window.dispatchEvent(new Event('becoming:return-exploration'));
    return;
  }
  if(!state.sectionRendered){showSection(state.section);return;}
  syncModuleUrl('section', state.section);
  setChat(false);
  stage.scrollTop = state.returnScroll || 0;
}

async function guardEmotionDraftBeforeLeave() {
  if (!state.emotionPaperOpen) return true;
  const text = emotionPaperText();
  if (!text) return true;
  saveEmotionDraftToSession();
  return true;
}

async function showSection(section, options = {}) {
  if (!(await guardEmotionDraftBeforeLeave())) return;
  await flushPendingEdits();
  if (state.practice?.immersive) {
    setImmersion(false);
  }
  if (!Object.hasOwn(labels, section)) section = 'future';
  if (new URLSearchParams(location.search).has('exploration')) {
    window.dispatchEvent(new CustomEvent('becoming:exit-exploration', { detail: { silent: true } }));
  }
  state.section = section;
  state.sectionRendered = true;
  state.selectedGoal = null;
  state.selectedLearning = null;
  state.emotionPaperOpen = false;
  state.returnTo = null;
  if (section === 'past' && options.subView) {
    state.pastSubView = options.subView === 'self' ? 'self' : 'timeline';
  }
  syncModuleUrl('section', section);
  setChat(false);
  if (section === 'future') renderFuture();
  else if (section === 'now') renderNow();
  else renderPast();
  stage.scrollTop = 0;
}

function backTo(fallback) {
  const target = state.returnTo || fallback;
  void showSection(target);
}

function backLabel(fallback) {
  return '← 返回' + labels[state.returnTo || fallback];
}

function intro() {
  return state.firstRunIntro
    ? `<section class="first-run-intro"><div class="first-run-copy"><h2>成为更好的自己</h2><p>梳理方向与目标、推进今日焦点与学习、回顾沉淀与变化，也可以随时聊聊。对话保存在本地；生成回复时，相关内容会发送至你配置的模型服务。</p></div><div class="first-run-actions"><button class="first-run-primary" data-action="first-run-explore" type="button">探索人生意义</button><button class="first-run-secondary" data-action="first-run-chat" type="button">自由聊聊</button><button class="first-run-dismiss" data-action="first-run-dismiss" type="button">先看看空间</button></div></section>`
    : '';
}

/* ---------- Daily Discovery ---------- */
function dailyDiscoveryDate() {
  return localDateValue(new Date());
}

function dailyDiscoverySeen() {
  return localStorage.getItem('becoming-daily-discovery-date') === dailyDiscoveryDate();
}

function dailyDiscoveryMarkup() {
  const seen = dailyDiscoverySeen();
  const activeTopics = (state.learning || []).filter(r => r.status === 'active').slice(0, 2).map(r => r.topic);
  const subtitle = activeTopics.length
    ? `结合你正在学的「${activeTopics.join('」「')}」延伸一篇 600–900 字短文。`
    : '让智能体挑一个拓宽视野、贴合当前成长方向的主题写成短文。';
  return `
    <section class="daily-discovery-strip" id="daily-discovery-card">
      <div class="daily-discovery-strip-mark" aria-hidden="true">✦</div>
      <div class="daily-discovery-strip-copy">
        <span>每日发现</span>
        <strong>今天认识一件值得知道的事</strong>
        <p>${esc(subtitle)}</p>
      </div>
      <button class="mod-btn" data-action="daily-discovery" type="button">${seen ? '再读一篇今天的发现' : '生成今天的一篇'}</button>
    </section>`;
}

async function startDailyDiscovery(button) {
  if (!button || button.disabled) return;
  const date = dailyDiscoveryDate(), original = button.textContent;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  button.textContent = '正在准备今天的发现…';
  const prompt = '给我今天的每日发现。';
  const activeLearning = (state.learning || []).filter(r => r.status === 'active').slice(0, 4).map(r => ({ topic: r.topic, intention: (r.intention || '').slice(0, 120) }));
  const activeGoals = (state.nowOverview?.goals || state.futureOverview?.goals || []).filter(g => g.status === 'active' || g.status === 'exploring').slice(0, 4).map(g => g.text);
  const instruction = '你是用户的每日发现编辑。请从一个用户可能还不知道、但确实值得知道的主题开始，优先结合用户当前正在学习的主题或推进中的目标，选择能拓宽视野、帮助理解现实或支持长期成长的内容；不要假装知道用户未表达过的偏好，避免空泛鸡汤、重复近期主题和制造焦虑。\n\n请输出一篇 600 到 900 字的中文短文，结构清楚：先给一个具体标题，然后用自然段解释核心概念、一个具体例子、为什么值得知道，最后给出一个可选的思考问题。只问一个问题。事实不确定时要明确标注不确定，不要编造来源、数据或引用。不要把文章变成必须完成的任务，也不要擅自创建目标。';
  try {
    const opened = await openChat(
      prompt,
      true,
      {
        instruction,
        data: { date, format: 'daily-discovery', active_learning: activeLearning, active_goals: activeGoals },
        disable_memory: false,
        disable_understanding: false
      },
      '每日发现',
      'self:daily-discovery'
    );
    if (opened) {
      localStorage.setItem('becoming-daily-discovery-date', date);
      button.textContent = '再读一篇今天的发现';
    }
  } catch (error) {
    button.textContent = original;
    toast(error.message, { tone: 'error' });
  } finally {
    if (button.isConnected) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
  }
}

/* ==========================================================================
   MODULE 1: FUTURE (目标与前瞻推演台)
   ========================================================================== */
function normalizeFutureOverview(raw) {
  const goals = Array.isArray(raw?.goals) ? raw.goals : [];
  const nextActions = Array.isArray(raw?.next_actions) ? raw.next_actions : [];
  const monitors = Array.isArray(raw?.monitors) ? raw.monitors : [];
  const compass = raw?.compass || { dimensions: raw?.dimensions || [], links: [] };
  const dimensions = Array.isArray(compass.dimensions) ? compass.dimensions : (Array.isArray(raw?.dimensions) ? raw.dimensions : []);
  const links = Array.isArray(compass.links) ? compass.links : [];
  const dimByGoal = new Map(links.map(l => [Number(l.goal_id), Number(l.dimension_id)]));
  const dimCounts = compass.dimension_goal_counts || {};
  return { goals, nextActions, monitors, compass: { ...compass, dimensions, links, dimension_goal_counts: dimCounts }, dimensions, dimByGoal };
}

function dimensionOfGoal(goalId) {
  const overview = state.futureOverview || state.nowOverview;
  const dimId = overview?.dimByGoal?.get(Number(goalId)) || state.compass?.links?.find(l => Number(l.goal_id) === Number(goalId))?.dimension_id || null;
  if (!dimId) return null;
  const dims = overview?.dimensions || state.compass?.dimensions || [];
  return dims.find(d => Number(d.id) === Number(dimId)) || null;
}

function renderFuture() {
  state.selectedGoal = null;
  stage.innerHTML = `
    <div class="mod-canvas future-studio">
      ${intro()}
      <header class="mod-head">
        <div class="mod-head-copy">
          <span class="mod-kicker">方向与推进</span>
          <h1>未来</h1>
          <p class="mod-subtitle">把脑子里的长期目标、工作推进与正在等的外部动态，整理成此刻就能迈出的下一步。</p>
        </div>
        <div class="mod-head-actions">
          <button class="mod-btn" data-action="meaning" type="button">人生意义探索 ↗</button>
          <button class="mod-ghost-btn" data-action="self" type="button">认识自己 ↗</button>
        </div>
      </header>

      <section class="mod-section">
        <form id="future-entry-form" class="future-smart-composer">
          <span class="future-composer-spark" aria-hidden="true">${iconSvg('spark')}</span>
          <input id="future-entry-input" name="text" maxlength="300" required placeholder="写下想推进的目标、想过的生活，或想盯着的新消息（如：月底完成重构 / 关注秋季工作坊报名）…" aria-label="输入目标、期待或监听事项">
          <button type="submit" id="future-entry-submit" class="mod-primary-btn">智能拆解 →</button>
        </form>
        <div id="future-draft-preview" class="future-draft-wrap" hidden></div>
      </section>

      <div class="future-main-grid">
        <div class="future-primary-col">
          <section class="mod-section">
            <div class="mod-section-bar">
              <div class="mod-section-title-group">
                <h2>接下来</h2>
                <span class="mod-section-note" id="future-next-note">自动聚合活跃目标的下一步与变化监听</span>
              </div>
              <div class="mod-segment" id="future-next-tabs" role="tablist" aria-label="接下来视图切换">
                <button type="button" role="tab" class="mod-segment-btn${state.futureTab === 'next' ? ' is-active' : ''}" data-action="future-tab" data-tab="next" aria-selected="${state.futureTab === 'next'}">
                  最近一步 <span class="mod-count-pill" id="future-next-count">0</span>
                </button>
                <button type="button" role="tab" class="mod-segment-btn${state.futureTab === 'monitors' ? ' is-active' : ''}" data-action="future-tab" data-tab="monitors" aria-selected="${state.futureTab === 'monitors'}">
                  等好消息 <span class="mod-count-pill" id="future-monitor-count">0</span>
                </button>
              </div>
            </div>
            <div id="future-next-content" aria-live="polite">${loadingMarkup('正在整理接下来的行动…')}</div>
          </section>

          <section class="mod-section">
            <div class="mod-section-bar">
              <div class="mod-section-title-group">
                <h2>全部目标</h2>
                <span class="mod-section-note" id="future-goals-note"></span>
              </div>
              <button class="mod-btn" data-action="new-goal" type="button">+ 新目标</button>
            </div>
            <form id="goal-create-form" class="quick-create mod-inline-add" hidden>
              <input id="goal-text" name="text" maxlength="2000" required placeholder="输入目标名称，回车直接创建…" aria-label="目标名称">
              <button class="mod-primary-btn" type="submit">创建</button>
              <button class="mod-ghost-btn" type="button" data-action="cancel-create">取消</button>
            </form>
            <div id="goal-list" class="goal-modern-list">${loadingMarkup('正在读取目标…')}</div>
          </section>
        </div>

        <aside class="future-side-col">
          <div class="mod-panel">
            <div id="life-compass" class="life-compass">${loadingMarkup('正在准备生命罗盘…')}</div>
          </div>
        </aside>
      </div>
    </div>`;

  $('future-entry-form').addEventListener('submit', handleFutureSmartDraft);
  $('goal-create-form').addEventListener('submit', createGoal);
  bindPorch();
  syncFutureSegmentIndicator();
  renderFutureDraftCard();
  void loadFutureOverview();
}

function syncFutureSegmentIndicator() {
  const group = $('future-next-tabs');
  if (!group) return;
  const active = group.querySelector(`[data-tab="${state.futureTab}"]`);
  if (active) syncSlidingIndicator(group, active, { axis: 'x' });
}

async function loadFutureOverview({ silent = false } = {}) {
  try {
    const raw = await api('/api/future/overview');
    if (!$('goal-list')) return;
    const overview = normalizeFutureOverview(raw);
    state.futureOverview = overview;
    state.compass = overview.compass;
    state.compassDraft = overview.dimensions.map(({ id, name, aspiration, current, note }) => ({
      id,
      name,
      aspiration: aspiration ?? null,
      current: current ?? null,
      note: typeof note === 'string' ? note : ''
    }));
    renderFutureCounts();
    renderFutureNextPane();
    renderFutureGoalsList();
    renderCompassSection();
  } catch (error) {
    if (!silent && $('future-next-content')) {
      $('future-next-content').innerHTML = errorMarkup(error.message, 'retry-goals');
    }
    if (!silent && $('goal-list')) {
      $('goal-list').innerHTML = errorMarkup(error.message, 'retry-goals');
    }
    if (!silent && $('life-compass')) {
      $('life-compass').innerHTML = errorMarkup(error.message, 'retry-goals');
    }
  }
}

function renderFutureCounts() {
  const ov = state.futureOverview;
  if (!ov) return;
  const nextCount = $('future-next-count');
  const monCount = $('future-monitor-count');
  if (nextCount) rollNumber(nextCount, String(ov.nextActions.length));
  if (monCount) rollNumber(monCount, String(ov.monitors.length));
  const goalsNote = $('future-goals-note');
  if (goalsNote) {
    const active = ov.goals.filter(g => g.status === 'active' || g.status === 'exploring').length;
    goalsNote.textContent = ov.goals.length ? `${active} 个推进中 · 共 ${ov.goals.length} 个` : '';
  }
}

async function handleFutureSmartDraft(event) {
  event.preventDefault();
  const input = $('future-entry-input');
  const btn = $('future-entry-submit');
  const text = input?.value.trim() || '';
  if (!text || state.futureDraftLoading) return;
  state.futureDraftLoading = true;
  if (btn) {
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    btn.innerHTML = '<span class="mod-spinner" aria-hidden="true"></span> 拆解中…';
  }
  try {
    const draft = await api('/api/future/draft', { method: 'POST', body: json({ text }) });
    state.futureDraft = {
      originalInput: text,
      kind: draft.kind || 'goal',
      title: draft.title || text.slice(0, 60),
      motivation: draft.motivation || '',
      steps: Array.isArray(draft.steps)
        ? draft.steps.map(s => (typeof s === 'string' ? { text: s, due_date: '' } : { text: s?.text || '', due_date: s?.due_date || '' })).filter(s => s.text)
        : [],
      suggested_reminder: draft.suggested_reminder || null,
      monitor: draft.monitor || null,
      source: draft.source || 'fallback'
    };
    input.value = '';
    renderFutureDraftCard();
  } catch (error) {
    // Graceful fallback: allow creating a goal directly even if draft endpoint is unavailable
    state.futureDraft = {
      originalInput: text,
      kind: 'goal',
      title: text.slice(0, 80),
      motivation: '',
      steps: [{ text: `明确「${text.slice(0, 24)}」的第一个最小可执行动作`, due_date: addDaysToDateStr('', 2) }],
      suggested_reminder: null,
      monitor: null,
      source: 'fallback'
    };
    renderFutureDraftCard();
  } finally {
    state.futureDraftLoading = false;
    if (btn?.isConnected) {
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
      btn.textContent = '智能拆解 →';
    }
  }
}

function renderFutureDraftCard() {
  const host = $('future-draft-preview');
  if (!host) return;
  const draft = state.futureDraft;
  if (!draft) {
    setPresence(host, false, { onHidden: () => { host.innerHTML = ''; } });
    return;
  }

  const isMonitor = draft.kind === 'monitor';
  const isVision = draft.kind === 'vision';
  const badgeText = isMonitor
    ? '识别为：外部动态监听（仅变化时通知）'
    : isVision
      ? '识别为：长期愿景 / 生活期待'
      : '识别为：可推进目标 · 已整理初步步骤';

  const reminderLabel = typeof draft.suggested_reminder === 'string'
    ? draft.suggested_reminder
    : draft.suggested_reminder?.label || draft.suggested_reminder?.time_of_day || '';

  if (isMonitor) {
    const monName = draft.monitor?.name || draft.monitor?.title || draft.title;
    const monPrompt = draft.monitor?.prompt || `请联网检索关于「${draft.originalInput}」的最新进展、报名入口或重要更新，并附上出处链接。`;
    host.innerHTML = `
      <form id="future-draft-confirm-form" class="future-draft-box">
        <div class="future-draft-top">
          <span class="future-draft-badge is-monitor">${esc(badgeText)}</span>
          <button type="button" class="mod-ghost-btn" data-action="future-draft-close">收起</button>
        </div>
        <div class="future-draft-fields">
          <label class="future-draft-field">
            <span>监听主题</span>
            <input name="title" maxlength="120" required value="${esc(monName)}">
          </label>
          <label class="future-draft-field">
            <span>自动检索指令（无新变化时静默不打扰）</span>
            <textarea name="prompt" rows="2" maxlength="1000" required>${esc(monPrompt)}</textarea>
          </label>
        </div>
        <div class="future-draft-footer">
          <span class="mod-section-note">将创建每日自动去重监听任务，有新动态时通过站内/外部渠道提醒你</span>
          <div class="future-draft-footer-actions">
            <button type="button" class="mod-btn" data-action="future-draft-open-schedule">自定义频率…</button>
            <button type="submit" class="mod-primary-btn">一键开启监听</button>
          </div>
        </div>
      </form>`;
  } else {
    const steps = draft.steps.length ? draft.steps : [{ text: '先花 15 分钟写下最关键的约束和第一步', due_date: '' }];
    host.innerHTML = `
      <form id="future-draft-confirm-form" class="future-draft-box">
        <div class="future-draft-top">
          <span class="future-draft-badge">${esc(badgeText)}</span>
          <button type="button" class="mod-ghost-btn" data-action="future-draft-close">收起</button>
        </div>
        <div class="future-draft-fields">
          <label class="future-draft-field">
            <span>目标标题</span>
            <input name="title" maxlength="200" required value="${esc(draft.title)}">
          </label>
          <label class="future-draft-field">
            <span>背后的期待 / 初心（可选）</span>
            <input name="motivation" maxlength="500" value="${esc(draft.motivation)}" placeholder="为什么想推进这件事？">
          </label>
          <div class="future-draft-field">
            <span>建议起步行动（可修改或留空跳过）</span>
            <div class="future-draft-steps-list">
              ${steps.slice(0, 4).map((step, i) => `
                <div class="future-draft-step-edit">
                  <span class="future-draft-step-num">${i + 1}</span>
                  <input type="text" name="step_${i}" maxlength="400" value="${esc(step.text)}" placeholder="步骤 ${i + 1}">
                </div>`).join('')}
            </div>
          </div>
          ${reminderLabel ? `
            <label class="future-draft-reminder-opt">
              <input type="checkbox" name="create_reminder">
              <span>同时建一条温和提醒（${esc(reminderLabel)}）</span>
            </label>` : ''}
        </div>
        <div class="future-draft-footer">
          <button type="button" class="mod-ghost-btn" data-action="future-draft-discuss">先和 AI 聊聊推演 →</button>
          <div class="future-draft-footer-actions">
            <button type="button" class="mod-ghost-btn" data-action="future-draft-close">取消</button>
            <button type="submit" class="mod-primary-btn">${isVision ? '存为探索中目标' : '创建目标并加入步骤'}</button>
          </div>
        </div>
      </form>`;
  }

  setPresence(host, true);
  $('future-draft-confirm-form')?.addEventListener('submit', commitFutureDraft);
}

async function commitFutureDraft(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const draft = state.futureDraft;
  if (!draft) return;
  const submit = form.querySelector('[type="submit"]');
  if (submit?.disabled) return;
  if (submit) {
    submit.disabled = true;
    submit.setAttribute('aria-busy', 'true');
  }

  try {
    if (draft.kind === 'monitor') {
      const name = form.elements.title.value.trim();
      const prompt = form.elements.prompt.value.trim();
      if (!name || !prompt) {
        shakeX(form);
        return;
      }
      await api('/api/scheduled-tasks', {
        method: 'POST',
        body: json({
          name,
          prompt,
          schedule_kind: draft.monitor?.schedule_kind || 'daily',
          time_of_day: draft.monitor?.time_of_day || '09:30',
          notify_mode: 'on_change',
          push_enabled: true,
          tz_offset_minutes: new Date().getTimezoneOffset()
        })
      });
      state.futureDraft = null;
      state.futureTab = 'monitors';
      renderFutureDraftCard();
      syncFutureSegmentIndicator();
      await loadFutureOverview();
      toast('已开启外部动态监听，有新变化时会通知你', { tone: 'success' });
      window.dispatchEvent(new Event('becoming:schedule-updated'));
      return;
    }

    const title = form.elements.title.value.trim();
    const motivation = form.elements.motivation?.value.trim() || '';
    if (!title) {
      shakeX(form);
      return;
    }
    const { goal } = await api('/api/goals', {
      method: 'POST',
      body: json({ text: title, ...(motivation ? { motivation } : {}) })
    });
    if (draft.kind === 'vision') {
      await api('/api/goals/items/' + goal.id, {
        method: 'PATCH',
        body: json({ status: 'exploring' })
      }).catch(() => {});
    }

    const stepInputs = [...form.querySelectorAll('input[name^="step_"]')];
    for (let i = 0; i < stepInputs.length; i++) {
      const stepText = stepInputs[i].value.trim();
      if (!stepText) continue;
      await api(`/api/goals/${goal.id}/actions`, {
        method: 'POST',
        body: json({
          text: stepText,
          ...(i === 0 ? { due_date: addDaysToDateStr('', 3) } : {})
        })
      });
    }

    if (form.elements.create_reminder?.checked) {
      await api('/api/scheduled-tasks', {
        method: 'POST',
        body: json({
          name: `推进提醒：${title.slice(0, 40)}`,
          prompt: `温和提醒我检查目标「${title}」的最近一步进展，如果卡住了帮我拆一个小切入点。`,
          schedule_kind: 'daily',
          time_of_day: '20:30',
          notify_mode: 'always',
          push_enabled: true,
          tz_offset_minutes: new Date().getTimezoneOffset()
        })
      }).catch(() => {});
      window.dispatchEvent(new Event('becoming:schedule-updated'));
    }

    state.futureDraft = null;
    state.justCreatedGoalId = goal.id;
    state.futureTab = 'next';
    renderFutureDraftCard();
    syncFutureSegmentIndicator();
    await loadFutureOverview();
    toast('已创建目标并排好起步行动', { tone: 'success' });
  } catch (error) {
    toast(error.message, { tone: 'error' });
  } finally {
    if (submit?.isConnected) {
      submit.disabled = false;
      submit.removeAttribute('aria-busy');
    }
  }
}

function renderFutureNextPane() {
  const host = $('future-next-content');
  if (!host) return;
  const ov = state.futureOverview;
  if (!ov) return;

  if (state.futureTab === 'monitors') {
    const monitors = ov.monitors;
    if (!monitors.length) {
      host.innerHTML = `
        <div class="mod-empty-card">
          <strong>还没有监听中的好消息</strong>
          <p>把你关注的行业动态、工作坊报名、工具发布或价格变化交给智能体定时盯梢，没有新消息绝不打扰。</p>
          <button class="mod-primary-btn" data-action="future-new-monitor" type="button">+ 新建变化监听</button>
        </div>`;
      return;
    }
    host.innerHTML = `
      <div class="future-list-shell">
        ${monitors.map(m => {
          const title = m.name || m.title || '未命名监听';
          const lastSummary = m.last_summary || m.last_output_preview || '';
          const lastAt = m.last_run_at ? `上次检查 ${shortDateTime(m.last_run_at)}` : '尚未执行过';
          return `
            <article class="monitor-row" data-monitor-id="${esc(m.id)}">
              <span class="monitor-pulse-dot${m.enabled === false ? ' is-paused' : ''}" aria-hidden="true"></span>
              <div class="monitor-main">
                <div class="monitor-title">${esc(title)}</div>
                <div class="monitor-meta">
                  <span>${m.enabled === false ? '已暂停' : '监听中'}</span>
                  <span>·</span>
                  <span>${esc(lastAt)}</span>
                  ${m.last_status ? `<span>· ${m.last_status === 'failed' ? '上次失败' : '正常'}</span>` : ''}
                </div>
                ${lastSummary ? `<p class="monitor-summary">${esc(lastSummary)}</p>` : ''}
              </div>
              <div class="monitor-controls">
                <button type="button" class="mod-ghost-btn" data-action="monitor-run" data-id="${esc(m.id)}">立即试跑</button>
                <button type="button" class="mod-ghost-btn" data-action="monitor-manage" data-id="${esc(m.id)}">管理</button>
              </div>
            </article>`;
        }).join('')}
      </div>
      <div style="margin-top:12px;display:flex;justify-content:flex-end;">
        <button class="mod-btn" data-action="future-new-monitor" type="button">+ 新建监听</button>
      </div>`;
    return;
  }

  const actions = ov.nextActions;
  if (!actions.length) {
    host.innerHTML = emptyMarkup(
      '暂无待推进的下一步',
      '在上方输入你想推进的事，或在任意目标下添加一步具体行动，它们会自动汇聚在这里。',
      '+ 新目标',
      'new-goal'
    );
    return;
  }

  host.innerHTML = `
    <div class="future-list-shell" id="future-next-action-list">
      ${actions.map(item => renderNextActionRowMarkup(item)).join('')}
    </div>`;
}

function renderNextActionRowMarkup(item) {
  const goalTitle = item.goal_title || item.goal_text || '目标行动';
  const dim = dimensionOfGoal(item.goal_id);
  const due = dueBadgeMeta(item.due_date);
  const pinned = Boolean(item.pinned_today);
  const done = item.status === 'done';
  return `
    <article class="next-action-row${done ? ' is-done' : ''}" data-action-id="${item.id}" data-goal-id="${item.goal_id}">
      <label class="mod-check" aria-label="完成「${esc(item.text)}」">
        <input type="checkbox" data-action="future-action-toggle" data-id="${item.id}" ${done ? 'checked' : ''}>
      </label>
      <div class="next-action-main">
        <div class="next-action-text">${esc(item.text)}</div>
        <div class="next-action-meta">
          ${dim ? `<span class="mod-dim-dot" data-dim="${dim.id}" title="${esc(dim.name)}"></span>` : ''}
          <button type="button" class="mod-ghost-btn" style="padding:0 4px;min-height:22px;font-size:12px;" data-action="open-goal" data-id="${item.goal_id}">${esc(goalTitle)}</button>
          ${due ? `<span class="due-badge ${due.cls}">${esc(due.label)}</span>` : ''}
          ${pinned ? '<span class="pin-today-badge">今日焦点</span>' : ''}
        </div>
      </div>
      <div class="next-action-controls">
        <button type="button" class="mod-ghost-btn${pinned ? ' is-active' : ''}" data-action="action-pin-today" data-id="${item.id}" title="${pinned ? '移出今日焦点' : '放进「现在」的今日焦点'}">${pinned ? '已钉今日' : '今日焦点'}</button>
        <button type="button" class="mod-ghost-btn" data-action="action-snooze" data-id="${item.id}" title="顺延 3 天">顺延</button>
        <button type="button" class="mod-ghost-btn" data-action="action-remind" data-id="${item.id}" title="创建定时提醒">提醒</button>
        <button type="button" class="mod-ghost-btn" data-action="action-chat" data-id="${item.id}" title="带着这一步去聊聊拆解">聊聊 →</button>
      </div>
    </article>`;
}

function renderFutureGoalsList() {
  const list = $('goal-list');
  if (!list) return;
  const ov = state.futureOverview;
  const goals = ov?.goals || [];
  if (!goals.length) {
    list.innerHTML = emptyMarkup('还没有目标', '从一个你愿意靠近的方向开始，不需要先想清楚全部答案。', '新建第一个目标', 'new-goal');
    return;
  }

  list.innerHTML = goals.map(goal => {
    const dim = dimensionOfGoal(goal.id);
    const total = Number(goal.action_total || 0);
    const done = Number(goal.action_done || 0);
    const ratio = total > 0 ? Math.min(1, done / total) : 0;
    const isJustCreated = state.justCreatedGoalId === goal.id;
    const statusText = goal.status === 'completed' ? '已实现' : statusLabel(goal.status);
    return `
      <article class="goal-modern-card goal-row mod-flash-target${isJustCreated ? ' is-just-created' : ''}" data-goal-id="${goal.id}" data-dimension="${dim?.id || ''}">
        <div class="goal-modern-head">
          <button class="goal-modern-open" type="button" data-action="open-goal" data-id="${goal.id}">
            <div class="goal-modern-title-row">
              ${dim ? `<span class="mod-dim-dot" data-dim="${dim.id}" title="${esc(dim.name)}"></span>` : ''}
              <strong>${esc(goal.text)}</strong>
              <span class="status-pill ${esc(goal.status)}">${esc(statusText)}</span>
            </div>
            <div class="goal-modern-sub">
              ${dim ? `<span class="goal-dimension-tag">${esc(dim.name)}</span>` : ''}
              ${total > 0 ? `
                <span class="goal-progress-wrap">
                  <span class="goal-progress-track"><span class="goal-progress-bar" style="transform:scaleX(${ratio.toFixed(3)})"></span></span>
                  <span>${done}/${total} 步</span>
                </span>` : '<span>尚无步骤</span>'}
              ${goal.next_action_text ? `<span class="goal-next-preview">下一步：${esc(goal.next_action_text)}</span>` : ''}
            </div>
          </button>
          <div class="goal-modern-right">
            <button type="button" class="mod-ghost-btn" data-action="goal-quick-step-toggle" data-id="${goal.id}">+ 加一步</button>
            <button type="button" class="mod-ghost-btn" data-action="open-goal" data-id="${goal.id}" aria-label="打开目标画布">画布 →</button>
          </div>
        </div>
        <div class="goal-quick-step-drawer" id="quick-step-drawer-${goal.id}" hidden>
          <form class="mod-inline-add goal-quick-step-form" data-goal-id="${goal.id}">
            <input type="text" name="text" maxlength="2000" required placeholder="输入这一目标的下一步行动，回车保存…">
            <input type="date" name="due_date" aria-label="可选截止日期">
            <button type="submit" class="mod-primary-btn">添加</button>
            <button type="button" class="mod-ghost-btn" data-action="goal-quick-step-close" data-id="${goal.id}">取消</button>
          </form>
        </div>
      </article>`;
  }).join('');

  if (state.justCreatedGoalId) {
    const createdId = state.justCreatedGoalId;
    setTimeout(() => {
      if (state.justCreatedGoalId === createdId) state.justCreatedGoalId = null;
    }, 1600);
  }
}

async function createGoal(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const text = form.querySelector('[name="text"]').value.trim();
  if (!text) return;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const { goal } = await api('/api/goals', { method: 'POST', body: json({ text }) });
    form.reset();
    form.hidden = true;
    restoreCreateTriggers(form, false);
    state.justCreatedGoalId = goal.id;
    await loadFutureOverview();
    toast('目标已创建', {
      tone: 'success',
      duration: 4500,
      actionLabel: '进入画布 →',
      onAction: () => void renderGoalDetail(goal.id)
    });
  } catch (error) {
    toast(error.message, { tone: 'error' });
  } finally {
    button.disabled = false;
  }
}

/* ---------- Life Compass (Auto-saving + Goal Counts) ---------- */
const compassLevels = ['少量', '适中', '较多', '重心'];
let compassSaveTimer = 0;

function compassPoint(i, ratio = 1) {
  const angle = -Math.PI / 2 + i * 2 * Math.PI / 5;
  return [180 + 103 * ratio * Math.cos(angle), 136 + 103 * ratio * Math.sin(angle)];
}

function compassPoints(ratio) {
  return Array.from({ length: 5 }, (_, i) => compassPoint(i, ratio).join(',')).join(' ');
}

function compassLayer(dimensions, key) {
  const points = dimensions.map((d, i) => d[key] === null ? null : compassPoint(i, (compassLevels.indexOf(d[key]) + 1) / 4));
  const css = key === 'aspiration' ? 'compass-aspiration' : 'compass-current';
  const lines = points.every(Boolean)
    ? `<polygon class="${css}" points="${points.map(p => p.join(',')).join(' ')}"/>`
    : points.map((p, i) => p && points[(i + 1) % 5]
      ? `<line class="${css}" x1="${p[0]}" y1="${p[1]}" x2="${points[(i + 1) % 5][0]}" y2="${points[(i + 1) % 5][1]}"/>`
      : '').join('');
  return lines + points.map(p => p ? `<circle class="${css} compass-dot" cx="${p[0]}" cy="${p[1]}" r="3.5"/>` : '').join('');
}

function computeDimGoalCounts() {
  const ov = state.futureOverview;
  const serverCounts = ov?.compass?.dimension_goal_counts;
  if (serverCounts && Object.keys(serverCounts).length) return serverCounts;
  const counts = {};
  const activeGoalIds = new Set((ov?.goals || []).filter(g => g.status === 'active' || g.status === 'exploring').map(g => Number(g.id)));
  for (const link of (state.compass?.links || [])) {
    if (activeGoalIds.has(Number(link.goal_id))) {
      const k = String(link.dimension_id);
      counts[k] = (counts[k] || 0) + 1;
    }
  }
  return counts;
}

function renderCompassSection() {
  const target = $('life-compass');
  if (!target || !state.compassDraft) return;
  const counts = computeDimGoalCounts();
  target.innerHTML = `
    <div class="mod-section-bar" style="margin-bottom:4px;">
      <h2 style="font-size:17px;">生命罗盘</h2>
      <span class="mod-save-indicator" id="compass-save-state" data-state="saved" hidden>已保存</span>
    </div>
    <div id="compass-chart"></div>
    <div class="compass-legend"><span>当下的投入</span><span>向往的投入</span></div>
    <div class="compass-dim-chips" aria-label="各维度活跃目标数">
      ${state.compassDraft.map(d => {
        const count = Number(counts[String(d.id)] ?? counts[d.id] ?? 0);
        return `<button type="button" class="compass-dim-chip${d.id === state.compassSelected ? ' is-selected' : ''}" data-action="compass-select" data-id="${d.id}">
          <span class="mod-dim-dot" data-dim="${d.id}"></span>
          <span>${esc(d.name)}</span>
          <b>${count}</b>
        </button>`;
      }).join('')}
    </div>
    <button class="mod-ghost-btn" style="align-self:flex-start;margin-top:4px;" data-action="compass-toggle" type="button" aria-expanded="false">调整我的罗盘</button>
    <div id="compass-editor" hidden></div>`;
  renderCompassChart();
  renderCompassEditor();
}

function renderCompassChart() {
  const target = $('compass-chart');
  if (!target || !state.compassDraft) return;
  const dims = state.compassDraft;
  target.innerHTML = `<svg viewBox="-30 0 420 272" role="group" aria-label="生命罗盘：自己定义的投入与向往，不是成长评分">
    ${[0.25, 0.5, 0.75, 1].map(r => `<polygon class="compass-grid" points="${compassPoints(r)}"/>`).join('')}
    ${dims.map((d, i) => { const [x, y] = compassPoint(i); return `<line class="compass-axis" x1="180" y1="136" x2="${x}" y2="${y}"/>`; }).join('')}
    ${compassLayer(dims, 'current')}${compassLayer(dims, 'aspiration')}
    ${dims.map((d, i) => {
      const [x, y] = compassPoint(i, 1.16), [vx, vy] = compassPoint(i);
      return `<g class="compass-vertex${d.id === state.compassSelected ? ' selected' : ''}" data-action="compass-select" data-id="${d.id}" role="button" tabindex="0" aria-label="${esc(d.name)}"><circle cx="${vx}" cy="${vy}" r="5"/><text x="${x}" y="${y}" text-anchor="${i === 0 ? 'middle' : i < 3 ? 'start' : 'end'}" dominant-baseline="middle">${esc(d.name.length > 8 ? d.name.slice(0, 7) + '…' : d.name)}</text></g>`;
    }).join('')}
  </svg>`;
}

function compassOptions(value) {
  return '<option value="">未设定</option>' + compassLevels.map(x => `<option value="${x}" ${x === value ? 'selected' : ''}>${x}</option>`).join('');
}

async function saveCompassDraft() {
  if (!state.compassDraft) return;
  const indicator = $('compass-save-state');
  if (indicator) {
    indicator.hidden = false;
    setSaveIndicator(indicator, 'saving', '保存中…');
  }
  const names = state.compassDraft.map(d => (d.name || '').trim());
  if (names.some(n => !n) || new Set(names).size !== 5) {
    if (indicator) setSaveIndicator(indicator, 'error', '五个维度名需不重名且非空');
    return;
  }
  try {
    const dimensions = state.compassDraft.map(({ id, name, aspiration, current, note }) => ({
      id,
      name,
      aspiration: aspiration ?? null,
      current: current ?? null,
      note: typeof note === 'string' ? note : ''
    }));
    state.compass = await api('/api/life-compass', { method: 'PUT', body: json({ dimensions }) });
    if (state.futureOverview) {
      state.futureOverview.compass = { ...state.futureOverview.compass, ...state.compass };
      state.futureOverview.dimensions = state.compass.dimensions;
    }
    state.compassDraft = state.compass.dimensions.map(({ id, name, aspiration, current, note }) => ({
      id,
      name,
      aspiration: aspiration ?? null,
      current: current ?? null,
      note: typeof note === 'string' ? note : ''
    }));
    if (indicator?.isConnected) setSaveIndicator(indicator, 'saved', '已自动保存');
    renderFutureGoalsList();
  } catch {
    if (indicator?.isConnected) setSaveIndicator(indicator, 'error', '保存失败，请检查维度名称');
  }
}

function renderCompassEditor() {
  const editor = $('compass-editor');
  if (!editor || !state.compassDraft) return;
  const d = state.compassDraft.find(x => x.id === state.compassSelected) || state.compassDraft[0];
  editor.innerHTML = `
    <div class="compass-tabs" role="group" aria-label="选择生命维度">
      ${state.compassDraft.map(x => `<button type="button" data-action="compass-select" data-id="${x.id}" aria-pressed="${x.id === d.id}">${esc(x.name)}</button>`).join('')}
    </div>
    <form id="compass-form" class="stack-form">
      <label>维度名称<input id="compass-name" maxlength="24" required value="${esc(d.name)}"></label>
      <div class="compass-inputs">
        <label>向往的投入<select id="compass-aspiration">${compassOptions(d.aspiration)}</select></label>
        <label>当下的投入<select id="compass-current">${compassOptions(d.current)}</select></label>
      </div>
      <label>自己的感悟（可选）<textarea id="compass-note" maxlength="1000" rows="2" placeholder="这个维度对我意味着什么？">${esc(d.note)}</textarea></label>
      <small>修改后自动保存；轮廓仅由你自己定义，不代表好坏或评分。</small>
    </form>`;

  $('compass-form').addEventListener('submit', e => { e.preventDefault(); void saveCompassDraft(); });
  $('compass-form').addEventListener('input', () => {
    const row = state.compassDraft.find(x => x.id === state.compassSelected);
    if (!row) return;
    row.name = $('compass-name').value;
    row.aspiration = $('compass-aspiration').value || null;
    row.current = $('compass-current').value || null;
    row.note = $('compass-note').value;
    renderCompassChart();
    const indicator = $('compass-save-state');
    if (indicator) {
      indicator.hidden = false;
      setSaveIndicator(indicator, 'dirty', '待保存…');
    }
    clearTimeout(compassSaveTimer);
    compassSaveTimer = setTimeout(() => { compassSaveTimer = 0; void saveCompassDraft(); }, 700);
  });
}

function setCompassHighlight(id) {
  for (const vertex of stage.querySelectorAll('.compass-vertex')) {
    vertex.classList.toggle('goal-highlight', Number(vertex.dataset.id) === Number(id));
  }
}

/* ---------- Goal Detail Workbench (Incremental Updates + Auto-save Motivation) ---------- */
let motivationSaveTimer = 0;
let goalPatchTail = Promise.resolve();

async function loadGoalDimension(id) {
  const select = $('goal-dimension');
  if (!select) return;
  try {
    const data = await api('/api/life-compass');
    if (!select.isConnected || state.selectedGoal?.id !== id) return;
    state.compass = data;
    const current = data.links.find(l => l.goal_id === id)?.dimension_id;
    select.innerHTML = '<option value="">暂不归属</option>' + data.dimensions.map(d => `<option value="${d.id}" ${d.id === current ? 'selected' : ''}>${esc(d.name)}</option>`).join('');
    select.disabled = false;
    select.addEventListener('change', async () => {
      const selected = select.value;
      select.disabled = true;
      try {
        state.compass = await api('/api/goals/' + id + '/dimension', {
          method: 'PUT',
          body: json({ dimension_id: selected ? Number(selected) : null })
        });
        toast('目标归属已更新');
      } catch (error) {
        toast(error.message, { tone: 'error' });
        select.value = String(state.compass.links.find(l => l.goal_id === id)?.dimension_id || '');
      } finally {
        select.disabled = false;
      }
    });
  } catch {
    if (select.isConnected) select.innerHTML = '<option>暂时无法读取</option>';
  }
}

function renderGoalActionRowMarkup(item) {
  const due = dueBadgeMeta(item.due_date);
  const pinned = Boolean(item.pinned_today);
  return `
    <div class="record-row ${item.status === 'pending' ? 'action-pending' : 'action-settled'}" data-item-id="${item.id}">
      <label class="action-check">
        <input type="checkbox" data-action="toggle-action" data-id="${item.id}" ${item.status === 'done' ? 'checked' : ''}>
        <span>${esc(item.text)}</span>
      </label>
      ${due ? `<span class="due-badge ${due.cls}">${esc(due.label)}</span>` : ''}
      ${pinned ? '<span class="pin-today-badge">今日</span>' : ''}
      <span class="status-pill ${esc(item.status)}">${esc(statusLabel(item.status))}</span>
      <span class="record-controls record-row-controls">
        ${item.status === 'pending' ? `<button class="mod-ghost-btn${pinned ? ' is-active' : ''}" data-action="detail-pin-today" data-id="${item.id}" type="button">${pinned ? '取消今日' : '放进今日'}</button>` : ''}
        <button class="mod-ghost-btn" data-action="edit-item" data-id="${item.id}" type="button">编辑</button>
        <span class="record-row-sep" aria-hidden="true"></span>
        <button class="mod-ghost-btn is-danger" data-action="delete-item" data-id="${item.id}" type="button">删除</button>
      </span>
    </div>`;
}

function renderGoalReflectionRowMarkup(item) {
  return `
    <article class="reflection-row" data-item-id="${item.id}">
      <p>${esc(item.text)}</p>
      <div style="display:flex;align-items:center;gap:8px;margin-top:6px;">
        <small>${dateText(item.created_at)}</small>
        <button class="mod-ghost-btn" style="margin-left:auto;" data-action="edit-item" data-id="${item.id}" type="button">编辑</button>
        <button class="mod-ghost-btn is-danger" data-action="delete-item" data-id="${item.id}" type="button">删除</button>
      </div>
    </article>`;
}

async function renderGoalDetail(id) {
  try {
    const data = await api('/api/goals/' + id);
    const goal = data.goal, items = data.items || [];
    if (state.section !== 'future' && state.section !== 'past' && state.section !== 'now') return;
    state.selectedGoal = { ...goal, items };
    state.selectedLearning = null;
    state.emotionPaperOpen = false;
    const actions = items
      .filter(item => item.kind === 'action')
      .sort((a, b) => Number(a.status !== 'pending') - Number(b.status !== 'pending') || a.id - b.id);
    const reflections = items.filter(item => item.kind === 'reflection');

    stage.innerHTML = `
      <div class="mod-canvas workbench">
        <div class="workbench-toolbar">
          <button class="back-link" data-action="goal-back" type="button">${backLabel('future')}</button>
          <button class="mod-primary-btn" data-action="goal-ai" type="button">聊聊这个目标 →</button>
        </div>

        <section class="goal-detail-header">
          <div style="min-width:0;">
            <h2 id="goal-detail-title">${esc(goal.text)}</h2>
            <button class="mod-ghost-btn" style="padding-left:0;" data-action="edit-item" data-id="${goal.id}" type="button">编辑标题</button>
          </div>
          <div class="goal-meta-strip" style="padding:8px 12px;">
            <label class="goal-meta-field">状态
              <select id="goal-status" aria-label="目标状态">
                <option value="exploring" ${goal.status === 'exploring' ? 'selected' : ''}>探索中</option>
                <option value="active" ${goal.status === 'active' ? 'selected' : ''}>进行中</option>
                <option value="paused" ${goal.status === 'paused' ? 'selected' : ''}>已暂停</option>
                <option value="completed" ${goal.status === 'completed' ? 'selected' : ''}>已实现</option>
                <option value="abandoned" ${goal.status === 'abandoned' ? 'selected' : ''}>放下</option>
              </select>
            </label>
            <label class="goal-meta-field">生命维度
              <select id="goal-dimension" disabled><option>读取中…</option></select>
            </label>
          </div>
        </section>

        <form id="goal-motivation-form" class="goal-motivation-card">
          <div class="goal-motivation-head">
            <label for="goal-motivation">初心与背景（自动保存）</label>
            <span class="mod-save-indicator" id="goal-motivation-save-state" data-state="saved">已保存</span>
          </div>
          <textarea id="goal-motivation" name="motivation" rows="2" maxlength="1000" placeholder="为什么想推进这件事？想达到什么状态？">${esc(goal.motivation || '')}</textarea>
        </form>

        <div class="workbench-columns">
          <section class="product-card">
            <div class="section-heading compact-heading"><h3>下一步行动</h3></div>
            <form id="goal-action-form" class="mod-inline-add">
              <input name="text" maxlength="2000" required placeholder="添加一个行动或下一步尝试，回车保存…">
              <input type="date" name="due_date" aria-label="可选截止日">
              <button class="mod-primary-btn" type="submit">添加</button>
            </form>
            <div class="record-list" id="goal-action-list">
              ${actions.length ? actions.map(renderGoalActionRowMarkup).join('') : '<div class="empty-inline">还没有行动记录。需要时再添加即可。</div>'}
            </div>
          </section>

          <section class="product-card">
            <div class="section-heading compact-heading"><h3>过程记录</h3></div>
            <form id="goal-reflection-form" class="stack-form">
              <textarea name="text" rows="3" maxlength="2000" required placeholder="记录一次尝试、发现或新的想法（可选）"></textarea>
              <button class="mod-btn" type="submit">保存一条记录</button>
            </form>
            <div class="record-list" id="goal-reflection-list">
              ${reflections.length ? reflections.map(renderGoalReflectionRowMarkup).join('') : '<div class="empty-inline">还没有过程记录。</div>'}
            </div>
          </section>
        </div>

        <section id="goal-conclusion" class="goal-conclusion" hidden>
          <h3>留下一句结语（可选）</h3>
          <form id="goal-conclusion-form" class="stack-form">
            <textarea id="goal-conclusion-text" name="text" rows="3" maxlength="2000" aria-label="目标结语" placeholder="这件事带给了我什么，或为什么决定放下？"></textarea>
            <div class="conclusion-actions">
              <button class="mod-btn" type="submit">记入过去</button>
              <button type="button" class="mod-ghost-btn" data-action="skip-conclusion">暂不记录</button>
            </div>
          </form>
          <button type="button" class="mod-ghost-btn" data-action="show-conclusion" hidden>写一段结语</button>
        </section>

        <div class="wb-danger-zone">
          <span class="wb-danger-note">删除目标会同时删除其行动和过程记录，此操作不可撤销。</span>
          <button class="mod-btn is-danger" data-action="goal-delete" type="button">删除目标</button>
        </div>
      </div>`;

    syncGoalConclusion();
    arrangeGoalActions(false);
    void loadGoalDimension(goal.id);

    $('goal-conclusion-form').addEventListener('submit', saveGoalConclusion);
    $('goal-motivation-form').addEventListener('submit', e => { e.preventDefault(); void saveGoalMotivation(goal.id, $('goal-motivation').value); });
    $('goal-motivation').addEventListener('input', () => {
      const el = $('goal-motivation-save-state');
      setSaveIndicator(el, 'dirty', '待保存…');
      clearTimeout(motivationSaveTimer);
      motivationSaveTimer = setTimeout(() => {
        motivationSaveTimer = 0;
        void saveGoalMotivation(goal.id, $('goal-motivation')?.value || '');
      }, 700);
    });
    $('goal-action-form').addEventListener('submit', event => addGoalChild(event, goal.id, 'actions'));
    $('goal-reflection-form').addEventListener('submit', event => addGoalChild(event, goal.id, 'reflections'));
  } catch (error) {
    stage.innerHTML = `<div class="mod-canvas"><button class="back-link" data-action="goal-back" type="button">${iconSvg('arrowLeft')} 返回目标列表</button>${errorMarkup(error.message, 'goal-back', '返回')}</div>`;
  }
}

async function saveGoalMotivation(goalId, motivation) {
  if (!state.selectedGoal || state.selectedGoal.id !== goalId) return;
  if (motivation === (state.selectedGoal.motivation || '')) {
    setSaveIndicator($('goal-motivation-save-state'), 'saved', '已保存');
    return;
  }
  setSaveIndicator($('goal-motivation-save-state'), 'saving', '保存中…');
  try {
    const { record } = await api('/api/goals/items/' + goalId, { method: 'PATCH', body: json({ motivation }) });
    if (state.selectedGoal?.id === goalId) {
      state.selectedGoal = { ...state.selectedGoal, ...record };
      setSaveIndicator($('goal-motivation-save-state'), 'saved', '已保存');
    }
  } catch (error) {
    setSaveIndicator($('goal-motivation-save-state'), 'error', '保存失败');
    toast(error.message, { tone: 'error' });
  }
}

function arrangeGoalActions(animate = true) {
  const list = $('goal-action-list');
  if (!list) return;
  const doSort = () => {
    const rows = [...list.querySelectorAll('.record-row')].sort(
      (a, b) => Number(a.classList.contains('action-settled')) - Number(b.classList.contains('action-settled')) || Number(a.dataset.itemId) - Number(b.dataset.itemId)
    );
    let active = 0;
    for (const row of rows) {
      row.classList.toggle('action-next', row.classList.contains('action-pending') && active++ < 3);
      list.append(row);
    }
  };
  if (animate) flipList(list, '.record-row', doSort);
  else doSort();
}

function syncGoalConclusion(reopen = false) {
  const section = $('goal-conclusion');
  if (!section) return;
  const terminal = ['completed', 'abandoned'].includes(state.selectedGoal?.status);
  section.hidden = !terminal;
  if (reopen) {
    $('goal-conclusion-form').hidden = false;
    section.querySelector('[data-action="show-conclusion"]').hidden = true;
  }
}

function collapseConclusion() {
  $('goal-conclusion-form').hidden = true;
  stage.querySelector('[data-action="show-conclusion"]').hidden = false;
}

async function saveGoalConclusion(event) {
  event.preventDefault();
  const form = event.currentTarget, goalId = state.selectedGoal?.id, text = form.elements.text.value.trim();
  if (!goalId || !text) return;
  const button = form.querySelector('[type=submit]');
  button.disabled = true;
  try {
    await goalPatchTail;
    await api('/api/goals/' + goalId + '/conclusion', { method: 'POST', body: json({ text }) });
    if (form.isConnected && state.selectedGoal?.id === goalId) {
      form.reset();
      collapseConclusion();
    }
    toast('结语已记入过去', { tone: 'success' });
  } catch (error) {
    toast(error.message, { tone: 'error' });
  } finally {
    button.disabled = false;
  }
}

function updateGoalItem(id, patch, { undoPayload = null, undoMessage = '' } = {}) {
  const goalId = state.selectedGoal?.id;
  if (!goalId) return;
  const run = async () => {
    try {
      const { record } = await api('/api/goals/items/' + id, { method: 'PATCH', body: json(patch) });
      if (state.selectedGoal?.id !== goalId) return;
      if (id === goalId) {
        const was = state.selectedGoal.status;
        state.selectedGoal = { ...state.selectedGoal, ...record };
        if ($('goal-detail-title')) $('goal-detail-title').textContent = record.text;
        syncGoalConclusion(was !== record.status);
      } else {
        state.selectedGoal.items = state.selectedGoal.items.map(item => item.id === id ? record : item);
        const list = $('goal-action-list');
        const oldRow = list?.querySelector(`.record-row[data-item-id="${id}"]`);
        if (oldRow && record.kind === 'action') {
          flipList(list, '.record-row', () => {
            oldRow.outerHTML = renderGoalActionRowMarkup(record);
            arrangeGoalActions(false);
          });
        } else {
          const refRow = $('goal-reflection-list')?.querySelector(`.reflection-row[data-item-id="${id}"]`);
          if (refRow) refRow.outerHTML = renderGoalReflectionRowMarkup(record);
        }
      }
      if (undoPayload) {
        toast(undoMessage || '已更新', {
          duration: 5000,
          actionLabel: '撤销',
          onAction: () => void updateGoalItem(id, undoPayload)
        });
      } else {
        toast('已更新');
      }
    } catch (error) {
      toast(error.message, { tone: 'error' });
      if (state.selectedGoal?.id === goalId) await renderGoalDetail(goalId);
    }
  };
  goalPatchTail = goalPatchTail.catch(() => {}).then(run);
  return goalPatchTail;
}

async function addGoalChild(event, id, kind) {
  event.preventDefault();
  const form = event.currentTarget;
  const textInput = form.querySelector('[name="text"]');
  const text = textInput.value.trim();
  if (!text) return;
  const dueDate = form.elements.due_date?.value || '';
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const payload = kind === 'actions' && dueDate ? { text, due_date: dueDate } : { text };
    const { record } = await api('/api/goals/' + id + '/' + kind, { method: 'POST', body: json(payload) });
    form.reset();
    if (state.selectedGoal?.id === id) {
      state.selectedGoal.items.push(record);
      if (kind === 'actions') {
        const list = $('goal-action-list');
        if (list) {
          list.querySelector('.empty-inline')?.remove();
          flipList(list, '.record-row', () => {
            list.insertAdjacentHTML('beforeend', renderGoalActionRowMarkup(record));
            arrangeGoalActions(false);
          });
        }
      } else {
        const list = $('goal-reflection-list');
        if (list) {
          list.querySelector('.empty-inline')?.remove();
          list.insertAdjacentHTML('afterbegin', renderGoalReflectionRowMarkup(record));
        }
      }
    }
    textInput.focus({ preventScroll: true });
    toast('已保存', { tone: 'success' });
  } catch (error) {
    toast(error.message, { tone: 'error' });
  } finally {
    button.disabled = false;
  }
}

async function deleteGoal(id) {
  const ok = await confirmDialog({
    title: '删除这个目标？',
    description: '目标及其下属的行动和过程记录将一并删除，此操作不可撤销。',
    confirmLabel: '确认删除',
    danger: true
  });
  if (!ok) return;
  try {
    await api('/api/goals/items/' + id, { method: 'DELETE' });
    toast('目标已删除');
    backTo('future');
  } catch (error) {
    toast(error.message, { tone: 'error' });
  }
}

function editGoalItem(id) {
  const goal = state.selectedGoal;
  const item = goal?.id === id ? goal : goal?.items.find(i => i.id === id);
  if (!item) return;
  const dialog = $('record-edit-dialog'), form = $('record-edit-form'), input = $('record-edit-text');
  input.maxLength = 2000;
  input.value = item.text;
  input.dataset.initialValue = item.text;
  dialog.querySelector('h2').textContent = item.id === goal.id ? '编辑目标标题' : '编辑记录';
  openDialog(dialog, { checkDirty: () => input.value !== (input.dataset.initialValue ?? '') });
  input.focus();
  form.onsubmit = async event => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    const submit = form.querySelector('[type=submit]');
    submit.disabled = true;
    try {
      await updateGoalItem(id, { text });
      input.dataset.initialValue = input.value;
      await closeDialog(dialog, { checkDirty: () => false });
    } catch (error) {
      toast(error.message, { tone: 'error' });
    } finally {
      submit.disabled = false;
    }
  };
}

async function deleteGoalItem(id) {
  const ok = await confirmDialog({
    title: '删除这条记录？',
    description: '删除后将无法恢复。',
    confirmLabel: '删除',
    danger: true
  });
  if (!ok) return;
  try {
    await api('/api/goals/items/' + id, { method: 'DELETE' });
    if (state.selectedGoal) {
      state.selectedGoal.items = state.selectedGoal.items.filter(i => i.id !== id);
      const list = $('goal-action-list');
      const actionRow = list?.querySelector(`.record-row[data-item-id="${id}"]`);
      if (actionRow) {
        flipList(list, '.record-row', () => {
          actionRow.remove();
          if (!list.querySelector('.record-row')) {
            list.innerHTML = '<div class="empty-inline">还没有行动记录。需要时再添加即可。</div>';
          }
        });
      }
      const refList = $('goal-reflection-list');
      const refRow = refList?.querySelector(`.reflection-row[data-item-id="${id}"]`);
      if (refRow) {
        refRow.remove();
        if (!refList.querySelector('.reflection-row')) {
          refList.innerHTML = '<div class="empty-inline">还没有过程记录。</div>';
        }
      }
    }
    toast('记录已删除');
  } catch (error) {
    toast(error.message, { tone: 'error' });
  }
}

/* ==========================================================================
   MODULE 2: NOW (今日工作与学习焦点台)
   ========================================================================== */
function renderNow() {
  state.selectedLearning = null;
  state.emotionPaperOpen = false;
  stage.innerHTML = `
    <div class="mod-canvas now-studio">
      <header class="mod-head">
        <div class="mod-head-copy">
          <span class="mod-kicker">此刻执行</span>
          <h1>现在</h1>
          <p class="mod-subtitle">收拢今天最重要的 1–3 件事，边做边学、随时用 AI 破局，配合专注计时稳稳推进。</p>
        </div>
        <div class="mod-head-actions">
          <button class="mod-btn" data-action="new-fragment" type="button">+ 随手一念</button>
          <button class="mod-primary-btn" data-action="new-learning" type="button">+ 新学习主题</button>
        </div>
      </header>

      <div class="now-grid">
        <div class="now-main-col">
          <section class="today-focus-card" aria-label="今日焦点">
            <div class="mod-section-bar">
              <div class="mod-section-title-group">
                <h2>今日焦点</h2>
                <span class="mod-count-pill" id="today-focus-count">0</span>
                <span class="mod-section-note">建议 1–3 件，卡住随时找 AI 拆解</span>
              </div>
              <button type="button" class="mod-ghost-btn" data-action="go-future-pick">从未来挑选 →</button>
            </div>
            <form id="today-focus-form" class="mod-inline-add">
              <input id="today-focus-input" name="text" maxlength="300" required placeholder="添一件今天最想推进的事，回车加入…" aria-label="添加今日焦点">
              <button type="submit" class="mod-primary-btn">加入今日</button>
            </form>
            <div id="today-focus-list" class="today-focus-list">${loadingMarkup('正在整理今日焦点…')}</div>
          </section>

          <section class="mod-section">
            <div class="mod-section-bar">
              <div class="mod-section-title-group">
                <h2>进行中的学习与调研</h2>
                <span class="mod-section-note" id="learning-count-note"></span>
              </div>
              <button class="mod-ghost-btn" data-action="new-learning" type="button">+ 新主题</button>
            </div>
            <form id="learning-create-form" class="quick-create mod-inline-add" hidden>
              <input id="learning-topic" name="topic" maxlength="160" required placeholder="输入学习或调研主题，回车创建…" aria-label="学习主题">
              <button class="mod-primary-btn" type="submit">创建</button>
              <button class="mod-ghost-btn" type="button" data-action="cancel-create">取消</button>
            </form>
            <div id="learning-list" class="learning-card-grid">${loadingMarkup('正在读取学习主题…')}</div>
          </section>

          <div id="daily-discovery-slot">${dailyDiscoveryMarkup()}</div>
        </div>

        <aside class="practice-studio practice-focus" id="practice-space" aria-label="专注与身心复位">
          <button class="mod-ghost-btn practice-minimize" data-action="practice-minimize" type="button" hidden>← 返回空间（后台继续计时）</button>
          <div class="practice-studio-head">
            <span class="mod-kicker">专注与复位</span>
            <h2 id="practice-heading">安静专注</h2>
            <p id="practice-desc">选定一件事专注推进；累了或分心时，用 2 分钟温和复位。</p>
          </div>
          <div id="practice-bound-wrap" class="practice-bound-banner" hidden>
            <span id="practice-bound-text"></span>
            <button type="button" class="mod-ghost-btn" style="padding:0 6px;min-height:24px;" data-action="practice-unbind">取消绑定</button>
          </div>
          <div class="mod-segment practice-modes" id="practice-modes-group" role="group" aria-label="练习方式">
            <button class="mod-segment-btn" data-action="practice-mode" data-mode="focus" aria-pressed="true" type="button">安静专注</button>
            <button class="mod-segment-btn" data-action="practice-mode" data-mode="reset" aria-pressed="false" type="button">2分重启</button>
            <button class="mod-segment-btn" data-action="practice-mode" data-mode="breathing" aria-pressed="false" type="button">呼吸觉察</button>
            <button class="mod-segment-btn" data-action="practice-mode" data-mode="grounding" aria-pressed="false" type="button">情绪着陆</button>
          </div>
          <div class="breath-orb" id="breath-orb">
            <svg class="practice-flower" viewBox="0 0 240 240" aria-hidden="true">
              <g class="flower-petals" id="flower-petals">
                <ellipse cx="120" cy="80" rx="39" ry="71" transform="rotate(0 120 120)"/>
                <ellipse cx="120" cy="80" rx="39" ry="71" transform="rotate(45 120 120)"/>
                <ellipse cx="120" cy="80" rx="39" ry="71" transform="rotate(90 120 120)"/>
                <ellipse cx="120" cy="80" rx="39" ry="71" transform="rotate(135 120 120)"/>
                <ellipse cx="120" cy="80" rx="39" ry="71" transform="rotate(180 120 120)"/>
                <ellipse cx="120" cy="80" rx="39" ry="71" transform="rotate(225 120 120)"/>
                <ellipse cx="120" cy="80" rx="39" ry="71" transform="rotate(270 120 120)"/>
                <ellipse cx="120" cy="80" rx="39" ry="71" transform="rotate(315 120 120)"/>
              </g>
              <circle class="flower-ring" cx="120" cy="120" r="104"/>
              <circle class="practice-progress-track" cx="120" cy="120" r="105"/>
              <circle id="practice-progress" class="practice-progress" cx="120" cy="120" r="105" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" transform="rotate(-90 120 120)"/>
            </svg>
            <span id="breath-phase">准备</span>
            <div class="practice-clock" id="practice-clock">25:00</div>
          </div>
          <div class="practice-controls">
            <label for="practice-duration">时长</label>
            <select id="practice-duration"><option value="1500" selected>25 分钟</option></select>
          </div>
          <details class="practice-more-settings" id="practice-more-settings">
            <summary>更多声音与节奏设置</summary>
            <div class="practice-more-body">
              <div class="practice-pattern-controls" id="practice-pattern-controls">
                <label for="practice-pattern">呼吸节奏</label>
                <select id="practice-pattern">
                  <option value="natural">自然 5-5</option>
                  <option value="box">盒式 4-4-4-4</option>
                  <option value="rest">4-7-8 放松</option>
                </select>
                <small>按舒适程度呼吸，不必强撑或屏息。</small>
              </div>
              <div class="practice-audio-controls">
                <label><input type="checkbox" id="practice-sound" checked> 提示音</label>
                <label id="practice-rhythm-option"><input type="checkbox" id="practice-rhythm"> 呼吸节律音</label>
                <label>音景 <select id="practice-ambience">
                  <option value="silent">纯净静音</option>
                  <option value="rain">雨声</option>
                  <option value="sea">海风</option>
                  <option value="harmonic">轻泛音</option>
                </select></label>
              </div>
            </div>
          </details>
          <p id="practice-guide" class="practice-guide" hidden></p>
          <label id="practice-note-wrap" class="practice-note-wrap" hidden>
            本次进展或感受（可选）
            <textarea id="practice-note" rows="2" maxlength="1000" placeholder="记下刚刚完成了什么，或此刻状态…"></textarea>
          </label>
          <div class="practice-actions">
            <button class="mod-primary-btn" id="practice-start" data-action="practice-start" type="button">开始专注</button>
            <button class="mod-btn" id="practice-finish" data-action="practice-finish" type="button" hidden>结束</button>
            <button class="mod-primary-btn" id="practice-save-bound" data-action="practice-save-bound" type="button" hidden>记入绑定目标</button>
            <button class="mod-btn" id="practice-save" data-action="practice-save" type="button" hidden>记入过去</button>
            <button class="mod-ghost-btn" id="practice-cancel" data-action="practice-cancel" type="button" hidden>不保存 · 平静离开</button>
            <button class="mod-btn" id="practice-reopen" data-action="practice-reopen" type="button" hidden>回到沉浸空间</button>
            <button class="mod-ghost-btn" id="practice-next" data-action="practice-next" type="button" hidden>转入 15 分钟专注</button>
          </div>
          <div id="practice-hint" hidden></div>
          <div class="practice-studio-foot">
            <button class="mod-ghost-btn emotion-paper-link" data-action="emotion-paper" type="button">需要整理情绪？打开情绪拆解纸面 →</button>
          </div>
        </aside>
      </div>
    </div>`;

  $('today-focus-form').addEventListener('submit', addTodayFocusTask);
  $('learning-create-form').addEventListener('submit', createLearning);
  enhanceDetails($('practice-more-settings'));
  bindPorch();
  void loadNowTodayFocus();
  void loadLearning();
  syncPracticeUI();
}

async function loadNowTodayFocus() {
  const list = $('today-focus-list');
  if (!list) return;
  try {
    const raw = await api('/api/future/overview');
    if (!list.isConnected) return;
    const ov = normalizeFutureOverview(raw);
    state.nowOverview = ov;
    renderTodayFocusList();
  } catch (error) {
    if (list.isConnected) list.innerHTML = errorMarkup(error.message, 'retry-today-focus');
  }
}

function getTodayFocusItems() {
  const ov = state.nowOverview || state.futureOverview;
  if (!ov) return [];
  const todayStr = localDateValue(new Date());
  const pinned = ov.nextActions.filter(a => Boolean(a.pinned_today));
  const dueSoon = ov.nextActions.filter(a => !a.pinned_today && a.due_date && a.due_date <= addDaysToDateStr(todayStr, 1));
  return [...pinned, ...dueSoon];
}

function renderTodayFocusList() {
  const list = $('today-focus-list');
  if (!list) return;
  const items = getTodayFocusItems();
  const countEl = $('today-focus-count');
  if (countEl) rollNumber(countEl, String(items.length));
  if (!items.length) {
    list.innerHTML = `<div class="mod-empty-card" style="padding:16px 18px;"><strong>今天还没有固定焦点</strong><p>在上方随手添一件今天最想完成的事，或去「未来」把某一步钉到今日焦点。</p></div>`;
    return;
  }
  list.innerHTML = items.map(item => {
    const dim = dimensionOfGoal(item.goal_id);
    const due = dueBadgeMeta(item.due_date);
    const boundActive = state.practiceBinding?.type === 'action' && Number(state.practiceBinding.id) === Number(item.id);
    return `
      <article class="today-focus-row${item.status === 'done' ? ' is-done' : ''}${boundActive ? ' is-active-timer' : ''}" data-focus-id="${item.id}">
        <label class="mod-check" aria-label="完成「${esc(item.text)}」">
          <input type="checkbox" data-action="today-focus-toggle" data-id="${item.id}" ${item.status === 'done' ? 'checked' : ''}>
        </label>
        <div class="today-focus-body">
          <div class="today-focus-text">${esc(item.text)}</div>
          <div class="today-focus-meta">
            ${dim ? `<span class="mod-dim-dot" data-dim="${dim.id}"></span>` : ''}
            <span>${esc(item.goal_title || item.goal_text || '今日推进')}</span>
            ${due ? `<span class="due-badge ${due.cls}">${esc(due.label)}</span>` : ''}
          </div>
        </div>
        <div class="today-focus-actions">
          <button type="button" class="mod-ghost-btn${boundActive ? ' is-active' : ''}" data-action="today-focus-start-timer" data-id="${item.id}">专注 25m</button>
          <button type="button" class="mod-ghost-btn" data-action="today-focus-chat" data-id="${item.id}">卡住了 · 聊聊</button>
          ${item.pinned_today ? `<button type="button" class="mod-ghost-btn" data-action="today-focus-unpin" data-id="${item.id}" title="移出今日焦点">移出</button>` : ''}
        </div>
      </article>`;
  }).join('');
}

async function addTodayFocusTask(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const input = $('today-focus-input');
  const text = input?.value.trim() || '';
  if (!text) return;
  const btn = form.querySelector('[type="submit"]');
  if (btn) btn.disabled = true;
  try {
    let ov = state.nowOverview;
    if (!ov) {
      ov = normalizeFutureOverview(await api('/api/future/overview'));
      state.nowOverview = ov;
    }
    let targetGoal = ov.goals.find(g => g.text === '今日推进' && g.status !== 'completed' && g.status !== 'abandoned')
      || ov.goals.find(g => g.status === 'active')
      || ov.goals[0];
    if (!targetGoal) {
      const created = await api('/api/goals', { method: 'POST', body: json({ text: '今日推进' }) });
      targetGoal = created.goal;
    }
    await api(`/api/goals/${targetGoal.id}/actions`, {
      method: 'POST',
      body: json({ text, pinned_today: true, due_date: localDateValue(new Date()) })
    });
    input.value = '';
    await loadNowTodayFocus();
    toast('已加入今日焦点', { tone: 'success' });
  } catch (error) {
    toast(error.message, { tone: 'error' });
  } finally {
    if (btn) btn.disabled = false;
  }
}

/* ---------- Learning Topics & Workbench ---------- */
async function createLearning(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const topic = form.querySelector('[name="topic"]').value.trim();
  if (!topic) return;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const { record } = await api('/api/learning', { method: 'POST', body: json({ topic, intention: '' }) });
    state.learning = [record, ...state.learning];
    state.justCreatedLearningId = record.id;
    form.reset();
    form.hidden = true;
    restoreCreateTriggers(form, false);
    renderLearningList();
    toast('学习主题已创建', {
      tone: 'success',
      duration: 4500,
      actionLabel: '打开笔记 →',
      onAction: () => renderLearningDetail(record.id)
    });
  } catch (error) {
    toast(error.message, { tone: 'error' });
  } finally {
    button.disabled = false;
  }
}

function renderLearningList() {
  const list = $('learning-list');
  if (!list) return;
  const records = state.learning || [];
  const note = $('learning-count-note');
  if (note) note.textContent = records.length ? `共 ${records.length} 个主题` : '';
  const slot = $('daily-discovery-slot');
  if (slot) slot.innerHTML = dailyDiscoveryMarkup();

  if (!records.length) {
    list.innerHTML = emptyMarkup('还没有学习主题', '把最近想弄明白的专业概念、技术或调研课题放这里，边聊边沉淀成自己的笔记。', '+ 新学习主题', 'new-learning');
    return;
  }
  list.innerHTML = records.map(record => {
    const excerpt = (record.notes || record.intention || '').replace(/\s+/g, ' ').trim();
    const isNew = state.justCreatedLearningId === record.id;
    return `
      <button class="learning-card learning-open mod-flash-target${isNew ? ' is-just-created' : ''}" data-action="open-learning" data-id="${esc(record.id)}" type="button">
        <div class="learning-card-top">
          <strong>${esc(record.topic)}</strong>
          <span class="status-pill ${esc(record.status)}">${esc(statusLabel(record.status))}</span>
        </div>
        <p class="learning-card-excerpt">${esc(excerpt || '点击进入工作台，记录你的学习意图和理解笔记…')}</p>
        <div class="learning-card-foot">
          <span>更新于 ${dateText(record.updated_at || record.created_at)}</span>
          <span>进入 →</span>
        </div>
      </button>`;
  }).join('');

  if (state.justCreatedLearningId) {
    const createdId = state.justCreatedLearningId;
    setTimeout(() => {
      if (state.justCreatedLearningId === createdId) state.justCreatedLearningId = null;
    }, 1600);
  }
}

async function loadLearning() {
  const list = $('learning-list');
  if (!list) return;
  try {
    const { records = [] } = await api('/api/learning');
    if (!list.isConnected) return;
    state.learning = records;
    renderLearningList();
  } catch (error) {
    if (list.isConnected) list.innerHTML = errorMarkup(error.message, 'retry-learning');
  }
}

function renderLearningDetail(id) {
  const record = state.learning.find(item => item.id === id);
  if (!record) return;
  state.selectedLearning = record;
  state.selectedGoal = null;
  state.emotionPaperOpen = false;
  stage.innerHTML = `
    <div class="mod-canvas workbench learning-workbench">
      <div class="workbench-toolbar">
        <button class="back-link" data-action="learning-back" type="button">${backLabel('now')}</button>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <button class="mod-btn" data-action="learning-bind-focus" data-id="${esc(id)}" type="button">启动 25 分钟专注</button>
          <button class="mod-primary-btn" data-action="continue-learning" data-id="${esc(id)}" type="button">探讨这个主题 →</button>
        </div>
      </div>

      <form class="learning-update-form" data-id="${esc(id)}">
        <div class="learning-title-row">
          <input class="learning-title-input" id="learning-topic-edit" name="topic" maxlength="120" required value="${esc(record.topic)}" aria-label="学习主题名称" title="点击修改主题名称">
          <span class="mod-save-indicator save-indicator" id="learning-save-state" data-state="saved" role="status">已保存</span>
        </div>

        <div class="goal-meta-strip">
          <label class="goal-meta-field">学习状态
            <select name="status">
              <option value="active" ${record.status === 'active' ? 'selected' : ''}>进行中</option>
              <option value="paused" ${record.status === 'paused' ? 'selected' : ''}>暂停</option>
              <option value="completed" ${record.status === 'completed' ? 'selected' : ''}>已告一段落</option>
            </select>
          </label>
          <label class="goal-meta-field" style="flex:1 1 260px;">学习意图
            <input name="intention" style="flex:1;min-width:140px;padding:6px 10px;border:1px solid var(--mod-border);border-radius:8px;background:var(--mod-surface-solid);color:var(--ink);" maxlength="1000" value="${esc(record.intention || '')}" placeholder="想学到什么程度？解决什么实际问题？">
          </label>
        </div>

        <div class="notes-heading" style="margin-top:16px;">
          <label for="learning-notes">个人笔记（支持 Markdown，自动保存）</label>
          <div class="notes-mode" role="group" aria-label="笔记视图">
            <button type="button" data-action="notes-edit" aria-pressed="true">编辑</button>
            <button type="button" data-action="notes-read" aria-pressed="false">阅读</button>
          </div>
        </div>
        <textarea id="learning-notes" aria-label="个人笔记" name="notes" rows="13" maxlength="4000" placeholder="写下自己的理解、关键结论或待验证问题…">${esc(record.notes || '')}</textarea>
        <div id="learning-preview" class="learning-preview" hidden></div>
      </form>

      <div class="wb-danger-zone">
        <span class="wb-danger-note">删除学习主题会同时删除其中的个人笔记，无法撤销。</span>
        <button class="mod-btn is-danger" data-action="learning-delete" type="button">删除学习主题</button>
      </div>
    </div>`;

  const form = stage.querySelector('.learning-update-form');
  form.addEventListener('submit', event => {
    event.preventDefault();
    void saveLearning(form);
  });
  form.addEventListener('input', () => {
    clearTimeout(form.saveTimer);
    setSaveIndicator($('learning-save-state'), 'dirty', '待保存');
    form.saveTimer = setTimeout(() => void saveLearning(form), 700);
  });
}

function refreshLearningPreview() {
  const preview = $('learning-preview'), notes = $('learning-notes');
  if (!preview || preview.hidden || !notes) return;
  if (!notes.value.trim()) {
    preview.textContent = '还没有笔记。';
    return;
  }
  window.dispatchEvent(new CustomEvent('becoming:render-markdown', { detail: { target: preview, text: notes.value } }));
}

function setNotesMode(read) {
  $('learning-notes').hidden = read;
  $('learning-preview').hidden = !read;
  stage.querySelector('[data-action="notes-edit"]')?.setAttribute('aria-pressed', String(!read));
  stage.querySelector('[data-action="notes-read"]')?.setAttribute('aria-pressed', String(read));
  if (read) refreshLearningPreview();
  else $('learning-notes').focus();
}

let learningSave = Promise.resolve();
function saveLearning(form) {
  clearTimeout(form.saveTimer);
  const id = form.dataset.id;
  const topicVal = form.elements.topic?.value?.trim() || '';
  const patch = {
    ...(topicVal ? { topic: topicVal } : {}),
    notes: form.elements.notes.value,
    intention: form.elements.intention.value,
    status: form.elements.status.value
  };
  const run = async () => {
    const previous = state.learning.find(item => item.id === id);
    if (previous && Object.keys(patch).every(k => patch[k] === previous[k])) {
      if (form.isConnected && $('learning-save-state')) setSaveIndicator($('learning-save-state'), 'saved', '已保存');
      return previous;
    }
    if (form.isConnected && $('learning-save-state')) setSaveIndicator($('learning-save-state'), 'saving', '保存中…');
    const { record } = await api('/api/learning/' + encodeURIComponent(id), { method: 'PATCH', body: json(patch) });
    state.learning = state.learning.map(item => item.id === id ? record : item);
    if (state.selectedLearning?.id === id) state.selectedLearning = record;
    if (form.isConnected) refreshLearningPreview();
    if (form.isConnected && $('learning-save-state')) setSaveIndicator($('learning-save-state'), 'saved', '已保存');
    return record;
  };
  const next = learningSave.catch(() => {}).then(run);
  learningSave = next;
  return next.catch(error => {
    if (form.isConnected && $('learning-save-state')) setSaveIndicator($('learning-save-state'), 'error', '保存失败，请重试');
    toast(error.message, { tone: 'error' });
    return null;
  });
}

async function deleteLearning() {
  const record = state.selectedLearning, form = stage.querySelector('.learning-update-form');
  if (!record || !form) return;
  const ok = await confirmDialog({
    title: `删除「${record.topic}」？`,
    description: '这个学习主题及所有个人笔记将被永久删除，此操作无法撤销。',
    confirmLabel: '确认删除',
    danger: true
  });
  if (!ok) return;
  clearTimeout(form.saveTimer);
  try {
    await learningSave.catch(() => {});
    await api('/api/learning/' + encodeURIComponent(record.id), { method: 'DELETE' });
    toast('学习主题已删除');
    backTo('now');
  } catch (error) {
    toast(error.message, { tone: 'error' });
  }
}

async function continueLearning(id) {
  const form = stage.querySelector('.learning-update-form');
  const record = form ? await saveLearning(form) : state.learning.find(item => item.id === id);
  if (!record) return;
  void openChat(
    `我们继续学习「${record.topic}」。`,
    true,
    {
      instruction: '请根据用户之前的学习目标和笔记，从已有理解出发继续。避免重复已掌握内容；先确认当前疑问，再进行讲解、对比或练习。',
      data: { topic: record.topic, intention: record.intention || '', previous_notes: record.notes || '' }
    },
    record.topic,
    'learning:' + record.id
  );
}

/* ---------- Emotion Paper (with sessionStorage auto-draft) ---------- */
const EMOTION_DRAFT_KEY = 'becoming-emotion-draft';

function saveEmotionDraftToSession() {
  const form = $('emotion-paper-form');
  if (!form) return;
  const data = {
    fact: form.elements.fact.value,
    feeling: form.elements.feeling.value,
    need: form.elements.need.value
  };
  if (data.fact.trim() || data.feeling.trim() || data.need.trim()) {
    sessionStorage.setItem(EMOTION_DRAFT_KEY, JSON.stringify(data));
    setSaveIndicator($('emotion-draft-state'), 'saved', '草稿已暂存本地（离开不丢）');
  } else {
    sessionStorage.removeItem(EMOTION_DRAFT_KEY);
    setSaveIndicator($('emotion-draft-state'), 'saved', '不会自动入库');
  }
}

function renderEmotionPaper() {
  state.selectedLearning = null;
  state.selectedGoal = null;
  state.emotionPaperOpen = true;
  let saved = { fact: '', feeling: '', need: '' };
  try {
    const parsed = JSON.parse(sessionStorage.getItem(EMOTION_DRAFT_KEY) || 'null');
    if (parsed && typeof parsed === 'object') saved = { fact: parsed.fact || '', feeling: parsed.feeling || '', need: parsed.need || '' };
  } catch {}
  stage.innerHTML = `
    <div class="mod-canvas workbench emotion-paper">
      <div class="workbench-toolbar">
        <button class="back-link" type="button" data-action="emotion-back">← 返回现在</button>
        <span class="mod-save-indicator" id="emotion-draft-state" data-state="saved">${(saved.fact || saved.feeling || saved.need) ? '已恢复上次草稿' : '不会自动入库'}</span>
      </div>
      <h1>情绪拆解纸面</h1>
      <p class="mod-subtitle">不用急着找到答案，只把发生的事、感受和需要分开写下来。草稿仅暂存于当前标签页，由你决定留存、聊聊或平静放下。</p>
      <form id="emotion-paper-form" class="stack-form">
        <label>发生了什么？<textarea name="fact" rows="3" maxlength="1000" placeholder="尽量写具体发生的事，不急着评价自己或他人。">${esc(saved.fact)}</textarea></label>
        <label>真实感受是什么？<textarea name="feeling" rows="3" maxlength="1000" placeholder="也许是委屈、疲惫、失落，或说不清楚的感觉。">${esc(saved.feeling)}</textarea></label>
        <label>此刻需要什么？<textarea name="need" rows="3" maxlength="1000" placeholder="也许是休息、理解、边界，或一点自己的空间。">${esc(saved.need)}</textarea></label>
        <div class="emotion-paper-actions">
          <button class="mod-primary-btn" data-action="emotion-chat" type="button">带着这些想法聊聊 →</button>
          <button class="mod-btn" data-action="emotion-save" type="button">留存为片段</button>
          <button class="mod-ghost-btn" data-action="emotion-release" type="button">不保存，平静离开</button>
        </div>
      </form>
    </div>`;
  $('emotion-paper-form')?.addEventListener('input', saveEmotionDraftToSession);
}

function emotionPaperText() {
  const form = $('emotion-paper-form');
  if (!form) return '';
  const fields = [['发生的事', 'fact'], ['真实感受', 'feeling'], ['此刻需要', 'need']];
  return fields.map(([label, key]) => {
    const value = form.elements[key].value.trim();
    return value ? `${label}：\n${value}` : '';
  }).filter(Boolean).join('\n\n');
}

/* ---------- Focus & Mindful Reset Studio (Smooth WAAPI Petals + Global Mini Pill) ---------- */
const practiceModes = {
  focus: { title: '安静专注', desc: '选定一件事专注推进；结束后可直接记录进展。', kind: 'mindfulness', durations: [900, 1500, 2700], defaultDuration: 1500, startLabel: '开始专注' },
  reset: { title: '2 分钟重启', desc: '卡壳或切换任务前，用两分钟把注意力带回当下。', kind: 'mindfulness', durations: [120], defaultDuration: 120, startLabel: '开始 2 分钟重启' },
  breathing: { title: '呼吸觉察', desc: '跟随柔和花瓣的舒展与收缩，找回平稳节律。', kind: 'breathing', durations: [60, 180, 300, 600], defaultDuration: 180, startLabel: '开始呼吸觉察' },
  grounding: { title: '3 分钟情绪着陆', desc: '通过 5-4-3-2-1 感官觉察，安稳回到此时此地。', kind: 'mindfulness', durations: [180], defaultDuration: 180, startLabel: '开始情绪着陆' }
};

const breathingPatterns = {
  natural: [['吸气', 5], ['呼气', 5]],
  box: [['吸气', 4], ['停顿', 4], ['呼气', 4], ['停顿', 4]],
  rest: [['吸气', 4], ['停顿', 7], ['呼气', 8]]
};

const groundingSteps = [
  '感受脚掌与地面的接触，自然呼吸。',
  '看看周围，找到 5 样能看见的东西。',
  '感受 4 种可以触及的质地。',
  '留意 3 种听得见的声音。',
  '留意 2 种气味；没有也没关系。',
  '觉察 1 种味道或口腔里的感觉，回到此刻。'
];

let practiceAudio = null, practiceVolume = null, ambienceNodes = [];
let petalAnim = null, currentPetalScale = 0.86;

const practicePattern = () => Object.hasOwn(breathingPatterns, localStorage.getItem('becoming-practice-pattern')) ? localStorage.getItem('becoming-practice-pattern') : 'natural';
const practiceAmbience = () => ['rain', 'sea', 'harmonic'].includes(localStorage.getItem('becoming-practice-ambience')) ? localStorage.getItem('becoming-practice-ambience') : 'silent';
const soundEnabled = () => localStorage.getItem('becoming-practice-sound') !== 'off';
const rhythmEnabled = () => localStorage.getItem('becoming-practice-rhythm') === 'on';

function breathPhase(pattern, elapsed) {
  const phases = breathingPatterns[pattern] || breathingPatterns.natural;
  const total = phases.reduce((n, x) => n + x[1], 0);
  const cycle = Math.floor(elapsed / total);
  let offset = elapsed % total;
  for (let i = 0; i < phases.length; i++) {
    const [label, length] = phases[i];
    if (offset < length) return { label, length, index: cycle * phases.length + i, phaseIdx: i };
    offset -= length;
  }
  return { label: '自然呼吸', length: 5, index: 0, phaseIdx: 0 };
}

function animatePetalsTo(targetScale, durationMs) {
  const petals = $('flower-petals');
  if (!petals) return;
  if (prefersReducedMotion()) {
    currentPetalScale = targetScale;
    petals.style.transform = `scale(${targetScale})`;
    return;
  }
  if (petalAnim) {
    try {
      const style = getComputedStyle(petals);
      const m = new DOMMatrixReadOnly(style.transform);
      if (Number.isFinite(m.a) && m.a > 0.2) currentPetalScale = m.a;
    } catch {}
    petalAnim.cancel();
    petalAnim = null;
  }
  if (Math.abs(targetScale - currentPetalScale) < 0.004 || durationMs <= 0) {
    currentPetalScale = targetScale;
    petals.style.transform = `scale(${targetScale})`;
    return;
  }
  petalAnim = petals.animate(
    [
      { transform: `scale(${currentPetalScale})` },
      { transform: `scale(${targetScale})` }
    ],
    { duration: durationMs, easing: 'cubic-bezier(0.37, 0, 0.63, 1)', fill: 'forwards' }
  );
  petalAnim.onfinish = () => {
    currentPetalScale = targetScale;
    petals.style.transform = `scale(${targetScale})`;
  };
}

function stopAmbience() {
  for (const node of ambienceNodes) {
    try { node.stop?.(); } catch {}
    try { node.disconnect(); } catch {}
  }
  ambienceNodes = [];
}

function startAmbience() {
  stopAmbience();
  const mode = practiceAmbience();
  if (mode === 'silent' || !soundEnabled() || !state.practice?.running || practiceAudio?.state !== 'running' || !practiceVolume) return;
  try {
    const ctx = practiceAudio, volume = ctx.createGain();
    volume.gain.value = mode === 'rain' ? 0.024 : mode === 'sea' ? 0.032 : 0.009;
    volume.connect(practiceVolume);
    ambienceNodes.push(volume);
    if (mode === 'harmonic') {
      for (const hz of [174, 261, 348]) {
        const tone = ctx.createOscillator(), gain = ctx.createGain();
        tone.type = 'sine';
        tone.frequency.value = hz;
        gain.gain.value = 0.25;
        tone.connect(gain);
        gain.connect(volume);
        tone.start();
        ambienceNodes.push(tone, gain);
      }
    } else {
      const buffer = ctx.createBuffer(1, ctx.sampleRate * 8, ctx.sampleRate), samples = buffer.getChannelData(0);
      let previous = 0;
      for (let i = 0; i < samples.length; i++) {
        const white = Math.random() * 2 - 1;
        previous = (previous + 0.08 * white) / 1.08;
        const envelope = mode === 'sea' ? 0.35 + 0.65 * (1 + Math.cos(2 * Math.PI * i / samples.length)) / 2 : 1;
        samples[i] = (mode === 'sea' ? previous * 3 : white * 0.45 + previous) * envelope;
      }
      const edge = Math.min(1024, samples.length / 2);
      for (let i = 0; i < edge; i++) {
        const mix = i / edge;
        samples[i] = samples[i] * mix + samples[samples.length - edge + i] * (1 - mix);
      }
      const source = ctx.createBufferSource(), filter = ctx.createBiquadFilter();
      source.buffer = buffer;
      source.loop = true;
      filter.type = 'lowpass';
      filter.frequency.value = mode === 'rain' ? 2600 : 420;
      source.connect(filter);
      filter.connect(volume);
      source.start();
      ambienceNodes.push(source, filter);
    }
  } catch { stopAmbience(); }
}

function enablePracticeAudio() {
  if (!soundEnabled()) return Promise.resolve(false);
  try {
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) return Promise.resolve(false);
    if (!practiceAudio || practiceAudio.state === 'closed') {
      practiceAudio = new Audio();
      practiceVolume = practiceAudio.createGain();
      practiceVolume.gain.value = 1;
      practiceVolume.connect(practiceAudio.destination);
    }
    practiceVolume.gain.setValueAtTime(1, practiceAudio.currentTime);
    return Promise.resolve(practiceAudio.resume()).then(() => practiceAudio.state === 'running', () => false);
  } catch { return Promise.resolve(false); }
}

function practiceTone(cue) {
  if (!soundEnabled() || practiceAudio?.state !== 'running' || !practiceVolume) return;
  try {
    const time = practiceAudio.currentTime;
    const breath = cue === 'inhale' || cue === 'exhale';
    const length = breath ? 0.38 : 1.7;
    const base = cue === 'end' ? 392 : cue === 'exhale' ? 330 : 440;
    for (const [ratio, volume] of breath ? [[1, 0.012]] : [[1, 0.035], [2.01, 0.009], [3.02, 0.003]]) {
      const oscillator = practiceAudio.createOscillator(), gain = practiceAudio.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = base * ratio;
      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.exponentialRampToValueAtTime(volume, time + 0.07);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + length);
      oscillator.connect(gain);
      gain.connect(practiceVolume);
      oscillator.start(time);
      oscillator.stop(time + length + 0.02);
      oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
    }
  } catch {}
}

function syncFocusMiniPill() {
  const pill = $('focus-mini-pill');
  if (!pill) return;
  const p = state.practice;
  const shouldShow = Boolean(p && !p.immersive && (p.running || p.completed > 0));
  if (shouldShow) {
    const elapsed = p.running ? Math.min(p.duration, Math.max(0, Math.floor((Date.now() - p.startedAt) / 1000))) : p.completed;
    const remaining = Math.max(0, p.duration - elapsed);
    const label = p.running
      ? `${p.mode === 'focus' ? '专注中' : p.mode === 'breathing' ? '呼吸中' : '练习中'} ${clock(remaining)}`
      : '练习已结束 · 点击记录';
    const txt = pill.querySelector('.focus-mini-text');
    if (txt) txt.textContent = label;
  }
  setPresence(pill, shouldShow);
}

function syncImmersion() {
  const panel = $('practice-space'), p = state.practice, active = !!(panel && p?.immersive);
  document.documentElement.classList.toggle('practice-immersive', active);
  if (panel) {
    if (active) {
      panel.classList.add('immersive');
      if (prefersReducedMotion()) {
        panel.dataset.immersiveState = 'open';
      } else if (panel.dataset.immersiveState !== 'open') {
        panel.dataset.immersiveState = 'entering';
        requestAnimationFrame(() => {
          if (panel.isConnected && state.practice?.immersive) panel.dataset.immersiveState = 'open';
        });
      }
      panel.setAttribute('aria-label', '沉浸专注与练习空间');
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-modal', 'true');
    } else if (panel.classList.contains('immersive')) {
      panel.dataset.immersiveState = 'closing';
      const finishClose = () => {
        if (state.practice?.immersive) return;
        panel.classList.remove('immersive');
        delete panel.dataset.immersiveState;
        panel.setAttribute('aria-label', '专注与身心复位');
        panel.removeAttribute('role');
        panel.removeAttribute('aria-modal');
      };
      if (prefersReducedMotion()) finishClose();
      else setTimeout(finishClose, 220);
    }
    const minBtn = panel.querySelector('.practice-minimize');
    if (minBtn) minBtn.hidden = !active || !p?.running;
  }
  const header = document.querySelector('.app-header');
  if (header) header.inert = active;
  const sidebar = document.querySelector('.app-sidebar');
  if (sidebar) sidebar.inert = active;
  const mainCol = stage.querySelector('.now-main-col');
  if (mainCol) mainCol.inert = active;
  if ($('practice-reopen')) $('practice-reopen').hidden = !p || active;
  syncFocusMiniPill();
}

function setImmersion(active) {
  if (!state.practice || !$('practice-space')) return;
  state.practice.immersive = active;
  syncImmersion();
  if (active) ($('practice-finish').hidden ? $('practice-cancel') : $('practice-finish')).focus({ preventScroll: true });
  else $('practice-reopen')?.focus({ preventScroll: true });
}

function syncPracticeAudioUI() {
  if (!$('practice-sound')) return;
  $('practice-sound').checked = soundEnabled();
  $('practice-rhythm').checked = rhythmEnabled();
  $('practice-rhythm').disabled = !soundEnabled();
  const mode = state.practice?.mode || state.practiceMode || 'focus';
  $('practice-rhythm-option').hidden = mode !== 'breathing';
  $('practice-pattern-controls').hidden = mode !== 'breathing';
  $('practice-pattern').value = state.practice?.pattern || practicePattern();
  $('practice-pattern').disabled = !!state.practice;
  $('practice-ambience').value = practiceAmbience();
  $('practice-ambience').disabled = !soundEnabled();
  const guide = $('practice-guide');
  guide.hidden = !['reset', 'grounding'].includes(mode);
  guide.textContent = mode === 'grounding' ? groundingSteps[0] : mode === 'reset' ? '放松肩膀，自然呼吸，让注意力回到此刻。' : '';
  $('practice-space').dataset.mode = mode;
  const cfg = practiceModes[mode];
  if ($('practice-heading')) $('practice-heading').textContent = cfg.title;
  if ($('practice-desc')) $('practice-desc').textContent = cfg.desc;
  if ($('practice-start')) $('practice-start').textContent = cfg.startLabel;
}

function syncPracticeBindingUI() {
  const wrap = $('practice-bound-wrap'), txt = $('practice-bound-text');
  if (!wrap || !txt) return;
  const b = state.practice?.binding || state.practiceBinding;
  if (!b) {
    wrap.hidden = true;
    return;
  }
  wrap.hidden = false;
  txt.innerHTML = `${b.type === 'learning' ? '学习主题' : '当前聚焦'}：<strong>${esc(b.label)}</strong>`;
}

function practiceMode(mode) {
  if (state.practice) return;
  if (!Object.hasOwn(practiceModes, mode)) return;
  state.practiceMode = mode;
  const { durations, defaultDuration } = practiceModes[mode];
  const sel = $('practice-duration');
  if (sel) {
    sel.replaceChildren(...durations.map(n => {
      const option = document.createElement('option');
      option.value = n;
      option.textContent = (n / 60) + ' 分钟';
      option.selected = n === defaultDuration;
      return option;
    }));
  }
  syncPracticeAudioUI();
  stage.querySelectorAll('#practice-modes-group [data-mode]').forEach(b => {
    const active = b.dataset.mode === mode;
    b.setAttribute('aria-pressed', String(active));
    b.classList.toggle('is-active', active);
  });
  const group = $('practice-modes-group');
  const activeBtn = group?.querySelector(`[data-mode="${mode}"]`);
  if (group && activeBtn) syncSlidingIndicator(group, activeBtn, { axis: 'x' });
  if ($('practice-clock') && sel) $('practice-clock').textContent = clock(Number(sel.value));
}

function startPractice() {
  if (state.practice || !$('practice-duration')) return;
  const duration = Number($('practice-duration').value);
  if (!Number.isSafeInteger(duration) || duration < 1) return;
  const p = {
    duration,
    mode: state.practiceMode || 'focus',
    pattern: practicePattern(),
    binding: state.practiceBinding ? { ...state.practiceBinding } : null,
    startedAt: Date.now(),
    running: true,
    immersive: true,
    lastPhase: -1,
    note: '',
    interval: setInterval(updatePractice, 250)
  };
  state.practice = p;
  void enablePracticeAudio().then(ready => {
    if (ready && state.practice === p && p.running) {
      practiceTone('start');
      startAmbience();
    }
  });
  syncPracticeUI();
  updatePractice();
  setImmersion(true);
}

function updatePractice() {
  const p = state.practice;
  if (!p?.running) return;
  const elapsed = Math.min(p.duration, Math.max(0, Math.floor((Date.now() - p.startedAt) / 1000)));
  const remaining = p.duration - elapsed;
  if (remaining === 0) {
    endPractice(true);
    return;
  }
  const phase = breathPhase(p.pattern, elapsed);
  if (phase.index !== p.lastPhase) {
    p.lastPhase = phase.index;
    if (p.mode === 'breathing') {
      if (rhythmEnabled() && phase.label !== '停顿') practiceTone(phase.label === '吸气' ? 'inhale' : 'exhale');
      const targetScale = phase.label === '吸气' ? 1.06 : phase.label === '呼气' ? 0.78 : (phase.phaseIdx === 1 ? 1.06 : 0.78);
      animatePetalsTo(targetScale, phase.label === '停顿' ? 0 : phase.length * 1000);
    } else if (p.mode === 'reset' || p.mode === 'grounding') {
      animatePetalsTo(phase.index % 2 === 0 ? 1.0 : 0.84, 4800);
    }
  }
  if ($('breath-orb')) {
    const label = p.mode === 'focus' ? '专注中' : p.mode === 'breathing' ? phase.label : '自然呼吸';
    $('breath-phase').textContent = label;
    $('practice-clock').textContent = clock(remaining);
    $('practice-progress').setAttribute('stroke-dashoffset', String(100 * (1 - elapsed / p.duration)));
    if (p.mode === 'grounding') $('practice-guide').textContent = groundingSteps[Math.min(5, Math.floor(elapsed / 30))];
  }
  syncFocusMiniPill();
}

function endPractice(natural = false) {
  const p = state.practice;
  if (!p?.running) return;
  p.running = false;
  clearInterval(p.interval);
  p.completed = Math.min(p.duration, Math.max(0, Math.floor((Date.now() - p.startedAt) / 1000)));
  stopAmbience();
  animatePetalsTo(0.86, 400);
  if (natural) practiceTone('end');
  syncPracticeUI();
  if (p.immersive && $('practice-cancel')) $('practice-cancel').focus({ preventScroll: true });
}

async function finishPractice(saveMode) {
  // saveMode: false | 'past' | 'bound'
  const p = state.practice;
  if (!p || p.saving) return;
  if (p.running) endPractice();
  if (saveMode && p.completed > 0) {
    p.saving = true;
    ['practice-save', 'practice-save-bound', 'practice-cancel'].forEach(id => { if ($(id)) $(id).disabled = true; });
    try {
      const boundNotePrefix = p.binding ? `【${p.binding.label}】` : '';
      const combinedNote = [boundNotePrefix, p.note || ''].filter(Boolean).join(' ').slice(0, 1000);
      await api('/api/practice', {
        method: 'POST',
        body: json({
          kind: practiceModes[p.mode].kind,
          title: practiceModes[p.mode].title,
          duration_seconds: p.duration,
          completed_seconds: p.completed,
          note: combinedNote
        })
      });
      if (saveMode === 'bound' && p.binding) {
        const summaryLine = `专注推进「${p.binding.label}」${durationText(p.completed)}${p.note ? `：${p.note}` : ''}`;
        if (p.binding.type === 'action' && p.binding.goalId) {
          await api(`/api/goals/${p.binding.goalId}/reflections`, { method: 'POST', body: json({ text: summaryLine }) });
          toast('专注进展已记入目标过程记录与过去', { tone: 'success' });
        } else if (p.binding.type === 'learning' && p.binding.id) {
          const rec = state.learning.find(r => r.id === p.binding.id);
          const nextNotes = [rec?.notes || '', `- ${dateText(new Date().toISOString())} ${summaryLine}`].filter(Boolean).join('\n\n').slice(0, 4000);
          await api(`/api/learning/${encodeURIComponent(p.binding.id)}`, { method: 'PATCH', body: json({ notes: nextNotes }) });
          toast('专注进展已追加进学习笔记与过去', { tone: 'success' });
        }
      } else {
        toast('练习已记入过去', { tone: 'success' });
      }
    } catch (error) {
      p.saving = false;
      ['practice-save', 'practice-save-bound', 'practice-cancel'].forEach(id => { if ($(id)) $(id).disabled = false; });
      toast(error.message, { tone: 'error' });
      return;
    }
  }
  state.practice = null;
  stopAmbience();
  syncPracticeUI();
  $('practice-start')?.focus({ preventScroll: true });
}

function syncPracticeUI() {
  const p = state.practice;
  if (!$('practice-duration')) {
    syncImmersion();
    return;
  }
  if (!p) {
    practiceMode(state.practiceMode || 'focus');
  } else {
    const durations = practiceModes[p.mode].durations;
    $('practice-duration').replaceChildren(...durations.map(n => {
      const opt = document.createElement('option');
      opt.value = n;
      opt.textContent = (n / 60) + ' 分钟';
      opt.selected = n === p.duration;
      return opt;
    }));
    stage.querySelectorAll('#practice-modes-group [data-mode]').forEach(b => {
      const active = b.dataset.mode === p.mode;
      b.setAttribute('aria-pressed', String(active));
      b.classList.toggle('is-active', active);
    });
  }
  syncPracticeAudioUI();
  syncPracticeBindingUI();
  const hint = $('practice-hint');
  hint.hidden = !(p && !p.running && !p.completed);
  hint.textContent = hint.hidden ? '' : '练习时长不足 1 秒，未生成记录';
  $('practice-duration').disabled = !!p;
  stage.querySelectorAll('#practice-modes-group [data-mode]').forEach(b => { b.disabled = !!p; });
  ['practice-save', 'practice-save-bound', 'practice-cancel'].forEach(id => { if ($(id)) $(id).disabled = !!p?.saving; });
  $('practice-start').hidden = !!p;
  $('practice-finish').hidden = !p?.running;
  const finishedValid = Boolean(p && !p.running && p.completed > 0);
  const saveBoundBtn = $('practice-save-bound');
  if (saveBoundBtn) {
    const hasBinding = Boolean(finishedValid && p.binding);
    saveBoundBtn.hidden = !hasBinding;
    if (hasBinding) {
      saveBoundBtn.textContent = p.binding.type === 'learning' ? '追加进学习笔记' : '记入目标过程记录';
    }
  }
  $('practice-save').hidden = !finishedValid;
  $('practice-cancel').hidden = !p || p.running;
  $('practice-note-wrap').hidden = !finishedValid;
  $('practice-note').value = p?.note || '';
  $('practice-next').hidden = !finishedValid || p.mode !== 'reset';
  syncImmersion();
  if (!p || !p.running) {
    $('practice-progress').setAttribute('stroke-dashoffset', String(p ? 100 * (1 - p.completed / p.duration) : 100));
    $('breath-phase').textContent = p ? '已完成' : '准备';
    $('practice-clock').textContent = clock(p ? p.duration - p.completed : Number($('practice-duration').value));
  } else {
    updatePractice();
  }
}

/* ==========================================================================
   MODULE 3: PAST (统一沉淀资产库 + 可复用智能复盘台 + 认识自己)
   ========================================================================== */
function reviewPeriod(days) {
  const count = days === 30 ? 30 : 7;
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  start.setDate(start.getDate() - (count - 1));
  return { days: count, from: localDateValue(start), to: localDateValue(now), timezoneOffsetMinutes: now.getTimezoneOffset() };
}

function reviewQuery(range) {
  return '/api/past?from=' + encodeURIComponent(range.from) + '&to=' + encodeURIComponent(range.to) + '&tz_offset=' + encodeURIComponent(range.timezoneOffsetMinutes);
}

function localDateKey(value) {
  if (typeof value !== 'string' || !value) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const ts = dateValue(value);
  return ts ? localDateValue(new Date(ts)) : '';
}

function isWithinReview(value, range) {
  if (!range) return true;
  const date = localDateKey(value);
  return !!date && date >= range.from && date <= range.to;
}

function filterReviewSnapshot(data, range) {
  const source = data || {};
  if (!range) return source;
  const goals = (source.goals || []).map(goal => {
    const entries = (goal.entries || []).filter(entry => isWithinReview(entry.updated_at || entry.created_at, range));
    return { ...goal, entries };
  }).filter(goal => isWithinReview(goal.created_at, range) || (goal.entries || []).length > 0);
  return {
    ...source,
    chat_archives: (source.chat_archives || []).filter(item => isWithinReview(item.updated_at || item.created_at, range)),
    fragments: (source.fragments || []).filter(item => isWithinReview(item.created_at, range)),
    learning_records: (source.learning_records || []).filter(item => isWithinReview(item.updated_at || item.created_at, range)),
    practice_records: (source.practice_records || []).filter(item => isWithinReview(item.completed_at || item.created_at, range)),
    goals,
    meaning_explorations: (source.meaning_explorations || []).filter(item => isWithinReview(item.created_at, range))
  };
}

function compactHistoryContext(data, range = null) {
  return {
    ...(range ? { period: { days: range.days, from: range.from, to: range.to } } : {}),
    chat_archives: (data.chat_archives || []).slice(0, 12).map(({ title, summary, category, version, updated_at, created_at }) => ({
      title: (title || '').slice(0, 100),
      summary: (summary || '').slice(0, 260),
      category,
      version,
      updated_at: updated_at || created_at
    })),
    fragments: (data.fragments || []).slice(0, 12).map(({ text, source_role, created_at, record_kind, title }) => ({
      text: (text || '').slice(0, 500),
      source_role,
      created_at,
      record_kind,
      title: (title || '').slice(0, 180)
    })),
    learning_records: (data.learning_records || []).slice(0, 8).map(({ topic, intention, notes, status, created_at, updated_at }) => ({
      topic,
      intention: (intention || '').slice(0, 180),
      notes: (notes || '').slice(0, 300),
      status,
      created_at,
      updated_at
    })),
    practice_records: (data.practice_records || []).slice(0, 12).map(({ title, duration_seconds, completed_seconds, note, created_at, completed_at }) => ({
      title,
      duration_seconds,
      completed_seconds,
      note: (note || '').slice(0, 240),
      created_at,
      completed_at
    })),
    goals: (data.goals || []).slice(0, 6).map(({ text, motivation, status, created_at, updated_at, entries }) => ({
      text: (text || '').slice(0, 240),
      motivation: (motivation || '').slice(0, 180),
      status,
      created_at,
      updated_at,
      entries: (entries || []).slice(0, 5).map(({ kind, text: t, status: s, created_at: ca, updated_at: ua }) => ({
        kind, text: (t || '').slice(0, 260), status: s, created_at: ca, updated_at: ua
      }))
    })),
    meaning_explorations: (data.meaning_explorations || []).slice(0, 8).map(({ created_at, turn_count }) => ({ created_at, turn_count }))
  };
}

function reviewInstruction(range) {
  return `请陪用户做一次有边界的时间回看，范围是 ${range.from} 至 ${range.to}。只把下方记录当作这段时间的线索，不要把记录数量当作努力程度，也不要把没有记录解释成没有发生。第一次回应先用最多三点说明实际发生了什么，再提出一个值得继续保留或调整的方向，最后只问一个帮助用户判断的开放问题。用户回答后，先准确复述用户自己认可或不认可的部分，清楚区分事实、用户判断和你的推测。只有在用户愿意继续时，才帮助把方向整理成一个低成本、可调整的小尝试。如果用户还没有表达自己认可的方向，先请用户澄清倾向，不要替用户选方向。小尝试只是验证方向的候选，不是必须完成的任务。不要贴人格标签，不替用户决定，不擅自创建目标或行动。片段或回顾来源为 assistant 只是用户选择留存的回应，不代表用户亲口陈述或确认其中的判断。用户可以要求把你的回应留存为阶段回顾。`;
}

function reviewRecordSummary(data) {
  const goals = data.goals || [];
  const actions = goals.reduce((sum, goal) => sum + (goal.entries || []).filter(e => e.kind === 'action').length, 0);
  const reflections = goals.reduce((sum, goal) => sum + (goal.entries || []).filter(e => e.kind === 'reflection').length, 0);
  const parts = [
    ['成果卡', (data.chat_archives || []).length],
    ['片段', (data.fragments || []).length],
    ['学习', (data.learning_records || []).length],
    ['专注/练习', (data.practice_records || []).length],
    ['目标行动', actions],
    ['目标回顾', reflections],
    ['探索', (data.meaning_explorations || []).length]
  ].filter(([, count]) => count > 0).map(([label, count]) => `${label} ${count}`);
  return parts.length ? '这段时间留下了 ' + parts.join(' · ') : '这段时间还没有留下记录，可以仍然开始回看';
}

function reviewSourceRecords(data) {
  const source = data || {}, records = [];
  for (const item of (source.chat_archives || []).slice(0, 12)) {
    records.push({ kind: `成果 · ${archiveCatLabel(item.category)}`, at: item.updated_at || item.created_at, text: [item.title, item.summary].filter(Boolean).join(' — ') });
  }
  for (const item of (source.fragments || []).slice(0, 12)) {
    records.push({ kind: item.record_kind === 'review' ? '阶段回顾' : '片段', at: item.created_at, text: item.text });
  }
  for (const item of (source.learning_records || []).slice(0, 8)) {
    records.push({ kind: '学习', at: item.updated_at || item.created_at, text: [item.topic, item.notes].filter(Boolean).join(' · ') });
  }
  for (const item of (source.practice_records || []).slice(0, 12)) {
    records.push({ kind: '练习', at: item.completed_at || item.created_at, text: [item.title, item.note].filter(Boolean).join(' · ') });
  }
  for (const goal of (source.goals || []).slice(0, 6)) {
    for (const entry of (goal.entries || []).slice(0, 5)) {
      records.push({ kind: entry.kind === 'action' ? '目标行动' : '目标回顾', at: entry.updated_at || entry.created_at, text: goal.text + ' · ' + entry.text });
    }
  }
  for (const item of (source.meaning_explorations || []).slice(0, 8)) {
    records.push({ kind: '人生意义探索', at: item.created_at, text: item.turn_count ? `${item.turn_count} 轮交流` : '一段探索' });
  }
  return records.sort((a, b) => dateValue(b.at) - dateValue(a.at));
}

function renderReviewSources(data) {
  const target = $('guided-review-sources-list');
  if (!target) return;
  const records = reviewSourceRecords(data);
  const summary = target.closest('details')?.querySelector('summary');
  if (summary) summary.textContent = records.length ? `查看会带入的记录（${records.length} 条摘要）` : '查看会带入的记录（没有记录）';
  target.innerHTML = records.length
    ? records.map(item => `<li><span>${esc(item.kind)}</span><p>${esc((item.text || '').replace(/\s+/g, ' ').trim().slice(0, 180))}</p><time>${esc(dateText(item.at))}</time></li>`).join('')
    : '<li class="review-source-empty">这段时间没有可带入的记录。</li>';
}

function updatePastStats(scopedData) {
  const data = scopedData || {};
  const archivesCount = (data.chat_archives || []).length;
  const doneActions = (data.goals || []).reduce((acc, g) => acc + (g.entries || []).filter(e => e.kind === 'action' && e.status === 'done').length, 0);
  const learningCount = (data.learning_records || []).length;
  const focusMin = Math.round((data.practice_records || []).reduce((acc, p) => acc + Number(p.completed_seconds || 0), 0) / 60);
  const map = {
    'past-stat-archives': String(archivesCount),
    'past-stat-actions': String(doneActions),
    'past-stat-learning': String(learningCount),
    'past-stat-focus': `${focusMin}m`
  };
  for (const [id, val] of Object.entries(map)) {
    const el = $(id);
    if (el) rollNumber(el, val);
  }
}

function renderTimeline(filter = state.pastFilter || '全部') {
  state.pastFilter = filter;
  const target = $('past-timeline');
  if (!target) return;

  const range = state.pastDateScope === 'all' ? null : reviewPeriod(Number(state.pastDateScope));
  const data = filterReviewSnapshot(state.past || {}, range);
  updatePastStats(data);

  // Sync stat tile active state
  stage.querySelectorAll('.mod-stat-tile').forEach(tile => {
    tile.classList.toggle('is-active', tile.dataset.statFilter === filter);
  });

  const moments = [];
  for (const item of data.chat_archives || []) {
    moments.push({
      at: item.updated_at || item.created_at,
      kind: '成果',
      subKind: archiveCatLabel(item.category),
      title: item.title,
      text: item.summary || '',
      action: 'open-past-archive',
      id: item.id,
      archive: true,
      version: item.version || 1
    });
  }
  for (const item of data.fragments || []) {
    moments.push({
      at: item.created_at,
      kind: item.record_kind === 'review' ? '回顾' : item.record_kind === 'goal_closure' ? '目标' : '片段',
      title: item.title || (item.source_role === 'assistant' ? '来自回应' : item.source_role === 'user' ? '我的表达' : '随手一念'),
      text: item.text,
      id: item.id,
      fragment: true,
      review: item.record_kind === 'review'
    });
  }
  for (const item of data.learning_records || []) {
    moments.push({
      at: item.updated_at || item.created_at,
      kind: '学习',
      title: item.topic,
      text: [item.intention, item.notes].filter(Boolean).join(' · '),
      action: 'history-learning',
      id: item.id
    });
  }
  for (const item of data.practice_records || []) {
    moments.push({
      at: item.completed_at || item.created_at,
      kind: '修炼',
      title: item.title,
      text: [durationText(item.completed_seconds), item.note].filter(Boolean).join('\n')
    });
  }
  for (const goal of data.goals || []) {
    for (const item of goal.entries || []) {
      moments.push({
        at: item.updated_at || item.created_at,
        kind: '目标',
        subKind: item.kind === 'action' ? (item.status === 'done' ? '完成行动' : '目标行动') : '过程记录',
        title: goal.text,
        text: item.text,
        action: 'history-goal',
        id: goal.id
      });
    }
  }
  for (const item of data.meaning_explorations || []) {
    moments.push({
      at: item.updated_at || item.created_at,
      kind: '探索',
      title: '人生意义探索',
      text: item.turn_count ? `共 ${item.turn_count} 轮深度交流` : '',
      action: 'history-exploration',
      id: item.id
    });
  }

  moments.sort((a, b) => dateValue(b.at) - dateValue(a.at));
  const query = (state.pastSearch || '').trim().toLocaleLowerCase();
  const visible = moments.filter(item => {
    if (filter !== '全部' && item.kind !== filter) return false;
    if (!query) return true;
    const hay = `${item.title || ''} ${item.text || ''} ${item.kind || ''} ${item.subKind || ''}`.toLocaleLowerCase();
    return hay.includes(query);
  });

  if (!visible.length) {
    target.innerHTML = emptyMarkup(
      query ? `没有找到包含「${state.pastSearch}」的记录` : '这一范围内还没有记录',
      query ? '换个关键词或放宽日期范围试试。' : '聊聊中沉淀的成果卡片、完成的行动、学习笔记与随手一念都会自动汇集在这里。',
      query ? '清空搜索' : '留下一句话',
      query ? 'past-clear-search' : 'new-fragment'
    );
    return;
  }

  // Group by local day label
  const groups = new Map();
  for (const item of visible) {
    const label = dayGroupLabel(item.at);
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(item);
  }

  target.innerHTML = [...groups.entries()].map(([dayLabel, list]) => `
    <div class="past-day-group">
      <div class="past-day-label">${esc(dayLabel)}</div>
      <div class="past-day-cards">
        ${list.map(item => {
          const timeStr = dateValue(item.at)
            ? new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' }).format(new Date(dateValue(item.at)))
            : '';
          const tagCls = item.archive ? 'is-archive' : item.review ? 'is-review' : '';
          const cardCls = `past-card timeline-entry${item.fragment ? ' personal-fragment' : ''}${item.archive ? ' is-archive' : ''}${item.review ? ' is-review' : ''}`;
          return `
            <article class="${cardCls}">
              <div class="past-card-meta">
                <span class="past-kind-tag ${tagCls}">${esc(item.subKind ? `${item.kind} · ${item.subKind}` : item.kind)}${item.version > 1 ? ` v${item.version}` : ''}</span>
                <time>${esc(timeStr)}</time>
              </div>
              ${item.action
                ? `<button class="past-card-title-btn timeline-title" data-action="${esc(item.action)}" data-id="${esc(item.id)}" type="button">${esc(item.title)} →</button>`
                : `<strong class="past-card-title">${esc(item.title)}</strong>`}
              ${item.text
                ? (item.review
                  ? `<div class="review-preview" data-review-id="${esc(item.id)}"></div>`
                  : `<p class="past-card-text">${esc(item.text)}</p>`)
                : ''}
              ${(item.fragment || item.review) ? `
                <div class="past-card-actions">
                  ${item.review ? `<button class="mod-ghost-btn" data-action="copy-review" data-id="${esc(item.id)}" type="button">复制 Markdown</button><button class="mod-ghost-btn" data-action="continue-review" data-id="${esc(item.id)}" type="button">继续聊 →</button>` : ''}
                  ${item.fragment ? `<button class="mod-ghost-btn" data-action="edit-fragment" data-id="${esc(item.id)}" type="button">编辑</button><button class="mod-ghost-btn is-danger is-push-right" data-action="delete-fragment" data-id="${esc(item.id)}" type="button">删除</button>` : ''}
                </div>` : ''}
            </article>`;
        }).join('')}
      </div>
    </div>`).join('');

  for (const preview of target.querySelectorAll('[data-review-id]')) {
    const item = visible.find(record => record.id === preview.dataset.reviewId);
    if (item) window.dispatchEvent(new CustomEvent('becoming:render-markdown', { detail: { target: preview, text: item.text } }));
  }
}

async function loadReviewSnapshot(days = state.reviewDays || 7) {
  const card = $('guided-review');
  if (!card) return;
  const range = reviewPeriod(days);
  state.reviewDays = range.days;
  card.querySelectorAll('[data-action="review-period"]').forEach(button => {
    const active = Number(button.dataset.days) === range.days;
    button.setAttribute('aria-pressed', String(active));
    button.classList.toggle('is-active', active);
  });
  const periodGroup = $('review-period-group');
  const activeBtn = periodGroup?.querySelector(`[data-days="${range.days}"]`);
  if (periodGroup && activeBtn) syncSlidingIndicator(periodGroup, activeBtn, { axis: 'x' });
  const startButton = card.querySelector('[data-action="start-period-review"]');
  if (startButton) startButton.dataset.days = String(range.days);
  const summary = $('guided-review-summary');
  if (summary) summary.textContent = `${range.from} 至 ${range.to} · 读取中…`;
  try {
    const data = filterReviewSnapshot(state.past || {}, range);
    if (!card.isConnected || state.reviewDays !== range.days) return;
    state.reviewSnapshot = { data, range };
    if (summary) summary.textContent = `${range.from} 至 ${range.to} · ${reviewRecordSummary(data)}`;
    renderReviewSources(data);
  } catch {
    if (summary) summary.innerHTML = `${esc(`${range.from} 至 ${range.to} · 暂时无法读取`)} <button class="mod-ghost-btn" data-action="retry-review" type="button">重新读取</button>`;
  }
}

async function runPastReview({ days = state.reviewDays || 7, question = '', preset = null, button = null } = {}) {
  if (button?.disabled) return;
  const original = button?.innerHTML || '';
  if (button) {
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    if (button.dataset.action === 'start-period-review') button.textContent = '正在准备回看…';
  }
  try {
    const range = reviewPeriod(days);
    const data = await api(reviewQuery(range));
    state.reviewSnapshot = { data, range };
    const includeMemory = Boolean(state.reviewIncludeMemory);
    const retrievalPolicy = includeMemory
      ? {disable_memory:false,disable_understanding:false}
      : {disable_memory:true,disable_understanding:true};

    let userPrompt = question || `请带我回看 ${range.from} 至 ${range.to} 这段时间。`;
    let instruction = reviewInstruction(range);
    let label = `${range.days === 7 ? '近 7 天' : '近 30 天'}回看`;

    if (preset === 'weekly-report') {
      userPrompt = `请帮我把 ${range.from} 至 ${range.to} 的工作与成长记录整理成一份结构清晰的复盘 / 周报草稿。`;
      instruction = `请基于下方 ${range.from} 至 ${range.to} 的真实记录（含聊聊成果卡片、已完成行动、学习记录与片段），整理一份可直接复用的中文复盘草稿，分四部分：1）主要进展与产出；2）学习与关键洞察；3）仍待推进的事项；4）下阶段最值得聚焦的 1–2 个小建议。严格忠于真实记录，不夸大、不编造，最后只问一个是否需要微调的问题。`;
      label = '周期复盘草稿';
    } else if (preset === 'patterns') {
      userPrompt = `结合 ${range.from} 至 ${range.to} 的记录，帮我看看有没有反复卡住的模式或值得注意的张力。`;
      instruction = `请结合用户真实记录分析是否存在反复出现的卡点、拖延模式或内在张力。只提出至多 1–2 个有具体记录依据的观察假设，明确区分事实与推测，并请用户判断准不准；证据不足不要硬凑。不贴人格标签，不评判。`;
      label = '模式与卡点梳理';
    } else if (preset === 'ideas-to-goals') {
      userPrompt = `帮我盘点 ${range.from} 至 ${range.to} 沉淀的想法、方案卡片和笔记，挑出最值得落地的 1–2 个方向。`;
      instruction = `请梳理下方记录中的聊聊成果卡片（想法/方案/洞察/结论）、学习笔记与目标片段，识别彼此关联的主题，推荐 1–2 个当前最具备落地条件的低成本、可调整的小尝试或目标候选，说明理由和第一步，交由用户选择，不要擅自创建。`;
      label = '成果盘点与落地';
    }

    const opened = await openChat(
      userPrompt,
      true,
      { instruction, data: compactHistoryContext(data, range), ...retrievalPolicy },
      label,
      'review:' + crypto.randomUUID()
    );
    if (opened) toast('已准备好这段时间的回看', { tone: 'success' });
  } catch (error) {
    toast(error.message, { tone: 'error' });
  } finally {
    if (button?.isConnected) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
      if (original) button.innerHTML = original;
    }
  }
}

async function analyzePast(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('[type="submit"]');
  const original = button.textContent;
  if (button.disabled) return;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  button.textContent = '正在整理线索…';
  try {
    const question = $('past-analysis-question').value.trim() || '回顾这些记录，我有哪些值得注意的变化、优势或尚未解决的问题？';
    const data = await api('/api/past');
    if (!$('past-analysis-question')) return;
    state.past = data;
    const includeMemory = Boolean(state.reviewIncludeMemory);
    const retrievalPolicy = includeMemory
      ? {disable_memory:false,disable_understanding:false}
      : {disable_memory:true,disable_understanding:true};
    const opened = await openChat(
      question,
      true,
      {
        instruction: '请结合用户主动保存的历史记录（含聊聊成果卡片、学习笔记、目标记录、片段）分析当前问题。如果不同时间或场景中有可相互印证的线索，可以提出至多一两个有具体依据的潜在模式或张力，并请用户判断是否准确；如果依据不足或用户只问事实，则不必提出。说明来自什么时期或情境、哪些是观察哪些是推测。片段或回顾来源为 assistant 时是用户选择留存的回应，不代表用户亲口陈述或确认其中的判断。历史结语只代表当时的状态，不证明目标仍然存在或正在推进。不要按记录数量评分，不要把缺少记录解释为没有发生，不贴人格标签，不替用户决策。',
        data: compactHistoryContext(data),
        ...retrievalPolicy
      },
      '历史回看',
      'review:' + crypto.randomUUID()
    );
    if (opened && $('past-analysis-question')) $('past-analysis-question').value = '';
  } catch (error) {
    toast(error.message, { tone: 'error' });
  } finally {
    if (button.isConnected) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
      button.textContent = original;
    }
  }
}

function renderPast() {
  const isSelf = state.pastSubView === 'self';
  stage.innerHTML = `
    <div class="mod-canvas past-studio">
      <header class="mod-head">
        <div class="mod-head-copy">
          <span class="mod-kicker">沉淀与复盘</span>
          <h1>过去</h1>
          <p class="mod-subtitle">汇集你在聊聊里沉淀的成果卡片、完成的行动、学习笔记与随手一念，随时搜索、串联与复盘。</p>
        </div>
        <div class="mod-head-actions">
          <div class="mod-segment" id="past-subview-tabs" role="tablist" aria-label="过去子视图">
            <button type="button" role="tab" class="mod-segment-btn${!isSelf ? ' is-active' : ''}" data-action="past-subview" data-subview="timeline" aria-selected="${!isSelf}">时间线</button>
            <button type="button" role="tab" class="mod-segment-btn${isSelf ? ' is-active' : ''}" data-action="past-subview" data-subview="self" aria-selected="${isSelf}">认识自己</button>
          </div>
          <button class="mod-primary-btn" data-action="new-fragment" type="button">+ 随手一念</button>
        </div>
      </header>

      <div id="past-subview-body"></div>
    </div>`;

  const group = $('past-subview-tabs');
  const active = group?.querySelector(`[data-subview="${state.pastSubView}"]`);
  if (group && active) syncSlidingIndicator(group, active, { axis: 'x' });

  if (isSelf) renderPastSelfView();
  else renderPastTimelineView();
}

function renderPastTimelineView() {
  const body = $('past-subview-body');
  if (!body) return;
  body.innerHTML = `
    <section class="past-stats-bar" aria-label="周期足迹速览">
      <button type="button" class="mod-stat-tile" data-action="past-stat-filter" data-stat-filter="成果">
        <span class="mod-stat-value" id="past-stat-archives">0</span>
        <span class="mod-stat-label">沉淀成果卡</span>
      </button>
      <button type="button" class="mod-stat-tile" data-action="past-stat-filter" data-stat-filter="目标">
        <span class="mod-stat-value" id="past-stat-actions">0</span>
        <span class="mod-stat-label">完成目标行动</span>
      </button>
      <button type="button" class="mod-stat-tile" data-action="past-stat-filter" data-stat-filter="学习">
        <span class="mod-stat-value" id="past-stat-learning">0</span>
        <span class="mod-stat-label">学习主题更新</span>
      </button>
      <button type="button" class="mod-stat-tile" data-action="past-stat-filter" data-stat-filter="修炼">
        <span class="mod-stat-value" id="past-stat-focus">0m</span>
        <span class="mod-stat-label">专注与练习</span>
      </button>
    </section>

    <div class="past-grid" style="margin-top:20px;">
      <section class="past-timeline-col">
        <div class="past-toolbar">
          <label class="past-search-wrap">
            ${iconSvg('search')}
            <input id="past-search-input" type="search" maxlength="100" value="${esc(state.pastSearch)}" placeholder="搜索成果卡、笔记、行动或片段…">
          </label>
          <div class="mod-segment" id="past-date-scope" role="group" aria-label="日期范围">
            ${[['7', '近 7 天'], ['30', '近 30 天'], ['all', '全部']].map(([val, lbl]) => `
              <button type="button" class="mod-segment-btn${state.pastDateScope === val ? ' is-active' : ''}" data-action="past-date-scope" data-scope="${val}" aria-pressed="${state.pastDateScope === val}">${lbl}</button>
            `).join('')}
          </div>
        </div>

        <div class="past-filter-chips" role="group" aria-label="分类筛选">
          ${['全部', '成果', '回顾', '片段', '学习', '目标', '修炼', '探索'].map(item => `
            <button type="button" class="mod-filter-chip" data-action="filter-past" data-filter="${item}" aria-pressed="${item === (state.pastFilter || '全部')}">${item}</button>
          `).join('')}
        </div>

        <div id="past-timeline" class="past-timeline-list">${loadingMarkup('正在整理过去的记录…')}</div>
      </section>

      <aside class="past-review-studio guided-review" id="guided-review">
        <span class="mod-kicker">AI 周期复盘台</span>
        <h2>近段时间回看</h2>
        <p class="past-review-summary" id="guided-review-summary">准备读取记录…</p>

        <div class="mod-segment review-periods" id="review-period-group" role="group" aria-label="回看时间范围">
          <button type="button" class="mod-segment-btn${state.reviewDays === 7 ? ' is-active' : ''}" data-action="review-period" data-days="7" aria-pressed="${state.reviewDays === 7}">近 7 天</button>
          <button type="button" class="mod-segment-btn${state.reviewDays === 30 ? ' is-active' : ''}" data-action="review-period" data-days="30" aria-pressed="${state.reviewDays === 30}">近 30 天</button>
        </div>

        <details class="guided-review-sources" id="guided-review-details">
          <summary>查看会带入的记录</summary>
          <ul id="guided-review-sources-list"><li class="review-source-empty">准备读取记录…</li></ul>
        </details>

        <div class="past-preset-list">
          <button type="button" class="mod-preset-btn" data-action="past-preset" data-preset="weekly-report">
            <span class="mod-preset-copy"><strong>生成周期复盘 / 周报草稿</strong><small>汇总产出、学习与下周聚焦建议</small></span>
            <span aria-hidden="true">→</span>
          </button>
          <button type="button" class="mod-preset-btn" data-action="past-preset" data-preset="patterns">
            <span class="mod-preset-copy"><strong>梳理反复卡住的模式</strong><small>找出潜在张力与可调整的小切入点</small></span>
            <span aria-hidden="true">→</span>
          </button>
          <button type="button" class="mod-preset-btn" data-action="past-preset" data-preset="ideas-to-goals">
            <span class="mod-preset-copy"><strong>盘点想法与方案卡片</strong><small>挑出最值得落地的 1–2 个方向</small></span>
            <span aria-hidden="true">→</span>
          </button>
        </div>

        <button class="mod-primary-btn" style="width:100%;" data-action="start-period-review" data-days="${state.reviewDays}" type="button">开始这次回看 →</button>

        <label class="past-memory-toggle">
          <input type="checkbox" id="past-include-memory" ${state.reviewIncludeMemory ? 'checked' : ''}>
          <span>同时结合长期个人理解与记忆（跨周期对比）</span>
        </label>

        <form id="past-analysis-form" class="past-freeform">
          <textarea id="past-analysis-question" rows="3" maxlength="1000" aria-label="历史回看问题" placeholder="或者自由提问：想从这些历史里看清什么？"></textarea>
          <button class="mod-btn" type="submit">分析线索 →</button>
        </form>

        <small class="past-review-footnote">默认只把选定日期内的记录作为历史资料，不会自动带入其他历史记忆。回应可以留存为阶段回顾。</small>
      </aside>
    </div>`;

  const dateGroup = $('past-date-scope');
  const activeScopeBtn = dateGroup?.querySelector(`[data-scope="${state.pastDateScope}"]`);
  if (dateGroup && activeScopeBtn) syncSlidingIndicator(dateGroup, activeScopeBtn, { axis: 'x' });
  enhanceDetails($('guided-review-details'));

  $('past-analysis-form').addEventListener('submit', analyzePast);
  let pastSearchTimer = 0;
  $('past-search-input').addEventListener('input', event => {
    state.pastSearch = event.target.value;
    clearTimeout(pastSearchTimer);
    pastSearchTimer = setTimeout(() => renderTimeline(state.pastFilter), 160);
  });
  $('past-include-memory').addEventListener('change', event => {
    state.reviewIncludeMemory = event.target.checked;
  });

  void loadPastData();
}

async function loadPastData() {
  try {
    state.past = await api('/api/past');
    if (!$('past-timeline')) return;
    renderTimeline(state.pastFilter);
    void loadReviewSnapshot(state.reviewDays || 7);
  } catch (error) {
    if ($('past-timeline')) $('past-timeline').innerHTML = errorMarkup(error.message, 'retry-past');
    if ($('guided-review-summary')) $('guided-review-summary').textContent = '记录加载失败，请重试。';
    if ($('guided-review-sources-list')) $('guided-review-sources-list').innerHTML = '';
  }
}

async function refreshFragments() {
  if (!$('past-timeline')) return;
  try {
    const { records } = await api('/api/fragments');
    if (!$('past-timeline')) return;
    state.past = { ...(state.past || {}), fragments: records };
    renderTimeline(state.pastFilter);
    if ($('guided-review')) void loadReviewSnapshot(state.reviewDays || 7);
  } catch (error) {
    toast(error.message, { tone: 'error' });
  }
}

async function deleteFragment(id) {
  const ok = await confirmDialog({
    title: '删除这条留存记录？',
    description: '原始对话和目标不会因此删除，但这条留存记录将无法恢复。',
    confirmLabel: '删除',
    danger: true
  });
  if (!ok) return;
  try {
    await api('/api/fragments/' + encodeURIComponent(id), { method: 'DELETE' });
    await refreshFragments();
    toast('记录已删除');
  } catch (error) {
    toast(error.message, { tone: 'error' });
  }
}

/* ---------- Past Sub-view: Self Understanding + Long Memories ---------- */
function renderPastSelfView() {
  const body = $('past-subview-body');
  if (!body) return;
  body.innerHTML = `
    <div class="past-self-grid">
      <section class="mod-section">
        <div class="mod-section-bar">
          <div class="mod-section-title-group">
            <h2>我对自己的动态理解</h2>
            <span class="mod-section-note">基于过往真实表达整理，每条都可认同、修订或删除</span>
          </div>
        </div>
        <div id="self-claims" style="display:grid;gap:12px;" aria-live="polite">${loadingMarkup('正在读取个人理解…')}</div>
      </section>

      <aside class="mod-section">
        <div class="mod-panel">
          <h2 style="font-size:17px;">从新视角聊聊自己</h2>
          <div class="self-prompts-list">
            <button class="mod-preset-btn" data-action="meaning" type="button"><span class="mod-preset-copy"><strong>人生意义探索</strong><small>四阶段深度梳理，生成专属《个人意义设计手册》</small></span><span>→</span></button>
            <button class="mod-preset-btn" data-action="prompt" data-prompt="我想聊聊自己的性格特点和行为模式。" type="button"><span class="mod-preset-copy"><strong>性格与行为模式</strong><small>结合过往经历聊聊习惯与反应</small></span><span>→</span></button>
            <button class="mod-preset-btn" data-action="prompt" data-prompt="我想梳理自己的优势、兴趣和擅长的事情。" type="button"><span class="mod-preset-copy"><strong>优势与兴趣</strong><small>盘点做起来顺手又有能量的事</small></span><span>→</span></button>
            <button class="mod-preset-btn" data-action="prompt" data-prompt="你觉得我最近的状态怎么样？" type="button"><span class="mod-preset-copy"><strong>最近的自己</strong><small>轻声聊聊近况与精力变化</small></span><span>→</span></button>
          </div>
        </div>

        <div class="mod-panel">
          <div class="mod-section-bar">
            <h2 style="font-size:17px;">已记住的长期背景</h2>
            <span class="mod-count-pill" id="memory-count-pill">0</span>
          </div>
          <div id="self-memories" class="memory-list">${loadingMarkup('正在读取长期记忆…')}</div>
        </div>
      </aside>
    </div>`;
  void loadSelfClaims();
  void loadSelfMemories();
}

async function loadSelfClaims() {
  const list = $('self-claims');
  if (!list) return;
  try {
    const { enabled, claims = [] } = await api('/api/self-understanding');
    if (!list.isConnected) return;
    state.claims = claims;
    if (!enabled) {
      list.innerHTML = emptyMarkup('个人理解尚未启用', '开启个人理解后，智能体会在自然交流中温和整理有证据的自我理解。');
      return;
    }
    const basis = {
      explicit_statement: '你的明确表达',
      self_interpretation: '你的自我理解',
      ai_inference: '推测 · 待确认',
      repeated_expression: '多次表达',
      reported_outcome: '你记录的经历'
    };
    list.innerHTML = claims.length
      ? claims.map(claim => `
          <article class="self-claim-card self-claim" data-claim-id="${esc(claim.claim_id)}">
            <div class="self-claim-head">
              <span class="past-kind-tag">${esc(claim.status === 'disputed' ? '存在不同线索' : claim.user_validation === 'confirmed' ? '你已认同' : basis[claim.basis] || '待确认')}</span>
            </div>
            <p class="self-claim-text claim-content">${esc(claim.content)}</p>
            ${(claim.evidence || []).map(e => `<blockquote>${esc(e.quote)}<small>${dateText(e.recorded_at)}</small></blockquote>`).join('')}
            <div class="self-claim-footer claim-actions">
              ${claim.user_validation === 'confirmed' ? '' : `<button class="mod-ghost-btn" data-action="claim-confirm" data-claim="${esc(claim.claim_id)}" type="button">认同</button>`}
              <button class="mod-ghost-btn" data-action="claim-revise" data-claim="${esc(claim.claim_id)}" type="button">修订</button>
              <button class="mod-ghost-btn" data-action="claim-reject" data-claim="${esc(claim.claim_id)}" type="button">不准确</button>
              <button class="mod-ghost-btn is-danger" data-action="claim-delete" data-claim="${esc(claim.claim_id)}" type="button">删除</button>
            </div>
          </article>`).join('')
      : emptyMarkup('尚无已形成的个人理解', '在日常聊聊里多交流你的真实想法与经历，有充分依据的理解会自动呈现在这里。');
  } catch (error) {
    if (list.isConnected) list.innerHTML = errorMarkup(error.message, 'retry-self', '重新读取个人理解');
  }
}

async function loadSelfMemories() {
  const list = $('self-memories');
  if (!list) return;
  try {
    const { memories = [] } = await api('/api/memories');
    if (!list.isConnected) return;
    const active = memories.filter(m => m.active !== 0);
    state.memories = active;
    const pill = $('memory-count-pill');
    if (pill) rollNumber(pill, String(active.length));
    list.innerHTML = active.length
      ? active.slice(0, 40).map(m => `
          <div class="memory-row">
            <div class="memory-row-top">
              <span class="past-kind-tag">${esc(memoryCatLabel(m.category))}</span>
              <span>${esc(m.key || '')}</span>
            </div>
            <p>${esc(m.quote || '')}</p>
          </div>`).join('')
      : '<p class="mod-section-note">暂无长期背景记忆，随对话积累将自动展示在这里。</p>';
  } catch {
    if (list.isConnected) list.innerHTML = '<p class="mod-section-note">暂时无法读取长期记忆。</p>';
  }
}

async function reviewClaim(claim, action, content, button = null) {
  if (button) button.disabled = true;
  try {
    await api('/api/self-understanding/' + encodeURIComponent(claim.claim_id), {
      method: 'PATCH',
      body: json({ version: claim.version, action, ...(content === undefined ? {} : { content }) })
    });
    await loadSelfClaims();
    toast(action === 'confirm' ? '已标记为认同' : action === 'reject' ? '已标记为不准确' : action === 'delete' ? '已删除该条理解' : '已更新理解');
    return true;
  } catch (error) {
    toast(error.message, { tone: 'error' });
    await loadSelfClaims();
    return false;
  } finally {
    if (button?.isConnected) button.disabled = false;
  }
}

async function claimAction(button, action) {
  const claim = (state.claims || []).find(item => item.claim_id === button.dataset.claim);
  if (!claim) return;
  if (action === 'delete') {
    const ok = await confirmDialog({
      title: '删除这条个人理解？',
      description: '原始对话仍会保留，未来可能根据新的表达重新形成理解。',
      confirmLabel: '确认删除',
      danger: true
    });
    if (!ok) return;
  }
  if (action !== 'revise') {
    void reviewClaim(claim, action, undefined, button);
    return;
  }
  const dialog = $('record-edit-dialog'), form = $('record-edit-form'), input = $('record-edit-text');
  input.value = claim.content;
  input.dataset.initialValue = claim.content;
  input.maxLength = 500;
  dialog.querySelector('h2').textContent = '修订个人理解';
  openDialog(dialog, { checkDirty: () => input.value !== (input.dataset.initialValue ?? '') });
  input.focus();
  form.onsubmit = async event => {
    event.preventDefault();
    const content = input.value.trim();
    if (!content) return;
    const submit = form.querySelector('[type=submit]');
    submit.disabled = true;
    try {
      if (await reviewClaim(claim, 'revise', content)) {
        input.dataset.initialValue = input.value;
        await closeDialog(dialog, { checkDirty: () => false });
      }
    } finally {
      submit.disabled = false;
    }
  };
}

/* ==========================================================================
   GLOBAL INTERACTION HANDLERS
   ========================================================================== */
function findNextActionById(id) {
  const numId = Number(id);
  return state.futureOverview?.nextActions?.find(a => Number(a.id) === numId)
    || state.nowOverview?.nextActions?.find(a => Number(a.id) === numId)
    || null;
}

async function patchNextActionGlobal(id, patch, { undoPatch = null, message = '已更新', checkbox = null, row = null, prevChecked = null } = {}) {
  const numId = Number(id);
  if (checkbox) checkbox.disabled = true;
  try {
    await api('/api/goals/items/' + numId, { method: 'PATCH', body: json(patch) });
    if (state.section === 'future') await loadFutureOverview({ silent: true });
    else if (state.section === 'now') await loadNowTodayFocus();
    if (undoPatch) {
      toast(message, {
        duration: 5000,
        actionLabel: '撤销',
        onAction: () => void patchNextActionGlobal(numId, undoPatch, { message: '已撤销' })
      });
    } else {
      toast(message);
    }
  } catch (error) {
    if (checkbox && prevChecked !== null) checkbox.checked = prevChecked;
    if (row && prevChecked !== null) row.classList.toggle('is-done', prevChecked);
    toast(error.message, { tone: 'error' });
  } finally {
    if (checkbox && checkbox.isConnected) checkbox.disabled = false;
  }
}

stage.addEventListener('pointerover', event => {
  const row = event.target.closest('.goal-row');
  if (row) setCompassHighlight(row.dataset.dimension);
});
stage.addEventListener('pointerout', event => {
  const row = event.target.closest('.goal-row');
  if (row && !row.contains(event.relatedTarget)) setCompassHighlight(null);
});
stage.addEventListener('focusin', event => {
  const row = event.target.closest('.goal-row');
  if (row) setCompassHighlight(row.dataset.dimension);
});
stage.addEventListener('focusout', event => {
  const row = event.target.closest('.goal-row');
  if (row && !row.contains(event.relatedTarget)) setCompassHighlight(null);
});
stage.addEventListener('keydown', event => {
  if (event.target.matches('.compass-vertex') && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault();
    event.target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  }
  if (event.key === 'Escape' && state.practice?.immersive) {
    event.preventDefault();
    setImmersion(false);
  }
});

stage.addEventListener('submit', async event => {
  const quickForm = event.target.closest('.goal-quick-step-form');
  if (!quickForm) return;
  event.preventDefault();
  const goalId = Number(quickForm.dataset.goalId);
  const text = quickForm.elements.text.value.trim();
  const dueDate = quickForm.elements.due_date?.value || '';
  if (!text || !goalId) return;
  const submit = quickForm.querySelector('[type="submit"]');
  if (submit) submit.disabled = true;
  try {
    await api(`/api/goals/${goalId}/actions`, {
      method: 'POST',
      body: json({ text, ...(dueDate ? { due_date: dueDate } : {}) })
    });
    quickForm.reset();
    const drawer = $(`quick-step-drawer-${goalId}`);
    if (drawer) smoothToggle(drawer, false);
    await loadFutureOverview({ silent: true });
    toast('已添加下一步行动', { tone: 'success' });
  } catch (error) {
    toast(error.message, { tone: 'error' });
  } finally {
    if (submit) submit.disabled = false;
  }
});

stage.addEventListener('click', event => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const action = button.dataset.action;
  const id = Number(button.dataset.id);

  // First-run & global
  if (action === 'first-run-explore') {
    window.dispatchEvent(new Event('becoming:start-exploration'));
  } else if (action === 'first-run-chat') {
    completeFirstRun();
    void openChat();
  } else if (action === 'first-run-dismiss') {
    completeFirstRun();
    button.closest('.first-run-intro')?.remove();
  } else if (action === 'meaning') {
    window.dispatchEvent(new Event('becoming:open-explorations'));
  } else if (action === 'self') {
    void showSection('past', { subView: 'self' });
  }

  // Future actions
  else if (action === 'future-tab') {
    const nextTab = button.dataset.tab === 'monitors' ? 'monitors' : 'next';
    if (nextTab === state.futureTab) return;
    state.futureTab = nextTab;
    stage.querySelectorAll('#future-next-tabs [data-tab]').forEach(b => {
      const active = b.dataset.tab === nextTab;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-selected', String(active));
    });
    syncFutureSegmentIndicator();
    renderFutureNextPane();
  } else if (action === 'future-draft-close') {
    state.futureDraft = null;
    renderFutureDraftCard();
  } else if (action === 'future-draft-discuss') {
    const draft = state.futureDraft;
    if (!draft) return;
    const prompt = `我在「未来」里想到一件事：「${draft.originalInput}」，想和你一起推演它的真实画面和可行路径。`;
    void openChat(prompt, true, {
      instruction: '用户正在规划或畅想一个未来方向。请帮用户看清背后的真实期待、现实约束，并给出一个具体、低压力的起步视角。',
      data: { draft_title: draft.title, original_input: draft.originalInput }
    }, '未来推演');
  } else if (action === 'future-draft-open-schedule') {
    const draft = state.futureDraft;
    window.dispatchEvent(new CustomEvent('becoming:open-schedule', {
      detail: {
        mode: 'create',
        title: draft?.monitor?.name || draft?.title || '',
        prompt: draft?.monitor?.prompt || draft?.originalInput || '',
        notify_mode: 'on_change',
        schedule_kind: 'daily'
      }
    }));
  } else if (action === 'future-new-monitor') {
    window.dispatchEvent(new CustomEvent('becoming:open-schedule', {
      detail: { mode: 'create', notify_mode: 'on_change', schedule_kind: 'daily' }
    }));
  } else if (action === 'monitor-manage') {
    window.dispatchEvent(new CustomEvent('becoming:open-schedule', {
      detail: { mode: 'list', taskId: button.dataset.id }
    }));
  } else if (action === 'monitor-run') {
    const taskId = button.dataset.id;
    if (!taskId || button.disabled) return;
    const orig = button.textContent;
    button.disabled = true;
    button.textContent = '检查中…';
    api(`/api/scheduled-tasks/${encodeURIComponent(taskId)}/run`, { method: 'POST', body: '{}' })
      .then(async res => {
        toast(res?.run?.push_summary || (res?.run?.status === 'success' ? '监听检查完成' : '检查失败'));
        await loadFutureOverview({ silent: true });
      })
      .catch(err => toast(err.message, { tone: 'error' }))
      .finally(() => {
        if (button.isConnected) { button.disabled = false; button.textContent = orig; }
      });
  } else if (action === 'action-pin-today') {
    const item = findNextActionById(id);
    if (!item) return;
    const nextPinned = !item.pinned_today;
    void patchNextActionGlobal(id, { pinned_today: nextPinned }, {
      undoPatch: { pinned_today: !nextPinned },
      message: nextPinned ? '已加入「现在」的今日焦点' : '已移出今日焦点'
    });
  } else if (action === 'action-snooze') {
    const item = findNextActionById(id);
    if (!item) return;
    const prevDate = item.due_date || null;
    const nextDate = addDaysToDateStr(prevDate, 3);
    void patchNextActionGlobal(id, { due_date: nextDate }, {
      undoPatch: { due_date: prevDate },
      message: `已顺延至 ${nextDate.slice(5)}`
    });
  } else if (action === 'action-remind') {
    const item = findNextActionById(id);
    if (!item) return;
    window.dispatchEvent(new CustomEvent('becoming:open-schedule', {
      detail: {
        mode: 'create',
        title: `提醒：${item.text.slice(0, 36)}`,
        prompt: `提醒我推进目标「${item.goal_title || item.goal_text || ''}」的这一步：${item.text}。顺便帮我确认有没有卡点。`,
        notify_mode: 'always',
        schedule_kind: 'once'
      }
    }));
  } else if (action === 'action-chat' || action === 'today-focus-chat') {
    const item = findNextActionById(id);
    if (!item) return;
    void openChat(
      `我正在推进「${item.text}」（属于目标：${item.goal_title || item.goal_text || '当前目标'}），有点卡住了，帮我拆解一下最容易开始的切入点。`,
      true,
      {
        instruction: '用户正在推进一个具体的下一步行动并寻求破局。请直接切中可能的阻力，给出一个 10–15 分钟就能完成的超小切入动作，避免长篇大道理。',
        data: { goal: item.goal_title || item.goal_text || '', action: item.text, due_date: item.due_date || null }
      },
      item.text.slice(0, 20),
      item.goal_id ? `goal:${item.goal_id}` : null
    );
  } else if (action === 'goal-quick-step-toggle') {
    const drawer = $(`quick-step-drawer-${id}`);
    if (!drawer) return;
    const opening = drawer.hidden;
    smoothToggle(drawer, opening);
    if (opening) drawer.querySelector('input[name="text"]')?.focus({ preventScroll: true });
  } else if (action === 'goal-quick-step-close') {
    const drawer = $(`quick-step-drawer-${id}`);
    if (drawer) smoothToggle(drawer, false);
  } else if (action === 'new-goal' || action === 'new-learning') {
    const form = $(action === 'new-goal' ? 'goal-create-form' : 'learning-create-form');
    if (form) {
      form.hidden = false;
      form._triggerButton = button;
      button.hidden = true;
      form.querySelector('input')?.focus();
    }
  } else if (action === 'cancel-create') {
    cancelCreate(button.closest('form'));
  } else if (action === 'compass-toggle') {
    const editor = $('compass-editor');
    if (!editor) return;
    const opening = editor.hidden;
    smoothToggle(editor, opening);
    button.setAttribute('aria-expanded', String(opening));
  } else if (action === 'compass-select') {
    state.compassSelected = id;
    const editor = $('compass-editor');
    if (editor && editor.hidden) smoothToggle(editor, true);
    stage.querySelector('[data-action="compass-toggle"]')?.setAttribute('aria-expanded', 'true');
    stage.querySelectorAll('.compass-dim-chip').forEach(chip => chip.classList.toggle('is-selected', Number(chip.dataset.id) === id));
    renderCompassChart();
    renderCompassEditor();
  } else if (action === 'open-goal') {
    void renderGoalDetail(id);
  } else if (action === 'goal-back') {
    backTo('future');
  } else if (action === 'retry-goals') {
    void loadFutureOverview();
  } else if (action === 'edit-item') {
    editGoalItem(id);
  } else if (action === 'delete-item') {
    void deleteGoalItem(id);
  } else if (action === 'detail-pin-today') {
    const item = state.selectedGoal?.items?.find(i => i.id === id);
    if (!item) return;
    const nextPinned = !item.pinned_today;
    void updateGoalItem(id, { pinned_today: nextPinned }, {
      undoPayload: { pinned_today: !nextPinned },
      undoMessage: nextPinned ? '已放进今日焦点' : '已移出今日焦点'
    });
  } else if (action === 'goal-ai' && state.selectedGoal) {
    void openChat(
      '我想和你聊聊这个目标：' + state.selectedGoal.text,
      true,
      {
        instruction: '请结合与当前问题相关的长期了解，先讨论目标背后的真实期待、现实约束和可行路径。如果用户在探索反复出现的困惑，且不同情境有相互印证的依据，可以提出一两个有限的模式假设，交由用户判断；证据不足则不推断。不要默认生成严格任务清单，先交流，等用户需要时再规划。',
        data: {
          goal: state.selectedGoal.text,
          motivation: state.selectedGoal.motivation || '',
          status: state.selectedGoal.status,
          items: (state.selectedGoal.items || []).map(({ kind, text, status }) => ({ kind, text: String(text || '').slice(0, 500), status })).slice(0, 16)
        }
      },
      state.selectedGoal.text,
      'goal:' + state.selectedGoal.id
    );
  } else if (action === 'goal-delete' && state.selectedGoal) {
    void deleteGoal(state.selectedGoal.id);
  } else if (action === 'skip-conclusion') {
    collapseConclusion();
  } else if (action === 'show-conclusion') {
    syncGoalConclusion(true);
  }

  // Now actions
  else if (action === 'go-future-pick') {
    void showSection('future');
  } else if (action === 'retry-today-focus') {
    void loadNowTodayFocus();
  } else if (action === 'today-focus-unpin') {
    void patchNextActionGlobal(id, { pinned_today: false }, {
      undoPatch: { pinned_today: true },
      message: '已移出今日焦点'
    });
  } else if (action === 'today-focus-start-timer') {
    const item = findNextActionById(id);
    if (!item) return;
    if (state.practice) {
      toast('当前已有专注在进行中');
      return;
    }
    state.practiceBinding = { type: 'action', id: item.id, goalId: item.goal_id, label: item.text };
    practiceMode('focus');
    if ($('practice-duration')) $('practice-duration').value = '1500';
    syncPracticeBindingUI();
    renderTodayFocusList();
    startPractice();
  } else if (action === 'learning-bind-focus') {
    const rec = state.learning.find(r => r.id === button.dataset.id);
    if (!rec) return;
    state.practiceBinding = { type: 'learning', id: rec.id, label: rec.topic };
    state.practiceMode = 'focus';
    void showSection('now').then(() => {
      if (!state.practice && $('practice-duration')) {
        $('practice-duration').value = '1500';
        startPractice();
      }
    });
  } else if (action === 'practice-unbind') {
    state.practiceBinding = null;
    if (state.practice) state.practice.binding = null;
    syncPracticeBindingUI();
    renderTodayFocusList();
  } else if (action === 'open-learning') {
    renderLearningDetail(button.dataset.id);
  } else if (action === 'learning-back') {
    const form = stage.querySelector('.learning-update-form');
    if (form) {
      button.disabled = true;
      void saveLearning(form).then(record => {
        if (record) backTo('now');
        else if (button.isConnected) button.disabled = false;
      });
    } else backTo('now');
  } else if (action === 'retry-learning') {
    void loadLearning();
  } else if (action === 'notes-edit' || action === 'notes-read') {
    setNotesMode(action === 'notes-read');
  } else if (action === 'continue-learning') {
    void continueLearning(button.dataset.id);
  } else if (action === 'learning-delete') {
    void deleteLearning();
  } else if (action === 'daily-discovery') {
    void startDailyDiscovery(button);
  } else if (action === 'emotion-paper') {
    renderEmotionPaper();
  } else if (action === 'emotion-back') {
    void showSection('now');
  } else if (action === 'emotion-release') {
    sessionStorage.removeItem(EMOTION_DRAFT_KEY);
    state.emotionPaperOpen = false;
    void showSection('now');
  } else if (action === 'emotion-save' || action === 'emotion-chat') {
    const text = emotionPaperText();
    if (!text) {
      toast('可以先写下一点感受');
      return;
    }
    if (action === 'emotion-save') {
      sessionStorage.removeItem(EMOTION_DRAFT_KEY);
      window.dispatchEvent(new CustomEvent('becoming:edit-fragment', { detail: { text: '情绪拆解\n\n' + text } }));
    } else {
      sessionStorage.removeItem(EMOTION_DRAFT_KEY);
      void openChat('我想和你聊聊这些想法。\n\n' + text, true);
    }
  } else if (action === 'practice-start') {
    startPractice();
  } else if (action === 'practice-mode') {
    practiceMode(button.dataset.mode);
  } else if (action === 'practice-finish') {
    endPractice();
  } else if (action === 'practice-minimize') {
    setImmersion(false);
  } else if (action === 'practice-reopen') {
    setImmersion(true);
  } else if (action === 'practice-next') {
    void finishPractice(false).then(() => {
      if (state.practice || !$('practice-duration')) return;
      practiceMode('focus');
      $('practice-duration').value = '900';
      startPractice();
    });
  } else if (action === 'practice-save') {
    void finishPractice('past');
  } else if (action === 'practice-save-bound') {
    void finishPractice('bound');
  } else if (action === 'practice-cancel') {
    void finishPractice(false);
  }

  // Past actions
  else if (action === 'past-subview') {
    const next = button.dataset.subview === 'self' ? 'self' : 'timeline';
    if (next === state.pastSubView) return;
    state.pastSubView = next;
    stage.querySelectorAll('#past-subview-tabs [data-subview]').forEach(b => {
      const active = b.dataset.subview === next;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-selected', String(active));
    });
    const group = $('past-subview-tabs');
    if (group) syncSlidingIndicator(group, button, { axis: 'x' });
    if (next === 'self') renderPastSelfView();
    else renderPastTimelineView();
  } else if (action === 'past-date-scope') {
    const scope = button.dataset.scope || 'all';
    state.pastDateScope = scope;
    stage.querySelectorAll('#past-date-scope [data-scope]').forEach(b => {
      const active = b.dataset.scope === scope;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    const group = $('past-date-scope');
    if (group) syncSlidingIndicator(group, button, { axis: 'x' });
    renderTimeline(state.pastFilter);
  } else if (action === 'past-stat-filter') {
    const targetFilter = button.dataset.statFilter || '全部';
    const nextFilter = state.pastFilter === targetFilter ? '全部' : targetFilter;
    stage.querySelectorAll('[data-filter]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.filter === nextFilter)));
    renderTimeline(nextFilter);
  } else if (action === 'filter-past') {
    stage.querySelectorAll('[data-filter]').forEach(b => b.setAttribute('aria-pressed', String(b === button)));
    renderTimeline(button.dataset.filter);
  } else if (action === 'past-clear-search') {
    state.pastSearch = '';
    if ($('past-search-input')) $('past-search-input').value = '';
    renderTimeline(state.pastFilter);
  } else if (action === 'open-past-archive') {
    window.dispatchEvent(new CustomEvent('becoming:open-archive', { detail: { id: button.dataset.id } }));
  } else if (action === 'copy-review') {
    const frag = state.past?.fragments?.find(f => f.id === button.dataset.id);
    if (!frag) return;
    navigator.clipboard?.writeText(frag.text)
      .then(() => toast('已复制阶段回顾 Markdown', { tone: 'success' }))
      .catch(() => toast('当前环境无法访问剪贴板', { tone: 'error' }));
  } else if (action === 'continue-review') {
    const frag = state.past?.fragments?.find(f => f.id === button.dataset.id);
    if (!frag) return;
    void openChat('我想沿着之前保存的这份阶段回顾继续聊聊下一步。', true, {
      instruction: '用户希望沿着之前保存的一份阶段回顾继续深化探讨。请简短承接其中的核心方向，问一个聚焦当下可执行性的问题。',
      data: { saved_review: frag.text.slice(0, 3000), created_at: frag.created_at }
    }, '延续阶段回顾');
  } else if (action === 'review-period') {
    void loadReviewSnapshot(Number(button.dataset.days));
  } else if (action === 'start-period-review') {
    void runPastReview({ days: Number(button.dataset.days), button });
  } else if (action === 'past-preset') {
    void runPastReview({ days: state.reviewDays || 7, preset: button.dataset.preset, button });
  } else if (action === 'retry-past') {
    renderPast();
  } else if (action === 'retry-review') {
    void loadReviewSnapshot(state.reviewDays || 7);
  } else if (action === 'retry-self') {
    void loadSelfClaims();
  } else if (action.startsWith('claim-')) {
    void claimAction(button, action.slice(6));
  } else if (action === 'new-fragment') {
    window.dispatchEvent(new CustomEvent('becoming:edit-fragment', { detail: {} }));
  } else if (action === 'edit-fragment') {
    const fragment = state.past?.fragments?.find(item => item.id === button.dataset.id);
    if (fragment) window.dispatchEvent(new CustomEvent('becoming:edit-fragment', { detail: fragment }));
  } else if (action === 'delete-fragment') {
    void deleteFragment(button.dataset.id);
  } else if (action === 'history-goal') {
    state.returnTo = 'past';
    void renderGoalDetail(id);
  } else if (action === 'history-learning') {
    const record = state.past?.learning_records?.find(r => r.id === button.dataset.id);
    if (record) {
      state.returnTo = 'past';
      state.learning = [record, ...state.learning.filter(x => x.id !== record.id)];
      renderLearningDetail(record.id);
    }
  } else if (action === 'history-exploration') {
    sessionStorage.setItem('becoming-exploration-return', 'past');
    window.dispatchEvent(new CustomEvent('becoming:open-exploration', { detail: { id: button.dataset.id, returnTo: 'past' } }));
  } else if (action === 'prompt') {
    void openChat(
      button.dataset.prompt,
      true,
      null,
      '认识自己',
      'self:' + (button.dataset.prompt.includes('性格') ? 'patterns' : button.dataset.prompt.includes('优势') ? 'strengths' : 'recent')
    );
  }
});

stage.addEventListener('input', event => {
  if (event.target.id === 'practice-note' && state.practice) {
    state.practice.note = event.target.value;
  }
});

stage.addEventListener('change', event => {
  const target = event.target;
  if (target.id === 'goal-status' && state.selectedGoal) {
    void updateGoalItem(state.selectedGoal.id, { status: target.value });
  } else if (target.matches('[data-action="toggle-action"]')) {
    const id = Number(target.dataset.id);
    const nextStatus = target.checked ? 'done' : 'pending';
    void updateGoalItem(id, { status: nextStatus }, {
      undoPayload: { status: target.checked ? 'pending' : 'done' },
      undoMessage: target.checked ? '已完成这一步' : '已恢复为待开始'
    });
  } else if (target.matches('[data-action="future-action-toggle"]') || target.matches('[data-action="today-focus-toggle"]')) {
    const id = Number(target.dataset.id);
    const checked = target.checked;
    const row = target.closest('.next-action-row, .today-focus-row');
    if (row) row.classList.toggle('is-done', checked);
    void patchNextActionGlobal(id, { status: checked ? 'done' : 'pending' }, {
      undoPatch: { status: checked ? 'pending' : 'done' },
      message: checked ? '已完成这一步' : '已恢复待办',
      checkbox: target,
      row,
      prevChecked: !checked
    });
  } else if (target.id === 'practice-sound') {
    localStorage.setItem('becoming-practice-sound', target.checked ? 'on' : 'off');
    if (target.checked) void enablePracticeAudio().then(ready => { if (ready) startAmbience(); });
    else {
      stopAmbience();
      if (practiceAudio && practiceVolume) practiceVolume.gain.setValueAtTime(0, practiceAudio.currentTime);
    }
    syncPracticeAudioUI();
  } else if (target.id === 'practice-pattern') {
    localStorage.setItem('becoming-practice-pattern', target.value);
  } else if (target.id === 'practice-ambience') {
    localStorage.setItem('becoming-practice-ambience', target.value);
    if (state.practice?.running) void enablePracticeAudio().then(ready => { if (ready) startAmbience(); });
  } else if (target.id === 'practice-rhythm') {
    localStorage.setItem('becoming-practice-rhythm', target.checked ? 'on' : 'off');
  } else if (target.id === 'practice-duration' && !state.practice?.running) {
    $('practice-clock').textContent = clock(Number(target.value));
  }
});

/* ---------- Cross-module Window Event Bridge ---------- */
window.addEventListener('becoming:navigate', event => {
  void showSection(event.detail?.section);
});

window.addEventListener('becoming:toggle-chat', () => {
  // Never kick user back to Future when already in default chat!
  if (state.chatOpen) {
    if (state.chatScene || state.chatContextLabel) {
      void openChat('', false, null, '', null);
    } else {
      window.dispatchEvent(new Event('becoming:chat-visible'));
    }
    return;
  }
  void openChat();
});

$('chat-return')?.addEventListener('click', closeChat);

$('focus-mini-pill')?.addEventListener('click', () => {
  if (!state.practice) return;
  void showSection('now').then(() => {
    if (state.practice) setImmersion(true);
  });
});

window.addEventListener('becoming:open-chat', event => {
  void openChat(
    event.detail?.prompt || '',
    !!event.detail?.send,
    event.detail?.context || null,
    event.detail?.label || '',
    event.detail?.scene || null
  );
});

window.addEventListener('becoming:fragments-changed', () => void refreshFragments());

window.addEventListener('becoming:schedule-updated', () => {
  if (state.section === 'future' && !state.selectedGoal) void loadFutureOverview({ silent: true });
});

window.addEventListener('becoming:archive-updated', () => {
  if (state.section === 'past' && state.pastSubView === 'timeline') void loadPastData();
});

window.addEventListener('becoming:goal-created', () => {
  if (state.section === 'future' && !state.selectedGoal) void loadFutureOverview({ silent: true });
  else if (state.section === 'now' && !state.selectedLearning) void loadNowTodayFocus();
});

window.addEventListener('becoming:learning-updated', event => {
  const detail = event.detail || {};
  const record = detail.record || null;
  const targetId = detail.id || record?.id || null;
  if (!targetId) return;
  if (record) {
    const exists = state.learning.some(item => item.id === targetId);
    state.learning = exists
      ? state.learning.map(item => (item.id === targetId ? record : item))
      : [record, ...state.learning];
    if (state.selectedLearning?.id === targetId) {
      state.selectedLearning = record;
      const form = stage.querySelector('.learning-update-form');
      if (form && form.dataset.id === targetId) {
        clearTimeout(form.saveTimer);
        if (form.elements.topic && record.topic !== undefined) form.elements.topic.value = record.topic;
        if (form.elements.intention && record.intention !== undefined) form.elements.intention.value = record.intention;
        if (form.elements.status && record.status !== undefined) form.elements.status.value = record.status;
        if (form.elements.notes && record.notes !== undefined) form.elements.notes.value = record.notes;
        refreshLearningPreview();
        setSaveIndicator($('learning-save-state'), 'saved', '已保存');
      }
    } else if (state.section === 'now' && !state.selectedLearning && $('learning-list')) {
      renderLearningList();
    }
  } else if (state.section === 'now' && !state.selectedLearning) {
    void loadLearning();
  }
});

let collectReplyBusy = false;
window.addEventListener('becoming:collect-reply', async event => {
  if (collectReplyBusy) return;
  const { type, text, scene } = event.detail || {};
  const goal = state.selectedGoal, learning = state.selectedLearning;
  if (typeof text !== 'string' || !text.trim()) return;
  if (!((['action', 'reflection'].includes(type) && goal && scene === 'goal:' + goal.id) || (type === 'notes' && learning && scene === 'learning:' + learning.id))) return;

  collectReplyBusy = true;
  let initialText = text;
  try {
    if (type === 'notes') {
      toast('正在整理合并进笔记…', { duration: 2200 });
      try {
        const merged = await api(`/api/learning/${encodeURIComponent(learning.id)}/merge-notes`, {
          method: 'POST',
          body: json({ excerpt: text })
        });
        if (merged?.merged_notes) initialText = merged.merged_notes;
      } catch {}
    }

    const dialog = $('record-edit-dialog'), form = $('record-edit-form'), input = $('record-edit-text'), heading = dialog.querySelector('h2');
    heading.textContent = type === 'action' ? '采纳为下一步' : type === 'reflection' ? '收入过程记录' : '合并进学习笔记';
    input.maxLength = type === 'notes' ? 4000 : 2000;
    input.value = initialText;
    input.dataset.initialValue = initialText;
    openDialog(dialog, { checkDirty: () => input.value !== (input.dataset.initialValue ?? '') });
    input.focus();

    form.onsubmit = async e => {
      e.preventDefault();
      const content = input.value.trim();
      const submit = form.querySelector('[type=submit]');
      if (!content || content.length > input.maxLength) {
        toast('请先选择适当长度的内容', { tone: 'error' });
        return;
      }
      submit.disabled = true;
      try {
        if (type === 'notes') {
          const learningForm = stage.querySelector('.learning-update-form');
          if (!learningForm || learningForm.dataset.id !== learning.id) throw Error('学习工作台已变化');
          const previous = learningForm.elements.notes.value;
          const isMergedFull = (initialText !== text) || (Boolean(previous.trim()) && content.includes(previous.trim()));
          const combined = isMergedFull ? content : [previous, content].filter(Boolean).join('\n\n');
          if (combined.length > 4000) throw Error('笔记总长度超过 4000 字，请缩短收录内容');
          learningForm.elements.notes.value = combined;
          if (!(await saveLearning(learningForm))) {
            learningForm.elements.notes.value = previous;
            return;
          }
        } else {
          const { record } = await api('/api/goals/' + goal.id + '/' + (type === 'action' ? 'actions' : 'reflections'), {
            method: 'POST',
            body: json({ text: content })
          });
          if (state.selectedGoal?.id === goal.id) {
            state.selectedGoal.items.push(record);
            await renderGoalDetail(goal.id);
          }
        }
        input.dataset.initialValue = input.value;
        await closeDialog(dialog, { checkDirty: () => false });
        toast('已收录', { tone: 'success' });
      } catch (error) {
        toast(error.message, { tone: 'error' });
      } finally {
        submit.disabled = false;
      }
    };
  } finally {
    collectReplyBusy = false;
  }
});

/* ---------- Bootstrap ---------- */
const params = new URLSearchParams(location.search);
const savedSection = localStorage.getItem('becoming-section');
const savedSpace = localStorage.getItem('becoming-space');
const hadWorkspace = !!(savedSection || savedSpace);
if (!hadWorkspace && !params.has('section') && !params.has('exploration') && !params.has('chat') && !localStorage.getItem('becoming-intro-seen')) {
  localStorage.setItem('becoming-intro-pending', '1');
}
state.firstRunIntro = localStorage.getItem('becoming-intro-pending') === '1' && !localStorage.getItem('becoming-intro-seen');
const requestedSection = params.get('section');
const resolvedSection = Object.hasOwn(labels, requestedSection) ? requestedSection : (Object.hasOwn(labels, savedSection) ? savedSection : 'future');

if (params.has('exploration')) {
  state.section = resolvedSection;
  syncSidebarNav();
  void openChat();
} else if (params.has('chat')||(!requestedSection&&savedSpace==='chat')) {
  state.section = resolvedSection;
  syncSidebarNav();
  void openChat();
} else {
  void showSection(resolvedSection);
}
