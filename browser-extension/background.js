const DEFAULT_SERVER_URL = 'http://127.0.0.1:4310';
const EXTENSION_VERSION = chrome.runtime.getManifest?.()?.version || '0.3.1';
const KEEPALIVE_ALARM = 'becoming-bridge-keepalive';

function touchMv3Keepalive() {
  try { chrome.runtime.getPlatformInfo(() => {}); } catch {}
}

const state = {
  serverUrl: DEFAULT_SERVER_URL,
  authToken: null,
  sessionId: null,
  connectionState: 'disconnected', // disconnected | connecting | connected | auth_required | error
  lastError: null,
  humanTakeover: false,
  taskActive: false,
  activeActionLabel: '',
  controlledTabs: new Set(),
  attachedTabs: new Set(),
  worldByTab: new Map(), // tabId -> executionContextId
  becomingGroupId: null,
  streamController: null,
  reconnectTimer: null,
  reconnectAttempt: 0,
  overlaySource: null
};

const ACTION_LABELS = {
  list_tabs: '查看打开的标签页',
  open_tab: '打开并导航网页',
  switch_tab: '切换浏览器标签页',
  go_back: '返回上一页',
  observe_page: '感知当前页面内容与画面',
  click: '点击或悬停页面元素',
  type: '输入内容',
  press_key: '发送键盘按键',
  scroll: '滚动页面',
  wait: '等待页面就绪',
  close_tab: '关闭托管标签页'
};

function normalizeServerUrl(raw) {
  const value = String(raw || '').trim() || DEFAULT_SERVER_URL;
  const u = new URL(value);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw Error('服务器地址必须以 http:// 或 https:// 开头');
  }
  return u.origin;
}

function makeSessionId() {
  return 'ext_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
}

async function loadConfig() {
  const stored = await chrome.storage.local.get(['serverUrl', 'authToken', 'sessionId']);
  state.serverUrl = stored.serverUrl ? normalizeServerUrl(stored.serverUrl) : DEFAULT_SERVER_URL;
  state.authToken = typeof stored.authToken === 'string' && stored.authToken.trim() ? stored.authToken.trim() : null;
  if (typeof stored.sessionId === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(stored.sessionId)) {
    state.sessionId = stored.sessionId;
  } else {
    state.sessionId = makeSessionId();
    await chrome.storage.local.set({ sessionId: state.sessionId });
  }
}

function authHeaders(extra = {}) {
  return {
    'X-Becoming-Client': 'browser-extension',
    ...(state.sessionId ? { 'X-Becoming-Bridge-Session': state.sessionId } : {}),
    ...(state.authToken ? { Authorization: `Bearer ${state.authToken}` } : {}),
    ...extra
  };
}

function broadcastStatusToPanel() {
  const payload = {
    type: 'becoming:status',
    status: publicStatus()
  };
  chrome.runtime.sendMessage(payload).catch(() => {});
}

function publicStatus() {
  return {
    serverUrl: state.serverUrl,
    hasAuthToken: Boolean(state.authToken),
    sessionId: state.sessionId,
    extensionId: chrome.runtime.id,
    connectionState: state.connectionState,
    lastError: state.lastError,
    humanTakeover: state.humanTakeover,
    taskActive: state.taskActive,
    activeActionLabel: state.activeActionLabel,
    controlledTabIds: [...state.controlledTabs]
  };
}

async function reportStateToServer() {
  if (state.connectionState !== 'connected' || !state.sessionId) return;
  let activeTab = null;
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab && Number.isInteger(tab.id)) {
      activeTab = { id: tab.id, title: tab.title || '', url: tab.url || '' };
    }
  } catch {}
  try {
    await fetch(`${state.serverUrl}/api/browser-bridge/state`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        session_id: state.sessionId,
        active_tab: activeTab,
        controlled_tab_ids: [...state.controlledTabs],
        human_takeover: state.humanTakeover
      })
    });
  } catch {}
}

async function getOverlaySource() {
  if (state.overlaySource) return state.overlaySource;
  const res = await fetch(chrome.runtime.getURL('overlay.js'));
  state.overlaySource = await res.text();
  return state.overlaySource;
}

async function cdp(tabId, method, params = {}) {
  return chrome.debugger.sendCommand({ tabId }, method, params);
}

async function ensureBecomingTabGroup(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab) return;
    let groupId = state.becomingGroupId;
    if (groupId !== null) {
      try {
        await chrome.tabGroups.get(groupId);
      } catch {
        groupId = null;
        state.becomingGroupId = null;
      }
    }
    const groupedId = groupId !== null
      ? await chrome.tabs.group({ tabIds: [tabId], groupId })
      : await chrome.tabs.group({ tabIds: [tabId] });
    state.becomingGroupId = groupedId;
    await chrome.tabGroups.update(groupedId, {
      title: 'Becoming',
      color: 'blue',
      collapsed: false
    }).catch(() => {});
  } catch {}
}

async function updateTabOverlay(tabId, patch) {
  if (!state.attachedTabs.has(tabId)) return;
  try {
    await cdp(tabId, 'Runtime.evaluate', {
      expression: `globalThis.__becomingOverlay && globalThis.__becomingOverlay.update(${JSON.stringify(patch)})`,
      awaitPromise: false,
      returnByValue: true
    });
  } catch {}
}

async function animateOverlayCursor(tabId, x, y, click = false) {
  if (!state.attachedTabs.has(tabId)) return;
  try {
    await cdp(tabId, 'Runtime.evaluate', {
      expression: `globalThis.__becomingOverlay && globalThis.__becomingOverlay.moveCursor(${Number(x) || 0}, ${Number(y) || 0}, ${Boolean(click)})`,
      awaitPromise: false,
      returnByValue: true
    });
  } catch {}
}

async function syncAllOverlays() {
  const patch = {
    active: state.taskActive && !state.humanTakeover,
    takeover: state.humanTakeover,
    label: state.activeActionLabel || 'Becoming 正在协助操作'
  };
  for (const tabId of [...state.attachedTabs]) {
    await updateTabOverlay(tabId, patch);
  }
}

