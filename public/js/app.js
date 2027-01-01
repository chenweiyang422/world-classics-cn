import { api, esc, state, roleLabel, toast, openModal, loadingHtml, isRouteVeilActive, finishRouteVeil } from './api.js';
import {
  isCloudMode,
  captureAuthRedirectFromHash,
  sendMagicLink,
  sendPasswordReset,
  updateMyPassword,
  updateMyProfile,
  getGitHubOAuthUrl,
} from './supabaseAdapter.js';
import { renderLanding, cleanupLanding } from './landing.js';

// Route modules are loaded on demand (and prefetched when the browser is idle) so the first paint
// only needs the core shell instead of parsing every page's code up front.
const lazyModules = {
  library: () => import('./library.js'),
  workbench: () => import('./workbench.js'),
  community: () => import('./community.js'),
};
const moduleCache = {};
function loadModule(name) {
  if (!moduleCache[name]) moduleCache[name] = lazyModules[name]();
  return moduleCache[name];
}
function prefetchModules() {
  const run = () => Object.keys(lazyModules).forEach((n) => loadModule(n).catch(() => {}));
  if ('requestIdleCallback' in window) requestIdleCallback(run, { timeout: 2500 });
  else setTimeout(run, 1200);
}

// Keep --topbar-h in sync with the real header height so sticky sub-toolbars (reader / workbench)
// never slide underneath a wrapped two-row header on narrow screens.
function observeTopbarHeight() {
  const bar = document.getElementById('topbar');
  if (!bar) return;
  const apply = () => {
    const hidden =
      document.body.classList.contains('is-landing') || document.body.classList.contains('is-focus-view');
    const h = hidden ? 0 : Math.round(bar.getBoundingClientRect().height);
    document.documentElement.style.setProperty('--topbar-h', `${h}px`);
  };
  if ('ResizeObserver' in window) new ResizeObserver(apply).observe(bar);
  addEventListener('resize', apply);
  apply();
}

let filterPopoverOpen = false;

function countActiveFilters() {
  const f = state.libraryFilters;
  return [f.era, f.category, f.language, f.status].filter(Boolean).length;
}

