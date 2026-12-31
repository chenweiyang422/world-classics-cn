import { api, esc, state, roleLabel, toast, openModal } from './api.js';
import { isCloudMode, captureAuthRedirectFromHash, sendMagicLink, getGitHubOAuthUrl } from './supabaseAdapter.js';
import { renderLibrary, renderBookDetail, renderReader } from './library.js';
import { renderWorkbench } from './workbench.js';
import { renderGlossary, renderMicroTasks, renderContributors, renderGovernance } from './community.js';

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
        <span class="brand-seal">典</span>
        <span class="brand-text">
          <span class="brand-title">世界名著校译工程</span>
          <span class="brand-sub">AI 初译 · 人类社区精校协作平台</span>
        </span>
      </a>

      <nav class="nav-links" aria-label="主导航">
        <a class="nav-link ${currentRoute === 'library' || currentRoute === 'book' ? 'active' : ''}" href="#/">公共书库</a>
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
        <button class="user-pill" id="open-account-btn" title="${state.cloudMode ? '登录或注册账号' : '切换演示角色或登录/注册'}">
          ${
            u
              ? `<span class="avatar" style="background:${esc(u.avatar_color)}">${esc(u.display_name.slice(0, 1))}</span>
                 <span><strong>${esc(u.display_name.split('（')[0])}</strong> <span class="text-muted text-sm">· ${esc(roleLabel(u.role).split(' ')[0])}</span></span>`
              : `<span class="avatar" style="background:#8C8478">访</span><span>访客 · 登录</span>`
          }
        </button>
      </div>
    </div>
  `;

  document.getElementById('open-account-btn').onclick = openAccountModal;

  const searchInput = document.getElementById('topbar-search-input');
  const filterBtn = document.getElementById('topbar-filter-toggle');
  const popover = document.getElementById('topbar-filter-popover');

  const triggerLibraryUpdate = () => {
    if (currentRoute !== 'library') {
      location.hash = '#/';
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

function openAccountModal() {
  const u = state.user;
  const cloud = isCloudMode();
  const close = openModal(
    cloud ? '登录 / 注册（云端认证）' : '账号登录与四类角色快捷体验',
    cloud
      ? `
      <div class="alert alert-info">
        试点期支持<strong>邮箱魔法链接（Magic Link）</strong>免密登录、邮箱密码登录及 <strong>GitHub 登录</strong>。未登录访客仅可浏览书库与已定稿章节。
      </div>
      ${
        u
          ? `<div class="subcard flex-between mb-12">
               <div><strong>${esc(u.display_name)}</strong><div class="text-sm text-muted">${esc(u.email || '')} · ${esc(roleLabel(u.role))}</div></div>
               <button type="button" class="btn btn-sm" id="logout-btn">退出登录</button>
             </div>`
          : ''
      }
      <div class="subcard mb-12">
        <div class="text-sm mb-8" style="font-weight:600">邮箱魔法链接（免密一键登录）</div>
        <form id="magic-link-form" class="flex-row">
          <input class="input" style="flex:1" type="email" name="email" required placeholder="输入你的电子邮箱…" />
          <button class="btn btn-primary btn-sm" type="submit">发送登录链接</button>
        </form>
        <div class="mt-8">
          <a class="btn btn-sm" style="width:100%" href="${esc(getGitHubOAuthUrl())}">使用 GitHub 账号登录</a>
        </div>
      </div>

      <div style="border-top:1px solid var(--border);padding-top:12px">
        <div class="tabs">
          <button class="tab-btn active" id="auth-tab-login">邮箱密码登录</button>
          <button class="tab-btn" id="auth-tab-reg">注册新账号</button>
        </div>
        <form id="login-form">
          <input class="input mb-8" style="width:100%" type="email" name="username" required placeholder="电子邮箱" />
          <input class="input mb-8" style="width:100%" type="password" name="password" required placeholder="密码" />
          <button class="btn btn-primary btn-sm" type="submit">登录</button>
        </form>
        <form id="reg-form" style="display:none">
          <input class="input mb-8" style="width:100%" name="username" required placeholder="用户名（英文或拼音）" />
          <input class="input mb-8" style="width:100%" name="display_name" required placeholder="署名昵称" />
          <input class="input mb-8" style="width:100%" type="email" name="email" required placeholder="电子邮箱" />
          <input class="input mb-8" style="width:100%" type="password" name="password" required placeholder="设置密码（至少 6 位）" />
          <label class="flex-row mb-12 text-sm" style="align-items:flex-start">
            <input type="checkbox" name="agreed_license" checked style="margin-top:3px" />
            <span>我同意平台统一的 <strong>CC BY-SA 4.0 开放共享协议</strong>。</span>
          </label>
          <button class="btn btn-primary btn-sm" type="submit">注册</button>
        </form>
      </div>
      `
      : `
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

  const magicForm = document.getElementById('magic-link-form');
  if (magicForm) {
    magicForm.onsubmit = async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      try {
        const res = await sendMagicLink(fd.get('email'));
        toast(res.message, 'success');
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  }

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
      route();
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
      route();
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

async function route() {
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

  try {
    if (!segments.length) {
      renderTopbar('library');
      await renderLibrary(app);
    } else if (segments[0] === 'book' && segments[1]) {
      renderTopbar('book');
      await renderBookDetail(app, segments[1], queryParams);
    } else if (segments[0] === 'read' && segments[1] && segments[2]) {
      renderTopbar('reader');
      await renderReader(app, segments[1], Number(segments[2]));
    } else if (segments[0] === 'workbench' && segments[1] && segments[2]) {
      renderTopbar('workbench');
      await renderWorkbench(app, segments[1], Number(segments[2]), queryParams);
    } else if (segments[0] === 'glossary') {
      renderTopbar('glossary');
      await renderGlossary(app, segments[1] || '');
    } else if (segments[0] === 'tasks') {
      renderTopbar('tasks');
      await renderMicroTasks(app, queryParams);
    } else if (segments[0] === 'contributors') {
      renderTopbar('contributors');
      await renderContributors(app);
    } else if (segments[0] === 'governance') {
      renderTopbar('governance');
      await renderGovernance(app);
    } else {
      renderTopbar('library');
      await renderLibrary(app);
    }
  } catch (err) {
    console.error(err);
    app.innerHTML = `<div class="container"><div class="panel empty-state"><h2>页面加载出错</h2><p>${esc(err.message)}</p><a class="btn mt-12" href="#/">返回公共书库</a></div></div>`;
  }
}

async function bootstrap() {
  const authRedirect = captureAuthRedirectFromHash();
  const [meRes, demoRes, booksMetaRes] = await Promise.all([
    api('/api/auth/me'),
    api('/api/demo-accounts'),
    api('/api/books'),
  ]);
  state.user = meRes.user;
  state.demoAccounts = demoRes.accounts || [];
  if (booksMetaRes.facets) {
    state.libraryFacets = booksMetaRes.facets;
  }

  document.addEventListener('click', () => {
    if (filterPopoverOpen) {
      filterPopoverOpen = false;
      const pop = document.getElementById('topbar-filter-popover');
      if (pop) pop.style.display = 'none';
    }
  });

  window.addEventListener('hashchange', route);
  await route();
  if (authRedirect?.error) {
    toast(authRedirect.error, 'error');
  } else if (authRedirect?.ok && state.user) {
    toast(`欢迎回来，${state.user.display_name}！`, 'success');
  }
}

bootstrap();