async function ensureAttached(tabId) {
  const tab = await chrome.tabs.get(tabId);
  if (!tab) throw Error(`Tab ${tabId} not found`);
  const url = String(tab.url || '');
  if (!/^https?:\/\//i.test(url)) {
    throw Error(`unsupported_tab_url: 当前标签页（${url || '空白页'}）不支持页面操作，请先打开 http/https 网页`);
  }

  state.controlledTabs.add(tabId);
  await ensureBecomingTabGroup(tabId);

  if (!state.attachedTabs.has(tabId)) {
    try {
      await chrome.debugger.attach({ tabId }, '1.3');
    } catch (err) {
      const msg = String(err?.message || err || '');
      if (!msg.includes('Already attached')) throw err;
    }
    state.attachedTabs.add(tabId);
    await cdp(tabId, 'Page.enable').catch(() => {});
    await cdp(tabId, 'Runtime.enable').catch(() => {});
    await cdp(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
    await cdp(tabId, 'Runtime.addBinding', { name: '__becomingOverlayEvent' }).catch(() => {});
    const overlaySrc = await getOverlaySource();
    await cdp(tabId, 'Page.addScriptToEvaluateOnNewDocument', { source: overlaySrc }).catch(() => {});
    await cdp(tabId, 'Runtime.evaluate', { expression: overlaySrc, returnByValue: true }).catch(() => {});
  }

  await updateTabOverlay(tabId, {
    active: state.taskActive && !state.humanTakeover,
    takeover: state.humanTakeover,
    label: state.activeActionLabel || 'Becoming 正在协助操作'
  });
  return tab;
}

async function detachTab(tabId, { destroyOverlay = true } = {}) {
  state.worldByTab.delete(tabId);
  if (state.attachedTabs.has(tabId)) {
    if (destroyOverlay) {
      await cdp(tabId, 'Runtime.evaluate', {
        expression: 'globalThis.__becomingOverlay && globalThis.__becomingOverlay.destroy()',
        returnByValue: true
      }).catch(() => {});
    }
    await chrome.debugger.detach({ tabId }).catch(() => {});
    state.attachedTabs.delete(tabId);
  }
}

async function releaseAllControl({ destroyOverlay = true } = {}) {
  state.taskActive = false;
  state.activeActionLabel = '';
  for (const tabId of [...state.attachedTabs]) {
    await detachTab(tabId, { destroyOverlay });
  }
  broadcastStatusToPanel();
  await reportStateToServer();
}

async function getIsolatedWorld(tabId, { forceFresh = false } = {}) {
  if (!forceFresh && state.worldByTab.has(tabId)) {
    return state.worldByTab.get(tabId);
  }
  const tree = await cdp(tabId, 'Page.getFrameTree');
  const frameId = tree?.frameTree?.frame?.id;
  if (!frameId) throw Error('Unable to resolve main frame');
  const created = await cdp(tabId, 'Page.createIsolatedWorld', {
    frameId,
    worldName: 'becoming_agent_world',
    grantUniveralAccess: false
  });
  const ctxId = created?.executionContextId;
  if (!ctxId) throw Error('Unable to create isolated world');
  state.worldByTab.set(tabId, ctxId);
  return ctxId;
}

async function evalInWorld(tabId, expression, { forceFresh = false } = {}) {
  const ctxId = await getIsolatedWorld(tabId, { forceFresh });
  try {
    const res = await cdp(tabId, 'Runtime.evaluate', {
      contextId: ctxId,
      expression,
      returnByValue: true,
      awaitPromise: true
    });
    if (res?.exceptionDetails) {
      throw Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Script evaluation failed');
    }
    return res?.result?.value;
  } catch (err) {
    if (!forceFresh && /Cannot find context|Execution context was destroyed/i.test(String(err?.message || err))) {
      state.worldByTab.delete(tabId);
      return evalInWorld(tabId, expression, { forceFresh: true });
    }
    throw err;
  }
}

async function resolveTargetTabId(requestedTabId) {
  if (Number.isInteger(requestedTabId)) return requestedTabId;
  const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (active && Number.isInteger(active.id)) return active.id;
  for (const tid of state.controlledTabs) return tid;
  throw Error('No active browser tab found');
}

function waitForTabLoaded(tabId, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve();
    };
    const onUpdated = (id, info) => {
      if (id === tabId && info.status === 'complete') done();
    };
    const timer = setTimeout(done, timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.get(tabId).then((t) => {
      if (t?.status === 'complete') done();
    }).catch(done);
  });
}

async function handleListTabs(params) {
  const tabs = await chrome.tabs.query({ lastFocusedWindow: true });
  const mapped = tabs
    .filter((t) => Number.isInteger(t.id))
    .map((t) => ({
      tab_id: t.id,
      title: String(t.title || '').slice(0, 160),
      url: String(t.url || '').slice(0, 600),
      active: Boolean(t.active),
      controlled: state.controlledTabs.has(t.id),
      group_id: t.groupId ?? -1
    }))
    .filter((t) => !params.only_controlled || t.controlled);
  return {
    tab_count: mapped.length,
    controlled_count: mapped.filter((t) => t.controlled).length,
    tabs: mapped
  };
}

async function activateTabIfNeeded(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab && !tab.active) {
      await chrome.tabs.update(tabId, { active: true });
      await new Promise((r) => setTimeout(r, 150));
    }
  } catch {}
}

async function waitForDomSettle(tabId, { waitMs = 420 } = {}) {
  await new Promise((r) => setTimeout(r, waitMs));
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab?.status === 'loading') {
      await waitForTabLoaded(tabId, 10000);
      await new Promise((r) => setTimeout(r, 250));
    }
  } catch {}
}

async function captureCompactScreenshot(tabId) {
  try {
    const shot = await cdp(tabId, 'Page.captureScreenshot', { format: 'jpeg', quality: 68, fromSurface: true });
    if (!shot?.data) return null;
    // If JPEG is already compact (<= 220KB base64), return directly for crisp Chinese/code readability
    if (shot.data.length <= 220000) {
      return `data:image/jpeg;base64,${shot.data}`;
    }
    // Downscale large high-DPI screenshots via OffscreenCanvas so upload & vision tokens stay fast and sharp
    if (typeof OffscreenCanvas === 'function' && typeof createImageBitmap === 'function') {
      const bin = atob(shot.data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const blob = new Blob([bytes], { type: 'image/jpeg' });
      const bmp = await createImageBitmap(blob);
      const scale = Math.min(1, 1280 / Math.max(bmp.width, 1));
      const w = Math.max(1, Math.round(bmp.width * scale));
      const h = Math.max(1, Math.round(bmp.height * scale));
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bmp, 0, 0, w, h);
      bmp.close?.();
      const outBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.68 });
      const outBuf = new Uint8Array(await outBlob.arrayBuffer());
      let outStr = '';
      for (let i = 0; i < outBuf.length; i += 8192) {
        outStr += String.fromCharCode(...outBuf.subarray(i, i + 8192));
      }
      return `data:image/jpeg;base64,${btoa(outStr)}`;
    }
    return `data:image/jpeg;base64,${shot.data}`;
  } catch {
    return null;
  }
}