function renderTopbar(currentRoute) {
  const bar = document.getElementById('topbar');
  const u = state.user;
  const isEd = u && (u.role === 'reviewer' || u.role === 'admin');
  const activeCount = countActiveFilters();

  bar.innerHTML = `
    <div class="topbar-inner">
      <a class="brand" href="#/">
        <span class="brand-text">
          <span class="brand-title">世界名著校译工程</span>
          <span class="brand-sub">worldclassics</span>
        </span>
      </a>

      <nav class="nav-links" aria-label="主导航">
        <a class="nav-link ${currentRoute === 'library' || currentRoute === 'book' ? 'active' : ''}" href="#/library">公共书库</a>
        <a class="nav-link ${currentRoute === 'tasks' ? 'active' : ''}" href="#/tasks">难点征集</a>
        <a class="nav-link ${currentRoute === 'glossary' ? 'active' : ''}" href="#/glossary/euthyphro-apology-crito">术语表</a>
        <a class="nav-link ${currentRoute === 'contributors' ? 'active' : ''}" href="#/contributors">贡献与信誉榜</a>
        <a class="nav-link ${currentRoute === 'governance' ? 'active' : ''}" href="#/governance">${isEd ? '编辑 / 治理台' : '治理台'}</a>
      </nav>

      <div class="topbar-search-wrap" id="topbar-search-wrap">
        <input
          type="search"
          id="topbar-search-input"
          class="topbar-search"
          placeholder="搜索书名、原名、作者…"
          value="${esc(state.libraryFilters.q)}"
          aria-label="搜索书目"
        />
        <button type="button" class="topbar-filter-btn ${activeCount > 0 ? 'has-active' : ''}" id="topbar-filter-toggle" title="按时代、类型、语种、进度筛选书目">
          筛选${activeCount > 0 ? ` (${activeCount})` : ''}
        </button>
        <div class="topbar-filter-popover" id="topbar-filter-popover" style="display:${filterPopoverOpen ? 'flex' : 'none'}">
          <div>
            <label>时代</label>
            <select class="select" id="tb-f-era">
              <option value="">全部时代</option>
              ${state.libraryFacets.eras.map((v) => `<option value="${esc(v)}" ${state.libraryFilters.era === v ? 'selected' : ''}>${esc(v)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label>类型</label>
            <select class="select" id="tb-f-category">
              <option value="">全部类型</option>
              ${state.libraryFacets.categories.map((v) => `<option value="${esc(v)}" ${state.libraryFilters.category === v ? 'selected' : ''}>${esc(v)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label>原著语种</label>
            <select class="select" id="tb-f-language">
              <option value="">全部原著语种</option>
              ${state.libraryFacets.languages.map((v) => `<option value="${esc(v)}" ${state.libraryFilters.language === v ? 'selected' : ''}>${esc(v)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label>完成进度</label>
            <select class="select" id="tb-f-status">
              <option value="">全部进度</option>
              ${state.libraryFacets.statuses.map((v) => `<option value="${esc(v)}" ${state.libraryFilters.status === v ? 'selected' : ''}>${esc(v)}</option>`).join('')}
            </select>
          </div>
          <div class="flex-between mt-8">
            <button type="button" class="btn btn-xs" id="tb-f-reset">重置筛选</button>
            <button type="button" class="btn btn-xs btn-primary" id="tb-f-close">完成</button>
          </div>
        </div>
      </div>

      <div class="nav-right">
        ${
          u
            ? `<button class="user-pill" id="open-account-btn" title="账号与设置">
                 <span class="avatar" style="background:${esc(u.avatar_color)}">${esc(u.display_name.slice(0, 1))}</span>
                 <span><strong>${esc(u.display_name.split('（')[0])}</strong> <span class="text-muted text-sm">· ${esc(roleLabel(u.role).split(' ')[0])}</span></span>
               </button>`
            : `<button type="button" class="user-pill user-pill-guest" id="open-account-btn" title="登录或注册后可参与校译">
                 <span class="avatar" style="background:#8C8478">访</span><span>访客 · 登录</span>
               </button>`
        }
      </div>
    </div>
  `;

  const accBtn = document.getElementById('open-account-btn');
  if (accBtn) accBtn.onclick = () => openAccountModal();

  const searchInput = document.getElementById('topbar-search-input');
  const filterBtn = document.getElementById('topbar-filter-toggle');
  const popover = document.getElementById('topbar-filter-popover');

  const triggerLibraryUpdate = () => {
    if (currentRoute !== 'library') {
      location.hash = '#/library';
    } else if (typeof state.onLibraryFilterChange === 'function') {
      state.onLibraryFilterChange();
    }
  };

  let searchDebounce;
  searchInput.addEventListener('input', (e) => {
    state.libraryFilters.q = e.target.value.trim();
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(triggerLibraryUpdate, 180);
  });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      clearTimeout(searchDebounce);
      state.libraryFilters.q = searchInput.value.trim();
      triggerLibraryUpdate();
    }
  });

  filterBtn.onclick = (e) => {
    e.stopPropagation();
    filterPopoverOpen = !filterPopoverOpen;
    popover.style.display = filterPopoverOpen ? 'flex' : 'none';
  };
  popover.onclick = (e) => e.stopPropagation();

  for (const [id, key] of [
    ['tb-f-era', 'era'],
    ['tb-f-category', 'category'],
    ['tb-f-language', 'language'],
    ['tb-f-status', 'status'],
  ]) {
    document.getElementById(id).onchange = (e) => {
      state.libraryFilters[key] = e.target.value;
      const cnt = countActiveFilters();
      filterBtn.textContent = cnt > 0 ? `筛选 (${cnt})` : '筛选';
      filterBtn.classList.toggle('has-active', cnt > 0);
      triggerLibraryUpdate();
    };
  }

  document.getElementById('tb-f-reset').onclick = () => {
    state.libraryFilters = { q: '', era: '', category: '', language: '', status: '' };
    searchInput.value = '';
    filterPopoverOpen = false;
    renderTopbar(currentRoute);
    triggerLibraryUpdate();
  };

  document.getElementById('tb-f-close').onclick = () => {
    filterPopoverOpen = false;
    popover.style.display = 'none';
  };
}

let magicLinkCooldownUntil = 0;

const GITHUB_SVG = `<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg>`;

function bindPasswordToggles(container) {
  container.querySelectorAll('[data-toggle-pw]').forEach((btn) => {
    btn.onclick = () => {
      const inp = document.getElementById(btn.dataset.togglePw);
      if (!inp) return;
      const show = inp.type === 'password';
      inp.type = show ? 'text' : 'password';
      btn.textContent = show ? '隐藏' : '显示';
      btn.setAttribute('aria-pressed', show ? 'true' : 'false');
    };
  });
}

function openCloudProfileModal(initialFocus = '') {
  const u = state.user;
  const isEd = u && (u.role === 'reviewer' || u.role === 'admin');
  const close = openModal(
    '我的账号',
    `
      <div class="auth-head">
        <div class="auth-head-brand">
          <span class="avatar auth-avatar-lg" style="background:${esc(u.avatar_color || '#284664')}">${esc((u.display_name || '译').slice(0, 1))}</span>
          <div>
            <div class="auth-title">${esc(u.display_name)}</div>
            <div class="auth-sub">${esc(u.email || '')}</div>
          </div>
        </div>
        <button type="button" class="auth-close-x" id="modal-close-btn" aria-label="关闭">✕</button>
      </div>

      <div class="auth-profile-meta">
        <span class="badge badge-已初校">${esc(roleLabel(u.role))}</span>
        <span class="badge badge-neutral">信誉积分 ${Number(u.reputation_score || 0)}</span>
        ${isEd ? `<a class="btn btn-xs btn-indigo" id="auth-go-gov" href="#/governance">进入编辑 / 治理台 →</a>` : ''}
      </div>

      <div id="auth-inline-msg"></div>

      <div class="auth-section">
        <div class="auth-section-title">署名昵称</div>
        <form id="profile-name-form" class="flex-row">
          <input class="input" style="flex:1" name="display_name" required minlength="2" maxlength="32" value="${esc(u.display_name || '')}" placeholder="展示在修订记录与贡献榜的署名" />
          <button class="btn btn-sm" type="submit" id="save-name-btn">保存</button>
        </form>
      </div>

      <div class="auth-section">
        <div class="auth-section-title">${initialFocus === 'set-password' ? '请设置新的登录密码' : '设置 / 修改登录密码'}</div>
        <div class="text-sm text-muted mb-8">设置密码后，下次可直接用「邮箱 + 密码」登录，无需等待验证邮件。</div>
        <form id="set-pw-form">
          <div class="auth-input-wrap mb-8">
            <input class="input" id="profile-new-pw" type="password" name="password" required minlength="6" autocomplete="new-password" placeholder="输入新密码（至少 6 位）" />
            <button type="button" class="auth-eye-btn" data-toggle-pw="profile-new-pw">显示</button>
          </div>
          <div class="flex-between">
            <button class="btn btn-primary btn-sm" type="submit" id="save-pw-btn">保存密码</button>
            <button type="button" class="btn btn-sm btn-danger-outline" id="logout-btn">退出登录</button>
          </div>
        </form>
      </div>
    `,
    { modalClass: 'modal-auth', hideHeader: true }
  );

  const msgBox = document.getElementById('auth-inline-msg');
  const showMsg = (text, kind = 'danger') => {
    msgBox.innerHTML = text ? `<div class="alert alert-${kind} auth-inline-msg">${esc(text)}</div>` : '';
  };

  const govLink = document.getElementById('auth-go-gov');
  if (govLink) govLink.onclick = () => close();

  bindPasswordToggles(document.getElementById('modal-body'));
  if (initialFocus === 'set-password') {
    setTimeout(() => document.getElementById('profile-new-pw')?.focus(), 40);
  }

  document.getElementById('profile-name-form').onsubmit = async (ev) => {
    ev.preventDefault();
    showMsg('');
    const btn = document.getElementById('save-name-btn');
    const fd = new FormData(ev.target);
    btn.disabled = true;
    btn.textContent = '保存中…';
    try {
      const res = await updateMyProfile({ display_name: fd.get('display_name') });
      state.user = res.user;
      showMsg('署名昵称已更新。', 'success');
      toast('署名昵称已更新', 'success');
      route();
    } catch (err) {
      showMsg(err.message, 'danger');
    } finally {
      btn.disabled = false;
      btn.textContent = '保存';
    }
  };

  document.getElementById('set-pw-form').onsubmit = async (ev) => {
    ev.preventDefault();
    showMsg('');
    const btn = document.getElementById('save-pw-btn');
    const fd = new FormData(ev.target);
    btn.disabled = true;
    btn.textContent = '保存中…';
    try {
      const res = await updateMyPassword(fd.get('password'));
      ev.target.reset();
      showMsg(res.message, 'success');
      toast('登录密码已保存', 'success');
    } catch (err) {
      showMsg(err.message, 'danger');
    } finally {
      btn.disabled = false;
      btn.textContent = '保存密码';
    }
  };

  document.getElementById('logout-btn').onclick = async () => {
    await api('/api/auth/logout', { method: 'POST' });
    state.user = null;
    toast('已退出登录，当前为访客模式');
    close();
    route();
  };
}

function openCloudAuthModal(initialTab = 'login') {
  let mode = ['login', 'magic', 'register', 'reset'].includes(initialTab) ? initialTab : 'login';
  let cooldownTimer = null;

  const close = openModal(
    '登录 · 世界名著校译工程',
    `
      <div class="auth-head">
        <div class="auth-head-brand">
          <div>
            <div class="auth-title">世界名著校译工程</div>
            <div class="auth-sub">登录后可提交校译、批注与难点征集</div>
          </div>
        </div>
        <button type="button" class="auth-close-x" id="modal-close-btn" aria-label="关闭">✕</button>
      </div>

      <div class="auth-seg" role="tablist" id="auth-seg">
        <button type="button" class="auth-seg-btn" data-auth-mode="login" role="tab">密码登录</button>
        <button type="button" class="auth-seg-btn" data-auth-mode="magic" role="tab">邮箱免密</button>
        <button type="button" class="auth-seg-btn" data-auth-mode="register" role="tab">注册账号</button>
      </div>

      <div id="auth-inline-msg"></div>

      <form id="login-form" class="auth-form">
        <div class="auth-field">
          <label for="auth-login-email">电子邮箱</label>
          <input class="input" id="auth-login-email" type="email" name="username" required autocomplete="email" placeholder="name@example.com" />
        </div>
        <div class="auth-field">
          <div class="auth-label-row">
            <label for="auth-login-pw">密码</label>
            <button type="button" class="auth-link-btn" id="auth-go-reset">忘记密码 / 首次设密？</button>
          </div>
          <div class="auth-input-wrap">
            <input class="input" id="auth-login-pw" type="password" name="password" required autocomplete="current-password" placeholder="输入登录密码" />
            <button type="button" class="auth-eye-btn" data-toggle-pw="auth-login-pw">显示</button>
          </div>
        </div>
        <button class="btn btn-primary auth-submit" id="auth-login-btn" type="submit">登录</button>
      </form>

      <form id="magic-link-form" class="auth-form" style="display:none">
        <div class="text-sm text-muted mb-12" style="line-height:1.6">
          输入电子邮箱，系统将发送一封<strong>一次性免密登录链接</strong>到你的收件箱。每次新发送都会使旧邮件链接失效，请点击最新一封邮件。
        </div>
        <div class="auth-field">
          <label for="auth-magic-email">电子邮箱</label>
          <input class="input" id="auth-magic-email" type="email" name="email" required autocomplete="email" placeholder="name@example.com" />
        </div>
        <button class="btn btn-primary auth-submit" id="auth-magic-btn" type="submit">发送免密登录链接</button>
      </form>

      <form id="reg-form" class="auth-form" style="display:none">
        <div class="auth-field">
          <label for="auth-reg-name">署名昵称</label>
          <input class="input" id="auth-reg-name" name="display_name" required minlength="2" maxlength="32" autocomplete="nickname" placeholder="将展示在译者贡献榜与修订记录" />
        </div>
        <div class="auth-field">
          <label for="auth-reg-email">电子邮箱</label>
          <input class="input" id="auth-reg-email" type="email" name="email" required autocomplete="email" placeholder="name@example.com" />
        </div>
        <div class="auth-field">
          <label for="auth-reg-pw">设置密码</label>
          <div class="auth-input-wrap">
            <input class="input" id="auth-reg-pw" type="password" name="password" required minlength="6" autocomplete="new-password" placeholder="至少 6 位字母或数字" />
            <button type="button" class="auth-eye-btn" data-toggle-pw="auth-reg-pw">显示</button>
          </div>
        </div>
        <label class="auth-agree">
          <input type="checkbox" name="agreed_license" checked />
          <span>我同意平台统一的 <strong>CC BY-SA 4.0 开放共享协议</strong>，所提交校译与批注用于公益共享。</span>
        </label>
        <button class="btn btn-primary auth-submit" id="auth-reg-btn" type="submit">创建账号</button>
      </form>

      <form id="reset-form" class="auth-form" style="display:none">
        <div class="text-sm text-muted mb-12" style="line-height:1.6">
          输入你的注册邮箱，我们会发送一封重设密码链接；点击邮件链接返回本站后即可直接设置新密码。
        </div>
        <div class="auth-field">
          <label for="auth-reset-email">电子邮箱</label>
          <input class="input" id="auth-reset-email" type="email" name="email" required autocomplete="email" placeholder="name@example.com" />
        </div>
        <button class="btn btn-primary auth-submit" id="auth-reset-btn" type="submit">发送重设密码邮件</button>
        <button type="button" class="auth-back-link" id="auth-back-login">← 返回密码登录</button>
      </form>

      <div id="auth-oauth-wrap">
        <div class="auth-divider"><span>或</span></div>
        <a class="btn auth-oauth-btn" href="${esc(getGitHubOAuthUrl())}">
          ${GITHUB_SVG}
          <span>使用 GitHub 账号继续</span>
        </a>
      </div>

      <div class="auth-footnote">未登录访客可直接浏览书库、术语表与已定稿章节。</div>
    `,
    { modalClass: 'modal-auth', hideHeader: true }
  );

  const originalClose = close;
  const wrappedClose = () => {
    if (cooldownTimer) clearInterval(cooldownTimer);
    originalClose();
  };
  document.getElementById('modal-close-btn').onclick = wrappedClose;

  const msgBox = document.getElementById('auth-inline-msg');
  const showMsg = (text, kind = 'danger') => {
    msgBox.innerHTML = text ? `<div class="alert alert-${kind} auth-inline-msg">${esc(text)}</div>` : '';
  };

  const forms = {
    login: document.getElementById('login-form'),
    magic: document.getElementById('magic-link-form'),
    register: document.getElementById('reg-form'),
    reset: document.getElementById('reset-form'),
  };
  const segWrap = document.getElementById('auth-seg');
  const oauthWrap = document.getElementById('auth-oauth-wrap');

  const syncCooldownBtn = () => {
    const btn = document.getElementById('auth-magic-btn');
    if (!btn) return;
    const left = Math.ceil((magicLinkCooldownUntil - Date.now()) / 1000);
    if (left > 0) {
      btn.disabled = true;
      btn.textContent = `已发送，${left} 秒后可重发`;
    } else {
      btn.disabled = false;
      btn.textContent = '发送免密登录链接';
      if (cooldownTimer) {
        clearInterval(cooldownTimer);
        cooldownTimer = null;
      }
    }
  };

  const startCooldown = (seconds = 60) => {
    magicLinkCooldownUntil = Date.now() + seconds * 1000;
    syncCooldownBtn();
    if (cooldownTimer) clearInterval(cooldownTimer);
    cooldownTimer = setInterval(syncCooldownBtn, 1000);
  };

  const switchMode = (nextMode, keepMsg = false) => {
    mode = nextMode;
    if (!keepMsg) showMsg('');
    Object.entries(forms).forEach(([k, el]) => {
      el.style.display = k === mode ? '' : 'none';
    });
    segWrap.style.display = mode === 'reset' ? 'none' : '';
    oauthWrap.style.display = mode === 'reset' ? 'none' : '';
    segWrap.querySelectorAll('.auth-seg-btn').forEach((b) => {
      const act = b.dataset.authMode === mode;
      b.classList.toggle('active', act);
      b.setAttribute('aria-selected', act ? 'true' : 'false');
    });
    syncCooldownBtn();
    setTimeout(() => {
      const firstInput = forms[mode]?.querySelector('input:not([type=checkbox])');
      if (firstInput) firstInput.focus();
    }, 30);
  };

  segWrap.querySelectorAll('.auth-seg-btn').forEach((btn) => {
    btn.onclick = () => switchMode(btn.dataset.authMode);
  });
  document.getElementById('auth-go-reset').onclick = () => {
    const emailVal = document.getElementById('auth-login-email').value.trim();
    if (emailVal) document.getElementById('auth-reset-email').value = emailVal;
    switchMode('reset');
  };
  document.getElementById('auth-back-login').onclick = () => switchMode('login');

  bindPasswordToggles(document.getElementById('modal-body'));
  switchMode(mode);

  // 1. Password Login
  forms.login.onsubmit = async (ev) => {
    ev.preventDefault();
    showMsg('');
    const btn = document.getElementById('auth-login-btn');
    const fd = new FormData(ev.target);
    btn.disabled = true;
    btn.textContent = '登录中…';
    try {
      const res = await api('/api/auth/login', {
        method: 'POST',
        body: { username: String(fd.get('username') || '').trim(), password: fd.get('password') },
      });
      state.user = res.user;
      toast(`欢迎回来，${res.user.display_name}`, 'success');
      wrappedClose();
      afterAuthSuccess();
    } catch (err) {
      showMsg(err.message, 'danger');
    } finally {
      btn.disabled = false;
      btn.textContent = '登录';
    }
  };

  // 2. Magic Link Login
  forms.magic.onsubmit = async (ev) => {
    ev.preventDefault();
    showMsg('');
    const btn = document.getElementById('auth-magic-btn');
    const fd = new FormData(ev.target);
    const email = String(fd.get('email') || '').trim();
    btn.disabled = true;
    btn.textContent = '正在发送…';
    try {
      const res = await sendMagicLink(email);
      showMsg(res.message, 'success');
      startCooldown(60);
    } catch (err) {
      btn.disabled = false;
      btn.textContent = '发送免密登录链接';
      showMsg(err.message, 'danger');
    }
  };

  // 3. Register
  forms.register.onsubmit = async (ev) => {
    ev.preventDefault();
    showMsg('');
    const btn = document.getElementById('auth-reg-btn');
    const fd = new FormData(ev.target);
    if (fd.get('agreed_license') !== 'on') {
      showMsg('请先勾选同意 CC BY-SA 4.0 开放共享协议。', 'danger');
      return;
    }
    btn.disabled = true;
    btn.textContent = '正在创建账号…';
    try {
      const res = await api('/api/auth/register', {
        method: 'POST',
        body: {
          display_name: fd.get('display_name'),
          email: fd.get('email'),
          password: fd.get('password'),
          agreed_license: true,
        },
      });
      if (res.user) {
        state.user = res.user;
        toast(`欢迎加入世界名著校译工程，${res.user.display_name}！`, 'success');
        wrappedClose();
        afterAuthSuccess();
      } else {
        showMsg(res.message || '验证邮件已发送，请查收收件箱并点击最新一封邮件中的确认链接。', 'success');
      }
    } catch (err) {
      showMsg(err.message, 'danger');
    } finally {
      btn.disabled = false;
      btn.textContent = '创建账号';
    }
  };

  // 4. Password Reset
  forms.reset.onsubmit = async (ev) => {
    ev.preventDefault();
    showMsg('');
    const btn = document.getElementById('auth-reset-btn');
    const fd = new FormData(ev.target);
    btn.disabled = true;
    btn.textContent = '正在发送…';
    try {
      const res = await sendPasswordReset(fd.get('email'));
      showMsg(res.message, 'success');
    } catch (err) {
      showMsg(err.message, 'danger');
    } finally {
      btn.disabled = false;
      btn.textContent = '发送重设密码邮件';
    }
  };
}

function openAccountModal(initialMode = 'login') {
  const modeStr = typeof initialMode === 'string' ? initialMode : 'login';
  const u = state.user;
  if (isCloudMode()) {
    if (u) openCloudProfileModal(modeStr);
    else openCloudAuthModal(modeStr);
    return;
  }

  const close = openModal(
    '账号登录与四类角色快捷体验',
    `
      <div class="alert alert-info">
        本平台严格实行 <strong>普通读者 / 注册贡献者 / 图书审校编辑 / 平台管理员</strong> 四级权限体系。您可以一键切换以下演示身份体验完整审校与风控治理流程，或注册新账号。
      </div>

      <div class="mb-12">
        <div class="text-sm mb-8" style="font-weight:600">一键切换演示角色：</div>
        <div style="display:flex;flex-direction:column;gap:8px">
          ${state.demoAccounts
            .map(
              (acc) => `
            <div class="flex-between subcard" style="margin:0;padding:10px 12px;${u && u.username === acc.username ? 'border-color:var(--accent);background:var(--accent-soft)' : ''}">
              <div class="flex-row">
                <span class="avatar" style="background:${esc(acc.avatar_color)}">${esc(acc.display_name.slice(0, 1))}</span>
                <div>
                  <div style="font-weight:600;font-size:13.5px">${esc(acc.display_name)} ${acc.is_throttled ? '<span class="badge badge-risk">风控测试号</span>' : ''}</div>
                  <div class="text-sm text-muted">${esc(roleLabel(acc.role))} · 积分 ${acc.reputation_score}</div>
                </div>
              </div>
              <button class="btn btn-xs ${u && u.username === acc.username ? 'btn-primary' : ''}" data-switch-user="${esc(acc.username)}">
                ${u && u.username === acc.username ? '当前身份' : '切换'}
              </button>
            </div>`
            )
            .join('')}
        </div>
      </div>

      <div style="border-top:1px solid var(--border);padding-top:14px">
        <div class="tabs">
          <button class="tab-btn active" id="auth-tab-login">账号密码登录</button>
          <button class="tab-btn" id="auth-tab-reg">注册新贡献者</button>
        </div>

        <form id="login-form">
          <input class="input mb-8" style="width:100%" name="username" required placeholder="用户名或邮箱（如 translator_lin）" />
          <input class="input mb-8" style="width:100%" type="password" name="password" required placeholder="密码（演示密码 user123 / editor123 / admin123）" />
          <div class="flex-between">
            ${u ? `<button type="button" class="btn btn-sm" id="logout-btn">退出为匿名访客</button>` : `<span></span>`}
            <button class="btn btn-primary btn-sm" type="submit">登录</button>
          </div>
        </form>

        <form id="reg-form" style="display:none">
          <input class="input mb-8" style="width:100%" name="username" required placeholder="用户名（英文或拼音，至少 2 位）" />
          <input class="input mb-8" style="width:100%" name="display_name" required placeholder="署名昵称（将展示于书目贡献者名单）" />
          <input class="input mb-8" style="width:100%" type="email" name="email" required placeholder="电子邮箱" />
          <input class="input mb-8" style="width:100%" type="password" name="password" required placeholder="设置密码（至少 4 位）" />
          <label class="flex-row mb-12 text-sm" style="align-items:flex-start">
            <input type="checkbox" name="agreed_license" checked style="margin-top:3px" />
            <span>我同意平台统一的 <strong>CC BY-SA 4.0 开放共享协议</strong>，确认提交的译文、注释与修订内容用于公益共享。</span>
          </label>
          <button class="btn btn-primary btn-sm" type="submit">注册并加入精校社区</button>
        </form>
      </div>
    `
  );

  document.querySelectorAll('[data-switch-user]').forEach((btn) => {
    btn.onclick = async () => {
      try {
        const res = await api('/api/auth/demo-switch', { method: 'POST', body: { username: btn.dataset.switchUser } });
        state.user = res.user;
        toast(`已切换身份为：${res.user.display_name}（${roleLabel(res.user.role)}）`, 'success');
        close();
        route();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  });

  const tLogin = document.getElementById('auth-tab-login');
  const tReg = document.getElementById('auth-tab-reg');
  const fLogin = document.getElementById('login-form');
  const fReg = document.getElementById('reg-form');

  tLogin.onclick = () => {
    tLogin.classList.add('active');
    tReg.classList.remove('active');
    fLogin.style.display = '';
    fReg.style.display = 'none';
  };
  tReg.onclick = () => {
    tReg.classList.add('active');
    tLogin.classList.remove('active');
    fReg.style.display = '';
    fLogin.style.display = 'none';
  };

  fLogin.onsubmit = async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    try {
      const res = await api('/api/auth/login', {
        method: 'POST',
        body: { username: fd.get('username'), password: fd.get('password') },
      });
      state.user = res.user;
      toast(`欢迎回来，${res.user.display_name}`, 'success');
      close();
      afterAuthSuccess();
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  fReg.onsubmit = async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    try {
      const res = await api('/api/auth/register', {
        method: 'POST',
        body: {
          username: fd.get('username'),
          display_name: fd.get('display_name'),
          email: fd.get('email'),
          password: fd.get('password'),
          agreed_license: fd.get('agreed_license') === 'on',
        },
      });
      state.user = res.user;
      toast(`注册成功！欢迎加入世界名著校译工程，${res.user.display_name}`, 'success');
      close();
      afterAuthSuccess();
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  const logoutBtn = document.getElementById('logout-btn');
  if (logoutBtn) {
    logoutBtn.onclick = async () => {
      await api('/api/auth/logout', { method: 'POST' });
      state.user = null;
      toast('已切换为匿名访客模式');
      close();
      route();
    };
  }
}

function afterAuthSuccess() {
  const hash = location.hash || '#/';
  if (hash === '#' || hash === '#/' || hash === '') {
    location.hash = '#/library';
  } else {
    route();
  }
}

async function route() {
  cleanupLanding();
  if (typeof state.routeCleanup === 'function') {
    try { state.routeCleanup(); } catch {}
    state.routeCleanup = null;
  }
  const drawerRoot = document.getElementById('drawer-root');
  const modalRoot = document.getElementById('modal-root');
  if (drawerRoot) drawerRoot.innerHTML = '';
  if (modalRoot) modalRoot.innerHTML = '';
  window.scrollTo(0, 0);

  const hash = location.hash || '#/';
  const [pathPart, queryPart] = hash.slice(1).split('?');
  const segments = pathPart.split('/').filter(Boolean).map(decodeURIComponent);
  const queryParams = new URLSearchParams(queryPart || '');
  const app = document.getElementById('app');

  const isLanding = !segments.length;
  const routeName = isLanding ? 'landing' : segments[0];
  const isFocusView = routeName === 'read' || routeName === 'workbench';
  const isGallery = routeName === 'library' || routeName === 'book' || (!isLanding && !['read', 'workbench', 'glossary', 'tasks', 'contributors', 'governance'].includes(routeName));

  document.documentElement.classList.toggle('is-landing', isLanding);
  document.documentElement.classList.toggle('is-focus-view', isFocusView);
  document.documentElement.classList.toggle('is-gallery', isGallery);
  document.body.classList.toggle('is-landing', isLanding);
  document.body.classList.toggle('is-focus-view', isFocusView);
  document.body.classList.toggle('is-gallery', isGallery);
  document.body.dataset.route = routeName;
  document.documentElement.style.setProperty(
    '--topbar-h',
    isLanding || isFocusView ? '0px' : `${Math.round(document.getElementById('topbar')?.getBoundingClientRect().height || 56)}px`
  );
  if (!isLanding && !app.children.length && !isRouteVeilActive()) app.innerHTML = loadingHtml();

  try {
    if (isLanding) {
      renderLanding(app, {
        onLogin: () => openAccountModal('login'),
        onRegister: () => openAccountModal('register'),
        onAccount: () => openAccountModal('profile'),
        onGuest: () => {
          location.hash = '#/library';
        },
      });
    } else if (segments[0] === 'library') {
      renderTopbar('library');
      const { renderLibrary } = await loadModule('library');
      await renderLibrary(app);
    } else if (segments[0] === 'book' && segments[1]) {
      renderTopbar('book');
      const { renderBookDetail } = await loadModule('library');
      await renderBookDetail(app, segments[1], queryParams);
    } else if (segments[0] === 'read' && segments[1] && segments[2]) {
      const { renderReader } = await loadModule('library');
      await renderReader(app, segments[1], Number(segments[2]));
    } else if (segments[0] === 'workbench' && segments[1] && segments[2]) {
      const { renderWorkbench } = await loadModule('workbench');
      await renderWorkbench(app, segments[1], Number(segments[2]), queryParams);
    } else if (segments[0] === 'glossary') {
      renderTopbar('glossary');
      const { renderGlossary } = await loadModule('community');
      await renderGlossary(app, segments[1] || '');
    } else if (segments[0] === 'tasks') {
      renderTopbar('tasks');
      const { renderMicroTasks } = await loadModule('community');
      await renderMicroTasks(app, queryParams);
    } else if (segments[0] === 'contributors') {
      renderTopbar('contributors');
      const { renderContributors } = await loadModule('community');
      await renderContributors(app);
    } else if (segments[0] === 'governance') {
      renderTopbar('governance');
      const { renderGovernance } = await loadModule('community');
      await renderGovernance(app);
    } else {
      renderTopbar('library');
      const { renderLibrary } = await loadModule('library');
      await renderLibrary(app);
    }
  } catch (err) {
    console.error(err);
    document.documentElement.classList.remove('is-landing', 'is-focus-view');
    document.body.classList.remove('is-landing', 'is-focus-view');
    renderTopbar('library');
    app.innerHTML = `<div class="container"><div class="panel empty-state"><h2>页面加载出错</h2><p>${esc(err.message)}</p><a class="btn mt-12" href="#/library">返回公共书库</a></div></div>`;
  } finally {
    finishRouteVeil();
  }
}

async function bootstrap() {
  state.openAccountModal = openAccountModal;
  const authRedirect = captureAuthRedirectFromHash();
  observeTopbarHeight();
  const [meRes, demoRes] = await Promise.all([
    api('/api/auth/me').catch(() => ({ user: null })),
    api('/api/demo-accounts').catch(() => ({ accounts: [] })),
  ]);
  state.user = meRes.user;
  state.demoAccounts = demoRes.accounts || [];
  // Facets for the topbar filter load in the background (the library route fetches the same cached list)
  api('/api/books')
    .then((booksMetaRes) => {
      if (booksMetaRes.facets) state.libraryFacets = booksMetaRes.facets;
    })
    .catch(() => {});

  document.addEventListener('click', () => {
    if (filterPopoverOpen) {
      filterPopoverOpen = false;
      const pop = document.getElementById('topbar-filter-popover');
      if (pop) pop.style.display = 'none';
    }
  });

  window.addEventListener('hashchange', route);
  await route();
  prefetchModules();
  if (authRedirect?.error) {
    toast(authRedirect.error, 'error');
  } else if (authRedirect?.recovery && state.user) {
    openAccountModal('set-password');
    toast('验证成功，请设置新的登录密码。', 'success');
  } else if (authRedirect?.ok && state.user) {
    toast(`欢迎回来，${state.user.display_name}！`, 'success');
  }
}

bootstrap();
