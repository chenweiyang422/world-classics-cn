import { api, esc, state, statusBadge, bookStatusBadge, isOriginalOnlyBook, toast, highlightGlossaryTerms, openDrawer, openModal } from './api.js';

// ============================================================
// 1. Public Library Home (Minimalist Book Cards — Search & Filters live in Topbar)
// ============================================================
export async function renderLibrary(root) {
  root.innerHTML = `<div class="container"><div class="empty-state">正在加载公共书库…</div></div>`;

  function renderActiveStrip() {
    const f = state.libraryFilters;
    const pills = [];
    if (f.q) pills.push(`关键词「${esc(f.q)}」`);
    if (f.era) pills.push(`时代：${esc(f.era)}`);
    if (f.category) pills.push(`类型：${esc(f.category)}`);
    if (f.language) pills.push(`语种：${esc(f.language)}`);
    if (f.status) pills.push(`进度：${esc(f.status)}`);
    if (!pills.length) return '';
    return `
      <div class="active-filter-strip">
        <span>当前筛选：</span>
        ${pills.map((p) => `<span class="badge badge-neutral">${p}</span>`).join('')}
        <button class="btn btn-xs" id="lib-inline-clear">清除全部</button>
      </div>
    `;
  }

  function renderCards(books) {
    if (!books.length) {
      return `<div class="panel empty-state">没有符合当前搜索或筛选条件的书目。</div>`;
    }
    return `<div class="books-grid">${books
      .map(
        (b) => `
        <a class="book-card" href="#/book/${encodeURIComponent(b.slug)}" style="--card-accent:${esc(b.cover_color)}">
          <div class="book-card-cover">
            <div class="book-card-top">
              <span class="book-card-lang">${esc(b.language)}</span>
              ${bookStatusBadge(b)}
            </div>
            <div class="book-card-center">
              <h3 class="book-title">${esc(b.title)}</h3>
              <div class="book-orig-title">${esc(b.original_title)}</div>
            </div>
            <div class="book-card-bottom">
              <span class="book-author">${esc(b.author)}</span>
              <span class="book-era-mini">${esc(b.category)}</span>
            </div>
          </div>
        </a>`
      )
      .join('')}</div>`;
  }

  async function refresh() {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(state.libraryFilters)) {
      if (v) qs.set(k, v);
    }
    const data = await api(`/api/books?${qs.toString()}`);
    if (data.facets) {
      state.libraryFacets = data.facets;
      const fillSelect = (id, label, items, cur) => {
        const sel = document.getElementById(id);
        if (!sel) return;
        sel.innerHTML = `<option value="">${label}</option>${(items || [])
          .map((v) => `<option value="${esc(v)}" ${cur === v ? 'selected' : ''}>${esc(v)}</option>`)
          .join('')}`;
      };
      fillSelect('tb-f-era', '全部时代', data.facets.eras, state.libraryFilters.era);
      fillSelect('tb-f-category', '全部类型', data.facets.categories, state.libraryFilters.category);
      fillSelect('tb-f-language', '全部原著语种', data.facets.languages, state.libraryFilters.language);
      fillSelect('tb-f-status', '全部进度', data.facets.statuses, state.libraryFilters.status);
    }

    root.innerHTML = `
      <div class="container" style="padding-top:24px">
        ${renderActiveStrip()}
        <div id="lib-results">${renderCards(data.books)}</div>
      </div>
    `;

    const clr = document.getElementById('lib-inline-clear');
    if (clr) {
      clr.onclick = () => {
        state.libraryFilters = { q: '', era: '', category: '', language: '', status: '' };
        const inp = document.getElementById('topbar-search-input');
        if (inp) inp.value = '';
        const btn = document.getElementById('topbar-filter-toggle');
        if (btn) {
          btn.textContent = '筛选';
          btn.classList.remove('has-active');
        }
        refresh();
      };
    }
  }

  state.onLibraryFilterChange = refresh;
  await refresh();
}