function diffAddedTextLines(beforeText, afterText, maxLines = 15) {
  const toLines = (txt) => String(txt || '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length >= 2);
  const beforeSet = new Set(toLines(beforeText));
  const added = [];
  const seen = new Set();
  for (const line of toLines(afterText)) {
    if (beforeSet.has(line) || seen.has(line)) continue;
    seen.add(line);
    added.push(line.slice(0, 180));
    if (added.length >= maxLines) break;
  }
  return added;
}

async function capturePageSnapshot(tabId, { maxElements = 80, maxTextChars = 5000, query = null, includeOffscreen = false } = {}) {
  const safeMaxEl = Math.max(10, Math.min(160, Number(maxElements) || 80));
  const safeMaxText = Math.max(400, Math.min(12000, Number(maxTextChars) || 5000));
  const cleanQuery = typeof query === 'string' && query.trim() ? query.trim().toLowerCase().slice(0, 120) : '';
  const allowOffscreen = Boolean(includeOffscreen || cleanQuery);

  return evalInWorld(tabId, `(() => {
    const MAX_EL = ${safeMaxEl};
    const MAX_TEXT = ${safeMaxText};
    const QUERY = ${JSON.stringify(cleanQuery)};
    const ALLOW_OFFSCREEN = ${Boolean(allowOffscreen)};
    const refs = new Map();
    const elements = [];
    const seen = new Set();

    const isSensitive = (el) => {
      const tag = el.tagName.toLowerCase();
      if (tag !== 'input' && tag !== 'textarea') return false;
      const type = String(el.getAttribute('type') || '').toLowerCase();
      const ac = String(el.getAttribute('autocomplete') || '').toLowerCase();
      const name = String(el.getAttribute('name') || el.id || el.getAttribute('aria-label') || '').toLowerCase();
      if (type === 'password') return true;
      if (/(?:current-password|new-password|one-time-code|cc-number|cc-csc|cc-exp)/.test(ac)) return true;
      if (/(?:password|passwd|cvv|cvc|card.?number|credit.?card|otp|pin.?code)/.test(name)) return true;
      return false;
    };

    const getCleanText = (el) => {
      const alt = el.tagName.toLowerCase() === 'img' ? (el.getAttribute('alt') || '') : '';
      const raw = el.getAttribute('aria-label') || el.innerText || el.textContent || el.getAttribute('placeholder') || el.getAttribute('title') || alt || '';
      return String(raw).replace(/\\s+/g, ' ').trim();
    };

    const SPA_CLICKABLE_CLS = /(?:^|\\s)(?:van-tab|van-cell--clickable|van-cell|van-grid-item|van-swipe-item|van-card|van-button|van-action-sheet__item|van-tabs__nav|ant-tabs-tab|ant-menu-item|ant-dropdown-menu-item|el-tabs__item|el-menu-item|nav-item|tab-item|menu-item|card-item|btn)(?:\\s|$)/i;

    const isInteractiveTag = (el) => {
      const tag = el.tagName.toLowerCase();
      if (['a', 'button', 'input', 'textarea', 'select', 'summary', 'option'].includes(tag)) {
        if (tag === 'a' && !el.hasAttribute('href') && !el.hasAttribute('role') && !el.onclick) return false;
        return true;
      }
      const role = String(el.getAttribute('role') || '').toLowerCase();
      if (['button', 'link', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'tab', 'menuitem', 'option', 'switch'].includes(role)) return true;
      if (el.getAttribute('contenteditable') === 'true') return true;
      const ti = el.getAttribute('tabindex');
      if (ti !== null && ti !== '-1') return true;
      if (typeof el.onclick === 'function' || el.hasAttribute('onclick')) return true;
      return false;
    };

    const isSpaClickable = (el, st) => {
      const tag = el.tagName.toLowerCase();
      if (!['div', 'span', 'li', 'p', 'label', 'a', 'section', 'article', 'td', 'dt', 'img'].includes(tag)) return false;
      const cls = typeof el.className === 'string' ? el.className : '';
      const hasPointer = st.cursor === 'pointer';
      const hasSpaClass = cls && SPA_CLICKABLE_CLS.test(cls);
      if (!hasPointer && !hasSpaClass) return false;
      const text = getCleanText(el);
      if (tag === 'img') return Boolean(text || hasPointer);
      if (!text || text.length > 100) return false;
      if (el.querySelectorAll('a, button, input, select, textarea, [role="button"], [role="tab"]').length > 1) return false;
      return true;
    };

    const collectAll = (root, out, offsetX = 0, offsetY = 0) => {
      if (!root) return;
      const walker = (root.ownerDocument || document).createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      let node = walker.nextNode();
      while (node) {
        if (node.id === '__becoming_overlay_host__' || node.getAttribute?.('data-becoming-overlay') === '1') {
          node = walker.nextNode();
          continue;
        }
        out.push({ el: node, offsetX, offsetY });
        if (node.shadowRoot) collectAll(node.shadowRoot, out, offsetX, offsetY);
        if (node.tagName === 'IFRAME') {
          try {
            const fDoc = node.contentDocument;
            if (fDoc?.body) {
              const fr = node.getBoundingClientRect();
              collectAll(fDoc.body, out, offsetX + fr.left, offsetY + fr.top);
            }
          } catch {}
        }
        node = walker.nextNode();
      }
    };

    const allNodes = [];
    collectAll(document.body || document.documentElement, allNodes);

    const dialogSelectors = 'dialog[open], [role="dialog"], [role="alertdialog"], .ant-modal-content, .ant-drawer-content, .el-dialog, .el-drawer, .van-popup, .van-dialog, .van-action-sheet, .modal.show, [aria-modal="true"]';
    const rawDialogSet = new Set();
    for (const d of document.querySelectorAll(dialogSelectors)) {
      if (d.closest?.('[data-becoming-overlay="1"]')) continue;
      const r = d.getBoundingClientRect();
      const st = getComputedStyle(d);
      if (r.width > 40 && r.height > 40 && st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) > 0) {
        rawDialogSet.add(d);
      }
    }
    // Also detect custom Vue/React/Tailwind fixed high-z-index modals/toasts without ARIA dialog roles
    const MODAL_CLS_RE = /(?:modal|dialog|popup|drawer|popover|toast|sheet)/i;
    for (const { el } of allNodes) {
      if (rawDialogSet.has(el) || el.closest?.('[data-becoming-overlay="1"]')) continue;
      const tag = el.tagName.toLowerCase();
      if (tag === 'header' || tag === 'nav' || tag === 'footer' || tag === 'body' || tag === 'html') continue;
      const st = (el.ownerDocument?.defaultView || window).getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) <= 0) continue;
      const pos = st.position;
      const z = parseInt(st.zIndex, 10) || 0;
      const cls = (typeof el.className === 'string' ? el.className : '') + ' ' + (el.id || '');
      const isHighFixed = pos === 'fixed' && z >= 20;
      const isNamedOverlay = (pos === 'fixed' || pos === 'absolute') && z >= 10 && MODAL_CLS_RE.test(cls);
      if (!isHighFixed && !isNamedOverlay) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 160 || r.height < 60) continue;
      if (r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) continue;
      // Exclude slim full-width fixed headers/bars anchored at very top or bottom edge
      if (r.width > window.innerWidth * 0.9 && r.height < 110 && (r.top <= 4 || r.bottom >= window.innerHeight - 4)) continue;
      const txt = String(el.innerText || '').trim();
      if (txt.length >= 2) rawDialogSet.add(el);
    }
    // Deduplicate nested overlays: keep the innermost concrete dialog panels (or non-containing dialogs)
    const rawDialogs = [...rawDialogSet];
    const openDialogs = rawDialogs.filter((d) => !rawDialogs.some((other) => other !== d && d.contains(other)));

    const extractFieldValues = (root) => {
      const vals = [];
      for (const f of root.querySelectorAll('input, textarea, code, pre')) {
        if (f.closest?.('[data-becoming-overlay="1"]')) continue;
        const r = f.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) continue;
        const tag = f.tagName.toLowerCase();
        if (tag === 'input' || tag === 'textarea') {
          if (isSensitive(f)) continue;
          const v = String(f.value || '').trim();
          if (v && !vals.includes(v)) vals.push(v.slice(0, 200));
        } else {
          const v = String(f.innerText || f.textContent || '').replace(/\\s+/g, ' ').trim();
          if (v && v.length <= 200 && !vals.includes(v)) vals.push(v);
        }
        if (vals.length >= 12) break;
      }
      return vals;
    };

    const activeDialogs = openDialogs.slice(0, 4).map((d) => {
      const dText = String(d.innerText || '').replace(/\\r\\n/g, '\\n').replace(/[ \\t]+/g, ' ').replace(/\\n{3,}/g, '\\n\\n').trim().slice(0, 2000);
      const vals = extractFieldValues(d);
      return {
        text: dText,
        ...(vals.length ? { values: vals } : {})
      };
    }).filter((d) => d.text || d.values?.length);

    const inDialogCheck = (el) => openDialogs.some((d) => d.contains(el));

    const candidates = [];
    for (const { el, offsetX, offsetY } of allNodes) {
      if (el.closest?.('[data-becoming-overlay="1"]')) continue;
      const rawRect = el.getBoundingClientRect();
      if (!rawRect || rawRect.width < 4 || rawRect.height < 4) continue;
      const rect = {
        left: rawRect.left + offsetX,
        top: rawRect.top + offsetY,
        right: rawRect.right + offsetX,
        bottom: rawRect.bottom + offsetY,
        width: rawRect.width,
        height: rawRect.height
      };
      const inViewport = rect.bottom >= -10 && rect.top <= window.innerHeight + 10 && rect.right >= -10 && rect.left <= window.innerWidth + 10;
      if (!inViewport && !ALLOW_OFFSCREEN) continue;

      const win = el.ownerDocument?.defaultView || window;
      const st = win.getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) continue;

      const semantic = isInteractiveTag(el);
      const spa = !semantic && isSpaClickable(el, st);
      if (!semantic && !spa) continue;

      const parentInteractive = el.parentElement?.closest?.('a, button, [role="button"], [role="tab"], [role="menuitem"]');
      if (parentInteractive && parentInteractive !== el && seen.has(parentInteractive)) continue;

      const text = getCleanText(el).slice(0, 120);
      const href = el.tagName.toLowerCase() === 'a' ? String(el.getAttribute('href') || '').slice(0, 240) : '';
      const placeholder = String(el.getAttribute('placeholder') || '').slice(0, 80);
      const haystack = (text + ' ' + placeholder + ' ' + href).toLowerCase();
      const matchesQuery = QUERY ? haystack.includes(QUERY) : false;
      if (QUERY && !inViewport && !matchesQuery) continue;

      seen.add(el);
      const inDialog = inDialogCheck(el);
      const priority = (matchesQuery ? 100 : 0) + (inDialog ? 50 : 0) + (inViewport ? 20 : 0) + (semantic ? 10 : 5);
      candidates.push({ el, rect, inViewport, inDialog, semantic, text, href, placeholder, priority });
    }

    candidates.sort((a, b) => b.priority - a.priority || (a.rect.top - b.rect.top) || (a.rect.left - b.rect.left));

    let idx = 1;
    for (const item of candidates) {
      if (elements.length >= MAX_EL) break;
      const { el, rect, inViewport, inDialog, text, href, placeholder } = item;
      const ref = 'e' + (idx++);
      refs.set(ref, el);
      const tag = el.tagName.toLowerCase();
      const type = tag === 'input' ? String(el.getAttribute('type') || 'text').toLowerCase() : null;
      const sensitive = isSensitive(el);
      let val = undefined;
      if (tag === 'input' || tag === 'textarea' || tag === 'select') {
        val = sensitive ? '[REDACTED]' : String(el.value || '').slice(0, 120);
      }
      elements.push({
        ref,
        tag,
        role: el.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'button' ? 'button' : type || tag),
        text,
        ...(href && !href.startsWith('javascript:') ? { href } : {}),
        ...(placeholder ? { placeholder } : {}),
        ...(val !== undefined && val !== '' ? { value: val } : {}),
        ...(sensitive ? { sensitive: true } : {}),
        ...(el.disabled ? { disabled: true } : {}),
        ...(type === 'checkbox' || type === 'radio' ? { checked: Boolean(el.checked) } : {}),
        ...(inDialog ? { in_dialog: true } : {}),
        ...(!inViewport ? { offscreen: true } : {}),
        x: Math.round(rect.left + rect.width / 2),
        y: Math.round(rect.top + rect.height / 2)
      });
    }
    globalThis.__becomingRefs = refs;

    const landmarks = [];
    for (const h of document.querySelectorAll('h1, h2, h3, nav a, [role="tab"], .van-tab, .ant-tabs-tab, .el-tabs__item')) {
      if (landmarks.length >= 24) break;
      if (h.closest?.('[data-becoming-overlay="1"]')) continue;
      const t = getCleanText(h).slice(0, 60);
      if (t && !landmarks.includes(t)) landmarks.push(t);
    }

    // Extract visible text currently inside the viewport so scrolled content & bottom sections are always readable
    const vpLines = [];
    const vpSeen = new Set();
    let vpChars = 0;
    const VP_LIMIT = 2400;
    for (const { el, offsetX, offsetY } of allNodes) {
      if (vpChars >= VP_LIMIT) break;
      if (el.closest?.('[data-becoming-overlay="1"]')) continue;
      const tag = el.tagName.toLowerCase();
      if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'svg') continue;
      const rawR = el.getBoundingClientRect();
      if (!rawR || rawR.width < 2 || rawR.height < 2) continue;
      const top = rawR.top + offsetY, bottom = rawR.bottom + offsetY, left = rawR.left + offsetX, right = rawR.right + offsetX;
      if (bottom < 0 || top > window.innerHeight || right < 0 || left > window.innerWidth) continue;
      if (tag === 'input' || tag === 'textarea') {
        if (!isSensitive(el)) {
          const v = String(el.value || '').trim();
          if (v && !vpSeen.has(v)) {
            vpSeen.add(v);
            vpLines.push(v.slice(0, 200));
            vpChars += v.length + 1;
          }
        }
        continue;
      }
      // Collect direct text from leaf/inline-only elements to preserve visual reading order without duplication
      let directText = '';
      for (const child of el.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) directText += child.nodeValue || '';
      }
      directText = directText.replace(/\\s+/g, ' ').trim();
      if (!directText) continue;
      const st = (el.ownerDocument?.defaultView || window).getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) continue;
      if (!vpSeen.has(directText)) {
        vpSeen.add(directText);
        const clipped = directText.slice(0, 260);
        vpLines.push(clipped);
        vpChars += clipped.length + 1;
      }
    }
    const viewportText = vpLines.join('\\n').slice(0, VP_LIMIT);

    const rawBody = (document.body?.innerText || '').replace(/\\r\\n/g, '\\n').replace(/[ \\t]+/g, ' ').replace(/\\n{3,}/g, '\\n\\n').trim();
    let textExcerpt = rawBody;
    if (rawBody.length > MAX_TEXT) {
      const headLen = Math.floor(MAX_TEXT * 0.42);
      const tailLen = MAX_TEXT - headLen - 20;
      textExcerpt = rawBody.slice(0, headLen) + '\\n…（中间正文已省略）…\\n' + rawBody.slice(-tailLen);
    }
    let queryMatches = undefined;
    if (QUERY) {
      const lines = rawBody.split('\\n').map((l) => l.trim()).filter(Boolean);
      queryMatches = lines.filter((l) => l.toLowerCase().includes(QUERY)).slice(0, 12).map((l) => l.slice(0, 200));
    }

    return {
      title: String(document.title || '').slice(0, 200),
      url: String(location.href || '').slice(0, 1000),
      viewport: { width: window.innerWidth, height: window.innerHeight },
      scroll: {
        x: Math.round(window.scrollX),
        y: Math.round(window.scrollY),
        max_y: Math.max(0, Math.round((document.documentElement?.scrollHeight || 0) - window.innerHeight))
      },
      ...(openDialogs.length ? { open_dialog_count: openDialogs.length } : {}),
      ...(activeDialogs.length ? { active_dialogs: activeDialogs } : {}),
      landmarks,
      ...(queryMatches ? { query_matches: queryMatches } : {}),
      ...(viewportText ? { viewport_text: viewportText } : {}),
      element_count: elements.length,
      elements,
      text_excerpt: textExcerpt
    };
  })()`, { forceFresh: true });
}

async function handleOpenTab(params) {
  const url = String(params.url || '');
  const activate = params.activate !== false;
  let tab;
  if (Number.isInteger(params.tab_id)) {
    tab = await chrome.tabs.update(params.tab_id, { url, active: activate });
  } else {
    tab = await chrome.tabs.create({ url, active: activate });
  }
  await waitForTabLoaded(tab.id, 15000);
  state.worldByTab.delete(tab.id);
  const refreshed = await ensureAttached(tab.id);
  await reportStateToServer();
  const page = await capturePageSnapshot(refreshed.id, { maxElements: 60, maxTextChars: 2800 }).catch(() => null);
  const screenshotDataUrl = activate ? await captureCompactScreenshot(refreshed.id) : null;
  return {
    tab_id: refreshed.id,
    title: String(refreshed.title || '').slice(0, 200),
    url: String(refreshed.url || url).slice(0, 1000),
    activated: activate,
    controlled: true,
    ...(page ? { page } : {}),
    ...(screenshotDataUrl ? { screenshot_data_url: screenshotDataUrl, screenshot_captured: true } : {})
  };
}

async function handleSwitchTab(params) {
  const tabId = params.tab_id;
  if (!Number.isInteger(tabId)) throw Error('tab_id is required');
  await chrome.tabs.update(tabId, { active: true });
  await new Promise((r) => setTimeout(r, 180));
  const tab = await ensureAttached(tabId);
  await reportStateToServer();
  const page = await capturePageSnapshot(tabId, { maxElements: 70, maxTextChars: 3500 }).catch(() => null);
  const screenshotDataUrl = await captureCompactScreenshot(tabId);
  return {
    tab_id: tab.id,
    switched: true,
    title: String(tab.title || '').slice(0, 200),
    url: String(tab.url || '').slice(0, 1000),
    ...(page ? { page } : {}),
    ...(screenshotDataUrl ? { screenshot_data_url: screenshotDataUrl, screenshot_captured: true } : {})
  };
}

async function handleGoBack(params) {
  const tabId = await resolveTargetTabId(params.tab_id);
  await activateTabIfNeeded(tabId);
  await ensureAttached(tabId);
  const direction = params.direction || 'back';
  if (direction === 'reload') {
    await cdp(tabId, 'Page.reload', {});
  } else {
    const hist = await cdp(tabId, 'Page.getNavigationHistory');
    const idx = hist?.currentIndex ?? 0;
    const entries = hist?.entries || [];
    const targetIdx = direction === 'forward' ? idx + 1 : idx - 1;
    if (targetIdx < 0 || targetIdx >= entries.length) {
      throw Error(direction === 'forward' ? 'no_forward_history' : 'no_back_history');
    }
    await cdp(tabId, 'Page.navigateToHistoryEntry', { entryId: entries[targetIdx].id });
  }
  await waitForDomSettle(tabId, { waitMs: 550 });
  state.worldByTab.delete(tabId);
  const refreshed = await chrome.tabs.get(tabId);
  const page = await capturePageSnapshot(tabId, { maxElements: 60, maxTextChars: 2800 }).catch(() => null);
  const screenshotDataUrl = await captureCompactScreenshot(tabId);
  return {
    tab_id: tabId,
    direction,
    url: String(refreshed?.url || '').slice(0, 1000),
    title: String(refreshed?.title || '').slice(0, 200),
    ...(page ? { page } : {}),
    ...(screenshotDataUrl ? { screenshot_data_url: screenshotDataUrl, screenshot_captured: true } : {})
  };
}

async function handleObservePage(params) {
  const tabId = await resolveTargetTabId(params.tab_id);
  await activateTabIfNeeded(tabId);
  const tab = await ensureAttached(tabId);
  const snapshot = await capturePageSnapshot(tabId, {
    maxElements: params.max_elements ?? 90,
    maxTextChars: params.max_text_chars ?? 5000,
    query: params.query ?? null,
    includeOffscreen: Boolean(params.include_offscreen)
  });

  const screenshotDataUrl = params.include_screenshot !== false
    ? await captureCompactScreenshot(tabId)
    : null;

  return {
    tab_id: tab.id,
    ...snapshot,
    ...(screenshotDataUrl ? { screenshot_data_url: screenshotDataUrl, screenshot_captured: true } : {})
  };
}

async function resolveElementCenter(tabId, ref, { checkSensitive = false } = {}) {
  const info = await evalInWorld(tabId, `(() => {
    const refs = globalThis.__becomingRefs;
    const el = refs instanceof Map ? refs.get(${JSON.stringify(ref)}) : null;
    if (!el || !el.isConnected) return { ok: false, error: 'stale_ref: 元素引用已失效，请重新调用 browser_observe_page' };
    el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return { ok: false, error: 'element_not_visible' };
    let ox = 0, oy = 0;
    try {
      let curWin = el.ownerDocument?.defaultView;
      while (curWin && curWin !== window && curWin.frameElement) {
        const fr = curWin.frameElement.getBoundingClientRect();
        ox += fr.left;
        oy += fr.top;
        curWin = curWin.parent;
      }
    } catch {}
    const tag = el.tagName.toLowerCase();
    const type = String(el.getAttribute('type') || '').toLowerCase();
    const ac = String(el.getAttribute('autocomplete') || '').toLowerCase();
    const name = String(el.getAttribute('name') || el.id || el.getAttribute('aria-label') || '').toLowerCase();
    const sensitive = (tag === 'input' || tag === 'textarea') && (
      type === 'password' ||
      /(?:current-password|new-password|one-time-code|cc-number|cc-csc|cc-exp)/.test(ac) ||
      /(?:password|passwd|cvv|cvc|card.?number|credit.?card|otp|pin.?code)/.test(name)
    );
    const label = (el.getAttribute('aria-label') || el.innerText || el.textContent || el.getAttribute('placeholder') || tag).replace(/\\s+/g, ' ').trim().slice(0, 80);
    return {
      ok: true,
      x: Math.round(ox + rect.left + rect.width / 2),
      y: Math.round(oy + rect.top + rect.height / 2),
      tag,
      label,
      sensitive
    };
  })()`);
  if (!info?.ok) throw Error(info?.error || 'element_not_found');
  if (checkSensitive && info.sensitive) {
    throw Error('sensitive_field_blocked: 检测到密码/验证码/支付卡等敏感字段，请由用户接管浏览器后手动填写');
  }
  return info;
}

async function dispatchCdpClick(tabId, x, y, { doubleClick = false } = {}) {
  await animateOverlayCursor(tabId, x, y, true);
  await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', clickCount: 0 });
  const clicks = doubleClick ? [1, 2] : [1];
  for (const count of clicks) {
    await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: count });
    await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: count });
  }
}

