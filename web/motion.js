const EASE_STANDARD = 'cubic-bezier(0.2, 0, 0, 1)';
const EASE_DECELERATE = 'cubic-bezier(0.16, 1, 0.3, 1)';
const EASE_ACCELERATE = 'cubic-bezier(0.4, 0, 1, 1)';
const EASE_SPRING = 'cubic-bezier(0.34, 1.4, 0.64, 1)';

const reducedQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-reduced-motion: reduce)')
  : null;
let reducedMotion = reducedQuery ? reducedQuery.matches : false;
if (reducedQuery) {
  const onChange = (event) => { reducedMotion = Boolean(event.matches); };
  if (typeof reducedQuery.addEventListener === 'function') reducedQuery.addEventListener('change', onChange);
  else if (typeof reducedQuery.addListener === 'function') reducedQuery.addListener(onChange);
}

export function prefersReducedMotion() {
  return reducedMotion;
}

export function scrollBehavior() {
  return reducedMotion ? 'auto' : 'smooth';
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));

function animationsFinished(el) {
  if (!el || typeof el.getAnimations !== 'function') return Promise.resolve();
  const anims = el.getAnimations().filter((a) => a.playState !== 'finished' && a.playState !== 'idle');
  if (!anims.length) return Promise.resolve();
  return Promise.allSettled(anims.map((a) => a.finished));
}

/* ==================== Dialogs ==================== */
const dialogStates = new WeakMap();

function getDialogState(dialog) {
  let st = dialogStates.get(dialog);
  if (!st) {
    st = { gen: 0, closingPromise: null, cancelBound: false, checkDirty: null };
    dialogStates.set(dialog, st);
  }
  return st;
}

export function openDialog(dialog, { checkDirty } = {}) {
  if (!dialog) return;
  const st = getDialogState(dialog);
  if (typeof checkDirty === 'function') st.checkDirty = checkDirty;

  if (!st.cancelBound) {
    st.cancelBound = true;
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      void closeDialog(dialog);
    });
  }

  st.gen += 1;
  const myGen = st.gen;
  st.closingPromise = null;

  if (dialog.open) {
    if (dialog.dataset.motion === 'closing') {
      dialog.dataset.motion = 'open';
    } else if (!dialog.dataset.motion) {
      dialog.dataset.motion = 'open';
    }
    return;
  }

  dialog.dataset.motion = 'entering';
  try {
    dialog.showModal();
  } catch {
    delete dialog.dataset.motion;
    return;
  }

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (st.gen === myGen && dialog.open && dialog.dataset.motion === 'entering') {
        dialog.dataset.motion = 'open';
      }
    });
  });
}

export async function closeDialog(dialog, { checkDirty } = {}) {
  if (!dialog || !dialog.open) return false;
  const st = getDialogState(dialog);
  if (st.closingPromise) return st.closingPromise;
  if (st.dirtyChecking) return false;

  const dirtyCheck = typeof checkDirty === 'function' ? checkDirty : st.checkDirty;
  if (typeof dirtyCheck === 'function') {
    let isDirty = false;
    try { isDirty = Boolean(dirtyCheck()); } catch { isDirty = false; }
    if (isDirty) {
      st.dirtyChecking = true;
      let discard = false;
      try {
        discard = await confirmDialog({
          title: '放弃未保存的修改？',
          description: '当前有尚未保存的内容，关闭后这些修改将会丢失。',
          confirmLabel: '放弃修改',
          cancelLabel: '继续编辑',
          danger: true
        });
      } finally {
        st.dirtyChecking = false;
      }
      if (!discard || !dialog.open) return false;
    }
  }

  st.gen += 1;
  const myGen = st.gen;
  const runClose = async () => {
    dialog.dataset.motion = 'closing';
    await nextFrame();
    if (st.gen !== myGen) return false;
    const fallbackMs = prefersReducedMotion() ? 140 : 320;
    await Promise.race([animationsFinished(dialog), delay(fallbackMs)]);
    if (st.gen !== myGen || dialog.dataset.motion !== 'closing') return false;
    delete dialog.dataset.motion;
    st.closingPromise = null;
    if (dialog.open) dialog.close();
    return true;
  };

  st.closingPromise = runClose();
  try {
    return await st.closingPromise;
  } finally {
    if (st.gen === myGen) st.closingPromise = null;
  }
}