// ============================================================
// 2. Book Detail & Transparency Info Page (PRD 4.1)
// ============================================================
export async function renderBookDetail(root, slug, queryParams) {
  root.innerHTML = `<div class="container"><div class="empty-state">正在加载书目透明度信息…</div></div>`;
  const data = await api(`/api/books/${encodeURIComponent(slug)}`);
  const { book, chapters, statusBreakdown, contributors, glossaryCount, lockedGlossaryCount, openTasks, errataCount } = data;

  // Handle quick redirect intents (?go=workbench or ?go=read)
  if (queryParams.get('go') === 'workbench' && chapters.length) {
    location.hash = `#/workbench/${encodeURIComponent(slug)}/${chapters[0].id}`;
    return;
  }
  if (queryParams.get('go') === 'read' && chapters.length) {
    location.hash = `#/read/${encodeURIComponent(slug)}/${chapters[0].id}`;
    return;
  }

  const totalParas = statusBreakdown.reduce((a, b) => a + b.count, 0);
  const countMap = Object.fromEntries(statusBreakdown.map((s) => [s.status, s.count]));
  const firstChapterId = chapters[0]?.id;
  const origOnly = isOriginalOnlyBook(book);

  root.innerHTML = `
    <div class="container">
      <div class="mb-12 text-sm text-muted">
        <a href="#/">← 返回公共书库</a>
      </div>

      <section class="book-hero">
        <div class="book-hero-banner" style="background:linear-gradient(135deg, ${esc(book.cover_color)} 0%, #1F1D1A 100%)">
          <div>
            <div class="flex-row mb-8">
              ${bookStatusBadge(book)}
              <span class="badge" style="background:rgba(255,255,255,0.16);color:#fff">${esc(book.language)}</span>
              <span class="badge" style="background:rgba(255,255,255,0.16);color:#fff">${esc(book.era)} · ${esc(book.category)}</span>
            </div>
            <h1>${esc(book.title)}</h1>
            <div class="orig">${esc(book.original_title)}</div>
            <div style="margin-top:8px;opacity:0.9;font-size:14px">${esc(book.author)}（${esc(book.author_original)}，${esc(book.author_dates)}）</div>
          </div>
          <div class="flex-row">
            ${firstChapterId ? `<a class="btn" style="background:#FAF7F2;color:#1E1B18" href="#/read/${encodeURIComponent(book.slug)}/${firstChapterId}">${origOnly ? '阅读原文' : '纯净阅读'}</a>` : ''}
            ${firstChapterId ? `<a class="btn btn-primary" href="#/workbench/${encodeURIComponent(book.slug)}/${firstChapterId}">${origOnly ? '参与首译' : '打开双栏审校台'}</a>` : ''}
            <a class="btn" style="background:rgba(255,255,255,0.14);color:#fff;border-color:rgba(255,255,255,0.3)" href="#/glossary/${encodeURIComponent(book.slug)}">术语表（${glossaryCount}）</a>
          </div>
        </div>

        <div style="padding:14px 26px;background:var(--bg);border-top:1px solid var(--border)" class="flex-between">
          <div class="flex-row text-sm">
            <span>全书 <strong>${chapters.length}</strong> 章 · <strong>${totalParas}</strong> ${origOnly ? '原文段落' : '对齐段落'}</span>
            <span>·</span>
            ${
              origOnly
                ? `<span class="badge badge-仅原文">仅收录原文 · 暂未进行 AI 翻译</span>`
                : ['已定稿', '已初校', '术语待定', '争议中', '待初校']
                    .map((st) => `${statusBadge(st)} <strong>${countMap[st] || 0}</strong>`)
                    .join(' ')
            }
          </div>
          ${
            !state.cloudMode
              ? `<div class="flex-row">
                  <span class="text-sm text-muted">开放导出：</span>
                  <a class="btn btn-xs" href="/api/books/${encodeURIComponent(book.slug)}/export?format=md" target="_blank">Markdown 译本</a>
                  <a class="btn btn-xs" href="/api/books/${encodeURIComponent(book.slug)}/export?format=html&bilingual=1" target="_blank">双语对照 HTML</a>
                  <a class="btn btn-xs" href="/api/books/${encodeURIComponent(book.slug)}/export?format=json" target="_blank">结构化 JSON</a>
                </div>`
              : ''
          }
        </div>
      </section>

      <div class="transparency-grid">
        <section class="panel">
          <div class="panel-header">
            <h2 class="panel-title">书目透明度与版权合规信息</h2>
            <span class="badge badge-已定稿">公有领域准入档案</span>
          </div>
          <dl class="info-kv">
            <dt>原著作者生卒</dt>
            <dd>${esc(book.author)}（${esc(book.author_original)}，${esc(book.author_dates)}）</dd>
            <dt>版权核验状态</dt>
            <dd>${esc(book.copyright_status)}</dd>
            <dt>公有领域底本</dt>
            <dd>
              ${esc(book.source_edition)}
              ${book.source_url && book.source_url.startsWith('http') ? `<br><a href="${esc(book.source_url)}" target="_blank" rel="noopener">${esc(book.source_url)} ↗</a>` : book.source_url ? `<br><span class="text-muted">本地对照底本：${esc(book.source_url)}</span>` : ''}
            </dd>
            <dt>${origOnly ? '翻译状态' : 'AI 初译来源'}</dt>
            <dd>${
              origOnly
                ? '暂未进行 AI 翻译 · 仅展示公有领域原著全文，欢迎社区译者直接参与人工首译。'
                : `<code>translation/${esc(book.pdf_filename)}</code>（${book.page_count} 页）`
            }</dd>
            <dt>知识共享协议</dt>
            <dd><strong>${esc(book.license_name)}</strong> —— 所有社区提交的译文修订、术语卡与典故注疏均按此开放共享协议公益发布；审核前以“讨论”形式展示，经编辑审核后合入正式译本。</dd>
            <dt>术语锁控状态</dt>
            <dd>已收录 <strong>${glossaryCount}</strong> 条全书术语卡（其中 <strong>${lockedGlossaryCount}</strong> 条已锁定为标准译名） · 当前开放勘误工单 <strong>${errataCount}</strong> 件</dd>
          </dl>

          <h3 class="panel-title mt-16 mb-8" style="font-size:15px">本书语体风格指南（凡例与译注规范）</h3>
          <div class="style-guide-box">${esc(book.style_guide || '暂无单独凡例，遵循平台通用现代汉语学术译文体例。')}</div>
        </section>

        <div style="display:flex;flex-direction:column;gap:18px">
          <section class="panel">
            <div class="panel-header">
              <h2 class="panel-title">参与贡献者与署名名单</h2>
              <a class="text-sm" href="#/contributors">全站贡献榜 →</a>
            </div>
            ${
              contributors.length
                ? `<div style="display:flex;flex-direction:column;gap:10px">${contributors
                    .map(
                      (c) => `
                  <div class="flex-between">
                    <div class="flex-row">
                      <span class="avatar" style="background:${esc(c.avatar_color)}">${esc(c.display_name.slice(0, 1))}</span>
                      <div>
                        <div style="font-weight:600;font-size:13.5px">${esc(c.display_name)}</div>
                        <div class="text-sm text-muted">采纳修订 ${c.accepted_revisions} · 信誉积分 ${c.reputation_score}</div>
                      </div>
                    </div>
                    <span class="badge badge-neutral">${c.role === 'reviewer' ? '审校编辑' : c.role === 'admin' ? '管理员' : '社区译者'}</span>
                  </div>`
                    )
                    .join('')}</div>`
                : `<p class="text-muted text-sm">本书刚刚完成 AI 初译入库，欢迎成为首位审校贡献者！</p>`
            }
          </section>

          <section class="panel">
            <div class="panel-header">
              <h2 class="panel-title">本书难点征集（${openTasks.length}）</h2>
              <a class="text-sm" href="#/tasks?book=${encodeURIComponent(book.slug)}">难点征集广场 →</a>
            </div>
            ${
              openTasks.length
                ? openTasks
                    .slice(0, 5)
                    .map(
                      (t) => `
                  <div class="wb-clean-item">
                    <div class="flex-between mb-8">
                      <span class="badge badge-neutral">${esc(t.task_type)}</span>
                      <span class="text-sm text-muted">${esc(t.chapter_title || '')}${t.para_index ? ` · #${t.para_index}` : ''}</span>
                    </div>
                    <div style="font-weight:600;font-size:13.5px;margin-bottom:6px">${esc(t.title)}</div>
                    ${t.chapter_id ? `<a class="btn btn-xs" href="#/workbench/${encodeURIComponent(book.slug)}/${t.chapter_id}?para=${t.paragraph_id || ''}">前往协助翻译 →</a>` : ''}
                  </div>`
                    )
                    .join('')
                : `<p class="text-muted text-sm" style="margin:0">暂无公开征集中的翻译难点。在审校工作区遇到疑难句时，可一键上传至难点征集广场。</p>`
            }
          </section>
        </div>
      </div>

      <section class="panel">
        <div class="panel-header">
          <h2 class="panel-title">全书章节目录与审校进度</h2>
          <span class="text-sm text-muted">共 ${chapters.length} 章</span>
        </div>
        <div>
          ${chapters
            .map((ch) => {
              const tot = Math.max(1, ch.total_paragraphs);
              const pct = Math.round((ch.finalized_paragraphs / tot) * 100);
              return `
              <div class="chapter-row">
                <div style="flex:1;min-width:220px">
                  <div class="flex-row">
                    <span class="anchor-chip">第 ${ch.chapter_index} 章</span>
                    <strong class="font-serif" style="font-size:15.5px">${esc(ch.title)}</strong>
                    ${statusBadge(ch.status)}
                    ${ch.disputed_paragraphs > 0 ? `<span class="badge badge-争议中">争议 ${ch.disputed_paragraphs}</span>` : ''}
                  </div>
                  <div class="text-sm text-muted mt-8">
                    共 ${ch.total_paragraphs} 段${origOnly ? '（原文待译）' : ` · 已定稿 ${ch.finalized_paragraphs}（${pct}%） · 已初校 ${ch.proofread_paragraphs}`}${ch.start_page > 0 ? ` · p.${ch.start_page}–${ch.end_page}` : ''}
                  </div>
                </div>
                <div class="flex-row">
                  <a class="btn btn-sm" href="#/read/${encodeURIComponent(book.slug)}/${ch.id}">${origOnly ? '阅读原文' : '纯净阅读'}</a>
                  <a class="btn btn-sm btn-indigo" href="#/workbench/${encodeURIComponent(book.slug)}/${ch.id}">${origOnly ? '参与翻译' : '进入审校台'}</a>
                </div>
              </div>`;
            })
            .join('')}
        </div>
      </section>
    </div>
  `;
}