const KEY_DEFS = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 },
  Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  Home: { key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 },
  End: { key: 'End', code: 'End', windowsVirtualKeyCode: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 }
};

async function dispatchCdpKey(tabId, combo) {
  const parts = String(combo || '').split('+').filter(Boolean);
  const mainKey = parts.pop();
  let modifiers = 0;
  for (const mod of parts) {
    if (mod === 'Alt') modifiers |= 1;
    else if (mod === 'Control') modifiers |= 2;
    else if (mod === 'Meta') modifiers |= 4;
    else if (mod === 'Shift') modifiers |= 8;
  }
  const preset = KEY_DEFS[mainKey];
  const key = preset ? preset.key : mainKey;
  const code = preset ? preset.code : (mainKey.length === 1 && /[a-z]/i.test(mainKey) ? `Key${mainKey.toUpperCase()}` : mainKey);
  const vk = preset ? preset.windowsVirtualKeyCode : (mainKey.length === 1 ? mainKey.toUpperCase().charCodeAt(0) : 0);
  const text = modifiers === 0 && preset?.text ? preset.text : (modifiers === 0 && mainKey.length === 1 ? mainKey : undefined);

  await cdp(tabId, 'Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    modifiers,
    key,
    code,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
    ...(text ? { text, unmodifiedText: text } : {})
  });
  await cdp(tabId, 'Input.dispatchKeyEvent', {
    type: 'keyUp',
    modifiers,
    key,
    code,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk
  });
}