/* ==================== Presence ==================== */
const presenceStates = new WeakMap();

export function setPresence(el, visible, { onHidden } = {}) {
  if (!el) return;
  let st = presenceStates.get(el);
  if (!st) {
    st = { gen: 0 };
    presenceStates.set(el, st);
  }
  st.gen += 1;
  const myGen = st.gen;

  if (visible) {
    if (el.hidden) {
      el.dataset.presence = 'entering';
      el.hidden = false;
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (st.gen === myGen && el.dataset.presence === 'entering') {
            el.dataset.presence = 'open';
          }
        });
      });
    } else {
      el.dataset.presence = 'open';
    }
    return;
  }

  if (el.hidden && !el.dataset.presence) return;
  el.dataset.presence = 'closing';
  requestAnimationFrame(async () => {
    if (st.gen !== myGen) return;
    const fallbackMs = prefersReducedMotion() ? 140 : 240;
    await Promise.race([animationsFinished(el), delay(fallbackMs)]);
    if (st.gen !== myGen || el.dataset.presence !== 'closing') return;
    el.hidden = true;
    delete el.dataset.presence;
    if (typeof onHidden === 'function') onHidden();
  });
}

/* ==================== Smooth Toggle & Details ==================== */
const toggleStates = new WeakMap();
const detailsStates = new WeakMap();

function getDetailsBody(detailsEl) {
  const children = [...detailsEl.children].filter((node) => node.tagName !== 'SUMMARY');
  if (!children.length) return null;
  if (children.length === 1) return children[0];
  let wrapper = detailsEl.querySelector(':scope > .details-motion-body');
  if (!wrapper) {
    wrapper = document.createElement('div');
    wrapper.className = 'details-motion-body';
    for (const child of children) wrapper.append(child);
    detailsEl.append(wrapper);
  }
  return wrapper;
}

async function toggleDetailsSmooth(detailsEl, open) {
  let st = detailsStates.get(detailsEl);
  if (!st) {
    st = { gen: 0, anim: null };
    detailsStates.set(detailsEl, st);
  }
  const targetOpen = Boolean(open);
  const body = getDetailsBody(detailsEl);
  if (!body || prefersReducedMotion()) {
    st.gen += 1;
    st.anim?.cancel();
    st.anim = null;
    delete detailsEl.dataset.closing;
    detailsEl.open = targetOpen;
    return;
  }

  st.gen += 1;
  const myGen = st.gen;

  if (targetOpen) {
    const wasOpen = detailsEl.open;
    const startH = wasOpen ? body.getBoundingClientRect().height : 0;
    const startOp = wasOpen ? (parseFloat(getComputedStyle(body).opacity) || 0) : 0;
    st.anim?.cancel();
    st.anim = null;
    delete detailsEl.dataset.closing;
    detailsEl.open = true;

    const endH = body.scrollHeight;
    if (endH <= 0) return;

    const prevOverflow = body.style.overflow;
    body.style.overflow = 'hidden';
    const anim = body.animate(
      [
        { height: `${startH}px`, opacity: startOp, transform: startH < 2 ? 'translateY(-4px)' : 'none' },
        { height: `${endH}px`, opacity: 1, transform: 'translateY(0)' }
      ],
      { duration: 240, easing: EASE_DECELERATE }
    );
    st.anim = anim;
    try { await anim.finished; } catch {}
    if (st.gen === myGen) {
      body.style.overflow = prevOverflow;
      st.anim = null;
    }
    return;
  }

  if (!detailsEl.open) return;
  const startH = body.getBoundingClientRect().height;
  const startOp = parseFloat(getComputedStyle(body).opacity) || 1;
  st.anim?.cancel();
  st.anim = null;
  detailsEl.dataset.closing = 'true';

  const prevOverflow = body.style.overflow;
  body.style.overflow = 'hidden';
  const anim = body.animate(
    [
      { height: `${startH}px`, opacity: startOp, transform: 'translateY(0)' },
      { height: '0px', opacity: 0, transform: 'translateY(-4px)' }
    ],
    { duration: 190, easing: EASE_ACCELERATE }
  );
  st.anim = anim;
  try { await anim.finished; } catch {}
  if (st.gen === myGen) {
    detailsEl.open = false;
    delete detailsEl.dataset.closing;
    body.style.overflow = prevOverflow;
    st.anim = null;
  }
}

