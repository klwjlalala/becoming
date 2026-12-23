import {
  prefersReducedMotion,
  setPresence,
  syncSlidingIndicator,
  shakeX
} from '/motion.js?v=20261223-2';

const $ = (id) => document.getElementById(id);

let activeTab = 'login';
let inviteRequired = false;
let themeSwitchTimer = 0;

const systemDarkQuery = typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-color-scheme: dark)')
  : null;

function resolveInitialTheme() {
  const saved = localStorage.getItem('becoming-theme');
  if (saved === 'dark' || saved === 'light') return saved;
  return systemDarkQuery?.matches ? 'dark' : 'light';
}

function syncThemeColorMeta(theme) {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#0E141F' : '#F7F9FC');
}

function applyThemeDom(theme, { animateIcon = false } = {}) {
  document.documentElement.dataset.theme = theme;
  syncThemeColorMeta(theme);
  const btn = $('auth-theme-toggle');
  if (!btn) return;
  const label = theme === 'dark' ? '切换浅色模式' : '切换深色模式';
  btn.setAttribute('aria-label', label);
  btn.title = label;
  const svg = btn.querySelector('svg');
  if (!svg) return;
  svg.innerHTML = theme === 'dark'
    ? '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>'
    : '<path d="M20.5 15.5A8.5 8.5 0 0 1 8.5 3.5 8.5 8.5 0 1 0 20.5 15.5Z"/>';
  if (animateIcon && !prefersReducedMotion() && typeof svg.animate === 'function') {
    svg.animate(
      [
        { opacity: 0.25, transform: 'rotate(-36deg) scale(0.75)' },
        { opacity: 1, transform: 'rotate(0deg) scale(1)' }
      ],
      { duration: 220, easing: 'cubic-bezier(0.34, 1.4, 0.64, 1)' }
    );
  }
}

function setTheme(theme, { persist = true, animate = false } = {}) {
  const next = theme === 'dark' ? 'dark' : 'light';
  if (persist) localStorage.setItem('becoming-theme', next);
  if (!animate || prefersReducedMotion()) {
    applyThemeDom(next, { animateIcon: false });
    return;
  }
  if (typeof document.startViewTransition === 'function') {
    try {
      document.startViewTransition(() => applyThemeDom(next, { animateIcon: true }));
      return;
    } catch {}
  }
  document.documentElement.classList.add('is-theme-switching');
  applyThemeDom(next, { animateIcon: true });
  clearTimeout(themeSwitchTimer);
  themeSwitchTimer = setTimeout(() => {
    document.documentElement.classList.remove('is-theme-switching');
  }, 220);
}

function showError(message, focusEl = null) {
  const box = $('auth-error');
  if (!box) return;
  if (!message) {
    setPresence(box, false, { onHidden: () => { box.textContent = ''; } });
    return;
  }
  box.textContent = message;
  setPresence(box, true);
  shakeX(box);
  if (focusEl) {
    shakeX(focusEl.closest('.auth-password-wrap') || focusEl);
    focusEl.focus();
  }
}

function parseRegisterIdentifier(raw) {
  const value = String(raw || '').trim();
  if (!value) return { kind: null, value: '' };
  if (value.includes('@')) {
    const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
    return { kind: 'email', value, valid: emailOk };
  }
  const normalized = value.replace(/[\s-]/g, '');
  const phoneOk = /^(\+?86)?1[3-9]\d{9}$/.test(normalized) || /^\+?[0-9]{7,15}$/.test(normalized);
  return { kind: 'phone', value: normalized, valid: phoneOk };
}

