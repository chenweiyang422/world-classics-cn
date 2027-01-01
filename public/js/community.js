import {
  api,
  esc,
  state,
  statusBadge,
  renderDiffHtml,
  formatTime,
  roleLabel,
  toast,
  openDrawer,
  openModal,
  loadingHtml,
} from './api.js';
import { importCorpusToCloud, syncBuiltInCorpusToCloud } from './supabaseAdapter.js';

const isEditor = () => state.user && (state.user.role === 'reviewer' || state.user.role === 'admin');
const isAdmin = () => state.user && state.user.role === 'admin';
const canContribute = () => state.user && ['contributor', 'reviewer', 'admin'].includes(state.user.role);

// ============================================================
// 1. Glossary Manager & Paragraph Occurrence Index (PRD 4.3)
// ============================================================
export async function renderGlossary(root, slugParam) {
  root.innerHTML = loadingHtml('正在加载全书术语表…');
  const booksRes = await api('/api/books');
  const books = booksRes.books;
  let currentSlug = slugParam || books[0]?.slug || 'euthyphro-apology-crito';
  let categoryFilter = '';
  let lockedFilter = '';
  let searchQ = '';
  let sortKey = 'default';
  let sortDir = 'asc';

  let currentBook = null;
  let allCategories = [];
  let allTerms = [];
  let activeDetailTermId = null;

  function getFilteredTerms() {
    const q = searchQ.toLowerCase();
    const list = allTerms.filter((t) => {
      if (categoryFilter && t.category !== categoryFilter) return false;
      if (lockedFilter === '1' && !t.is_locked) return false;
      if (lockedFilter === '0' && t.is_locked) return false;
      if (q) {
        const candText = (t.candidates || []).map((c) => c.candidate_translation).join(' ');
        const hay = `${t.original_term || ''} ${t.standard_translation || ''} ${t.rationale || ''} ${t.category || ''} ${candText}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (sortKey === 'default') return list;
    const mul = sortDir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      if (sortKey === 'is_locked') {
        const diff = Number(Boolean(a.is_locked)) - Number(Boolean(b.is_locked));
        return diff !== 0 ? diff * mul : (a.id - b.id);
      }
      const va = String(a[sortKey] || '');
      const vb = String(b[sortKey] || '');
      return va.localeCompare(vb, 'zh-CN') * mul;
    });
  }

  function sortIcon(key) {
    if (sortKey !== key) return '<span class="gl-sort-icon">↕</span>';
    return `<span class="gl-sort-icon">${sortDir === 'asc' ? '↑' : '↓'}</span>`;
  }

  function getExtraCandidates(t) {
    return (t.candidates || []).filter(
      (c) => c.candidate_translation && c.candidate_translation.trim() !== String(t.standard_translation || '').trim()
    );
  }

  async function openOccurrenceDrawer(termId) {
    activeDetailTermId = null;
    openDrawer('正在检索全书出现段落索引…', `<div class="empty-state">检索中…</div>`);
    try {
      const res = await api(`/api/glossary/${termId}/occurrences`);
      openDrawer(
        `出现段落索引 · ${res.term.standard_translation}`,
        `
          <div class="subcard">
            <div class="font-serif" style="font-weight:700">${esc(res.term.original_term)} → ${esc(res.term.standard_translation)}</div>
            <div class="text-sm text-muted mt-8">全书共检出 ${res.total} 处相关段落（点击可直接跳转审校台排查一致性）</div>
          </div>
          ${
            res.occurrences.length
              ? res.occurrences
                  .map(
                    (o) => `
                <div class="subcard">
                  <div class="flex-between mb-8">
                    <span class="anchor-chip">${esc(o.chapter_title.slice(0, 14))} · #${o.para_index}${o.anchor ? ' ' + esc(o.anchor) : ''}</span>
                    <span class="badge ${o.has_standard ? 'badge-已定稿' : 'badge-争议中'}">${o.has_standard ? '已用标准译名' : '疑未统一'}</span>
                  </div>
                  <div class="font-serif text-sm mb-8" style="color:var(--ink-secondary)">${esc(o.current_translation.slice(0, 140))}${o.current_translation.length > 140 ? '…' : ''}</div>
                  <a class="btn btn-xs btn-indigo" href="#/workbench/${encodeURIComponent(currentBook.slug)}/${o.chapter_id}?para=${o.id}" onclick="document.getElementById('drawer-root').innerHTML=''">跳转至该段审校 →</a>
                </div>`
                  )
                  .join('')
              : `<div class="empty-state">暂未在正文中匹配到该词条。</div>`
          }
        `
      );
    } catch (err) {
      openDrawer('出现段落索引', `<div class="alert alert-danger">${esc(err.message || '检索失败')}</div>`);
    }
  }

  function openTermDetailDrawer(termId) {
    const t = allTerms.find((x) => String(x.id) === String(termId));
    if (!t) return;
    activeDetailTermId = String(t.id);

    const candidates = t.candidates || [];
    const comments = t.comments || [];

    const closeDrawer = openDrawer(
      `术语详情 · ${t.standard_translation}`,
      `
        <div class="subcard">
          <div class="flex-between mb-8">
            <div class="flex-row">
              <span class="badge badge-neutral">${esc(t.category)}</span>
              <span class="badge ${t.is_locked ? 'badge-已定稿' : 'badge-术语待定'}">${t.is_locked ? '已锁定标准' : '待定讨论'}</span>
            </div>
            <button class="btn btn-xs" id="gl-drawer-occ-btn">出现段落索引 ↗</button>
          </div>
          <div class="font-serif" style="font-size:19px;font-weight:700;line-height:1.4">${esc(t.original_term)}</div>
          <div class="font-serif" style="font-size:16px;color:var(--accent);font-weight:700;margin-top:4px">标准译名：${esc(t.standard_translation)}</div>
          <div class="text-sm mt-8" style="color:var(--ink-secondary);line-height:1.75">${esc(t.rationale || '暂无辨析说明')}</div>
          <div class="flex-between mt-12" style="padding-top:10px;border-top:1px solid var(--border)">
            <span class="text-sm text-muted">${t.locked_by_name ? '审定：' + esc(t.locked_by_name) : '全书术语表词条'}</span>
            ${
              isEditor()
                ? `<button class="btn btn-xs ${t.is_locked ? '' : 'btn-sage'}" id="gl-drawer-lock-btn" data-next-lock="${t.is_locked ? 0 : 1}">
                    ${t.is_locked ? '解锁以便复议' : '锁定为全书标准'}
                  </button>`
                : ''
            }
          </div>
        </div>

        <div class="wb-clean-item">
          <div class="flex-between mb-8">
            <strong class="text-sm">候选译名与社区投票（${candidates.length}）</strong>
            ${canContribute() ? `<button class="btn btn-xs" id="gl-toggle-cand-form">+ 提议候选译名</button>` : ''}
          </div>
          ${
            candidates.length
              ? candidates
                  .map(
                    (c) => `
                <div class="flex-between" style="padding:7px 9px;background:var(--bg);border:1px solid var(--border);border-radius:6px;margin-bottom:6px;gap:8px">
                  <div class="text-sm" style="min-width:0">
                    <strong>${esc(c.candidate_translation)}</strong>
                    ${c.candidate_translation === t.standard_translation ? `<span class="badge badge-已定稿" style="margin-left:4px;font-size:10.5px">当前标准</span>` : ''}
                    ${c.rationale ? `<div class="text-muted" style="font-size:12px;margin-top:2px">${esc(c.rationale)}</div>` : ''}
                  </div>
                  <div class="flex-row" style="flex-shrink:0">
                    <button class="btn btn-xs" data-drawer-vote="${c.id}">▲ ${c.votes}</button>
                    ${
                      isEditor() && c.candidate_translation !== t.standard_translation
                        ? `<button class="btn btn-xs btn-sage" data-drawer-adopt="${esc(c.candidate_translation)}">采纳锁定</button>`
                        : ''
                    }
                  </div>
                </div>`
                  )
                  .join('')
              : `<div class="text-sm text-muted">暂无额外候选译名。</div>`
          }
          ${
            canContribute()
              ? `<form id="gl-cand-form" class="gl-cand-inline-form" style="display:none">
                  <div class="mb-8">
                    <input class="input" style="width:100%" name="candidate_translation" required placeholder="输入候选汉语译名…" />
                  </div>
                  <div class="mb-8">
                    <input class="input" style="width:100%" name="rationale" placeholder="提议理由或语境依据（选填）" />
                  </div>
                  <div class="flex-row">
                    <button class="btn btn-xs btn-primary" type="submit">提交候选</button>
                    <button class="btn btn-xs" type="button" id="gl-cancel-cand-form">取消</button>
                  </div>
                </form>`
              : ''
          }
        </div>

        <div class="wb-clean-item">
          <div class="mb-8"><strong class="text-sm">附着讨论（${comments.length}）</strong></div>
          ${
            comments.length
              ? comments
                  .map(
                    (cm) => `
                <div class="subcard">
                  <div class="flex-between mb-8">
                    <strong>${esc(cm.author_name)}</strong>
                    <span class="text-sm text-muted">${formatTime(cm.created_at)}</span>
                  </div>
                  <div class="text-sm">${esc(cm.content)}</div>
                </div>`
                  )
                  .join('')
              : `<p class="text-sm text-muted" style="margin:0 0 8px">暂无讨论，欢迎就该术语译法发表学术意见。</p>`
          }
          ${
            canContribute()
              ? `<form id="gl-com-form" class="mt-12">
                  <textarea class="textarea mb-8" name="content" rows="3" required placeholder="输入针对该术语的辨析与讨论意见…"></textarea>
                  <button class="btn btn-sm btn-primary" type="submit">发表评论</button>
                </form>`
              : `<div class="text-sm text-muted mt-8">登录后可提议候选译名、参与投票或发表学术讨论。</div>`
          }
        </div>
      `
    );

    // Clear activeDetailTermId when drawer is manually closed
    const bg = document.getElementById('drawer-close-bg');
    const closeBtn = document.getElementById('drawer-close-btn');
    const wrappedClose = () => {
      activeDetailTermId = null;
      closeDrawer();
    };
    if (bg) bg.onclick = wrappedClose;
    if (closeBtn) closeBtn.onclick = wrappedClose;

    const occBtn = document.getElementById('gl-drawer-occ-btn');
    if (occBtn) occBtn.onclick = () => openOccurrenceDrawer(t.id);

    const lockBtn = document.getElementById('gl-drawer-lock-btn');
    if (lockBtn) {
      lockBtn.onclick = async () => {
        const nextLock = lockBtn.dataset.nextLock === '1';
        try {
          await api(`/api/glossary/${t.id}/lock`, { method: 'POST', body: { is_locked: nextLock } });
          toast(nextLock ? '已锁定为全书标准术语' : '已解锁术语，允许社区继续讨论', 'success');
          await refreshTerms();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    }

    const toggleCandBtn = document.getElementById('gl-toggle-cand-form');
    const candForm = document.getElementById('gl-cand-form');
    const cancelCandBtn = document.getElementById('gl-cancel-cand-form');
    if (toggleCandBtn && candForm) {
      toggleCandBtn.onclick = () => {
        candForm.style.display = candForm.style.display === 'none' ? 'block' : 'none';
        if (candForm.style.display === 'block') candForm.querySelector('input[name="candidate_translation"]')?.focus();
      };
    }
    if (cancelCandBtn && candForm) {
      cancelCandBtn.onclick = () => { candForm.style.display = 'none'; };
    }
    if (candForm) {
      candForm.onsubmit = async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target);
        const cand = String(fd.get('candidate_translation') || '').trim();
        const rat = String(fd.get('rationale') || '').trim();
        if (!cand) return;
        try {
          await api(`/api/glossary/${t.id}/candidates`, {
            method: 'POST',
            body: { candidate_translation: cand, rationale: rat },
          });
          toast('已添加候选译名', 'success');
          await refreshTerms();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    }

    const drawerRoot = document.getElementById('drawer-root');
    drawerRoot.querySelectorAll('[data-drawer-vote]').forEach((btn) => {
      btn.onclick = async () => {
        try {
          await api(`/api/glossary/candidates/${btn.dataset.drawerVote}/vote`, { method: 'POST' });
          await refreshTerms();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    });

    drawerRoot.querySelectorAll('[data-drawer-adopt]').forEach((btn) => {
      btn.onclick = async () => {
        try {
          await api(`/api/glossary/${t.id}/lock`, {
            method: 'POST',
            body: { standard_translation: btn.dataset.drawerAdopt, is_locked: true },
          });
          toast(`已将「${btn.dataset.drawerAdopt}」锁定为全书标准译名`, 'success');
          await refreshTerms();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    });

    const comForm = document.getElementById('gl-com-form');
    if (comForm) {
      comForm.onsubmit = async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target);
        try {
          await api(`/api/glossary/${t.id}/comments`, { method: 'POST', body: { content: fd.get('content') } });
          toast('术语讨论已发表', 'success');
          await refreshTerms();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    }
  }

  function renderCategoryStrip() {
    const strip = document.getElementById('gl-cat-strip');
    if (!strip) return;
    const countByCat = {};
    for (const t of allTerms) {
      countByCat[t.category] = (countByCat[t.category] || 0) + 1;
    }
    strip.innerHTML = `
      <button type="button" class="gl-cat-chip ${categoryFilter === '' ? 'active' : ''}" data-cat="">
        全部分类 <span class="gl-cat-count">${allTerms.length}</span>
      </button>
      ${allCategories
        .map(
          (c) => `
        <button type="button" class="gl-cat-chip ${categoryFilter === c ? 'active' : ''}" data-cat="${esc(c)}">
          ${esc(c)} <span class="gl-cat-count">${countByCat[c] || 0}</span>
        </button>`
        )
        .join('')}
    `;
    strip.querySelectorAll('.gl-cat-chip').forEach((btn) => {
      btn.onclick = () => {
        categoryFilter = btn.dataset.cat;
        renderCategoryStrip();
        renderTableRegion();
      };
    });
  }

  function renderTableRegion() {
    const region = document.getElementById('gl-table-region');
    if (!region || !currentBook) return;

    const terms = getFilteredTerms();
    const lockedCount = terms.filter((t) => t.is_locked).length;
    const pendingCount = terms.length - lockedCount;

    region.innerHTML = `
      <div class="glossary-meta-bar">
        <div class="text-sm text-muted">
          《${esc(currentBook.title)}》当前展示 <strong>${terms.length}</strong> 条术语
          <span style="margin:0 6px;opacity:0.45">|</span>
          已锁定 <strong style="color:var(--sage)">${lockedCount}</strong> 条
          <span style="margin:0 6px;opacity:0.45">·</span>
          待定 <strong style="color:var(--ochre)">${pendingCount}</strong> 条
        </div>
        ${
          terms.length
            ? `<div class="flex-row">
                <button class="btn btn-xs" id="gl-copy-md-btn" title="将当前筛选结果复制为 Markdown 对照表">复制 Markdown 表格</button>
              </div>`
            : ''
        }
      </div>

      ${
        terms.length
          ? `<div class="glossary-table-wrap">
              <table class="glossary-table">
                <thead>
                  <tr>
                    <th class="gl-col-idx">#</th>
                    <th class="gl-col-orig">
                      <button type="button" class="gl-sort-btn ${sortKey === 'original_term' ? 'sorted' : ''}" data-sort="original_term">原文词条 ${sortIcon('original_term')}</button>
                    </th>
                    <th class="gl-col-trans">
                      <button type="button" class="gl-sort-btn ${sortKey === 'standard_translation' ? 'sorted' : ''}" data-sort="standard_translation">标准译名 ${sortIcon('standard_translation')}</button>
                    </th>
                    <th class="gl-col-meta">
                      <button type="button" class="gl-sort-btn ${sortKey === 'category' ? 'sorted' : ''}" data-sort="category">分类 / 状态 ${sortIcon('category')}</button>
                    </th>
                    <th class="gl-col-rationale">语境变体与辨析说明</th>
                    <th class="gl-col-actions">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${terms
                    .map((t, idx) => {
                      const extraCands = getExtraCandidates(t);
                      const commentCount = (t.comments || []).length;
                      const activityCount = extraCands.length + commentCount;
                      return `
                    <tr>
                      <td class="gl-col-idx">${String(idx + 1).padStart(2, '0')}</td>
                      <td class="gl-col-orig">
                        <div class="gl-orig-term">${esc(t.original_term)}</div>
                        ${t.part_of_speech ? `<span class="gl-pos-tag">${esc(t.part_of_speech)}</span>` : ''}
                      </td>
                      <td class="gl-col-trans">
                        <div class="gl-std-trans">${esc(t.standard_translation)}</div>
                        ${
                          extraCands.length
                            ? `<div class="gl-alt-cands">
                                ${extraCands
                                  .slice(0, 2)
                                  .map(
                                    (c) => `<span class="gl-alt-pill" data-detail-term="${t.id}" title="点击查看候选译名与投票">候选：${esc(c.candidate_translation)}</span>`
                                  )
                                  .join('')}
                                ${
                                  extraCands.length > 2
                                    ? `<span class="gl-alt-pill" data-detail-term="${t.id}">+${extraCands.length - 2}</span>`
                                    : ''
                                }
                              </div>`
                            : ''
                        }
                      </td>
                      <td class="gl-col-meta">
                        <div class="gl-meta-stack">
                          <span class="badge badge-neutral">${esc(t.category)}</span>
                          <span class="gl-lock-state ${t.is_locked ? 'locked' : 'pending'}">
                            ${t.is_locked ? '已锁定' : '待定'}
                          </span>
                        </div>
                      </td>
                      <td class="gl-col-rationale">
                        ${t.rationale ? esc(t.rationale) : '<span class="text-muted">暂无辨析说明</span>'}
                      </td>
                      <td class="gl-col-actions">
                        <div class="gl-row-actions">
                          <button class="btn btn-xs" data-occ-term="${t.id}" title="检索全书出现段落">索引</button>
                          <button class="btn btn-xs" data-detail-term="${t.id}" title="查看候选译名、投票与附着讨论">
                            详情${activityCount ? ` <span class="gl-count-pill">${activityCount}</span>` : ''}
                          </button>
                          ${
                            isEditor()
                              ? `<button class="btn btn-xs ${t.is_locked ? '' : 'btn-sage'}" data-toggle-lock="${t.id}" data-next-lock="${t.is_locked ? 0 : 1}" title="${t.is_locked ? '解锁以便复议' : '锁定为全书标准'}">
                                  ${t.is_locked ? '解锁' : '锁定'}
                                </button>`
                              : ''
                          }
                        </div>
                      </td>
                    </tr>`;
                    })
                    .join('')}
                </tbody>
              </table>
            </div>`
          : `<div class="panel empty-state">未找到符合条件的术语条目。</div>`
      }
    `;

    // Sort buttons
    region.querySelectorAll('[data-sort]').forEach((btn) => {
      btn.onclick = () => {
        const key = btn.dataset.sort;
        if (sortKey === key) {
          if (sortDir === 'asc') {
            sortDir = 'desc';
          } else {
            sortKey = 'default';
            sortDir = 'asc';
          }
        } else {
          sortKey = key;
          sortDir = 'asc';
        }
        renderTableRegion();
      };
    });

    // Copy Markdown table
    const copyMdBtn = document.getElementById('gl-copy-md-btn');
    if (copyMdBtn) {
      copyMdBtn.onclick = async () => {
        const cleanCell = (v) => String(v || '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
        const header = '| 原文词条 | 标准译名 | 分类 | 状态 | 语境变体与辨析说明 |\n| :--- | :--- | :--- | :--- | :--- |';
        const rows = terms.map(
          (t) =>
            `| ${cleanCell(t.original_term)} | ${cleanCell(t.standard_translation)} | ${cleanCell(t.category)} | ${t.is_locked ? '已锁定' : '待定'} | ${cleanCell(t.rationale || '—')} |`
        );
        const md = `## 《${currentBook.title}》术语对照表\n\n${header}\n${rows.join('\n')}\n`;
        try {
          await navigator.clipboard.writeText(md);
          toast(`已复制 Markdown 术语对照表（共 ${terms.length} 条）`, 'success');
        } catch {
          toast('浏览器限制剪贴板访问，请手动选中表格复制', 'error');
        }
      };
    }

    // Occurrence Index Drawer
    region.querySelectorAll('[data-occ-term]').forEach((btn) => {
      btn.onclick = () => openOccurrenceDrawer(btn.dataset.occTerm);
    });

    // Term Detail / Candidates / Discussion Drawer
    region.querySelectorAll('[data-detail-term]').forEach((btn) => {
      btn.onclick = () => openTermDetailDrawer(btn.dataset.detailTerm);
    });

    // Inline Quick Lock Toggle for editors
    region.querySelectorAll('[data-toggle-lock]').forEach((btn) => {
      btn.onclick = async () => {
        const nextLock = btn.dataset.nextLock === '1';
        try {
          await api(`/api/glossary/${btn.dataset.toggleLock}/lock`, {
            method: 'POST',
            body: { is_locked: nextLock },
          });
          toast(nextLock ? '已锁定为全书标准术语' : '已解锁术语，允许社区继续讨论', 'success');
          await refreshTerms();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    });
  }

  async function refreshTerms() {
    const data = await api(`/api/books/${encodeURIComponent(currentSlug)}/glossary`);
    currentBook = data.book;
    allCategories = data.categories || [];
    allTerms = data.terms || [];
    renderCategoryStrip();
    renderTableRegion();
    if (activeDetailTermId && document.getElementById('drawer-root')?.children.length) {
      openTermDetailDrawer(activeDetailTermId);
    } else {
      activeDetailTermId = null;
    }
  }

  // Initial load + static page shell
  const initialData = await api(`/api/books/${encodeURIComponent(currentSlug)}/glossary`);
  currentBook = initialData.book;
  allCategories = initialData.categories || [];
  allTerms = initialData.terms || [];

  root.innerHTML = `
    <div class="container">
      <div class="page-head">
        <div class="page-head-text">
          <div class="page-kicker">Glossary · 术语</div>
          <h1 class="page-title">全书术语对照表</h1>
          <p class="page-desc">统一管理人名、地名、历史称谓、哲学概念与重复意象；已锁定标准术语将自动触发工作台一致性提醒。</p>
        </div>
        <div class="page-head-actions">
          <a class="btn btn-sm" href="#/book/${encodeURIComponent(currentBook.slug)}">书目详情</a>
          ${canContribute() ? `<button class="btn btn-sm btn-primary" id="gl-new-btn">+ 新建术语</button>` : ''}
        </div>
      </div>

      <section class="filter-bar">
        <select class="select" id="gl-book-sel" style="min-width:220px">
          ${books.map((b) => `<option value="${esc(b.slug)}" ${b.slug === currentSlug ? 'selected' : ''}>${esc(b.title)} (${b.glossary_count})</option>`).join('')}
        </select>
        <input type="search" class="input" id="gl-search" value="${esc(searchQ)}" placeholder="检索原文词条、译名或辨析说明…" style="flex:1;min-width:200px" />
        <select class="select" id="gl-lock-sel">
          <option value="">全部状态</option>
          <option value="1">已锁定标准</option>
          <option value="0">待定 / 讨论中</option>
        </select>
      </section>

      <div class="glossary-cat-strip" id="gl-cat-strip"></div>
      <div id="gl-table-region"></div>
    </div>
  `;

  // Bind persistent shell controls
  document.getElementById('gl-book-sel').onchange = (e) => {
    currentSlug = e.target.value;
    location.hash = `#/glossary/${encodeURIComponent(currentSlug)}`;
  };
  document.getElementById('gl-search').oninput = (e) => {
    searchQ = e.target.value.trim();
    renderTableRegion();
  };
  document.getElementById('gl-lock-sel').onchange = (e) => {
    lockedFilter = e.target.value;
    renderTableRegion();
  };

  // New Glossary Term Modal
  const newBtn = document.getElementById('gl-new-btn');
  if (newBtn) {
    newBtn.onclick = () => {
      const close = openModal(
        `新建术语 · 《${currentBook.title}》`,
        `
          <form id="new-term-form">
            <div class="mb-8"><label class="text-sm" style="font-weight:600">原文词条（必填）</label><input class="input" style="width:100%" name="original_term" required placeholder="例如：οὐσία / Allegorie / Rule of Law" /></div>
            <div class="mb-8"><label class="text-sm" style="font-weight:600">建议汉语译名（必填）</label><input class="input" style="width:100%" name="standard_translation" required placeholder="例如：实体 / 寓言 / 法治" /></div>
            <div class="mb-8">
              <label class="text-sm" style="font-weight:600">术语分类</label>
              <select class="select" name="category" style="width:100%">
                <option value="核心术语">核心术语</option>
                <option value="哲学概念">哲学概念</option>
                <option value="人名">人名</option>
                <option value="地名">地名</option>
                <option value="历史称谓与制度">历史称谓与制度</option>
                <option value="神话与典故">神话与典故</option>
                <option value="重复意象">重复意象</option>
              </select>
            </div>
            <div class="mb-12"><label class="text-sm" style="font-weight:600">采纳理由与语境辨析</label><textarea class="textarea" name="rationale" rows="3" placeholder="说明词源、学界定译及与相近词的区分…"></textarea></div>
            ${isEditor() ? `<label class="flex-row mb-12 text-sm"><input type="checkbox" name="is_locked" checked /> 直接锁定为全书标准术语</label>` : ''}
            <button class="btn btn-primary" type="submit">创建术语 (+12 积分)</button>
          </form>
        `
      );
      document.getElementById('new-term-form').onsubmit = async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target);
        try {
          await api(`/api/books/${encodeURIComponent(currentBook.slug)}/glossary`, {
            method: 'POST',
            body: {
              original_term: fd.get('original_term'),
              standard_translation: fd.get('standard_translation'),
              category: fd.get('category'),
              rationale: fd.get('rationale'),
              is_locked: fd.get('is_locked') === 'on',
            },
          });
          toast('新术语已添加到对照表！', 'success');
          close();
          await refreshTerms();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    };
  }

  renderCategoryStrip();
  renderTableRegion();
}

// ============================================================
// 2. Translation Difficulty Solicitation Plaza (翻译难点公开征集广场)
// ============================================================
export async function renderMicroTasks(root, queryParams) {
  const ATHENS_IMG =
    'https://commons.wikimedia.org/wiki/Special:FilePath/%22The_School_of_Athens%22_by_Raffaello_Sanzio_da_Urbino.jpg?width=1600';

  root.innerHTML = `
    <div class="tasks-athens-stage" aria-hidden="true">
      <div class="tasks-athens-plane" id="tasks-athens-plane">
        <img class="tasks-athens-img" id="tasks-athens-img" src="${ATHENS_IMG}" alt="" loading="eager" decoding="async" referrerpolicy="no-referrer" />
      </div>
      <div class="tasks-athens-vignette"></div>
    </div>
    <div class="tasks-foreground" id="tasks-foreground">${loadingHtml('正在加载难点征集广场…')}</div>
  `;

  const fg = document.getElementById('tasks-foreground');
  const plane = document.getElementById('tasks-athens-plane');
  const img = document.getElementById('tasks-athens-img');
  if (img) {
    const revealImg = () => img.classList.add('is-loaded');
    if (img.complete && img.naturalWidth > 0) revealImg();
    else img.addEventListener('load', revealImg, { once: true });
  }

  // Subtle 3D architectural perspective breathing + pointer parallax
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let rafId = 0;
  let tx = 0;
  let ty = 0;
  let cx = 0;
  let cy = 0;
  const onMove = (e) => {
    tx = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
    ty = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
  };
  if (!reduce && plane) {
    window.addEventListener('pointermove', onMove, { passive: true });
    const tick = () => {
      cx += (tx - cx) * 0.045;
      cy += (ty - cy) * 0.045;
      const rx = 7.5 - cy * 1.6;
      const ry = cx * 2.5;
      const shiftX = -cx * 12;
      const shiftY = -cy * 7;
      plane.style.transform = `translate3d(${shiftX.toFixed(2)}px, ${shiftY.toFixed(2)}px, -165px) rotateX(${rx.toFixed(3)}deg) rotateY(${ry.toFixed(3)}deg) scale(1.18)`;
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }
  state.routeCleanup = () => {
    if (rafId) cancelAnimationFrame(rafId);
    window.removeEventListener('pointermove', onMove);
  };

  const books = (await api('/api/books')).books;
  const DIFF_TYPES = ['疑难句译法', '核心术语', '语体与修辞', '典故考据', '底本异文'];
  const filters = {
    book: queryParams.get('book') || '',
    type: '',
    status: 'open',
  };

  async function draw() {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) if (v) qs.set(k, v);
    const { tasks } = await api(`/api/micro-tasks?${qs.toString()}`);

    fg.innerHTML = `
      <div class="container">
        <div class="page-head">
          <div class="page-head-text">
            <div class="page-kicker">Open Questions · 难点</div>
            <h1 class="page-title">翻译难点征集广场</h1>
            <p class="page-desc">校译中遇到疑难句、难译术语或典故考据时，上传至此公开征集社区译法。</p>
          </div>
          <div class="page-head-actions">
            <select class="select" id="mt-book">
              <option value="">全部书目</option>
              ${books.map((b) => `<option value="${esc(b.slug)}" ${filters.book === b.slug ? 'selected' : ''}>${esc(b.title)}</option>`).join('')}
            </select>
            <select class="select" id="mt-type">
              <option value="">全部类型</option>
              ${DIFF_TYPES.map((v) => `<option value="${v}" ${filters.type === v ? 'selected' : ''}>${v}</option>`).join('')}
            </select>
            <select class="select" id="mt-status">
              <option value="">全部状态</option>
              <option value="open" ${filters.status === 'open' ? 'selected' : ''}>征集中</option>
              <option value="completed" ${filters.status === 'completed' ? 'selected' : ''}>已解决</option>
            </select>
            <button class="btn btn-sm btn-primary" id="mt-new-btn">+ 发起难点征集</button>
          </div>
        </div>

        ${
          tasks.length
            ? `<div class="task-grid">${tasks
                .map(
                  (t) => `
              <article class="panel" style="padding:18px 20px;display:flex;flex-direction:column;gap:10px;border-left:4px solid ${esc(t.cover_color)}">
                <div class="flex-between">
                  <div class="flex-row">
                    <span class="badge ${t.status === 'completed' ? 'badge-已定稿' : 'badge-复核'}">${t.status === 'completed' ? '已解决' : '公开征集中'}</span>
                    <span class="badge badge-neutral">${esc(t.task_type)}</span>
                  </div>
                  <span class="text-sm text-muted">${formatTime(t.created_at)}</span>
                </div>

                <div class="text-sm text-muted">《${esc(t.book_title)}》${t.chapter_title ? ` · ${esc(t.chapter_title)}` : ''}${t.para_index ? ` · 第 ${t.para_index} 段` : ''}</div>
                <h3 class="font-serif" style="margin:0;font-size:17px;line-height:1.45">${esc(t.title)}</h3>
                ${
                  t.excerpt || t.para_original
                    ? `<blockquote class="font-serif text-sm" style="margin:0;padding:8px 12px;background:var(--bg);border-left:2px solid var(--border-strong);color:var(--ink-secondary)">${esc((t.excerpt || t.para_original).slice(0, 180))}${(t.excerpt || t.para_original).length > 180 ? '…' : ''}</blockquote>`
                    : ''
                }
                <p class="text-sm" style="margin:0;color:var(--ink-secondary);line-height:1.7;flex:1">${esc(t.description)}</p>

                <div class="flex-between mt-8" style="padding-top:10px;border-top:1px solid var(--border)">
                  <span class="text-sm text-muted">发起：${esc(t.created_by_name || '社区译者')}</span>
                  <div class="flex-row">
                    ${t.chapter_id ? `<a class="btn btn-xs btn-primary" href="#/workbench/${encodeURIComponent(t.book_slug)}/${t.chapter_id}?para=${t.paragraph_id || ''}">前往段落提供译法 →</a>` : `<a class="btn btn-xs" href="#/book/${encodeURIComponent(t.book_slug)}">查看书目</a>`}
                    ${t.status !== 'completed' && canContribute() ? `<button class="btn btn-xs btn-sage" data-done-task="${t.id}">标记已解决</button>` : ''}
                  </div>
                </div>
              </article>`
                )
                .join('')}</div>`
            : `<div class="panel empty-state" style="padding:72px 24px">
                <div class="font-serif" style="font-size:19px;color:var(--ink);margin-bottom:8px">当前暂无公开征集中的翻译难点</div>
                <p class="text-sm text-muted" style="max-width:460px;margin:0 auto 20px">
                  在校译工作区遇到棘手的原文句式、难定术语或典故考据时，可点击段落下方的「上传难点」一键上传至此；也可以直接在此发起征集。
                </p>
                <div class="flex-row" style="justify-content:center">
                  <button class="btn btn-primary btn-sm" id="mt-empty-new-btn">+ 发起首个难点征集</button>
                  <a class="btn btn-sm" href="#/library">前往书库开始校译</a>
                </div>
              </div>`
        }
      </div>
    `;

    document.getElementById('mt-book').onchange = (e) => { filters.book = e.target.value; draw(); };
    document.getElementById('mt-type').onchange = (e) => { filters.type = e.target.value; draw(); };
    document.getElementById('mt-status').onchange = (e) => { filters.status = e.target.value; draw(); };

    root.querySelectorAll('[data-done-task]').forEach((btn) => {
      btn.onclick = async () => {
        try {
          await api(`/api/micro-tasks/${btn.dataset.doneTask}/complete`, { method: 'POST' });
          toast('已标记为解决！', 'success');
          draw();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    });

    const openNewModal = () => {
      if (!canContribute()) {
        toast('请先在右上角登录或切换为贡献者/编辑角色，再发起难点征集', 'error');
        return;
      }
      const close = openModal(
        '发起翻译难点公开征集',
        `
          <form id="new-mt-form">
            <div class="mb-8">
              <label class="text-sm" style="font-weight:600;display:block;margin-bottom:4px">所属书目</label>
              <select class="select" name="book_slug" style="width:100%">
                ${books.map((b) => `<option value="${esc(b.slug)}" ${filters.book === b.slug ? 'selected' : ''}>${esc(b.title)}</option>`).join('')}
              </select>
            </div>
            <div class="mb-8">
              <label class="text-sm" style="font-weight:600;display:block;margin-bottom:4px">难点类型</label>
              <select class="select" name="task_type" style="width:100%">
                ${DIFF_TYPES.map((v) => `<option value="${v}">${v}</option>`).join('')}
              </select>
            </div>
            <div class="mb-8">
              <label class="text-sm" style="font-weight:600;display:block;margin-bottom:4px">难点简题（必填）</label>
              <input class="input" style="width:100%" name="title" required placeholder="例如：《理想国》33a 否定结构应如何忠实传达？" />
            </div>
            <div class="mb-8">
              <label class="text-sm" style="font-weight:600;display:block;margin-bottom:4px">原文片段（选填）</label>
              <textarea class="textarea font-serif" name="excerpt" rows="2" placeholder="可粘贴对应的外文原句…"></textarea>
            </div>
            <div class="mb-12">
              <label class="text-sm" style="font-weight:600;display:block;margin-bottom:4px">具体困惑与征集说明（必填）</label>
              <textarea class="textarea" name="description" rows="3" required placeholder="请描述翻译难点、已尝试的译法及拿不准之处…"></textarea>
            </div>
            <button class="btn btn-primary btn-sm" type="submit">发布至难点征集广场</button>
          </form>
        `
      );
      document.getElementById('new-mt-form').onsubmit = async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target);
        try {
          const res = await api('/api/micro-tasks', {
            method: 'POST',
            body: {
              book_slug: fd.get('book_slug'),
              task_type: fd.get('task_type'),
              title: fd.get('title'),
              excerpt: fd.get('excerpt'),
              description: fd.get('description'),
            },
          });
          toast(res.message || '已发布至难点征集广场', 'success');
          close();
          filters.status = 'open';
          draw();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    };

    document.getElementById('mt-new-btn').onclick = openNewModal;
    const emptyBtn = document.getElementById('mt-empty-new-btn');
    if (emptyBtn) emptyBtn.onclick = openNewModal;
  }

  await draw();
}

// ============================================================
// 3. Transparent Contribution & Reputation Board (PRD 4.5)
// ============================================================
export async function renderContributors(root) {
  root.innerHTML = loadingHtml('正在加载贡献者信誉榜…');
  const { users } = await api('/api/leaderboard');

  root.innerHTML = `
    <div class="container">
      <div class="page-head">
        <div class="page-head-text">
          <div class="page-kicker">Contributors · 贡献</div>
          <h1 class="page-title">社区贡献与透明信誉体系</h1>
          <p class="page-desc">依据「被编辑采纳的修订数」「高质量术语/典故贡献」「勘误采纳数」透明累计信誉积分与书目署名权；纯提交次数不直接等同于贡献度。</p>
        </div>
      </div>

      <div class="alert alert-info">
        <strong>积分与防灌水透明规则：</strong>修订经编辑审核采纳 +20 分 · 新增术语卡 +12 分 · 典故背景注 +10 分 · 勘误工单采纳 +15 分 · 微任务完成 +8 分。连续多次提交低质量/被驳回修改将自动触发风控限流并转交管理员复核。
      </div>

      <section class="panel" style="overflow-x:auto">
        <table class="data-table">
          <thead>
            <tr>
              <th>排名</th>
              <th>贡献者</th>
              <th>角色</th>
              <th>信誉积分</th>
              <th>采纳修订 / 总提交</th>
              <th>采纳率</th>
              <th>术语与注释</th>
              <th>勘误采纳</th>
              <th>状态</th>
            </tr>
          </thead>
          <tbody>
            ${users
              .map(
                (u, i) => `
              <tr>
                <td><strong>#${i + 1}</strong></td>
                <td>
                  <div class="flex-row">
                    <span class="avatar" style="background:${esc(u.avatar_color)}">${esc(u.display_name.slice(0, 1))}</span>
                    <div>
                      <div style="font-weight:600">${esc(u.display_name)}</div>
                      <div class="text-sm text-muted">${esc(u.bio || '')}</div>
                    </div>
                  </div>
                </td>
                <td><span class="badge badge-neutral">${esc(roleLabel(u.role))}</span></td>
                <td><strong style="font-family:var(--font-serif);font-size:17px;color:var(--accent)">${u.reputation_score}</strong></td>
                <td><strong>${u.accepted_revisions}</strong> / ${u.total_submissions} <span class="text-sm text-muted">(驳回 ${u.rejected_submissions})</span></td>
                <td><span class="badge ${u.acceptance_rate >= 70 ? 'badge-已定稿' : 'badge-risk'}">${u.acceptance_rate}%</span></td>
                <td>${u.glossary_contributions}</td>
                <td>${u.errata_accepted}</td>
                <td>${u.is_throttled ? `<span class="badge badge-risk">风控限流中</span>` : `<span class="badge badge-已定稿">信誉良好</span>`}</td>
              </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </section>
    </div>
  `;
}

// ============================================================
// 4. Reviewer & Admin Governance Console (PRD 2, 4.5)
// ============================================================
export async function renderGovernance(root) {
  if (!isEditor()) {
    root.innerHTML = `
      <div class="container">
        <div class="panel empty-state">
          <h2 class="font-serif">需要审校编辑或管理员权限</h2>
          <p>${
            state.cloudMode
              ? '请点击页面右上角「<strong>访客 · 登录</strong>」，使用已获审校编辑（reviewer）或管理员（admin）授权的账号登录后进入治理台。'
              : '请点击页面右上角账号菜单，一键切换为「<strong>陈墨渊（图书审校/编辑）</strong>」或「<strong>林清河（平台管理员）</strong>」以体验审核队列、防 AI 垃圾风控拦截与全局内容治理功能。'
          }</p>
          ${state.cloudMode ? `<button type="button" class="btn btn-primary mt-12" id="gov-login-btn">登录 / 注册</button>` : ''}
        </div>
      </div>`;
    const gl = document.getElementById('gov-login-btn');
    if (gl) gl.onclick = () => document.getElementById('open-account-btn')?.click();
    return;
  }

  let activeTab = 'pending';

  async function draw() {
    const data = await api('/api/governance/overview');
    const { pendingProposals, riskQueue, openErrata, users, books, auditLogs } = data;

    root.innerHTML = `
      <div class="container">
        <div class="page-head">
          <div class="page-head-text">
            <div class="page-kicker">Governance · 治理</div>
            <h1 class="page-title">${isAdmin() ? '编辑审校与平台治理中心' : '图书审校编辑工作中心'}</h1>
            <div class="page-desc">集中审核社区修订建议、处置防 AI 垃圾风控拦截队列、复核定稿勘误工单${isAdmin() ? '、管理书目版权准入与用户角色权限' : ''}。</div>
          </div>
          <span class="badge badge-已初校">${esc(roleLabel(state.user.role))}</span>
        </div>

        <div class="tabs">
          <button class="tab-btn ${activeTab === 'pending' ? 'active' : ''}" data-gtab="pending">待审修订队列 (${pendingProposals.length})</button>
          <button class="tab-btn ${activeTab === 'risk' ? 'active' : ''}" data-gtab="risk">防 AI 垃圾风控队列 (${riskQueue.length})</button>
          <button class="tab-btn ${activeTab === 'errata' ? 'active' : ''}" data-gtab="errata">定稿勘误工单 (${openErrata.length})</button>
          ${isAdmin() ? `<button class="tab-btn ${activeTab === 'users' ? 'active' : ''}" data-gtab="users">用户与限流封禁 (${users.length})</button>` : ''}
          ${isAdmin() ? `<button class="tab-btn ${activeTab === 'books' ? 'active' : ''}" data-gtab="books">书目版权与上架 (${books.length})</button>` : ''}
          <button class="tab-btn ${activeTab === 'logs' ? 'active' : ''}" data-gtab="logs">审计追溯日志 (${auditLogs.length})</button>
        </div>

        <div id="gov-body"></div>
      </div>
    `;

    root.querySelectorAll('[data-gtab]').forEach((b) => {
      b.onclick = () => { activeTab = b.dataset.gtab; draw(); };
    });

    const body = document.getElementById('gov-body');

    if (activeTab === 'pending' || activeTab === 'risk') {
      const list = activeTab === 'pending' ? pendingProposals : riskQueue;
      body.innerHTML = list.length
        ? list
            .map(
              (rp) => `
          <div class="panel mb-12 ${rp.risk_flag ? 'risk-card' : ''}">
            <div class="flex-between mb-8">
              <div class="flex-row">
                <strong>《${esc(rp.book_title)}》 · 第 ${rp.para_index} 段${rp.anchor ? ' (' + esc(rp.anchor) + ')' : ''}</strong>
                ${statusBadge(rp.para_status)}
                <span class="badge badge-neutral">${esc(rp.reason_category)}</span>
                <span class="badge ${rp.risk_flag ? 'badge-risk' : 'badge-复核'}">改幅 ${Math.round(rp.change_ratio * 100)}%</span>
              </div>
              <div class="flex-row text-sm text-muted">
                <span>提交者：${esc(rp.author_name)}</span>
                <span>▲ ${rp.upvotes} / ▼ ${rp.downvotes}</span>
                <a class="btn btn-xs" href="#/workbench/${encodeURIComponent(rp.book_slug)}/${rp.chapter_id}?para=${rp.paragraph_id}">在审校台查看 ↗</a>
              </div>
            </div>
            ${rp.risk_reason ? `<div class="alert alert-danger">${esc(rp.risk_reason)}</div>` : ''}
            ${rp.reason_note ? `<div class="text-sm mb-8"><strong>修改理由：</strong>${esc(rp.reason_note)}</div>` : ''}
            <div class="diff-box mb-12">${renderDiffHtml(rp.diff)}</div>
            <div class="flex-row">
              <button class="btn btn-sm btn-sage" data-gov-approve="${rp.id}" data-next="已初校">采纳合入（标为已初校）</button>
              <button class="btn btn-sm btn-indigo" data-gov-approve="${rp.id}" data-next="已定稿">采纳并终审定稿</button>
              <button class="btn btn-sm btn-danger-outline" data-gov-reject="${rp.id}">驳回建议</button>
            </div>
          </div>`
            )
            .join('')
        : `<div class="panel empty-state">该队列当前已清空，无待处理条目。</div>`;

      body.querySelectorAll('[data-gov-approve]').forEach((btn) => {
        btn.onclick = async () => {
          await api(`/api/proposals/${btn.dataset.govApprove}/review`, {
            method: 'POST',
            body: { decision: 'approve', next_status: btn.dataset.next, review_note: '治理中心审核采纳' },
          });
          toast('已采纳并合入正式译文', 'success');
          draw();
        };
      });
      body.querySelectorAll('[data-gov-reject]').forEach((btn) => {
        btn.onclick = async () => {
          const note = prompt('驳回理由：', '修改幅度过大或不符合译文信度标准');
          if (note === null) return;
          await api(`/api/proposals/${btn.dataset.govReject}/review`, {
            method: 'POST',
            body: { decision: 'reject', review_note: note },
          });
          toast('已驳回该条建议', 'success');
          draw();
        };
      });
    } else if (activeTab === 'errata') {
      body.innerHTML = openErrata.length
        ? openErrata
            .map(
              (et) => `
          <div class="panel mb-12">
            <div class="flex-between mb-8">
              <div class="flex-row">
                <strong>《${esc(et.book_title)}》 · 第 ${et.para_index} 段</strong>
                <span class="badge badge-争议中">${esc(et.issue_type)}</span>
              </div>
              <a class="btn btn-xs" href="#/workbench/${encodeURIComponent(et.book_slug)}/${et.chapter_id}?para=${et.paragraph_id}">定位原文 ↗</a>
            </div>
            <div class="text-sm mb-8"><strong>读者反馈（${esc(et.reporter_name || '匿名')}）：</strong>${esc(et.description)}</div>
            ${et.suggested_fix ? `<div class="subcard text-sm"><strong>建议修正：</strong>${esc(et.suggested_fix)}</div>` : ''}
            <div class="flex-row mt-8">
              <button class="btn btn-sm btn-sage" data-gov-errata="${et.id}" data-act="resolved">核实并标记已解决</button>
              <button class="btn btn-sm" data-gov-errata="${et.id}" data-act="dismissed">维持原译关闭</button>
            </div>
          </div>`
            )
            .join('')
        : `<div class="panel empty-state">当前没有待处理的定稿勘误工单。</div>`;

      body.querySelectorAll('[data-gov-errata]').forEach((btn) => {
        btn.onclick = async () => {
          await api(`/api/errata/${btn.dataset.govErrata}/resolve`, {
            method: 'POST',
            body: { status: btn.dataset.act, resolution_note: btn.dataset.act === 'resolved' ? '编辑已复核并更新处理' : '核对原著维持现有定译' },
          });
          toast('勘误工单已更新', 'success');
          draw();
        };
      });
    } else if (activeTab === 'users' && isAdmin()) {
      body.innerHTML = `
        <div class="panel" style="overflow-x:auto">
          <table class="data-table">
            <thead><tr><th>用户</th><th>角色授权</th><th>采纳/总计/驳回</th><th>风控备注</th><th>操作</th></tr></thead>
            <tbody>
              ${users
                .map(
                  (u) => `
                <tr>
                  <td><strong>${esc(u.display_name)}</strong><br><span class="text-sm text-muted">@${esc(u.username)} · ${esc(u.email)}</span></td>
                  <td>
                    <select class="select" data-role-user="${u.id}" style="padding:4px 8px;font-size:12.5px">
                      ${['guest', 'contributor', 'reviewer', 'admin'].map((r) => `<option value="${r}" ${u.role === r ? 'selected' : ''}>${roleLabel(r)}</option>`).join('')}
                    </select>
                  </td>
                  <td>${u.accepted_revisions} / ${u.total_submissions} / <span style="color:var(--danger)">${u.rejected_submissions}</span></td>
                  <td class="text-sm text-muted" style="max-width:260px">${esc(u.risk_note || '—')}</td>
                  <td>
                    <div class="flex-row">
                      <button class="btn btn-xs ${u.is_throttled ? 'btn-sage' : 'btn-danger-outline'}" data-throttle-user="${u.id}" data-val="${u.is_throttled ? 0 : 1}">${u.is_throttled ? '解除限流' : '设为限流'}</button>
                      <button class="btn btn-xs ${u.is_banned ? 'btn-sage' : 'btn-danger-outline'}" data-ban-user="${u.id}" data-val="${u.is_banned ? 0 : 1}">${u.is_banned ? '解封账号' : '封禁账号'}</button>
                    </div>
                  </td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>`;

      body.querySelectorAll('[data-role-user]').forEach((sel) => {
        sel.onchange = async () => {
          await api(`/api/admin/users/${sel.dataset.roleUser}`, { method: 'PATCH', body: { role: sel.value } });
          toast('用户角色已更新', 'success');
          draw();
        };
      });
      body.querySelectorAll('[data-throttle-user]').forEach((btn) => {
        btn.onclick = async () => {
          await api(`/api/admin/users/${btn.dataset.throttleUser}`, {
            method: 'PATCH',
            body: { is_throttled: btn.dataset.val === '1', risk_note: btn.dataset.val === '1' ? '管理员手动限流' : '' },
          });
          toast('限流状态已更新', 'success');
          draw();
        };
      });
      body.querySelectorAll('[data-ban-user]').forEach((btn) => {
        btn.onclick = async () => {
          await api(`/api/admin/users/${btn.dataset.banUser}`, { method: 'PATCH', body: { is_banned: btn.dataset.val === '1' } });
          toast('封禁状态已更新', 'success');
          draw();
        };
      });
    } else if (activeTab === 'books' && isAdmin()) {
      body.innerHTML = `
        ${
          state.cloudMode
            ? `
        <div class="panel mb-12">
          <div class="flex-between" style="flex-wrap:wrap;gap:12px">
            <div>
              <div style="font-weight:700;font-size:15px" class="font-serif">全量书库云端数据库同步</div>
              <div class="text-sm text-muted mt-8">全站 91 部名著（14 部双语已译 + 77 部纯原文原著）均已支持直接阅读。点击下方按钮可将段落批量写入 Supabase 数据库以开启全站协作校译。</div>
            </div>
            <div class="flex-row" style="flex-wrap:wrap">
              <button type="button" class="btn btn-primary btn-sm" id="gov-sync-translated-btn">同步 14 部已译名著入库</button>
              <button type="button" class="btn btn-sm" id="gov-sync-all-btn">同步全部 91 部书库入库</button>
              <input type="file" id="gov-corpus-file" accept=".json,application/json" style="display:none" />
              <button type="button" class="btn btn-sm" id="gov-import-corpus-btn">导入自定义 JSON</button>
            </div>
          </div>
          <div id="gov-import-progress" class="mt-8 text-sm text-muted" style="display:none"></div>
        </div>`
            : ''
        }
        <div class="panel" style="overflow-x:auto">
          <table class="data-table">
            <thead><tr><th>书目</th><th>生命周期进度</th><th>版权核验状态</th><th>上架状态</th></tr></thead>
            <tbody>
              ${books
                .map(
                  (b) => `
                <tr>
                  <td><strong>${esc(b.title)}</strong><br><span class="text-sm text-muted">${esc(b.author)}</span></td>
                  <td>
                    <select class="select" data-book-status="${b.id}" style="padding:4px 8px;font-size:12.5px">
                      ${['筹备中', '校对中', '已定稿'].map((s) => `<option value="${s}" ${b.status === s ? 'selected' : ''}>${s}</option>`).join('')}
                    </select>
                  </td>
                  <td class="text-sm" style="max-width:360px">${esc(b.copyright_status)}</td>
                  <td>
                    <button class="btn btn-xs ${b.is_published ? 'btn-sage' : ''}" data-book-pub="${b.id}" data-val="${b.is_published ? 0 : 1}">${b.is_published ? '已上架展示' : '已下架'}</button>
                  </td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>`;

      const syncTransBtn = document.getElementById('gov-sync-translated-btn');
      const syncAllBtn = document.getElementById('gov-sync-all-btn');
      const importBtn = document.getElementById('gov-import-corpus-btn');
      const fileInp = document.getElementById('gov-corpus-file');
      const progEl = document.getElementById('gov-import-progress');

      const runBuiltInSync = async (onlyTranslated, triggerBtn) => {
        const btns = [syncTransBtn, syncAllBtn, importBtn].filter(Boolean);
        btns.forEach((b) => (b.disabled = true));
        progEl.style.display = 'block';
        progEl.textContent = '正在读取站点内置原著分片索引…';
        try {
          const res = await syncBuiltInCorpusToCloud({
            onlyTranslated,
            onProgress: (p) => {
              progEl.textContent = `正在同步 [${p.bookIndex}/${p.totalBooks}]《${p.bookTitle}》 · 已写入 ${p.importedParas} 段 / 新增术语 ${p.importedGlossary} 条…`;
            },
          });
          progEl.innerHTML = `<span style="color:var(--sage);font-weight:600">✅ 云端同步完成！共处理 ${res.totalBooks} 部书、同步 ${res.importedParas} 个段落、新增 ${res.importedGlossary} 条术语。</span>`;
          toast(`云端同步完成（${res.totalBooks} 部书 / ${res.importedParas} 段）！`, 'success');
        } catch (err) {
          progEl.innerHTML = `<span style="color:var(--danger)">同步失败：${esc(err.message)}</span>`;
          toast(err.message, 'error');
        } finally {
          btns.forEach((b) => (b.disabled = false));
        }
      };

      if (syncTransBtn) syncTransBtn.onclick = () => runBuiltInSync(true, syncTransBtn);
      if (syncAllBtn) syncAllBtn.onclick = () => runBuiltInSync(false, syncAllBtn);

      if (importBtn && fileInp) {
        importBtn.onclick = () => fileInp.click();
        fileInp.onchange = async () => {
          const file = fileInp.files?.[0];
          if (!file) return;
          importBtn.disabled = true;
          importBtn.textContent = '正在导入云端…';
          progEl.style.display = 'block';
          progEl.textContent = '正在解析 corpus.json…';
          try {
            const text = await file.text();
            const corpus = JSON.parse(text);
            const res = await importCorpusToCloud(corpus, (p) => {
              progEl.textContent = `正在导入 [${p.bookIndex}/${p.totalBooks}]《${p.bookTitle}》 · 已写入 ${p.importedParas} 段 / 新增术语 ${p.importedGlossary} 条…`;
            });
            progEl.innerHTML = `<span style="color:var(--sage);font-weight:600">✅ 全量导入完成！共处理 ${res.totalBooks} 部书、同步 ${res.importedParas} 个段落、新增 ${res.importedGlossary} 条术语。</span>`;
            toast(`全量书库导入完成（${res.importedParas} 段）！`, 'success');
          } catch (err) {
            progEl.innerHTML = `<span style="color:var(--danger)">导入失败：${esc(err.message)}</span>`;
            toast(err.message, 'error');
          } finally {
            importBtn.disabled = false;
            importBtn.textContent = '选择 corpus.json 并导入';
            fileInp.value = '';
          }
        };
      }

      body.querySelectorAll('[data-book-status]').forEach((sel) => {
        sel.onchange = async () => {
          await api(`/api/admin/books/${sel.dataset.bookStatus}`, { method: 'PATCH', body: { status: sel.value } });
          toast('书目进度状态已更新', 'success');
          draw();
        };
      });
      body.querySelectorAll('[data-book-pub]').forEach((btn) => {
        btn.onclick = async () => {
          await api(`/api/admin/books/${btn.dataset.bookPub}`, { method: 'PATCH', body: { is_published: btn.dataset.val === '1' } });
          toast('书目上架状态已更新', 'success');
          draw();
        };
      });
    } else if (activeTab === 'logs') {
      body.innerHTML = `
        <div class="panel" style="overflow-x:auto">
          <table class="data-table">
            <thead><tr><th>时间</th><th>操作人</th><th>动作</th><th>对象</th><th>详情</th></tr></thead>
            <tbody>
              ${auditLogs
                .map(
                  (l) => `<tr><td class="text-sm text-muted">${formatTime(l.created_at)}</td><td>${esc(l.actor_name || '系统')}</td><td><span class="badge badge-neutral">${esc(l.action)}</span></td><td class="text-sm">${esc(l.target_type)} #${l.target_id || ''}</td><td class="text-sm">${esc(l.detail)}</td></tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>`;
    }
  }

  await draw();
}