export function enhanceDetails(detailsEl) {
  if (!detailsEl || detailsEl.tagName !== 'DETAILS' || detailsEl.dataset.motionEnhanced === '1') return;
  detailsEl.dataset.motionEnhanced = '1';
  const summary = detailsEl.querySelector(':scope > summary');
  if (!summary) return;
  summary.addEventListener('click', (event) => {
    if (event.target.closest('a, input, select, textarea')) return;
    event.preventDefault();
    const isEffectivelyOpen = detailsEl.open && detailsEl.dataset.closing !== 'true';
    void toggleDetailsSmooth(detailsEl, !isEffectivelyOpen);
  });
}

export async function smoothToggle(el, open) {
  if (!el) return;
  if (el.tagName === 'DETAILS') {
    enhanceDetails(el);
    return toggleDetailsSmooth(el, open);
  }
  const targetOpen = Boolean(open);
  let st = toggleStates.get(el);
  if (!st) {
    st = { gen: 0, anim: null };
    toggleStates.set(el, st);
  }
  st.gen += 1;
  const myGen = st.gen;

  if (prefersReducedMotion()) {
    st.anim?.cancel();
    st.anim = null;
    el.hidden = !targetOpen;
    el.dataset.expanded = targetOpen ? 'true' : 'false';
    return;
  }

  if (targetOpen) {
    const wasVisible = !el.hidden;
    const startH = wasVisible ? el.getBoundingClientRect().height : 0;
    const startOp = wasVisible ? (parseFloat(getComputedStyle(el).opacity) || 0) : 0;
    st.anim?.cancel();
    st.anim = null;
    el.hidden = false;
    el.dataset.expanded = 'true';

    const endH = el.scrollHeight;
    if (endH <= 0) return;

    const prevOverflow = el.style.overflow;
    el.style.overflow = 'hidden';
    const anim = el.animate(
      [
        { height: `${startH}px`, opacity: startOp, transform: startH < 2 ? 'translateY(-4px)' : 'none' },
        { height: `${endH}px`, opacity: 1, transform: 'translateY(0)' }
      ],
      { duration: 240, easing: EASE_DECELERATE }
    );
    st.anim = anim;
    try { await anim.finished; } catch {}
    if (st.gen === myGen) {
      el.style.overflow = prevOverflow;
      st.anim = null;
    }
    return;
  }

  if (el.hidden) return;
  const startH = el.getBoundingClientRect().height;
  const startOp = parseFloat(getComputedStyle(el).opacity) || 1;
  st.anim?.cancel();
  st.anim = null;
  el.dataset.expanded = 'false';

  const prevOverflow = el.style.overflow;
  el.style.overflow = 'hidden';
  const anim = el.animate(
    [
      { height: `${startH}px`, opacity: startOp, transform: 'translateY(0)' },
      { height: '0px', opacity: 0, transform: 'translateY(-4px)' }
    ],
    { duration: 190, easing: EASE_ACCELERATE }
  );
  st.anim = anim;
  try { await anim.finished; } catch {}
  if (st.gen === myGen) {
    el.hidden = true;
    el.style.overflow = prevOverflow;
    st.anim = null;
  }
}

