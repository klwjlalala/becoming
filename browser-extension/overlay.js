(() => {
  if (globalThis.__becomingOverlay) return;

  const HOST_ID = '__becoming_overlay_host__';
  let host = null;
  let shadow = null;
  let frameEl = null;
  let pillEl = null;
  let dotEl = null;
  let labelEl = null;
  let takeoverBtn = null;
  let stopBtn = null;
  let cursorEl = null;
  let rippleEl = null;
  let state = { active: false, takeover: false, label: 'Becoming 正在协助操作' };

  function emitSignal(type) {
    try {
      if (typeof globalThis.__becomingOverlayEvent === 'function') {
        globalThis.__becomingOverlayEvent(JSON.stringify({ type }));
      }
    } catch {}
  }

  function ensureMounted() {
    if (host && host.isConnected) return;
    const root = document.documentElement || document.body;
    if (!root) return;
    const existing = document.getElementById(HOST_ID);
    if (existing) existing.remove();

    host = document.createElement('div');
    host.id = HOST_ID;
    host.setAttribute('data-becoming-overlay', '1');
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;all:initial;';
    shadow = host.attachShadow({ mode: 'closed' });

    const style = document.createElement('style');
    style.textContent = `
      :host {
        position: fixed !important;
        inset: 0 !important;
        z-index: 2147483647 !important;
        pointer-events: none !important;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      }
      .frame {
        position: fixed;
        inset: 0;
        pointer-events: none;
        box-sizing: border-box;
        border: 3px solid rgba(22, 119, 255, 0.85);
        box-shadow: inset 0 0 22px rgba(22, 119, 255, 0.28), inset 0 0 0 1px rgba(255, 255, 255, 0.35);
        opacity: 0;
        transition: opacity 180ms ease, border-color 180ms ease, box-shadow 180ms ease;
      }
      .frame.is-active {
        opacity: 1;
        animation: becomingGlow 2.4s ease-in-out infinite;
      }
      .frame.is-takeover {
        opacity: 1;
        animation: none;
        border-color: rgba(245, 158, 11, 0.85);
        box-shadow: inset 0 0 16px rgba(245, 158, 11, 0.22);
      }
      @keyframes becomingGlow {
        0%, 100% { box-shadow: inset 0 0 18px rgba(22, 119, 255, 0.24); }
        50% { box-shadow: inset 0 0 32px rgba(56, 189, 248, 0.42); }
      }
      .pill {
        position: fixed;
        top: 12px;
        left: 50%;
        transform: translateX(-50%) translateY(-10px);
        display: inline-flex;
        align-items: center;
        gap: 10px;
        padding: 7px 12px 7px 14px;
        border-radius: 999px;
        background: rgba(15, 23, 42, 0.9);
        color: #f8fafc;
        font-size: 12.5px;
        line-height: 1.2;
        box-shadow: 0 10px 28px rgba(15, 23, 42, 0.28), 0 0 0 1px rgba(255, 255, 255, 0.14);
        backdrop-filter: blur(10px);
        pointer-events: auto;
        opacity: 0;
        visibility: hidden;
        transition: opacity 160ms ease, transform 180ms ease, visibility 160ms ease;
      }
      .pill.is-visible {
        opacity: 1;
        visibility: visible;
        transform: translateX(-50%) translateY(0);
      }
      .dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #38bdf8;
        box-shadow: 0 0 0 3px rgba(56, 189, 248, 0.25);
        flex-shrink: 0;
      }
      .pill.is-takeover .dot {
        background: #f59e0b;
        box-shadow: 0 0 0 3px rgba(245, 158, 11, 0.25);
      }
      .label {
        max-width: 260px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        font-weight: 500;
      }
      .btn {
        appearance: none;
        border: none;
        border-radius: 999px;
        padding: 4px 10px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        transition: background 120ms ease, transform 120ms ease;
      }
      .btn:active { transform: scale(0.96); }
      .btn-takeover {
        background: #1677ff;
        color: #fff;
      }
      .btn-takeover:hover { background: #3b82f6; }
      .pill.is-takeover .btn-takeover {
        background: #10b981;
      }
      .btn-stop {
        background: rgba(255, 255, 255, 0.14);
        color: #f8fafc;
      }
      .btn-stop:hover { background: rgba(239, 68, 68, 0.85); }
      .cursor {
        position: fixed;
        top: 0;
        left: 0;
        width: 18px;
        height: 18px;
        border-radius: 50%;
        background: rgba(22, 119, 255, 0.92);
        border: 2.5px solid #ffffff;
        box-shadow: 0 4px 14px rgba(22, 119, 255, 0.55);
        transform: translate(-100px, -100px);
        opacity: 0;
        pointer-events: none;
        transition: transform 200ms cubic-bezier(0.22, 1, 0.36, 1), opacity 160ms ease;
      }
      .cursor.is-visible { opacity: 1; }
      .ripple {
        position: fixed;
        top: 0;
        left: 0;
        width: 34px;
        height: 34px;
        margin-left: -17px;
        margin-top: -17px;
        border-radius: 50%;
        border: 2.5px solid #1677ff;
        background: rgba(22, 119, 255, 0.18);
        pointer-events: none;
        opacity: 0;
        transform: scale(0.3);
      }
      .ripple.is-pop {
        animation: becomingRipple 420ms ease-out forwards;
      }
      @keyframes becomingRipple {
        0% { opacity: 0.95; transform: scale(0.35); }
        100% { opacity: 0; transform: scale(1.7); }
      }
    `;

    frameEl = document.createElement('div');
    frameEl.className = 'frame';

    pillEl = document.createElement('div');
    pillEl.className = 'pill';
    dotEl = document.createElement('span');
    dotEl.className = 'dot';
    labelEl = document.createElement('span');
    labelEl.className = 'label';
    takeoverBtn = document.createElement('button');
    takeoverBtn.type = 'button';
    takeoverBtn.className = 'btn btn-takeover';
    takeoverBtn.textContent = '接管控制';
    stopBtn = document.createElement('button');
    stopBtn.type = 'button';
    stopBtn.className = 'btn btn-stop';
    stopBtn.textContent = '停止';

    takeoverBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      emitSignal(state.takeover ? 'resume' : 'takeover');
    });
    stopBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      emitSignal('stop');
    });

    pillEl.append(dotEl, labelEl, takeoverBtn, stopBtn);

    cursorEl = document.createElement('div');
    cursorEl.className = 'cursor';
    rippleEl = document.createElement('div');
    rippleEl.className = 'ripple';

    shadow.append(style, frameEl, pillEl, cursorEl, rippleEl);
    root.appendChild(host);
  }

  function render() {
    if (!state.active && !state.takeover) {
      if (host && host.isConnected) {
        frameEl.className = 'frame';
        pillEl.className = 'pill';
        cursorEl.classList.remove('is-visible');
      }
      return;
    }
    ensureMounted();
    if (!frameEl) return;
    frameEl.className = state.takeover ? 'frame is-takeover' : 'frame is-active';
    pillEl.className = state.takeover ? 'pill is-visible is-takeover' : 'pill is-visible';
    labelEl.textContent = state.takeover ? '已由你接管当前页面' : (state.label || 'Becoming 正在协助操作');
    takeoverBtn.textContent = state.takeover ? '恢复协助' : '接管控制';
  }

  globalThis.__becomingOverlay = {
    update(next = {}) {
      state = { ...state, ...next };
      render();
    },
    moveCursor(x, y, click = false) {
      ensureMounted();
      if (!cursorEl) return;
      const cx = Math.max(0, Math.round(Number(x) || 0));
      const cy = Math.max(0, Math.round(Number(y) || 0));
      cursorEl.style.transform = `translate(${cx - 9}px, ${cy - 9}px)`;
      cursorEl.classList.add('is-visible');
      if (click && rippleEl) {
        rippleEl.style.left = `${cx}px`;
        rippleEl.style.top = `${cy}px`;
        rippleEl.classList.remove('is-pop');
        void rippleEl.offsetWidth;
        rippleEl.classList.add('is-pop');
      }
    },
    destroy() {
      state = { active: false, takeover: false, label: '' };
      if (host && host.isConnected) host.remove();
      host = null;
      shadow = null;
    }
  };
})();