function syncIdentifierHint() {
  const input = $('register-identifier');
  const hint = $('register-id-hint');
  if (!input || !hint) return;
  const val = input.value.trim();
  if (!val) {
    hint.textContent = '支持中国大陆手机号或常用邮箱';
    hint.classList.remove('is-valid', 'is-warn');
    return;
  }
  const parsed = parseRegisterIdentifier(val);
  if (parsed.kind === 'email') {
    hint.textContent = parsed.valid ? '已识别为邮箱注册 ✓' : '请输入完整的邮箱地址（如 name@example.com）';
    hint.classList.toggle('is-valid', parsed.valid);
    hint.classList.toggle('is-warn', !parsed.valid);
  } else {
    hint.textContent = parsed.valid ? '已识别为手机号注册 ✓' : '请继续输入完整手机号，或包含 @ 的邮箱';
    hint.classList.toggle('is-valid', parsed.valid);
    hint.classList.remove('is-warn');
  }
}

function syncPasswordHints() {
  const pw = $('register-password')?.value || '';
  const confirmVal = $('register-confirm')?.value || '';
  const pwHint = $('register-pw-hint');
  const confirmHint = $('register-confirm-hint');

  if (pwHint) {
    if (!pw) {
      pwHint.textContent = '至少 8 位字符';
      pwHint.classList.remove('is-valid', 'is-warn');
    } else if (pw.length < 8) {
      pwHint.textContent = `还差 ${8 - pw.length} 位（至少 8 位字符）`;
      pwHint.classList.remove('is-valid');
      pwHint.classList.add('is-warn');
    } else {
      pwHint.textContent = '密码长度已满足 ✓';
      pwHint.classList.add('is-valid');
      pwHint.classList.remove('is-warn');
    }
  }

  if (confirmHint) {
    if (!confirmVal) {
      confirmHint.hidden = true;
      confirmHint.textContent = '';
      confirmHint.classList.remove('is-valid', 'is-warn');
    } else if (confirmVal === pw) {
      confirmHint.hidden = false;
      confirmHint.textContent = '两次密码一致 ✓';
      confirmHint.classList.add('is-valid');
      confirmHint.classList.remove('is-warn');
    } else {
      confirmHint.hidden = false;
      confirmHint.textContent = '两次输入的密码不一致';
      confirmHint.classList.remove('is-valid');
      confirmHint.classList.add('is-warn');
    }
  }
}

function setTab(tab, { focus = true } = {}) {
  const nextTab = tab === 'register' ? 'register' : 'login';
  const changed = nextTab !== activeTab;
  activeTab = nextTab;
  const isReg = activeTab === 'register';

  const loginTabBtn = $('tab-login');
  const regTabBtn = $('tab-register');
  loginTabBtn.classList.toggle('is-active', !isReg);
  loginTabBtn.setAttribute('aria-selected', String(!isReg));
  regTabBtn.classList.toggle('is-active', isReg);
  regTabBtn.setAttribute('aria-selected', String(isReg));

  const tabsGroup = $('auth-tabs');
  syncSlidingIndicator(tabsGroup, isReg ? regTabBtn : loginTabBtn, { axis: 'x' });

  const loginForm = $('login-form');
  const regForm = $('register-form');
  loginForm.hidden = isReg;
  regForm.hidden = !isReg;

  const activeForm = isReg ? regForm : loginForm;
  if (changed && !prefersReducedMotion() && typeof activeForm.animate === 'function') {
    const dir = isReg ? 1 : -1;
    activeForm.animate(
      [
        { opacity: 0, transform: `translate3d(${dir * 8}px, 0, 0)` },
        { opacity: 1, transform: 'translate3d(0, 0, 0)' }
      ],
      { duration: 220, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }
    );
  }

  const heading = document.querySelector('.auth-card-head h1');
  if (heading) heading.textContent = isReg ? '创建账号' : '欢迎回来';
  const subtitle = $('auth-subtitle');
  if (subtitle) {
    subtitle.textContent = isReg
      ? '使用手机号或邮箱注册，开启独立保存的个人成长空间。'
      : '登录你的专属个人成长空间，所有对话与记录按账号独立保存。';
  }

  showError('');
  if (focus) {
    (isReg ? $('register-identifier') : $('login-identifier'))?.focus();
  }
}

async function postJson(path, payload) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || '请求失败，请稍后重试');
  return data;
}

$('auth-theme-toggle')?.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  setTheme(next, { persist: true, animate: true });
});