/* ==================== FLIP List ==================== */
const flipAnims = new WeakMap();

export function flipList(container, itemSelector, mutateFn) {
  if (typeof mutateFn !== 'function') return;
  if (!container || prefersReducedMotion()) {
    mutateFn();
    return;
  }

  const prevNodes = [...container.querySelectorAll(itemSelector)];
  const firstRects = new Map();
  for (const node of prevNodes) {
    firstRects.set(node, node.getBoundingClientRect());
  }
  for (const node of prevNodes) {
    const prevAnim = flipAnims.get(node);
    if (prevAnim) {
      prevAnim.cancel();
      flipAnims.delete(node);
    }
  }

  mutateFn();

  const nextNodes = [...container.querySelectorAll(itemSelector)];
  for (const node of nextNodes) {
    const first = firstRects.get(node);
    if (!first) {
      const enterAnim = node.animate(
        [
          { opacity: 0, transform: 'translate3d(0, 4px, 0)' },
          { opacity: 1, transform: 'translate3d(0, 0, 0)' }
        ],
        { duration: 200, easing: EASE_DECELERATE }
      );
      flipAnims.set(node, enterAnim);
      continue;
    }
    const last = node.getBoundingClientRect();
    const dx = first.left - last.left;
    const dy = first.top - last.top;
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
      const anim = node.animate(
        [
          { transform: `translate3d(${dx}px, ${dy}px, 0)` },
          { transform: 'translate3d(0, 0, 0)' }
        ],
        { duration: 280, easing: EASE_STANDARD }
      );
      flipAnims.set(node, anim);
    }
  }
}

/* ==================== Sliding Indicator ==================== */
const indicatorStates = new WeakMap();

export function syncSlidingIndicator(groupEl, activeEl, { axis = 'x' } = {}) {
  if (!groupEl) return;
  let st = indicatorStates.get(groupEl);
  if (!st) {
    let indicator = groupEl.querySelector(':scope > .sliding-indicator');
    if (!indicator) {
      indicator = document.createElement('span');
      indicator.className = 'sliding-indicator';
      indicator.setAttribute('aria-hidden', 'true');
      groupEl.prepend(indicator);
    }
    groupEl.classList.add('has-sliding-indicator');
    st = { indicator, activeEl: null, axis, initialized: false, lastRect: null, anim: null, ro: null };
    if (typeof ResizeObserver === 'function') {
      st.ro = new ResizeObserver(() => {
        if (!groupEl.isConnected) {
          st.ro?.disconnect();
          st.ro = null;
          return;
        }
        if (st.activeEl && st.activeEl.isConnected) {
          positionIndicator(groupEl, st, true);
        }
      });
      st.ro.observe(groupEl);
    }
    indicatorStates.set(groupEl, st);
  }
  st.axis = axis;
  st.activeEl = activeEl || null;
  positionIndicator(groupEl, st, false);
}

function positionIndicator(groupEl, st, isResize) {
  const { indicator, activeEl } = st;
  if (!activeEl || !activeEl.isConnected) {
    indicator.style.opacity = '0';
    return;
  }

  const groupRect = groupEl.getBoundingClientRect();
  const targetRect = activeEl.getBoundingClientRect();
  if (!groupRect.width && !groupRect.height) return;
  if (!targetRect.width && !targetRect.height) return;

  const x = targetRect.left - groupRect.left + groupEl.scrollLeft - groupEl.clientLeft;
  const y = targetRect.top - groupRect.top + groupEl.scrollTop - groupEl.clientTop;
  const w = targetRect.width;
  const h = targetRect.height;

  const prev = st.lastRect;
  const shouldAnimate = st.initialized && !isResize && !prefersReducedMotion() && prev;

  st.anim?.cancel();
  st.anim = null;

  indicator.style.width = `${w}px`;
  indicator.style.height = `${h}px`;
  indicator.style.opacity = '1';
  indicator.style.transform = `translate3d(${x}px, ${y}px, 0)`;

  if (shouldAnimate) {
    const sx = w > 0 ? prev.w / w : 1;
    const sy = h > 0 ? prev.h / h : 1;
    const samePos = Math.abs(prev.x - x) < 0.5 && Math.abs(prev.y - y) < 0.5 && Math.abs(sx - 1) < 0.01 && Math.abs(sy - 1) < 0.01;
    if (!samePos) {
      st.anim = indicator.animate(
        [
          { transform: `translate3d(${prev.x}px, ${prev.y}px, 0) scale(${sx}, ${sy})` },
          { transform: `translate3d(${x}px, ${y}px, 0) scale(1, 1)` }
        ],
        { duration: 220, easing: EASE_STANDARD }
      );
    }
  }

  st.lastRect = { x, y, w, h };
  st.initialized = true;
}