async function checkHitOcclusion(tabId, x, y, ref = null) {
  return evalInWorld(tabId, `(() => {
    const cx = ${Math.round(Number(x) || 0)};
    const cy = ${Math.round(Number(y) || 0)};
    const refKey = ${JSON.stringify(ref)};
    const target = refKey && globalThis.__becomingRefs instanceof Map ? globalThis.__becomingRefs.get(refKey) : null;
    let hit = document.elementFromPoint(cx, cy);
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(cx, cy);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    if (!hit || hit.closest?.('[data-becoming-overlay="1"]')) return { obscured: false };
    if (!target) return { obscured: false, top_tag: hit.tagName.toLowerCase(), top_text: String(hit.innerText || hit.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 60) };
    if (hit === target || target.contains(hit) || hit.contains(target)) return { obscured: false };
    return {
      obscured: true,
      obscurer: (hit.tagName.toLowerCase() + (hit.className && typeof hit.className === 'string' ? '.' + hit.className.trim().split(/\\s+/).slice(0, 2).join('.') : '') + ' ' + String(hit.innerText || hit.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 60)).trim()
    };
  })()`).catch(() => ({ obscured: false }));
}

async function handleClick(params) {
  const tabId = await resolveTargetTabId(params.tab_id);
  await activateTabIfNeeded(tabId);
  await ensureAttached(tabId);

  const beforeTabs = await chrome.tabs.query({ lastFocusedWindow: true });
  const beforeTabIds = new Set(beforeTabs.map((t) => t.id));
  const captureDiffText = () => evalInWorld(tabId, `(() => {
    const bodyText = String(document.body?.innerText || '');
    const vals = [];
    for (const f of document.querySelectorAll('input, textarea')) {
      const type = String(f.getAttribute('type') || '').toLowerCase();
      const ac = String(f.getAttribute('autocomplete') || '').toLowerCase();
      if (type === 'password' || /(?:password|one-time-code|cc-number|cc-csc)/.test(ac)) continue;
      const v = String(f.value || '').trim();
      if (v) vals.push(v.slice(0, 200));
      if (vals.length >= 20) break;
    }
    return {
      url: location.href,
      text: (bodyText + (vals.length ? '\\n' + vals.join('\\n') : '')).slice(0, 60000),
      dialogs: document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], .ant-modal-content, .el-dialog, .van-popup, .van-dialog, [aria-modal="true"]').length
    };
  })()`).catch(() => ({ url: '', text: '', dialogs: 0 }));

  const beforeState = await captureDiffText();

  let x = params.x;
  let y = params.y;
  let targetLabel = null;
  if (params.ref) {
    const resolved = await resolveElementCenter(tabId, params.ref);
    x = resolved.x;
    y = resolved.y;
    targetLabel = resolved.label;
  }

  const occlusion = await checkHitOcclusion(tabId, x, y, params.ref || null);
  const isHover = Boolean(params.hover);
  await updateTabOverlay(tabId, {
    active: true,
    takeover: false,
    label: isHover
      ? (targetLabel ? `正在悬停「${targetLabel.slice(0, 22)}」` : `正在悬停 (${Math.round(x)}, ${Math.round(y)})`)
      : (targetLabel ? `正在点击「${targetLabel.slice(0, 22)}」` : `正在点击 (${Math.round(x)}, ${Math.round(y)})`)
  });

  if (isHover) {
    await animateOverlayCursor(tabId, x, y, false);
    await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', clickCount: 0 });
  } else {
    await dispatchCdpClick(tabId, x, y, { doubleClick: Boolean(params.double_click) });
  }
  await waitForDomSettle(tabId, { waitMs: isHover ? 400 : 480 });

  // Detect if clicking opened a NEW tab (target="_blank" / window.open)
  const afterTabs = await chrome.tabs.query({ lastFocusedWindow: true });
  const newTab = afterTabs.find((t) => Number.isInteger(t.id) && !beforeTabIds.has(t.id) && /^https?:\/\//i.test(String(t.url || t.pendingUrl || '')));
  if (newTab) {
    await waitForTabLoaded(newTab.id, 15000);
    await activateTabIfNeeded(newTab.id);
    const attachedNew = await ensureAttached(newTab.id);
    await reportStateToServer();
    const newPage = await capturePageSnapshot(attachedNew.id, { maxElements: 65, maxTextChars: 3000 }).catch(() => null);
    const screenshotDataUrl = await captureCompactScreenshot(attachedNew.id);
    return {
      tab_id: attachedNew.id,
      source_tab_id: tabId,
      clicked: !isHover,
      hovered: isHover,
      effect: 'opened_new_tab',
      opened_new_tab: {
        tab_id: attachedNew.id,
        title: String(attachedNew.title || '').slice(0, 200),
        url: String(attachedNew.url || '').slice(0, 1000)
      },
      ...(params.ref ? { ref: params.ref } : {}),
      ...(targetLabel ? { target_label: targetLabel } : {}),
      x: Math.round(x),
      y: Math.round(y),
      url: String(attachedNew.url || '').slice(0, 1000),
      title: String(attachedNew.title || '').slice(0, 200),
      ...(newPage ? { page: newPage } : {}),
      ...(screenshotDataUrl ? { screenshot_data_url: screenshotDataUrl, screenshot_captured: true } : {})
    };
  }

  const refreshed = await chrome.tabs.get(tabId);
  const afterState = await captureDiffText();
  const page = await capturePageSnapshot(tabId, { maxElements: 65, maxTextChars: 3200 }).catch(() => null);
  const afterDialogs = Math.max(page?.open_dialog_count || 0, afterState.dialogs || 0);
  const dialogLines = Array.isArray(page?.active_dialogs)
    ? page.active_dialogs.map((d) => [d.text, ...(d.values || [])].filter(Boolean).join('\n')).join('\n')
    : '';
  const addedText = diffAddedTextLines(beforeState.text, [afterState.text, dialogLines].filter(Boolean).join('\n'));
  let effect = 'no_visible_change';
  if (String(refreshed?.url || '') !== String(beforeState.url || '')) effect = 'url_changed';
  else if (afterDialogs > (beforeState.dialogs || 0)) effect = 'dialog_opened';
  else if (afterDialogs < (beforeState.dialogs || 0)) effect = 'dialog_closed';
  else if (addedText.length > 0) effect = 'dom_mutated';

  const screenshotDataUrl = await captureCompactScreenshot(tabId);
  return {
    tab_id: tabId,
    clicked: !isHover,
    hovered: isHover,
    effect,
    ...(occlusion.obscured ? { obscured_by: occlusion.obscurer } : {}),
    ...(addedText.length ? { added_text: addedText } : {}),
    ...(params.ref ? { ref: params.ref } : {}),
    ...(targetLabel ? { target_label: targetLabel } : {}),
    x: Math.round(x),
    y: Math.round(y),
    url: String(refreshed?.url || '').slice(0, 1000),
    title: String(refreshed?.title || '').slice(0, 200),
    ...(page ? { page } : {}),
    ...(screenshotDataUrl ? { screenshot_data_url: screenshotDataUrl, screenshot_captured: true } : {})
  };
}

async function handleType(params) {
  const tabId = await resolveTargetTabId(params.tab_id);
  await activateTabIfNeeded(tabId);
  await ensureAttached(tabId);
  let targetLabel = null;
  if (params.ref) {
    const resolved = await resolveElementCenter(tabId, params.ref, { checkSensitive: true });
    targetLabel = resolved.label;
    await dispatchCdpClick(tabId, resolved.x, resolved.y);
  } else {
    const activeSensitive = await evalInWorld(tabId, `(() => {
      const el = document.activeElement;
      if (!el) return false;
      const type = String(el.getAttribute?.('type') || '').toLowerCase();
      const ac = String(el.getAttribute?.('autocomplete') || '').toLowerCase();
      return type === 'password' || /(?:current-password|new-password|one-time-code|cc-number|cc-csc)/.test(ac);
    })()`).catch(() => false);
    if (activeSensitive) {
      throw Error('sensitive_field_blocked: 当前焦点处于密码/验证码/支付输入框，请由用户接管后手动填写');
    }
  }

  if (params.clear_first !== false) {
    await dispatchCdpKey(tabId, 'Control+a');
    await dispatchCdpKey(tabId, 'Backspace');
  }
  await cdp(tabId, 'Input.insertText', { text: String(params.text || '') });
  if (params.press_enter) {
    await dispatchCdpKey(tabId, 'Enter');
  }
  await waitForDomSettle(tabId, { waitMs: params.press_enter ? 500 : 250 });
  const refreshed = await chrome.tabs.get(tabId);
  const page = params.press_enter
    ? await capturePageSnapshot(tabId, { maxElements: 60, maxTextChars: 2400 }).catch(() => null)
    : null;
  const screenshotDataUrl = params.press_enter ? await captureCompactScreenshot(tabId) : null;
  return {
    tab_id: tabId,
    typed_chars: String(params.text || '').length,
    ...(params.ref ? { ref: params.ref } : {}),
    ...(targetLabel ? { target_label: targetLabel } : {}),
    pressed_enter: Boolean(params.press_enter),
    url: String(refreshed?.url || '').slice(0, 1000),
    title: String(refreshed?.title || '').slice(0, 200),
    ...(page ? { page } : {}),
    ...(screenshotDataUrl ? { screenshot_data_url: screenshotDataUrl, screenshot_captured: true } : {})
  };
}

async function handlePressKey(params) {
  const tabId = await resolveTargetTabId(params.tab_id);
  await activateTabIfNeeded(tabId);
  await ensureAttached(tabId);
  await dispatchCdpKey(tabId, params.key);
  await waitForDomSettle(tabId, { waitMs: 320 });
  const page = await capturePageSnapshot(tabId, { maxElements: 55, maxTextChars: 2000 }).catch(() => null);
  const screenshotDataUrl = await captureCompactScreenshot(tabId);
  return {
    tab_id: tabId,
    key: params.key,
    pressed: true,
    ...(page ? { page } : {}),
    ...(screenshotDataUrl ? { screenshot_data_url: screenshotDataUrl, screenshot_captured: true } : {})
  };
}

async function handleScroll(params) {
  const tabId = await resolveTargetTabId(params.tab_id);
  await activateTabIfNeeded(tabId);
  await ensureAttached(tabId);
  let containerScroll = null;
  if (params.ref) {
    await resolveElementCenter(tabId, params.ref);
  } else {
    const amount = Number(params.amount) || 600;
    const dir = params.direction || 'down';
    const deltaX = dir === 'right' ? amount : dir === 'left' ? -amount : 0;
    const deltaY = dir === 'down' ? amount : dir === 'up' ? -amount : 0;

    // Detect open modal/dialog or inner scrollable container so modals & SPA panels scroll reliably
    const scrollTarget = await evalInWorld(tabId, `(() => {
      const dialogSel = 'dialog[open], [role="dialog"], .ant-modal-body, .ant-drawer-body, .el-dialog__body, .van-popup, .van-dialog__content, [aria-modal="true"]';
      const isScrollable = (el) => {
        const st = getComputedStyle(el);
        const ovY = st.overflowY === 'auto' || st.overflowY === 'scroll';
        const ovX = st.overflowX === 'auto' || st.overflowX === 'scroll';
        return (ovY && el.scrollHeight > el.clientHeight + 20) || (ovX && el.scrollWidth > el.clientWidth + 20);
      };
      for (const d of document.querySelectorAll(dialogSel)) {
        const r = d.getBoundingClientRect();
        if (r.width < 40 || r.height < 40) continue;
        const candidates = [d, ...d.querySelectorAll('*')];
        for (const c of candidates) {
          if (isScrollable(c)) {
            const cr = c.getBoundingClientRect();
            const beforeTop = c.scrollTop;
            c.scrollBy({ left: ${deltaX}, top: ${deltaY}, behavior: 'instant' });
            return {
              kind: 'dialog_container',
              x: Math.round(cr.left + cr.width / 2),
              y: Math.round(cr.top + cr.height / 2),
              moved: c.scrollTop !== beforeTop,
              scroll: { x: Math.round(c.scrollLeft), y: Math.round(c.scrollTop), max_y: Math.max(0, Math.round(c.scrollHeight - c.clientHeight)) }
            };
          }
        }
      }
      return { kind: 'viewport', x: Math.round(window.innerWidth / 2), y: Math.round(window.innerHeight / 2), moved: false };
    })()`).catch(() => ({ kind: 'viewport', x: 400, y: 300, moved: false }));

    if (scrollTarget.kind === 'dialog_container' && scrollTarget.moved) {
      containerScroll = scrollTarget.scroll;
    } else {
      const beforeWinY = await evalInWorld(tabId, `Math.round(window.scrollY)`).catch(() => 0);
      await cdp(tabId, 'Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: scrollTarget.x || 400,
        y: scrollTarget.y || 300,
        deltaX,
        deltaY
      });
      await new Promise((r) => setTimeout(r, 320));
      const afterWinY = await evalInWorld(tabId, `Math.round(window.scrollY)`).catch(() => 0);
      // Fallback: if window did not scroll (SPA uses an inner main overflow container), scroll the largest scrollable container
      if (afterWinY === beforeWinY && deltaY !== 0) {
        const fallback = await evalInWorld(tabId, `(() => {
          let best = null, bestArea = 0;
          for (const el of document.querySelectorAll('main, section, div')) {
            if (el.closest?.('[data-becoming-overlay="1"]')) continue;
            const st = getComputedStyle(el);
            if ((st.overflowY === 'auto' || st.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 40) {
              const r = el.getBoundingClientRect();
              const area = r.width * r.height;
              if (area > bestArea && r.height > 200) { best = el; bestArea = area; }
            }
          }
          if (!best) return null;
          best.scrollBy({ left: ${deltaX}, top: ${deltaY}, behavior: 'instant' });
          return { x: Math.round(best.scrollLeft), y: Math.round(best.scrollTop), max_y: Math.max(0, Math.round(best.scrollHeight - best.clientHeight)) };
        })()`).catch(() => null);
        if (fallback) containerScroll = fallback;
      }
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  const page = await capturePageSnapshot(tabId, { maxElements: 65, maxTextChars: 2400 }).catch(() => null);
  const pos = containerScroll || page?.scroll || await evalInWorld(tabId, `({ x: Math.round(window.scrollX), y: Math.round(window.scrollY), max_y: Math.max(0, Math.round((document.documentElement?.scrollHeight || 0) - window.innerHeight)) })`);
  const screenshotDataUrl = await captureCompactScreenshot(tabId);
  return {
    tab_id: tabId,
    scrolled: true,
    scroll: pos,
    ...(page ? { page } : {}),
    ...(screenshotDataUrl ? { screenshot_data_url: screenshotDataUrl, screenshot_captured: true } : {})
  };
}

async function handleWait(params) {
  const tabId = await resolveTargetTabId(params.tab_id);
  const ms = Math.max(200, Math.min(15000, Number(params.ms) || 1500));
  const waitText = typeof params.wait_for_text === 'string' && params.wait_for_text.trim() ? params.wait_for_text.trim() : null;
  const started = Date.now();
  if (!waitText) {
    await new Promise((r) => setTimeout(r, ms));
    return { tab_id: tabId, waited_ms: Date.now() - started };
  }
  await ensureAttached(tabId);
  const deadline = started + ms;
  while (Date.now() < deadline) {
    const found = await evalInWorld(tabId, `Boolean((document.body?.innerText || '').includes(${JSON.stringify(waitText)}))`).catch(() => false);
    if (found) {
      return { tab_id: tabId, matched: true, wait_for_text: waitText, waited_ms: Date.now() - started };
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return { tab_id: tabId, matched: false, wait_for_text: waitText, waited_ms: Date.now() - started };
}

async function handleCloseTab(params) {
  const tabId = params.tab_id;
  if (!Number.isInteger(tabId)) throw Error('tab_id is required');
  if (!state.controlledTabs.has(tabId) && !params.force) {
    throw Error('protected_user_tab: 该标签页不是由 Becoming 创建/托管的标签页，默认拒绝关闭（如需关闭请显式传 force=true）');
  }
  await detachTab(tabId, { destroyOverlay: false });
  state.controlledTabs.delete(tabId);
  await chrome.tabs.remove(tabId);
  await reportStateToServer();
  return { tab_id: tabId, closed: true };
}

async function executeBridgeCommand(cmd) {
  const { command_id: commandId, action, params = {} } = cmd;
  if (state.humanTakeover && action !== 'list_tabs' && action !== 'observe_page') {
    await submitCommandResult(commandId, false, null, 'human_takeover_active: 用户已接管浏览器控制权');
    return;
  }

  state.activeActionLabel = ACTION_LABELS[action] || `正在执行 ${action}`;
  broadcastStatusToPanel();
  await syncAllOverlays();

  try {
    let result;
    switch (action) {
      case 'list_tabs': result = await handleListTabs(params); break;
      case 'open_tab': result = await handleOpenTab(params); break;
      case 'switch_tab': result = await handleSwitchTab(params); break;
      case 'go_back': result = await handleGoBack(params); break;
      case 'observe_page': result = await handleObservePage(params); break;
      case 'click': result = await handleClick(params); break;
      case 'type': result = await handleType(params); break;
      case 'press_key': result = await handlePressKey(params); break;
      case 'scroll': result = await handleScroll(params); break;
      case 'wait': result = await handleWait(params); break;
      case 'close_tab': result = await handleCloseTab(params); break;
      default: throw Error(`Unsupported browser action: ${action}`);
    }
    await submitCommandResult(commandId, true, result, null);
  } catch (err) {
    await submitCommandResult(commandId, false, null, err?.message || 'browser_action_failed');
  }
}

async function submitCommandResult(commandId, ok, result, error) {
  try {
    await fetch(`${state.serverUrl}/api/browser-bridge/result`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        session_id: state.sessionId,
        command_id: commandId,
        ok: Boolean(ok),
        result: ok ? result : null,
        error: ok ? null : String(error || 'browser_action_failed').slice(0, 300)
      })
    });
  } catch {}
}

async function setTakeoverState(takeover, reason = 'user_takeover') {
  state.humanTakeover = Boolean(takeover);
  if (state.humanTakeover) {
    state.activeActionLabel = '已交由你手动控制';
  }
  await syncAllOverlays();
  broadcastStatusToPanel();
  try {
    await fetch(`${state.serverUrl}/api/browser-bridge/takeover`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        session_id: state.sessionId,
        human_takeover: state.humanTakeover,
        reason
      })
    });
  } catch {}
}