// ============================================================
// 3. Ultra-Clean Immersive Reader View (PRD 4.1)
// ============================================================
export async function renderReader(root, slug, chapterId) {
  root.innerHTML = `<div class="container"><div class="empty-state">正在加载阅读视图…</div></div>`;

  let mode = localStorage.getItem('reader_mode') || 'pure'; // 'pure' | 'bilingual'
  let theme = localStorage.getItem('reader_theme') || 'ivory'; // 'ivory' | 'sepia' | 'night'
  let fontSize = Number(localStorage.getItem('reader_font') || 18);
  let styleMenuOpen = false;
  let offset = 0;
  const limit = 80;

  async function loadAndDraw() {
    const data = await api(`/api/chapters/${chapterId}/paragraphs?limit=${limit}&offset=${offset}`);
    const { book, chapter, chapters, total, paragraphs, glossary } = data;
    const glossaryById = new Map(glossary.map((g) => [String(g.id), g]));

    const curIdx = chapters.findIndex((c) => c.id === chapter.id);
    const prevCh = curIdx > 0 ? chapters[curIdx - 1] : null;
    const nextCh = curIdx >= 0 && curIdx < chapters.length - 1 ? chapters[curIdx + 1] : null;
    const hasAnyTranslation = paragraphs.some((p) => String(p.current_translation || '').trim().length > 0);
    const origOnlyView = paragraphs.length > 0 && !hasAnyTranslation;

    root.innerHTML = `
      <div class="reader-shell theme-${esc(theme)}">
        <div class="reader-toolbar">
          <div class="reader-toolbar-inner">
            <div class="flex-row">
              <a class="btn btn-sm" style="border-color:transparent;background:transparent" href="#/book/${encodeURIComponent(book.slug)}">← ${esc(book.title)}</a>
              <select class="select" id="rd-chapter" style="max-width:260px;padding:5px 10px;font-size:13px">
                ${chapters.map((c) => `<option value="${c.id}" ${c.id === chapter.id ? 'selected' : ''}>${c.chapter_index}. ${esc(c.title)}</option>`).join('')}
              </select>
            </div>
            <div class="flex-row">
              ${
                origOnlyView
                  ? `<span class="badge badge-仅原文" style="padding:5px 11px">原文阅读 · 待译（${esc(book.language)}）</span>`
                  : `<div class="seg-toggle">
                      <button type="button" class="${mode === 'pure' ? 'active' : ''}" id="rd-mode-pure">纯译文</button>
                      <button type="button" class="${mode === 'bilingual' ? 'active' : ''}" id="rd-mode-bi">双语对照</button>
                    </div>`
              }
              <div class="reader-popover-wrap">
                <button type="button" class="btn btn-sm" id="rd-style-btn">排版</button>
                <div class="reader-popover" id="rd-style-popover" style="display:${styleMenuOpen ? 'flex' : 'none'}">
                  <div>
                    <div class="text-sm text-muted mb-8">纸色主题</div>
                    <div class="flex-row">
                      <button type="button" class="btn btn-xs ${theme === 'ivory' ? 'btn-primary' : ''}" data-rd-theme="ivory">宣纸</button>
                      <button type="button" class="btn btn-xs ${theme === 'sepia' ? 'btn-primary' : ''}" data-rd-theme="sepia">羊皮</button>
                      <button type="button" class="btn btn-xs ${theme === 'night' ? 'btn-primary' : ''}" data-rd-theme="night">夜间</button>
                    </div>
                  </div>
                  <div>
                    <div class="text-sm text-muted mb-8">字号（${fontSize}px）</div>
                    <div class="flex-row">
                      <button type="button" class="btn btn-xs" id="rd-font-dec">缩小 A-</button>
                      <button type="button" class="btn btn-xs" id="rd-font-inc">增大 A+</button>
                    </div>
                  </div>
                </div>
              </div>
              <a class="btn btn-sm" href="#/workbench/${encodeURIComponent(book.slug)}/${chapter.id}">${origOnlyView ? '参与翻译' : '校译'}</a>
            </div>
          </div>
        </div>

        <article class="reader-body ${!origOnlyView && mode === 'bilingual' ? 'bilingual' : ''}" style="font-size:${fontSize}px">
          <header class="reader-chapter-head">
            <div class="text-sm text-muted" style="font-family:var(--font-sans)">${esc(book.title)} · ${esc(book.author)}${origOnlyView ? ` · ${esc(book.language)}原著` : ''}</div>
            <h1>${esc(chapter.title)}</h1>
          </header>

          ${
            paragraphs.length
              ? paragraphs
                  .map((p) => {
                    const hasTrans = String(p.current_translation || '').trim().length > 0;
                    const highlighted = hasTrans ? highlightGlossaryTerms(p.current_translation, glossary) : '';
                    const noteRefs = (p.annotations || [])
                      .map(
                        (a, idx) =>
                          `<sup class="note-ref" data-para-id="${p.id}" data-annot-idx="${idx}" title="${esc(a.term_phrase)}">${idx + 1}</sup>`
                      )
                      .join('');
                    const hoverTools = `
                <div class="reader-para-hover-actions">
                  <a class="reader-micro-btn" href="#/workbench/${encodeURIComponent(book.slug)}/${chapter.id}?para=${p.id}">${hasTrans ? '校译' : '翻译此段'}</a>
                  ${hasTrans ? `<button type="button" class="reader-micro-btn" data-errata-para="${p.id}">勘误</button>` : ''}
                </div>`;

                    if (origOnlyView) {
                      return `
                <div class="reader-para reader-orig-only" id="rd-p-${p.id}">
                  <div class="reader-orig-text">${esc(p.original_text)}</div>
                  ${hoverTools}
                </div>`;
                    }

                    if (mode === 'bilingual') {
                      return `
                  <div class="reader-pair" id="rd-p-${p.id}">
                    <div class="reader-orig">${esc(p.original_text)}</div>
                    <div class="reader-trans">${hasTrans ? `${highlighted}${noteRefs}` : `<span class="wb-untranslated-hint">（暂未翻译）</span>`}</div>
                    ${hoverTools}
                  </div>`;
                    }
                    return `
                <div class="reader-para" id="rd-p-${p.id}">
                  <div class="reader-trans">${hasTrans ? `${highlighted}${noteRefs}` : `<span class="reader-orig-text">${esc(p.original_text)}</span>`}</div>
                  ${hoverTools}
                </div>`;
                  })
                  .join('')
              : `
                <div class="empty-state" style="font-family:var(--font-sans);padding:56px 20px">
                  <div class="font-serif" style="font-size:19px;color:var(--ink);margin-bottom:8px">
                    ${state.user ? '本章节尚未导入云端正文段落' : '本章节尚无已定稿译文'}
                  </div>
                  <p class="text-sm text-muted" style="max-width:440px;margin:0 auto 20px;line-height:1.7">
                    ${
                      state.user && state.user.role === 'admin'
                        ? '当前云端仅导入了部分试点样板章节。你可以前往「编辑 / 治理台 → 书目版权与上架」一键导入全量书库（corpus.json），导入后即可阅读全部 14 部名著的 98 个章节。'
                        : state.user
                          ? '本章节正在等待管理员导入初译段落，你可以先返回目录阅读其他已上线章节。'
                          : '未登录访客仅可阅读已定稿章节；登录后可浏览初校与待校段落并参与社区精校。'
                    }
                  </p>
                  <div class="flex-row" style="justify-content:center">
                    <a class="btn btn-sm" href="#/book/${encodeURIComponent(book.slug)}">返回本书目录</a>
                    ${
                      state.user && state.user.role === 'admin'
                        ? `<a class="btn btn-sm btn-primary" href="#/governance">前往治理台导入全量书库 →</a>`
                        : `<a class="btn btn-sm btn-primary" href="#/book/poetics">先读已定稿样板书《诗学》</a>`
                    }
                  </div>
                </div>`
          }

          <div class="flex-between mt-16" style="padding-top:28px;border-top:1px solid var(--border);font-family:var(--font-sans)">
            <div class="flex-row">
              ${offset > 0 ? `<button class="btn btn-sm" id="rd-prev-page">← 上一页</button>` : ''}
              ${offset + limit < total ? `<button class="btn btn-sm" id="rd-next-page">下一页 →</button>` : ''}
            </div>
            <div class="flex-row">
              ${prevCh ? `<a class="btn btn-sm" href="#/read/${encodeURIComponent(book.slug)}/${prevCh.id}">上一章</a>` : ''}
              ${nextCh ? `<a class="btn btn-sm btn-primary" href="#/read/${encodeURIComponent(book.slug)}/${nextCh.id}">下一章 →</a>` : ''}
            </div>
          </div>
        </article>
      </div>
    `;

    // Event bindings
    document.getElementById('rd-chapter').onchange = (e) => {
      location.hash = `#/read/${encodeURIComponent(book.slug)}/${e.target.value}`;
    };
    const pureBtn = document.getElementById('rd-mode-pure');
    if (pureBtn) {
      pureBtn.onclick = () => {
        mode = 'pure';
        localStorage.setItem('reader_mode', mode);
        loadAndDraw();
      };
    }
    const biBtn = document.getElementById('rd-mode-bi');
    if (biBtn) {
      biBtn.onclick = () => {
        mode = 'bilingual';
        localStorage.setItem('reader_mode', mode);
        loadAndDraw();
      };
    }

    const styleBtn = document.getElementById('rd-style-btn');
    const stylePop = document.getElementById('rd-style-popover');
    styleBtn.onclick = (e) => {
      e.stopPropagation();
      styleMenuOpen = !styleMenuOpen;
      stylePop.style.display = styleMenuOpen ? 'flex' : 'none';
    };
    stylePop.onclick = (e) => e.stopPropagation();
    const onDocClick = () => {
      if (styleMenuOpen) {
        styleMenuOpen = false;
        const pop = document.getElementById('rd-style-popover');
        if (pop) pop.style.display = 'none';
      }
    };
    document.addEventListener('click', onDocClick, { once: false });
    window.addEventListener('hashchange', () => document.removeEventListener('click', onDocClick), { once: true });

    root.querySelectorAll('[data-rd-theme]').forEach((b) => {
      b.onclick = () => {
        theme = b.dataset.rdTheme;
        localStorage.setItem('reader_theme', theme);
        loadAndDraw();
      };
    });
    document.getElementById('rd-font-dec').onclick = () => {
      fontSize = Math.max(14, fontSize - 1);
      localStorage.setItem('reader_font', String(fontSize));
      loadAndDraw();
    };
    document.getElementById('rd-font-inc').onclick = () => {
      fontSize = Math.min(24, fontSize + 1);
      localStorage.setItem('reader_font', String(fontSize));
      loadAndDraw();
    };

    const prevBtn = document.getElementById('rd-prev-page');
    if (prevBtn) prevBtn.onclick = () => { offset = Math.max(0, offset - limit); loadAndDraw(); window.scrollTo(0, 0); };
    const nextBtn = document.getElementById('rd-next-page');
    if (nextBtn) nextBtn.onclick = () => { offset += limit; loadAndDraw(); window.scrollTo(0, 0); };

    // Glossary term side drawer
    root.querySelectorAll('.term-highlight').forEach((el) => {
      el.addEventListener('click', () => {
        const t = glossaryById.get(el.dataset.termId);
        if (!t) return;
        openDrawer(
          `术语释义 · ${t.standard_translation}`,
          `
            <div class="wb-clean-item">
              <div class="flex-between mb-8">
                <span class="badge badge-neutral">${esc(t.category)}</span>
                <span class="badge ${t.is_locked ? 'badge-已定稿' : 'badge-术语待定'}">${t.is_locked ? '已锁定标准译名' : '待定术语'}</span>
              </div>
              <div class="font-serif" style="font-size:19px;font-weight:700;margin-bottom:4px">${esc(t.original_term)}</div>
              <div style="font-size:15px;color:var(--accent);font-weight:600;margin-bottom:10px">标准译名：${esc(t.standard_translation)}</div>
              <p style="margin:0;line-height:1.8">${esc(t.rationale || '暂无额外学术辨析说明。')}</p>
            </div>
            <div class="mt-12">
              <a class="btn btn-sm" href="#/glossary/${encodeURIComponent(book.slug)}">查看全书术语表 →</a>
            </div>
          `
        );
      });
    });

    // Superscript footnote / allusion side drawer
    const paraMap = new Map(paragraphs.map((p) => [String(p.id), p]));
    root.querySelectorAll('.note-ref').forEach((el) => {
      el.addEventListener('click', () => {
        const p = paraMap.get(el.dataset.paraId);
        const a = p?.annotations?.[Number(el.dataset.annotIdx)];
        if (!a) return;
        const typeLabel = a.note_type === 'original_note' ? '原著脚注' : a.note_type === 'allusion' ? '典故背景注' : '译注';
        openDrawer(
          `${typeLabel} · ${a.term_phrase}`,
          `
            <div class="wb-clean-item">
              <div class="font-serif" style="font-size:16px;font-weight:700;margin-bottom:10px">${esc(a.term_phrase)}</div>
              <p class="font-serif" style="margin:0;line-height:1.9;font-size:15px">${esc(a.content)}</p>
              <div class="text-sm text-muted mt-12">整理：${esc(a.author_name || '编辑部')}</div>
            </div>
          `
        );
      });
    });

    // Errata ticket modal
    root.querySelectorAll('[data-errata-para]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = paraMap.get(btn.dataset.errataPara);
        if (!p) return;
        const close = openModal(
          `发起勘误 · 第 ${p.para_index} 段`,
          `
            <div class="wb-clean-item font-serif text-sm text-muted" style="padding-top:0">${esc(p.current_translation.slice(0, 180))}${p.current_translation.length > 180 ? '…' : ''}</div>
            <form id="errata-form" class="mt-12">
              <div class="mb-8">
                <label class="text-sm" style="font-weight:600;display:block;margin-bottom:4px">勘误类型</label>
                <select class="select" name="issue_type" style="width:100%">
                  <option value="译文勘误">译文误译/漏译勘误</option>
                  <option value="术语与译注勘误">术语一致性与译注勘误</option>
                  <option value="标点与句读微调">标点、错别字与句读微调</option>
                </select>
              </div>
              <div class="mb-8">
                <label class="text-sm" style="font-weight:600;display:block;margin-bottom:4px">问题描述</label>
                <textarea class="textarea" name="description" rows="3" required placeholder="请简述问题及依据…"></textarea>
              </div>
              <div class="mb-12">
                <label class="text-sm" style="font-weight:600;display:block;margin-bottom:4px">建议修改（选填）</label>
                <textarea class="textarea" name="suggested_fix" rows="2" placeholder="可选填写建议表述…"></textarea>
              </div>
              <div class="flex-between">
                <span class="text-sm text-muted">${esc(state.user ? state.user.display_name : '匿名读者')}</span>
                <button class="btn btn-primary btn-sm" type="submit">提交勘误</button>
              </div>
            </form>
          `
        );
        document.getElementById('errata-form').onsubmit = async (ev) => {
          ev.preventDefault();
          const fd = new FormData(ev.target);
          try {
            const res = await api(`/api/paragraphs/${p.id}/errata`, {
              method: 'POST',
              body: {
                issue_type: fd.get('issue_type'),
                description: fd.get('description'),
                suggested_fix: fd.get('suggested_fix'),
              },
            });
            toast(res.message || '勘误工单已提交', 'success');
            close();
          } catch (err) {
            toast(err.message, 'error');
          }
        };
      });
    });
  }

  await loadAndDraw();
}