/* ==================== Micro Primitives ==================== */
const rollAnims = new WeakMap();

export function rollNumber(el, nextText) {
  if (!el) return;
  el.style.fontVariantNumeric = 'tabular-nums';
  const next = String(nextText ?? '');
  const prev = el.dataset.rollValue ?? el.textContent ?? '';
  el.dataset.rollValue = next;

  if (prev === next) {
    if (el.textContent !== next) el.textContent = next;
    return;
  }
  el.textContent = next;
  if (prefersReducedMotion()) return;

  rollAnims.get(el)?.cancel();
  const prevNum = parseFloat(prev);
  const nextNum = parseFloat(next);
  const appearing = (prev === '' || prev === '0') && next !== '' && next !== '0';

  if (appearing) {
    const anim = el.animate(
      [
        { opacity: 0, transform: 'scale(0.6)' },
        { opacity: 1, transform: 'scale(1)' }
      ],
      { duration: 220, easing: EASE_SPRING }
    );
    rollAnims.set(el, anim);
    return;
  }

  const dir = Number.isFinite(prevNum) && Number.isFinite(nextNum) && nextNum < prevNum ? -1 : 1;
  const anim = el.animate(
    [
      { opacity: 0.25, transform: `translate3d(0, ${dir * 6}px, 0)` },
      { opacity: 1, transform: 'translate3d(0, 0, 0)' }
    ],
    { duration: 180, easing: EASE_DECELERATE }
  );
  rollAnims.set(el, anim);
}

const shakeAnims = new WeakMap();

export function shakeX(el) {
  if (!el || prefersReducedMotion()) return;
  shakeAnims.get(el)?.cancel();
  const anim = el.animate(
    [
      { transform: 'translate3d(0, 0, 0)' },
      { transform: 'translate3d(-4px, 0, 0)', offset: 0.18 },
      { transform: 'translate3d(4px, 0, 0)', offset: 0.36 },
      { transform: 'translate3d(-3px, 0, 0)', offset: 0.56 },
      { transform: 'translate3d(3px, 0, 0)', offset: 0.74 },
      { transform: 'translate3d(-1.5px, 0, 0)', offset: 0.88 },
      { transform: 'translate3d(0, 0, 0)' }
    ],
    { duration: 260, easing: EASE_STANDARD }
  );
  shakeAnims.set(el, anim);
}

const spinAnims = new WeakMap();

export function spinOnce(el) {
  if (!el || prefersReducedMotion()) return;
  const target = el.tagName?.toLowerCase() === 'svg' ? el : (el.querySelector?.('svg') || el);
  spinAnims.get(target)?.cancel();
  const anim = target.animate(
    [
      { transform: 'rotate(0deg)' },
      { transform: 'rotate(-360deg)' }
    ],
    { duration: 420, easing: EASE_DECELERATE }
  );
  spinAnims.set(target, anim);
}

const expandAnims = new WeakMap();

