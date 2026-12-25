const $ = (id) => document.getElementById(id);

const ui = {
  status: null,
  busy: false,
  controller: null,
  turns: [],
  loadedServerUrl: null
};

const TOOL_LABELS = {
  browser_list_tabs: '查看标签页',
  browser_open_tab: '打开网页',
  browser_switch_tab: '切换标签页',
  browser_go_back: '返回上一页',
  browser_observe_page: '感知页面与画面',
  browser_click: '点击/悬停元素',
  browser_type: '输入内容',
  browser_press_key: '发送按键',
  browser_scroll: '滚动页面',
  browser_wait: '等待页面',
  browser_close_tab: '关闭标签页',
  web_search: '联网搜索',
  calculate: '精确计算'
};

function sendBg(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (resp) => {
      resolve(resp || { ok: false, error: chrome.runtime.lastError?.message || 'no_response' });
    });
  });
}

async function getStoredAuth() {
  const data = await chrome.storage.local.get(['serverUrl', 'authToken', 'sessionId']);
  return {
    serverUrl: data.serverUrl || 'http://127.0.0.1:4310',
    authToken: data.authToken || null,
    sessionId: data.sessionId || null
  };
}

async function apiHeaders(extra = {}) {
  const { authToken, sessionId } = await getStoredAuth();
  return {
    'X-Becoming-Client': 'browser-extension',
    ...(sessionId ? { 'X-Becoming-Bridge-Session': sessionId } : {}),
    ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
    ...extra
  };
}

function updateStatusUI(status) {
  if (!status) return;
  ui.status = status;
  const dot = $('status-dot');
  const text = $('status-text');
  const takeoverBtn = $('btn-takeover');
  const authCard = $('auth-card');
  const logoutBtn = $('btn-logout');

  dot.className = 'dot ' + (status.connectionState || 'disconnected');
  if (status.connectionState === 'connected') {
    text.textContent = status.humanTakeover
      ? '已由你手动接管'
      : (status.taskActive ? (status.activeActionLabel || '正在协助操作…') : '已连接 · 数据实时同步');
  } else if (status.connectionState === 'connecting') {
    text.textContent = '正在连接 Becoming…';
  } else if (status.connectionState === 'auth_required') {
    text.textContent = '需要登录 Becoming 账号';
  } else if (status.connectionState === 'error') {
    text.textContent = status.lastError || '连接失败，重试中…';
  } else {
    text.textContent = '未连接';
  }

  authCard.hidden = status.connectionState !== 'auth_required';
  logoutBtn.hidden = !status.hasAuthToken;
  takeoverBtn.hidden = status.connectionState !== 'connected';
  takeoverBtn.textContent = status.humanTakeover ? '恢复协助' : '接管';
  takeoverBtn.classList.toggle('is-warn', Boolean(status.humanTakeover));

  if ($('server-url') && document.activeElement !== $('server-url')) {
    $('server-url').value = status.serverUrl || 'http://127.0.0.1:4310';
  }

  if (status.connectionState === 'connected' && ui.loadedServerUrl !== status.serverUrl) {
    ui.loadedServerUrl = status.serverUrl;
    void loadHistory();
  }
}

async function refreshActiveTabLabel() {
  const pill = $('active-tab-pill');
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab?.title || tab?.url) {
      pill.textContent = `当前页：${tab.title || tab.url}`;
      pill.title = tab.url || tab.title || '';
      return;
    }
  } catch {}
  pill.textContent = '当前未选中网页标签';
}

function renderTurns() {
  const container = $('messages');
  container.innerHTML = '';
  if (!ui.turns.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.innerHTML = '<strong>Becoming 已接入当前浏览器</strong>这里与网页版共用同一份对话与记忆；你可以直接让我观察当前网页、点击操作或跨标签页整理信息。';
    container.appendChild(empty);
    return;
  }

  for (const turn of ui.turns) {
    if (turn.user) {
      const u = document.createElement('div');
      u.className = 'msg user';
      u.textContent = turn.user;
      container.appendChild(u);
    }
    const a = document.createElement('div');
    a.className = 'msg assistant';
    if (Array.isArray(turn.capabilities) && turn.capabilities.length) {
      const pills = document.createElement('div');
      pills.className = 'tool-pills';
      for (const ev of turn.capabilities) {
        const pill = document.createElement('span');
        pill.className = 'tool-pill' + (ev.status === 'failed' ? ' failed' : '');
        const label = TOOL_LABELS[ev.name] || ev.name;
        pill.textContent = ev.status === 'failed' ? `${label}（失败）` : label;
        pills.appendChild(pill);
      }
      a.appendChild(pills);
    }
    if (turn.liveStatus) {
      const st = document.createElement('div');
      st.className = 'live-status';
      st.textContent = turn.liveStatus;
      a.appendChild(st);
    }
    const body = document.createElement('div');
    body.textContent = turn.assistant || (turn.streaming ? '正在思考…' : '');
    a.appendChild(body);
    container.appendChild(a);
  }
  container.scrollTop = container.scrollHeight;
}