function scheduleReconnect() {
  if (state.reconnectTimer) return;
  if (state.connectionState === 'auth_required') return;
  const delays = [1500, 3000, 6000, 12000];
  const delay = delays[Math.min(state.reconnectAttempt, delays.length - 1)];
  state.reconnectAttempt++;
  state.reconnectTimer = setTimeout(() => {
    state.reconnectTimer = null;
    void connectBridge();
  }, delay);
}

function disconnectBridge() {
  if (state.reconnectTimer) {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }
  if (state.streamController) {
    try { state.streamController.abort(); } catch {}
    state.streamController = null;
  }
  state.connectionState = 'disconnected';
  broadcastStatusToPanel();
}

async function connectBridge() {
  await loadConfig();
  if (state.streamController) {
    try { state.streamController.abort(); } catch {}
    state.streamController = null;
  }
  if (state.reconnectTimer) {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }

  const controller = new AbortController();
  state.streamController = controller;
  state.connectionState = 'connecting';
  state.lastError = null;
  broadcastStatusToPanel();

  const qs = new URLSearchParams({
    session_id: state.sessionId,
    extension_id: chrome.runtime.id,
    version: EXTENSION_VERSION
  });

  try {
    const res = await fetch(`${state.serverUrl}/api/browser-bridge/stream?${qs.toString()}`, {
      method: 'GET',
      headers: authHeaders({ Accept: 'text/event-stream' }),
      signal: controller.signal
    });
    if (res.status === 401) {
      state.connectionState = 'auth_required';
      state.lastError = '请先在侧边栏登录你的 Becoming 账号';
      broadcastStatusToPanel();
      return;
    }
    if (!res.ok || !res.body) {
      throw Error(`HTTP ${res.status}`);
    }

    state.connectionState = 'connected';
    state.reconnectAttempt = 0;
    state.lastError = null;
    broadcastStatusToPanel();

    // Keep Chrome MV3 Service Worker alive past the 30s idle timer while bridge is connected
    touchMv3Keepalive();
    const mv3Heartbeat = setInterval(touchMv3Keepalive, 18000);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    const handleFrame = (frame) => {
      touchMv3Keepalive();
      let eventName = 'message';
      const dataLines = [];
      for (const line of frame.split(/\r?\n/)) {
        if (line.startsWith('event:')) eventName = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
      }
      if (!dataLines.length) return;
      let payload;
      try { payload = JSON.parse(dataLines.join('\n')); } catch { return; }

      if (eventName === 'ping') {
        return;
      }
      if (eventName === 'ready') {
        if (payload?.session_id) state.sessionId = payload.session_id;
        void reportStateToServer();
        broadcastStatusToPanel();
      } else if (eventName === 'command') {
        void executeBridgeCommand(payload);
      } else if (eventName === 'control') {
        if (payload?.type === 'task_started') {
          state.taskActive = true;
          state.activeActionLabel = 'Becoming 正在思考并准备操作…';
          void syncAllOverlays();
          broadcastStatusToPanel();
        } else if (payload?.type === 'task_ended') {
          state.taskActive = false;
          state.activeActionLabel = '';
          void syncAllOverlays();
          broadcastStatusToPanel();
        } else if (payload?.type === 'takeover') {
          state.humanTakeover = true;
          void syncAllOverlays();
          broadcastStatusToPanel();
        } else if (payload?.type === 'resume') {
          state.humanTakeover = false;
          void syncAllOverlays();
          broadcastStatusToPanel();
        } else if (payload?.type === 'reload') {
          try { chrome.runtime.reload(); } catch {}
        }
      }
    };

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        touchMv3Keepalive();
        buffer += decoder.decode(value, { stream: true });
        let match;
        while ((match = /\r?\n\r?\n/.exec(buffer))) {
          const frame = buffer.slice(0, match.index);
          buffer = buffer.slice(match.index + match[0].length);
          handleFrame(frame);
        }
      }
    } finally {
      clearInterval(mv3Heartbeat);
    }
  } catch (err) {
    if (controller.signal.aborted) return;
    state.connectionState = 'error';
    state.lastError = err?.message || '无法连接 Becoming 服务';
    broadcastStatusToPanel();
  } finally {
    if (state.streamController === controller) {
      state.streamController = null;
      if (state.connectionState === 'connected') {
        state.connectionState = 'disconnected';
        broadcastStatusToPanel();
      }
      scheduleReconnect();
    }
  }
}