export function animateDialogExpand(dialog, panel, expandBool) {
  if (!dialog) return;
  const nextExpanded = typeof panel === 'boolean' ? panel : Boolean(expandBool);
  if (prefersReducedMotion()) {
    dialog.classList.toggle('is-expanded', nextExpanded);
    return;
  }
  expandAnims.get(dialog)?.cancel();
  const first = dialog.getBoundingClientRect();
  dialog.classList.toggle('is-expanded', nextExpanded);
  const last = dialog.getBoundingClientRect();
  if (!first.width || !last.width || !first.height || !last.height) return;

  const dx = (first.left + first.width / 2) - (last.left + last.width / 2);
  const dy = (first.top + first.height / 2) - (last.top + last.height / 2);
  const sx = first.width / last.width;
  const sy = first.height / last.height;

  const anim = dialog.animate(
    [
      { transform: `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})` },
      { transform: 'translate3d(0, 0, 0) scale(1, 1)' }
    ],
    { duration: 260, easing: EASE_DECELERATE }
  );
  expandAnims.set(dialog, anim);
}

/* ==================== Singleton Toast ==================== */
let toastTimer = 0;
let toastAnim = null;
let toastHoverBound = false;
let toastHovered = false;
let toastHasAction = false;

function ensureToastNode() {
  let node = document.getElementById('toast');
  if (!node) {
    node = document.createElement('div');
    node.className = 'toast';
    node.id = 'toast';
    node.setAttribute('role', 'status');
    node.setAttribute('aria-live', 'polite');
    document.body.append(node);
  }
  if (!toastHoverBound) {
    toastHoverBound = true;
    node.addEventListener('pointerenter', () => {
      if (!toastHasAction) return;
      toastHovered = true;
      clearTimeout(toastTimer);
    });
    node.addEventListener('pointerleave', () => {
      if (!toastHovered) return;
      toastHovered = false;
      if (node.classList.contains('visible')) {
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => hideToast(node), 1600);
      }
    });
  }
  return node;
}

function hideToast(node) {
  clearTimeout(toastTimer);
  toastTimer = 0;
  toastHasAction = false;
  toastHovered = false;
  node.classList.remove('visible');
}

export function toast(message, { tone = 'info', duration, actionLabel, onAction } = {}) {
  const node = ensureToastNode();
  clearTimeout(toastTimer);

  const wasVisible = node.classList.contains('visible');
  const hasAction = Boolean(actionLabel && typeof onAction === 'function');
  toastHasAction = hasAction;
  toastHovered = false;

  node.dataset.tone = tone || 'info';
  node.classList.toggle('has-action', hasAction);
  node.replaceChildren();

  const msgEl = document.createElement('span');
  msgEl.className = 'toast-message';
  msgEl.textContent = String(message ?? '');
  node.append(msgEl);

  if (hasAction) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action';
    btn.textContent = String(actionLabel);
    btn.addEventListener('click', () => {
      hideToast(node);
      try { onAction(); } catch {}
    });
    node.append(btn);
  }

  node.classList.add('visible');
  if (wasVisible && !prefersReducedMotion()) {
    toastAnim?.cancel();
    toastAnim = node.animate(
      [
        { transform: 'translate(-50%, 0) scale(0.96)' },
        { transform: 'translate(-50%, 0) scale(1)' }
      ],
      { duration: 160, easing: EASE_SPRING }
    );
  }

  const resolvedDuration = typeof duration === 'number' && duration > 0
    ? duration
    : (hasAction ? 5000 : 2600);
  toastTimer = setTimeout(() => {
    if (!toastHovered) hideToast(node);
  }, resolvedDuration);
}

/* ==================== Confirm Dialog ==================== */
let confirmQueue = Promise.resolve();