setTheme(resolveInitialTheme(), { persist: false, animate: false });

if (systemDarkQuery) {
  const onSystemTheme = (event) => {
    if (!localStorage.getItem('becoming-theme')) {
      setTheme(event.matches ? 'dark' : 'light', { persist: false, animate: true });
    }
  };
  if (typeof systemDarkQuery.addEventListener === 'function') systemDarkQuery.addEventListener('change', onSystemTheme);
}

$('tab-login')?.addEventListener('click', () => setTab('login'));
$('tab-register')?.addEventListener('click', () => setTab('register'));

$('register-identifier')?.addEventListener('input', syncIdentifierHint);
$('register-password')?.addEventListener('input', syncPasswordHints);
$('register-confirm')?.addEventListener('input', syncPasswordHints);

document.querySelectorAll('[data-toggle-pw]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const input = $(btn.dataset.togglePw);
    if (!input) return;
    const reveal = input.type === 'password';
    input.type = reveal ? 'text' : 'password';
    btn.setAttribute('aria-label', reveal ? '隐藏密码' : '显示密码');
    btn.setAttribute('aria-pressed', String(reveal));
    btn.classList.toggle('is-visible', reveal);
  });
});

$('login-form')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  showError('');
  const identifier = $('login-identifier').value.trim();
  const password = $('login-password').value;
  if (!identifier) { showError('请输入手机号或邮箱', $('login-identifier')); return; }
  if (!password) { showError('请输入密码', $('login-password')); return; }

  const submit = $('login-submit');
  submit.disabled = true;
  submit.textContent = '登录中…';
  try {
    await postJson('/api/auth/login', { identifier, password });
    location.replace('/');
  } catch (error) {
    showError(error.message);
    submit.disabled = false;
    submit.textContent = '登录';
  }
});

$('register-form')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  showError('');
  const rawId = $('register-identifier').value.trim();
  const parsed = parseRegisterIdentifier(rawId);
  const display_name = $('register-name').value.trim();
  const password = $('register-password').value;
  const confirmPw = $('register-confirm').value;
  const invite_code = $('register-invite').value.trim();

  if (!parsed.value) {
    showError('请输入手机号或邮箱', $('register-identifier'));
    return;
  }
  if (!parsed.valid) {
    showError(parsed.kind === 'email' ? '请输入有效的邮箱地址' : '请输入有效的手机号或包含 @ 的邮箱', $('register-identifier'));
    return;
  }
  if (password.length < 8) {
    showError('密码至少需要 8 位字符', $('register-password'));
    return;
  }
  if (password !== confirmPw) {
    showError('两次输入的密码不一致', $('register-confirm'));
    return;
  }
  if (inviteRequired && !invite_code) {
    showError('请输入邀请码', $('register-invite'));
    return;
  }

  const payload = {
    ...(parsed.kind === 'email' ? { email: parsed.value } : { phone: parsed.value }),
    password,
    ...(display_name ? { display_name } : {}),
    ...(inviteRequired ? { invite_code } : {})
  };
  const submit = $('register-submit');
  submit.disabled = true;
  submit.textContent = '注册中…';
  try {
    await postJson('/api/auth/register', payload);
    location.replace('/');
  } catch (error) {
    showError(error.message);
    submit.disabled = false;
    submit.textContent = '注册并进入';
  }
});

async function initAuthPage() {
  syncSlidingIndicator($('auth-tabs'), $('tab-login'), { axis: 'x' });
  try {
    const res = await fetch('/api/auth/me');
    const data = await res.json().catch(() => ({}));
    if (data.authenticated) { location.replace('/'); return; }
    inviteRequired = !!data.invite_required;
    if ($('register-invite-wrap')) $('register-invite-wrap').hidden = !inviteRequired;
    if ($('register-invite')) $('register-invite').required = inviteRequired;
  } catch {}
  if (new URLSearchParams(location.search).get('mode') === 'register') setTab('register');
  else $('login-identifier')?.focus();
}

void initAuthPage();