// Handle events from Shadow DOM overlay pills (Take Over / Resume / Stop)
chrome.debugger.onEvent.addListener((source, method, params) => {
  const tabId = source?.tabId;
  if (!Number.isInteger(tabId)) return;
  if (method === 'Runtime.bindingCalled' && params?.name === '__becomingOverlayEvent') {
    let evt = null;
    try { evt = JSON.parse(params.payload); } catch {}
    if (evt?.type === 'takeover') {
      void setTakeoverState(true, 'overlay_button');
    } else if (evt?.type === 'resume') {
      void setTakeoverState(false, 'overlay_button');
    } else if (evt?.type === 'stop') {
      void setTakeoverState(true, 'overlay_stop').then(() => releaseAllControl({ destroyOverlay: true }));
    }
  } else if (method === 'Page.frameNavigated' && !params?.frame?.parentId) {
    state.worldByTab.delete(tabId);
  } else if (method === 'Page.javascriptDialogOpening') {
    void cdp(tabId, 'Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
  }
});

chrome.debugger.onDetach.addListener((source) => {
  const tabId = source?.tabId;
  if (!Number.isInteger(tabId)) return;
  state.attachedTabs.delete(tabId);
  state.worldByTab.delete(tabId);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  state.controlledTabs.delete(tabId);
  state.attachedTabs.delete(tabId);
  state.worldByTab.delete(tabId);
  void reportStateToServer();
});

chrome.tabs.onActivated.addListener(() => {
  void reportStateToServer();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm?.name === KEEPALIVE_ALARM) {
    if (state.connectionState !== 'connected' && state.connectionState !== 'connecting' && state.connectionState !== 'auth_required') {
      void connectBridge();
    }
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    if (msg?.type === 'becoming:get_status') {
      await loadConfig();
      sendResponse({ ok: true, status: publicStatus() });
      return;
    }
    if (msg?.type === 'becoming:configure') {
      const nextUrl = normalizeServerUrl(msg.serverUrl);
      const patch = { serverUrl: nextUrl };
      if (msg.authToken !== undefined) patch.authToken = msg.authToken || null;
      await chrome.storage.local.set(patch);
      state.serverUrl = nextUrl;
      if (msg.authToken !== undefined) state.authToken = msg.authToken || null;
      state.reconnectAttempt = 0;
      disconnectBridge();
      void connectBridge();
      sendResponse({ ok: true, status: publicStatus() });
      return;
    }
    if (msg?.type === 'becoming:set_auth_token') {
      state.authToken = msg.token || null;
      await chrome.storage.local.set({ authToken: state.authToken });
      state.reconnectAttempt = 0;
      disconnectBridge();
      void connectBridge();
      sendResponse({ ok: true, status: publicStatus() });
      return;
    }
    if (msg?.type === 'becoming:reconnect') {
      state.reconnectAttempt = 0;
      disconnectBridge();
      void connectBridge();
      sendResponse({ ok: true, status: publicStatus() });
      return;
    }
    if (msg?.type === 'becoming:toggle_takeover') {
      await setTakeoverState(Boolean(msg.takeover), 'panel_button');
      sendResponse({ ok: true, status: publicStatus() });
      return;
    }
    if (msg?.type === 'becoming:stop_control') {
      await releaseAllControl({ destroyOverlay: true });
      sendResponse({ ok: true, status: publicStatus() });
      return;
    }
    if (msg?.type === 'becoming:open_web') {
      await loadConfig();
      await chrome.tabs.create({ url: state.serverUrl, active: true });
      sendResponse({ ok: true });
      return;
    }
    sendResponse({ ok: false, error: 'unknown_message' });
  })().catch((err) => {
    sendResponse({ ok: false, error: err?.message || 'extension_error' });
  });
  return true;
});

async function bootstrap() {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch {}
  try {
    chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
  } catch {}
  await loadConfig();
  void connectBridge();
}

chrome.runtime.onInstalled.addListener(() => { void bootstrap(); });
chrome.runtime.onStartup.addListener(() => { void bootstrap(); });
void bootstrap();