function ensureConfirmDialog() {
  let dialog = document.getElementById('app-confirm-dialog');
  if (dialog) return dialog;
  dialog = document.createElement('dialog');
  dialog.id = 'app-confirm-dialog';
  dialog.className = 'confirm-dialog';
  dialog.setAttribute('aria-modal', 'true');
  dialog.innerHTML = `
    <div class="confirm-dialog-panel">
      <h2 class="confirm-dialog-title"></h2>
      <p class="confirm-dialog-desc"></p>
      <div class="confirm-dialog-actions">
        <button type="button" class="confirm-btn confirm-btn-extra" hidden></button>
        <div class="confirm-dialog-primary-group">
          <button type="button" class="confirm-btn confirm-btn-cancel">取消</button>
          <button type="button" class="confirm-btn confirm-btn-ok">确定</button>
        </div>
      </div>
    </div>`;
  document.body.append(dialog);
  return dialog;
}

export function confirmDialog({
  title = '请确认',
  description = '',
  confirmLabel = '确定',
  cancelLabel = '取消',
  danger = false,
  extraActionLabel = '',
  onExtraAction = null
} = {}) {
  const run = () => new Promise((resolve) => {
    const dialog = ensureConfirmDialog();
    const titleEl = dialog.querySelector('.confirm-dialog-title');
    const descEl = dialog.querySelector('.confirm-dialog-desc');
    const okBtn = dialog.querySelector('.confirm-btn-ok');
    const cancelBtn = dialog.querySelector('.confirm-btn-cancel');
    const extraBtn = dialog.querySelector('.confirm-btn-extra');

    titleEl.textContent = title;
    descEl.textContent = description;
    descEl.hidden = !description;
    okBtn.textContent = confirmLabel;
    okBtn.classList.toggle('is-danger', Boolean(danger));
    cancelBtn.textContent = cancelLabel;

    const hasExtra = Boolean(extraActionLabel && typeof onExtraAction === 'function');
    extraBtn.hidden = !hasExtra;
    if (hasExtra) extraBtn.textContent = extraActionLabel;

    let settled = false;
    let backdropDown = false;

    const finish = async (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      await closeDialog(dialog);
      resolve(result);
    };

    const onOk = () => void finish(true);
    const onCancel = () => void finish(false);
    const onExtra = async () => {
      if (extraBtn.disabled) return;
      extraBtn.disabled = true;
      try {
        const res = await onExtraAction();
        if (res === 'close') void finish(false);
      } finally {
        extraBtn.disabled = false;
      }
    };
    const onPointerDown = (e) => { backdropDown = e.target === dialog; };
    const onBackdropClick = (e) => {
      if (backdropDown && e.target === dialog) void finish(false);
      backdropDown = false;
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        void finish(false);
      } else if (e.key === 'Enter' && document.activeElement !== cancelBtn && document.activeElement !== extraBtn) {
        e.preventDefault();
        void finish(true);
      }
    };
    const onNativeClose = () => {
      if (!settled) {
        settled = true;
        cleanup();
        resolve(false);
      }
    };

    const cleanup = () => {
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      extraBtn.removeEventListener('click', onExtra);
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('click', onBackdropClick);
      dialog.removeEventListener('keydown', onKeyDown);
      dialog.removeEventListener('close', onNativeClose);
    };

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    if (hasExtra) extraBtn.addEventListener('click', onExtra);
    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('click', onBackdropClick);
    dialog.addEventListener('keydown', onKeyDown);
    dialog.addEventListener('close', onNativeClose);

    openDialog(dialog);
    requestAnimationFrame(() => {
      (danger ? cancelBtn : okBtn).focus({ preventScroll: true });
    });
  });

  const next = confirmQueue.then(run, run);
  confirmQueue = next.then(() => {}, () => {});
  return next;
}

/* ==================== Assistant Orb WAAPI Controller ==================== */
const orbControllers = new WeakMap();
const ORB_RATES = {
  idle: 0,
  done: 0,
  stopped: 0,
  error: 0,
  thinking: 1.0,
  executing: 2.2,
  responding: 0.55
};