async function loadHistory() {
  const { serverUrl } = await getStoredAuth();
  try {
    const res = await fetch(`${serverUrl}/api/history`, {
      headers: await apiHeaders()
    });
    if (res.status === 401) {
      $('auth-card').hidden = false;
      return;
    }
    if (!res.ok) return;
    const data = await res.json();
    const list = Array.isArray(data.turns) ? data.turns : [];
    ui.turns = list.slice(-30).map((t) => ({
      id: t.id,
      user: t.user,
      assistant: t.assistant,
      capabilities: []
    }));
    renderTurns();
  } catch {}
}

function setBusy(nextBusy) {
  ui.busy = nextBusy;
  $('btn-send').disabled = nextBusy;
  $('btn-stop').hidden = !nextBusy;
}

async function sendMessage(rawText) {
  const text = String(rawText || '').trim();
  if (!text || ui.busy) return;
  if (ui.status?.connectionState === 'auth_required') {
    $('auth-card').hidden = false;
    return;
  }

  const { serverUrl, sessionId } = await getStoredAuth();
  const requestId = crypto.randomUUID();
  const pendingTurn = {
    id: 'pending-' + requestId,
    user: text,
    assistant: '',
    liveStatus: '正在连接智能体…',
    capabilities: [],
    streaming: true
  };
  ui.turns.push(pendingTurn);
  renderTurns();
  $('composer-input').value = '';
  setBusy(true);

  const controller = new AbortController();
  ui.controller = controller;

  try {
    const res = await fetch(`${serverUrl}/api/chat/stream`, {
      method: 'POST',
      headers: await apiHeaders({
        'Content-Type': 'application/json',
        Accept: 'text/event-stream'
      }),
      body: JSON.stringify({
        text,
        request_id: requestId,
        client_surface: 'browser_extension',
        ...(sessionId ? { bridge_session_id: sessionId } : {})
      }),
      signal: controller.signal
    });

    if (res.status === 401) {
      pendingTurn.liveStatus = '';
      pendingTurn.assistant = '请先登录你的 Becoming 账号。';
      pendingTurn.streaming = false;
      $('auth-card').hidden = false;
      renderTurns();
      return;
    }
    if (!res.ok || !res.body) {
      const errBody = await res.json().catch(() => ({}));
      throw Error(errBody.error || `请求失败 (HTTP ${res.status})`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    const handleFrame = (frame) => {
      let eventName = 'message';
      const dataLines = [];
      for (const line of frame.split(/\r?\n/)) {
        if (line.startsWith('event:')) eventName = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
      }
      if (!dataLines.length) return;
      let payload;
      try { payload = JSON.parse(dataLines.join('\n')); } catch { return; }

      if (eventName === 'status') {
        if (payload.phase === 'executing' && payload.tool) {
          pendingTurn.liveStatus = `正在执行：${TOOL_LABELS[payload.tool] || payload.tool}…`;
        } else if (payload.phase === 'thinking') {
          pendingTurn.liveStatus = '正在思考…';
        }
        renderTurns();
      } else if (eventName === 'token') {
        pendingTurn.liveStatus = '';
        pendingTurn.assistant += payload.text || '';
        renderTurns();
      } else if (eventName === 'done') {
        pendingTurn.liveStatus = '';
        pendingTurn.streaming = false;
        if (payload.turn?.assistant) pendingTurn.assistant = payload.turn.assistant;
        if (Array.isArray(payload.turn?.event?.capabilities)) {
          pendingTurn.capabilities = payload.turn.event.capabilities;
        }
        renderTurns();
      } else if (eventName === 'error') {
        pendingTurn.liveStatus = '';
        pendingTurn.streaming = false;
        pendingTurn.assistant = pendingTurn.assistant || payload.message || '执行中断';
        renderTurns();
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let match;
      while ((match = /\r?\n\r?\n/.exec(buffer))) {
        const frame = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        handleFrame(frame);
      }
    }
  } catch (err) {
    pendingTurn.liveStatus = '';
    pendingTurn.streaming = false;
    pendingTurn.assistant = err?.name === 'AbortError'
      ? (pendingTurn.assistant || '已停止本次回复与浏览器操控。')
      : (`发送失败：${err?.message || '请确认 Becoming 服务已启动'}`);
    renderTurns();
  } finally {
    ui.controller = null;
    setBusy(false);
    void refreshActiveTabLabel();
  }
}

$('btn-send').addEventListener('click', () => {
  void sendMessage($('composer-input').value);
});

$('composer-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    void sendMessage($('composer-input').value);
  }
});

$('btn-stop').addEventListener('click', () => {
  if (ui.controller) {
    try { ui.controller.abort(); } catch {}
  }
  void sendBg({ type: 'becoming:stop_control' });
});

$('btn-settings').addEventListener('click', () => {
  $('settings-drawer').hidden = !$('settings-drawer').hidden;
});

$('btn-save-server').addEventListener('click', async () => {
  const url = $('server-url').value.trim();
  const resp = await sendBg({ type: 'becoming:configure', serverUrl: url });
  if (resp.ok) {
    ui.loadedServerUrl = null;
    updateStatusUI(resp.status);
    $('settings-drawer').hidden = true;
  } else {
    alert(resp.error || '地址无效');
  }
});

$('btn-open-web').addEventListener('click', () => {
  void sendBg({ type: 'becoming:open_web' });
});

$('btn-takeover').addEventListener('click', async () => {
  const next = !ui.status?.humanTakeover;
  const resp = await sendBg({ type: 'becoming:toggle_takeover', takeover: next });
  if (resp.ok) updateStatusUI(resp.status);
});

$('btn-release-control').addEventListener('click', async () => {
  const resp = await sendBg({ type: 'becoming:stop_control' });
  if (resp.ok) updateStatusUI(resp.status);
});

$('btn-logout').addEventListener('click', async () => {
  const { serverUrl } = await getStoredAuth();
  try {
    await fetch(`${serverUrl}/api/auth/logout`, {
      method: 'POST',
      headers: await apiHeaders()
    });
  } catch {}
  const resp = await sendBg({ type: 'becoming:set_auth_token', token: null });
  if (resp.ok) updateStatusUI(resp.status);
  ui.turns = [];
  renderTurns();
});

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('auth-error');
  errEl.hidden = true;
  const identifier = $('login-identifier').value.trim();
  const password = $('login-password').value;
  const { serverUrl } = await getStoredAuth();
  try {
    const res = await fetch(`${serverUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Becoming-Client': 'browser-extension'
      },
      body: JSON.stringify({ identifier, password })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.token) {
      throw Error(data.error || '登录失败');
    }
    const resp = await sendBg({ type: 'becoming:set_auth_token', token: data.token });
    if (resp.ok) {
      $('auth-card').hidden = true;
      $('login-password').value = '';
      ui.loadedServerUrl = null;
      updateStatusUI(resp.status);
      void loadHistory();
    }
  } catch (err) {
    errEl.textContent = err?.message || '登录失败';
    errEl.hidden = false;
  }
});

for (const chip of document.querySelectorAll('.chip')) {
  chip.addEventListener('click', () => {
    void sendMessage(chip.dataset.prompt || '');
  });
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'becoming:status') {
    updateStatusUI(msg.status);
  }
});

chrome.tabs.onActivated.addListener(() => { void refreshActiveTabLabel(); });
chrome.tabs.onUpdated.addListener((_id, info) => {
  if (info.title || info.url) void refreshActiveTabLabel();
});

(async () => {
  await refreshActiveTabLabel();
  const resp = await sendBg({ type: 'becoming:get_status' });
  if (resp.ok) {
    updateStatusUI(resp.status);
    if (resp.status.connectionState === 'connected') {
      void loadHistory();
    } else if (resp.status.connectionState !== 'auth_required') {
      await sendBg({ type: 'becoming:reconnect' });
    }
  }
})();