export function createOrbController(orbEl) {
  if (!orbEl) return { setState() {} };
  if (orbControllers.has(orbEl)) return orbControllers.get(orbEl);

  const outer = orbEl.querySelector('.orb-outer');
  const mid = orbEl.querySelector('.orb-mid');
  const core = orbEl.querySelector('.orb-core');
  const ring = orbEl.querySelector('.orb-pulse-ring');

  orbEl.dataset.orbManaged = '1';

  let outerAnim = null;
  let midAnim = null;
  let coreAnim = null;
  let ringAnim = null;
  let currentRate = 0;
  let targetRate = 0;
  let tweenRaf = 0;

  const ensureAnims = () => {
    if (!outerAnim && outer && typeof outer.animate === 'function') {
      outerAnim = outer.animate(
        [{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }],
        { duration: 4800, iterations: Infinity, easing: 'linear' }
      );
      outerAnim.playbackRate = 0;
    }
    if (!midAnim && mid && typeof mid.animate === 'function') {
      midAnim = mid.animate(
        [{ transform: 'rotate(360deg)' }, { transform: 'rotate(0deg)' }],
        { duration: 3200, iterations: Infinity, easing: 'linear' }
      );
      midAnim.playbackRate = 0;
    }
    if (!coreAnim && core && typeof core.animate === 'function') {
      coreAnim = core.animate(
        [
          { transform: 'scale(0.84)', opacity: 0.58 },
          { transform: 'scale(1.1)', opacity: 1 },
          { transform: 'scale(0.84)', opacity: 0.58 }
        ],
        { duration: 1600, iterations: Infinity, easing: 'ease-in-out' }
      );
      coreAnim.playbackRate = 0;
    }
  };

  const releaseAnims = () => {
    if (outerAnim) { outerAnim.cancel(); outerAnim = null; }
    if (midAnim) { midAnim.cancel(); midAnim = null; }
    if (coreAnim) { coreAnim.cancel(); coreAnim = null; }
  };

  const applyRate = (rate) => {
    currentRate = rate;
    if (outerAnim) outerAnim.playbackRate = rate;
    if (midAnim) midAnim.playbackRate = rate;
    if (coreAnim) coreAnim.playbackRate = rate > 0.02 ? Math.max(0.6, Math.min(1.6, rate)) : 0;
  };

  const tweenToRate = (nextRate) => {
    targetRate = prefersReducedMotion() ? 0 : nextRate;
    if (tweenRaf) {
      cancelAnimationFrame(tweenRaf);
      tweenRaf = 0;
    }
    if (Math.abs(targetRate - currentRate) < 0.01) {
      applyRate(targetRate);
      if (targetRate === 0) releaseAnims();
      return;
    }
    const startRate = currentRate;
    const startTime = performance.now();
    const duration = targetRate === 0 ? 360 : 280;
    const step = (now) => {
      const t = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      applyRate(startRate + (targetRate - startRate) * eased);
      if (t < 1 && orbEl.isConnected) {
        tweenRaf = requestAnimationFrame(step);
      } else {
        tweenRaf = 0;
        applyRate(targetRate);
        if (targetRate === 0 || !orbEl.isConnected) releaseAnims();
      }
    };
    tweenRaf = requestAnimationFrame(step);
  };

  const setState = (state) => {
    const key = Object.hasOwn(ORB_RATES, state) ? state : 'idle';
    orbEl.dataset.state = key === 'idle' ? 'done' : key;
    const desired = ORB_RATES[key];
    if (desired > 0 && !prefersReducedMotion()) ensureAnims();
    tweenToRate(desired);

    if (ring && typeof ring.animate === 'function') {
      if (key === 'executing' && !prefersReducedMotion()) {
        if (!ringAnim) {
          ringAnim = ring.animate(
            [
              { transform: 'scale(0.78)', opacity: 0.65 },
              { transform: 'scale(1.26)', opacity: 0 }
            ],
            { duration: 1400, iterations: Infinity, easing: EASE_DECELERATE }
          );
        }
      } else if (ringAnim) {
        ringAnim.cancel();
        ringAnim = null;
      }
    }
  };

  const controller = { setState };
  orbControllers.set(orbEl, controller);
  return controller;
}
