import {
  api,
  esc,
  state,
  statusBadge,
  bookStatusBadge,
  isOriginalOnlyBook,
  toast,
  highlightGlossaryTerms,
  renderTranslationWithAnnotations,
  openDrawer,
  openModal,
  loadingHtml,
  isTypingTarget,
  getReaderPaperColor,
  beginRouteVeil,
  isRouteVeilActive,
  finishRouteVeil,
} from './api.js';

const CATEGORY_ORDER = ['哲学', '政治哲学', '美学与文艺理论', '政法', '经济', '历史地理'];
const SPINE_PALETTE = [
  '#1C467A', // deep cobalt
  '#235741', // forest green
  '#2A2724', // charcoal ink
  '#8B2D26', // carmine red
  '#3A4D63', // slate indigo
  '#6B4423', // warm umber
  '#4A2E4B', // muted plum
  '#1F5961', // deep teal
];

let activeShelfCleanup = null;

function hashText(str = '') {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (h * 31 + str.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

function getBookVisual(book, idx) {
  const h = hashText(book.slug || book.title || String(idx));
  // Interleave cream-linen cloth volumes with rich dark hardcover spines (Shelf Hero rhythm)
  const isCream = idx % 4 === 1;
  const baseColor = book.cover_color && /^#[0-9a-fA-F]{6}$/.test(book.cover_color)
    ? book.cover_color
    : SPINE_PALETTE[h % SPINE_PALETTE.length];
  const spineBg = isCream
    ? 'linear-gradient(180deg, #F5EFE2 0%, #E7DCC7 100%)'
    : `linear-gradient(180deg, ${baseColor} 0%, color-mix(in srgb, ${baseColor} 76%, #110F0D) 100%)`;
  const coverBg = isCream
    ? 'linear-gradient(155deg, #FFFFFF 0%, #EFE8D9 100%)'
    : `linear-gradient(155deg, color-mix(in srgb, ${baseColor} 92%, #FFFFFF) 0%, color-mix(in srgb, ${baseColor} 70%, #0E0C0A) 100%)`;
  const spineInk = isCream ? '#231F1B' : '#FAF7F2';
  const dotColor = isCream ? baseColor : 'rgba(255,255,255,0.52)';
  return { isCream, baseColor, spineBg, coverBg, spineInk, dotColor };
}

function shortAuthor(author = '') {
  const s = String(author || '').trim();
  if (s.length <= 4) return s;
  // Prefer the surname (last segment of 伊曼努尔·康德 → 康德); fall back to the first segment
  const parts = s.split(/[·・]/).map((x) => x.trim()).filter(Boolean);
  const last = parts[parts.length - 1] || s;
  if (last.length <= 5) return last;
  const first = s.split(/[·・,，\s]/)[0];
  return first.length <= 5 ? first : s.slice(0, 4);
}

// ============================================================
// Shared 3D Flip-Open Book Spread Overlay (Smooth 60fps GPU Flip)
// ============================================================
function openBookSpread(bookSummary, { coverRect = null, getCoverRect = null, onClose } = {}) {
  const modalRoot = document.getElementById('modal-root');
  if (!modalRoot) return;

  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const coverColor = bookSummary.cover_color || '#254663';

  const calcFromVars = (r) => {
    if (!r || r.width < 20) return { x: 0, y: 24, s: 0.78, rot: -3 };
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const dx = Math.max(-280, Math.min(280, cx - innerWidth / 2));
    const dy = Math.max(-220, Math.min(220, cy - innerHeight / 2));
    return { x: Math.round(dx), y: Math.round(dy), s: 0.68, rot: -4.2 };
  };
  const initRect = coverRect || (typeof getCoverRect === 'function' ? getCoverRect() : null);
  const from = calcFromVars(initRect);

  modalRoot.innerHTML = `
    <div class="book-stage-overlay" id="book-stage-overlay" role="dialog" aria-modal="true" aria-label="${esc(bookSummary.title)}">
      <div class="open-book-shell" id="open-book-shell" style="--book-cover-color:${esc(coverColor)};--from-x:${from.x}px;--from-y:${from.y}px;--from-s:${from.s};--from-r:${from.rot}deg">
        <div class="open-book-binding">
          <div class="book-flip-leaf">
            <div class="book-flip-front">
              <div>
                <div style="font-size:12px;opacity:.78;letter-spacing:.08em">${esc(bookSummary.language || '')} · ${esc(bookSummary.category || '')}</div>
                <div style="width:42px;height:2px;background:rgba(255,255,255,.35);margin-top:12px"></div>
              </div>
              <div>
                <div class="font-serif" style="font-size:30px;font-weight:700;line-height:1.3;margin-bottom:10px">${esc(bookSummary.title)}</div>
                <div style="font-family:'Palatino Linotype',Georgia,serif;font-style:italic;font-size:14px;opacity:.82">${esc(bookSummary.original_title || '')}</div>
              </div>
              <div style="font-size:13.5px;opacity:.86;border-top:1px solid rgba(255,255,255,.22);padding-top:12px">
                ${esc(bookSummary.author || '')}
              </div>
            </div>
            <div class="book-flip-back"></div>
          </div>

          <section class="book-page book-page-left" id="book-page-left">
            <div class="book-page-running-head">
              <span>版权与底本档案</span>
              <span>${esc(bookSummary.era || '')} · ${esc(bookSummary.category || '')}</span>
            </div>
            <h2 class="book-colophon-title">${esc(bookSummary.title)}</h2>
            <div class="book-colophon-orig">${esc(bookSummary.original_title || '')}</div>
            <div class="book-colophon-author">${esc(bookSummary.author || '')}</div>
            <div class="empty-state" style="padding:36px 10px">加载中…</div>
          </section>

          <section class="book-page book-page-right" id="book-page-right">
            <div class="book-page-running-head">
              <span>目录</span>
              <button type="button" class="book-close-pill" id="book-close-btn">✕</button>
            </div>
            <div class="empty-state" style="padding:48px 10px">加载中…</div>
          </section>
        </div>
      </div>
    </div>
  `;

  const overlay = document.getElementById('book-stage-overlay');
  const shell = document.getElementById('open-book-shell');
  let closed = false;
  let flipTimer = null;
  let settleTimer = null;

  if (reduce) {
    overlay.classList.add('is-open', 'is-flipped', 'is-settled');
  } else {
    // Double rAF guarantees initial transform is painted before GPU transition starts
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (closed) return;
        overlay.classList.add('is-open');
        flipTimer = setTimeout(() => {
          if (!closed) overlay.classList.add('is-flipped');
        }, 120);
        settleTimer = setTimeout(() => {
          if (!closed) overlay.classList.add('is-settled');
        }, 840);
      });
    });
  }

  const closeBook = () => {
    if (closed) return;
    closed = true;
    clearTimeout(flipTimer);
    clearTimeout(settleTimer);
    document.removeEventListener('keydown', onKey);

    if (reduce) {
      if (modalRoot.contains(overlay)) modalRoot.innerHTML = '';
      if (typeof onClose === 'function') onClose();
      return;
    }

    const endRect = typeof getCoverRect === 'function' ? getCoverRect() : initRect;
    const to = calcFromVars(endRect);
    if (shell) {
      shell.style.setProperty('--from-x', `${to.x}px`);
      shell.style.setProperty('--from-y', `${to.y}px`);
      shell.style.setProperty('--from-s', String(to.s));
      shell.style.setProperty('--from-r', `${to.rot}deg`);
    }

    // Re-show the flip leaf at -180deg, then smoothly swing it closed to 0deg while retracting
    overlay.classList.remove('is-settled');
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        overlay.classList.remove('is-flipped');
        overlay.classList.add('is-closing');
      });
    });

    setTimeout(() => {
      if (modalRoot.contains(overlay)) modalRoot.innerHTML = '';
      if (typeof onClose === 'function') onClose();
    }, 540);
  };

  const onKey = (e) => {
    if (e.key === 'Escape') closeBook();
  };
  document.addEventListener('keydown', onKey);

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeBook();
  });
  const bindCloseBtns = () => {
    modalRoot.querySelectorAll('#book-close-btn, [data-close-book]').forEach((btn) => {
      btn.onclick = closeBook;
    });
  };
  bindCloseBtns();

  // Load full book transparency + chapter TOC data
  api(`/api/books/${encodeURIComponent(bookSummary.slug)}`)
    .then((data) => {
      if (closed) return;
      const { book, chapters, statusBreakdown, contributors, glossaryCount, lockedGlossaryCount, openTasks, errataCount } = data;
      const totalParas = statusBreakdown.reduce((a, b) => a + b.count, 0);
      const countMap = Object.fromEntries(statusBreakdown.map((s) => [s.status, s.count]));
      const firstChapterId = chapters[0]?.id;
      const origOnly = isOriginalOnlyBook(book);
      let lastRead = null;
      try {
        lastRead = JSON.parse(localStorage.getItem(`reader_last_${book.slug}`) || 'null');
      } catch {
        lastRead = null;
      }

      const leftPage = document.getElementById('book-page-left');
      const rightPage = document.getElementById('book-page-right');
      if (!leftPage || !rightPage) return;

      leftPage.innerHTML = `
        <div class="book-page-running-head">
          <span>版权与底本档案</span>
          <span>${esc(book.era)} · ${esc(book.category)}</span>
        </div>

        <div class="flex-row mb-8" style="gap:6px">
          ${bookStatusBadge(book)}
          <span class="badge badge-neutral">${esc(book.language)}</span>
          ${book.restricted_to_user_id ? `<span class="badge badge-neutral" title="仅对你的账号展示，其他访客与账号不可见">仅自己可见</span>` : ''}
        </div>

        <h2 class="book-colophon-title"><span class="book-reveal-ln"><span>${esc(book.title)}</span></span></h2>
        <div class="book-colophon-orig"><span class="book-reveal-ln"><span>${esc(book.original_title)}</span></span></div>
        <div class="book-colophon-author"><span class="book-reveal-ln"><span>${esc(book.author)}（${esc(book.author_original)}，${esc(book.author_dates)}）</span></span></div>

        <div class="book-spread-actions">
          ${
            lastRead && chapters.some((c) => c.id === lastRead.id)
              ? `<a class="btn btn-sm btn-indigo" href="#/read/${encodeURIComponent(book.slug)}/${lastRead.id}" data-book-nav title="${esc(lastRead.title || '')}">继续阅读 · 第 ${lastRead.index} 章</a>`
              : firstChapterId
                ? `<a class="btn btn-sm" href="#/read/${encodeURIComponent(book.slug)}/${firstChapterId}" data-book-nav>${origOnly ? '阅读原文' : '开始阅读'}</a>`
                : ''
          }
          ${firstChapterId ? `<a class="btn btn-sm btn-primary" href="#/workbench/${encodeURIComponent(book.slug)}/${firstChapterId}" data-book-nav>${origOnly ? '参与首译' : '翻译工作台'}</a>` : ''}
          <a class="btn btn-sm" href="#/glossary/${encodeURIComponent(book.slug)}" data-book-nav>术语表（${glossaryCount}）</a>
          ${!origOnly ? `<button type="button" class="btn btn-sm" id="book-pdf-prompt-btn" title="复制提示词给你的 AI Agent，直接读取网页公开数据并按经典学术风格输出 PDF">PDF 输出</button>` : ''}
        </div>

        <dl class="book-colophon-kv">
          <dt>版权核验</dt>
          <dd>${esc(book.copyright_status)}</dd>
          <dt>公有底本</dt>
          <dd>
            ${esc(book.source_edition)}
            ${
              book.source_url && book.source_url.startsWith('http')
                ? `<br><a href="${esc(book.source_url)}" target="_blank" rel="noopener">${esc(book.source_url)} ↗</a>`
                : book.source_url
                  ? `<br><span class="text-muted">${esc(book.source_url)}</span>`
                  : ''
            }
          </dd>
          <dt>${origOnly ? '翻译状态' : '初译底稿'}</dt>
          <dd>${
            origOnly
              ? '仅收录原著原文（待首译）'
              : `<code>translation/${esc(book.pdf_filename)}</code>${book.page_count ? `（${book.page_count} 页）` : ''}`
          }</dd>
          <dt>开放协议</dt>
          <dd><strong>${esc(book.license_name)}</strong></dd>
          <dt>术语锁控</dt>
          <dd>收录 <strong>${glossaryCount}</strong> 条（已锁定 <strong>${lockedGlossaryCount}</strong> 条）${errataCount ? ` · 开放勘误 <strong>${errataCount}</strong> 件` : ''}</dd>
        </dl>

        ${
          !state.cloudMode
            ? `<div class="flex-row mb-12" style="gap:6px">
                <span class="text-sm text-muted">导出：</span>
                <a class="btn btn-xs" href="/api/books/${encodeURIComponent(book.slug)}/export?format=md" target="_blank">Markdown</a>
                <a class="btn btn-xs" href="/api/books/${encodeURIComponent(book.slug)}/export?format=html&bilingual=1" target="_blank">双语 HTML</a>
                <a class="btn btn-xs" href="/api/books/${encodeURIComponent(book.slug)}/export?format=json" target="_blank">JSON</a>
              </div>`
            : ''
        }

        ${
          book.style_guide
            ? `<div class="book-page-section-label"><span>凡例与语体规范</span></div>
               <div class="style-guide-box" style="max-height:150px;font-size:13px">${esc(book.style_guide)}</div>`
            : ''
        }

        ${
          contributors.length
            ? `<div class="book-page-section-label">
                <span>贡献者署名</span>
                <a class="text-sm" style="font-weight:400;font-family:var(--font-sans)" href="#/contributors" data-book-nav>贡献榜 →</a>
              </div>
              <div class="flex-row" style="gap:8px">${contributors
                .slice(0, 6)
                .map(
                  (c) => `
              <span class="badge badge-neutral" style="padding:3px 9px">
                <span style="width:16px;height:16px;border-radius:50%;background:${esc(c.avatar_color)};color:#fff;font-size:10px;display:inline-flex;align-items:center;justify-content:center">${esc(c.display_name.slice(0, 1))}</span>
                ${esc(c.display_name)}
              </span>`
                )
                .join('')}</div>`
            : ''
        }
      `;

      rightPage.innerHTML = `
        <div class="book-page-running-head">
          <span>目录 · ${chapters.length} 章 · ${totalParas} 段</span>
          <button type="button" class="book-close-pill" id="book-close-btn">合上 ✕</button>
        </div>

        ${
          !origOnly
            ? `<div class="flex-row mb-12 text-sm" style="gap:6px">
                ${['已定稿', '已初校', '术语待定', '争议中', '待初校']
                  .filter((st) => (countMap[st] || 0) > 0)
                  .map((st) => `${statusBadge(st)} <strong>${countMap[st]}</strong>`)
                  .join(' ')}
              </div>`
            : ''
        }

        <div>
          ${chapters
            .map((ch) => {
              const tot = Math.max(1, ch.total_paragraphs);
              const pct = Math.round((ch.finalized_paragraphs / tot) * 100);
              return `
              <div class="book-toc-row">
                <div style="min-width:0;flex:1">
                  <div class="flex-row" style="gap:6px">
                    <span class="anchor-chip">第 ${ch.chapter_index} 章</span>
                    <strong class="font-serif" style="font-size:14.5px;line-height:1.4">${esc(ch.title)}</strong>
                  </div>
                  <div class="text-sm text-muted" style="margin-top:3px;font-size:12px">
                    共 ${ch.total_paragraphs} 段${origOnly ? '' : ` · 已定稿 ${ch.finalized_paragraphs}（${pct}%）`}${ch.start_page > 0 ? ` · p.${ch.start_page}–${ch.end_page}` : ''}
                  </div>
                </div>
                <div class="flex-row" style="flex-shrink:0;gap:5px">
                  <a class="btn btn-xs" href="#/read/${encodeURIComponent(book.slug)}/${ch.id}" data-book-nav>${origOnly ? '原文' : '阅读'}</a>
                  <a class="btn btn-xs btn-indigo" href="#/workbench/${encodeURIComponent(book.slug)}/${ch.id}" data-book-nav>${origOnly ? '翻译' : '校译'}</a>
                </div>
              </div>`;
            })
            .join('')}
        </div>

        ${
          openTasks.length
            ? `<div class="book-page-section-label mt-16">
                <span>本书难点征集（${openTasks.length}）</span>
                <a class="text-sm" style="font-weight:400;font-family:var(--font-sans)" href="#/tasks?book=${encodeURIComponent(book.slug)}" data-book-nav>全部难点 →</a>
              </div>
              <div>
                ${openTasks
                  .slice(0, 4)
                  .map(
                    (t) => `
                  <div class="book-toc-row">
                    <div style="min-width:0;flex:1">
                      <span class="badge badge-neutral" style="margin-right:4px">${esc(t.task_type)}</span>
                      <span class="text-sm" style="font-weight:500">${esc(t.title)}</span>
                    </div>
                    ${t.chapter_id ? `<a class="btn btn-xs" href="#/workbench/${encodeURIComponent(book.slug)}/${t.chapter_id}?para=${t.paragraph_id || ''}" data-book-nav>协助 →</a>` : ''}
                  </div>`
                  )
                  .join('')}
              </div>`
            : ''
        }
      `;

      // Masked line reveal for colophon title lines (Shelf Hero style)
      if (!reduce) {
        leftPage.querySelectorAll('.book-reveal-ln > span').forEach((el, i) => {
          const anim = el.animate(
            [{ transform: 'translateY(110%)' }, { transform: 'translateY(0)' }],
            { duration: 680, delay: 140 + i * 70, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' }
          );
          // Safety net: never leave the title hidden if the animation timeline is throttled
          setTimeout(() => {
            try { anim.finish(); } catch {}
          }, 1100 + i * 70);
        });
      }

      bindCloseBtns();
      const pdfPromptBtn = document.getElementById('book-pdf-prompt-btn');
      if (pdfPromptBtn && !origOnly) {
        pdfPromptBtn.onclick = () => openPdfPromptDialog(book, chapters, glossaryCount);
      }
      modalRoot.querySelectorAll('[data-book-nav]').forEach((a) => {
        a.addEventListener('click', async (ev) => {
          const href = a.getAttribute('href') || '';
          if (href.startsWith('#/read/')) {
            ev.preventDefault();
            if (closed) return;
            closed = true;
            clearTimeout(flipTimer);
            clearTimeout(settleTimer);
            document.removeEventListener('keydown', onKey);
            overlay.classList.add('is-entering-reader');
            await beginRouteVeil(getReaderPaperColor());
            modalRoot.innerHTML = '';
            location.hash = href;
            return;
          }
          closed = true;
          document.removeEventListener('keydown', onKey);
          modalRoot.innerHTML = '';
        });
      });
    })
    .catch((err) => {
      if (closed) return;
      const leftPage = document.getElementById('book-page-left');
      if (leftPage) {
        leftPage.innerHTML += `<div class="alert alert-danger mt-12">加载书目详情失败：${esc(err.message)}</div>`;
      }
    });
}

function buildPdfAgentPrompt(book, chapters, { bilingual = false, includeGlossary = true } = {}) {
  const siteOrigin =
    /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(location.origin)
      ? 'https://worldclassics.pages.dev'
      : location.origin;
  const slugEnc = encodeURIComponent(book.slug);
  const corpusUrl = `${siteOrigin}/corpus/${slugEnc}.json`;
  const chapterUrlTpl = `${siteOrigin}/corpus/${slugEnc}/c{chapter_index}.json`;
  const bookPageUrl = `${siteOrigin}/#/book/${slugEnc}`;

  const lines = [
    `请帮我从「世界名著校译工程（worldclassics）」公开网页数据中读取《${book.title}》的完整译文与注释，并按经典学术译著排印风格生成一部可印刷、可阅读的高质量 PDF 文件（输出文件名：${book.title}.pdf）。无需任何 API 密钥，所有数据均可通过 HTTP GET 直接获取。`,
    '',
    '## 一、公开数据源（免 API，直接读取）',
    `- 全书完整静态 JSON（推荐优先拉取）：${corpusUrl}`,
    `- 按章分片 JSON（共 ${chapters.length} 章，可按需分章拉取）：${chapterUrlTpl}（chapter_index 为 1..${chapters.length}）`,
    `- 书目网页参考：${bookPageUrl}`,
    '- JSON 数据结构说明：',
    '  - 顶层字段：`slug`、`title`、`has_translation`、`chapters[]`、`glossary[]`',
    '  - `chapters[]` 每项含：`chapter_index`、`title`、`paragraphs[]`',
    '  - `paragraphs[]` 每项含：`para_index`（段序）、`anchor`（原著标准页码/节号，如 1447a）、`original_text`（原著原文）、`ai_draft`（中文译文正文，内含 `[1]` 等脚注上标编号）、`footnotes[]`（数组，每项为 `{ "num": 编号, "text": "【译注】/【原注】..." }`）',
    '  - `glossary[]` 每项含：`original_term`（原文术语）、`standard_translation`（标准译名）、`rationale`（语境变体与学术辨析说明）、`category`',
    '',
    '## 二、书目版权与扉页信息',
    `- 中文书名：${book.title}`,
    `- 原著书名：${book.original_title || '—'}`,
    `- 作者：${book.author}${book.author_original ? `（${book.author_original}${book.author_dates ? `，${book.author_dates}` : ''}）` : ''}`,
    `- 时代与学科：${book.era || '—'} · ${book.category || '—'} · 原著语种：${book.language || '—'}`,
    `- 公有底本：${book.source_edition || '—'}${book.source_url ? `（${book.source_url}）` : ''}`,
    `- 版权核验：${book.copyright_status || '公有领域原著'}`,
    `- 开放协议：${book.license_name || 'CC BY-SA 4.0'}（世界名著校译工程 · worldclassics）`,
  ];

  if (book.style_guide) {
    lines.push('', '### 凡例与译注说明参考', String(book.style_guide).trim());
  }

  lines.push(
    '',
    '## 三、PDF 排印与视觉风格规范（经典中文学术译著版式）',
    '请严格遵循以下经典学术书籍排印规范（类似商务印书馆/牛津古典文本中文学术精装风格）：',
    '1. **纸张与版心**：A4 竖版纯白纸底，页边距上下 `26mm`、左右 `25mm`，版面留白疏朗克制。',
    '2. **字体与正文**：中文正文使用宋体/明体衬线字体（优先 `Source Han Serif SC` / `Noto Serif CJK SC` / `Songti SC` / `STSong`），字号 `10.5pt–11pt`，行距 `1.75–1.85`；外文（古希腊语/拉丁语/德/法/英语等）使用衬线字体（如 `Georgia` / `Linux Libertine` / `Times New Roman`），确保希腊文重音与变音符号完整显示不缺字。',
    '3. **全书结构与页码体系**：',
    '   - **扉页（第 1 页，无页眉页码）**：居中偏上依次排布大号加粗中文书名（`28–32pt`）、斜体原著书名（`12pt` 深灰）、细居中分隔横线（宽约 `36%`，`0.5pt #999`）、作者行（`〔时代/国别〕作者　著`，`13pt`）与外文作者名（`10pt` 浅灰）；页底居中以 `8.5pt` 浅灰字排布底本出处、开放协议与 `世界名著校译工程 · worldclassics`。',
    '   - **凡例与译注说明（罗马数字页码 `i` 起）**：居中加粗标题，正文首行缩进两字（`2em`），两端对齐。',
    '   - **目录（罗马数字页码续排）**：居中标题 `目　录`，各章标题与右对齐阿拉伯页码间用点状引导线（`......`）连接' +
      (includeGlossary ? '，末行附 `附录：核心术语与专名翻译对照表`。' : '。'),
    '   - **正文各章（每章新起一页，阿拉伯数字页码 `1` 起居中置于页脚）**：',
    '     - 章节首页不显示页眉，顶部居中依次排布浅灰章序（`10.5pt`）、大号加粗章题（`20–22pt`）及留白；',
    '     - 章内后续页顶部设浅灰页眉（`8.5pt`，偶数页左对齐书名 `《' + book.title + '》`，奇数页右对齐当前章题）配 `0.5pt` 浅灰底线；',
    bilingual
      ? '     - **双语对照排版**：每段采用左右双栏或上原下译对照排布，原文使用 `9.5pt` 浅灰衬线体，中文译文使用 `10.5pt` 宋体并保持清晰对应关系；'
      : '     - **纯中文学术版排版**：每段使用 `ai_draft` 译文，首行缩进 `2em`、两端对齐；若段落含原著页码锚点（如 `【1447a】`），以小号浅灰置于段首，不打断阅读韵律；',
    '     - **当页页底脚注**：将正文中的 `[n]` 渲染为上标数字，并在对应页面底部以左侧短细线（宽 `30%`，`0.5pt`）分隔，采用悬挂缩进排布 `8.5pt` 宋体脚注（完整保留 `【原注】` / `【译注】` 前缀）。',
    includeGlossary
      ? '   - **附录：核心术语与专名翻译对照表（新起一页）**：居中排主标题及英文副标题 `Glossary of Key Terms and Proper Names`，使用三线学术表格（淡灰表头底色、细横线分隔、无竖线），三列分别为「原文」「标准译名」「语境变体与学术辨析说明」。'
      : '   - **无需附术语表附录**，正文结束后直接收尾即可。',
    '',
    '## 四、执行要求',
    '- 请使用你本地可用的排版工具（优先推荐 **Typst** 或 **XeLaTeX**，亦可采用 **HTML/CSS `@page` + Playwright / WeasyPrint**）编写自动化脚本拉取上述 JSON 并生成完整 PDF，不要遗漏任何章节、段落或脚注。',
    `- 生成后请快速抽检扉页、目录页码、正文字体（特别是${book.language || '外文'}特殊字符）与页底脚注对齐情况，确认无乱码或截断后将最终 \`${book.title}.pdf\` 路径交付给我。`
  );

  return lines.join('\n');
}

function openPdfPromptDialog(book, chapters, glossaryCount) {
  const existing = document.getElementById('pdf-prompt-backdrop');
  if (existing) existing.remove();

  let bilingual = false;
  let includeGlossary = glossaryCount > 0;

  const backdrop = document.createElement('div');
  backdrop.id = 'pdf-prompt-backdrop';
  backdrop.className = 'pdf-prompt-backdrop';
  backdrop.innerHTML = `
    <div class="pdf-prompt-dialog" role="dialog" aria-modal="true" aria-label="PDF 输出提示词">
      <div class="pdf-prompt-head">
        <div>
          <h3 class="pdf-prompt-title">PDF 输出提示词 · 《${esc(book.title)}》</h3>
          <p class="pdf-prompt-desc">复制下方提示词发给你的 AI Agent（Claude Code、Cursor、Antigravity 等），Agent 将自动读取本站公开语料并按经典学术书样式生成 PDF，无需 API。</p>
        </div>
        <button type="button" class="icon-btn" id="pdf-prompt-close" aria-label="关闭">✕</button>
      </div>

      <div class="pdf-prompt-options">
        <div class="seg-toggle" role="group" aria-label="排版模式">
          <button type="button" class="active" id="pdf-opt-pure">纯中文学术版</button>
          <button type="button" id="pdf-opt-bi">原译双语对照</button>
        </div>
        ${
          glossaryCount > 0
            ? `<label class="pdf-opt-check">
                 <input type="checkbox" id="pdf-opt-glossary" checked />
                 <span>附核心术语对照表（${glossaryCount} 条）</span>
               </label>`
            : ''
        }
      </div>

      <textarea class="pdf-prompt-textarea" id="pdf-prompt-text" readonly spellcheck="false"></textarea>

      <div class="pdf-prompt-foot">
        <span class="text-sm text-muted">公开静态语料 · 共 ${chapters.length} 章 · 免 API 密钥</span>
        <div class="flex-row" style="gap:8px">
          <button type="button" class="btn btn-sm" id="pdf-prompt-cancel">关闭</button>
          <button type="button" class="btn btn-sm btn-primary" id="pdf-prompt-copy">复制提示词</button>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(backdrop);

  const ta = document.getElementById('pdf-prompt-text');
  const pureBtn = document.getElementById('pdf-opt-pure');
  const biBtn = document.getElementById('pdf-opt-bi');
  const glossChk = document.getElementById('pdf-opt-glossary');
  const copyBtn = document.getElementById('pdf-prompt-copy');

  const refreshPrompt = () => {
    ta.value = buildPdfAgentPrompt(book, chapters, { bilingual, includeGlossary });
  };
  refreshPrompt();

  pureBtn.onclick = () => {
    bilingual = false;
    pureBtn.classList.add('active');
    biBtn.classList.remove('active');
    refreshPrompt();
  };
  biBtn.onclick = () => {
    bilingual = true;
    biBtn.classList.add('active');
    pureBtn.classList.remove('active');
    refreshPrompt();
  };
  if (glossChk) {
    glossChk.onchange = () => {
      includeGlossary = glossChk.checked;
      refreshPrompt();
    };
  }

  copyBtn.onclick = async () => {
    const text = ta.value;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      ta.focus();
      ta.select();
      document.execCommand('copy');
    }
    copyBtn.textContent = '已复制 ✓';
    toast(`已复制《${book.title}》PDF 输出提示词，发送给你的 Agent 即可生成 PDF`, 'success');
    setTimeout(() => {
      if (copyBtn.isConnected) copyBtn.textContent = '复制提示词';
    }, 2000);
  };

  const closeDialog = () => {
    document.removeEventListener('keydown', onEsc, true);
    backdrop.remove();
  };
  const onEsc = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      closeDialog();
    }
  };
  document.addEventListener('keydown', onEsc, true);
  document.getElementById('pdf-prompt-close').onclick = closeDialog;
  document.getElementById('pdf-prompt-cancel').onclick = closeDialog;
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeDialog();
  });
}

// ============================================================
// 3D Rotating Shelf Engine (One independent 3D carousel per category tier)
// ============================================================
function createShelfTierEngine(tierEl, books, onOpenBook, wake = () => {}) {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const viewport = tierEl.querySelector('.shelf-3d-viewport');
  const stage = tierEl.querySelector('.shelf-3d-stage');
  const capT = tierEl.querySelector('.shelf-cap-t');
  const capS = tierEl.querySelector('.shelf-cap-s');
  const capY = tierEl.querySelector('.shelf-cap-y');
  const prevBtn = tierEl.querySelector('[data-tier-prev]');
  const nextBtn = tierEl.querySelector('[data-tier-next]');

  const N = books.length;
  const loop = N >= 7;
  const COPIES = loop ? 2 : 1;
  const TOT = N * COPIES;
  const START = Math.min(Math.floor(N / 2), Math.max(0, N - 1));

  const tapes = [];
  for (let c = 0; c < COPIES; c++) {
    books.forEach((b, i) => {
      const vis = getBookVisual(b, i);
      const origOnly = isOriginalOnlyBook(b);
      const statusLabel = origOnly ? '仅原文' : b.status || '校对中';
      const el = document.createElement('div');
      el.className = `shelf-3d-book ${vis.isCream ? 'is-cream' : ''}`;
      el.style.setProperty('--spine-bg', vis.spineBg);
      el.style.setProperty('--cover-bg', vis.coverBg);
      el.style.setProperty('--spine-ink', vis.spineInk);
      el.style.setProperty('--spine-dot', vis.dotColor);
      el.dataset.bookSlug = b.slug;
      el.innerHTML = `
        <div class="shelf-3d-face sp">
          <div class="shelf-spine-top">
            <span class="shelf-spine-band"></span>
            <span class="shelf-spine-dot"></span>
          </div>
          <div class="shelf-spine-title">${esc(b.title)}</div>
          <div class="shelf-spine-foot">
            <span class="shelf-spine-author">${esc(shortAuthor(b.author))}</span>
            <span class="shelf-spine-band"></span>
          </div>
        </div>
        <div class="shelf-3d-face cv">
          <div class="shelf-cover-top">
            <span class="shelf-cover-lang">${esc(b.language)}</span>
            <span class="shelf-cover-pill">${esc(statusLabel)}</span>
          </div>
          <div class="shelf-cover-center">
            <h3 class="shelf-cover-title">${esc(b.title)}</h3>
            <div class="shelf-cover-orig">${esc(b.original_title || '')}</div>
          </div>
          <div class="shelf-cover-bottom">
            <span class="shelf-cover-author">${esc(b.author)}</span>
          </div>
        </div>
      `;
      const v = c * N + i;
      el.addEventListener('pointerenter', () => { hover = v; });
      el.addEventListener('pointerleave', () => { if (hover === v) hover = -1; });
      el.addEventListener('click', (e) => {
        if (dragMoved) return;
        e.stopPropagation();
        const r = rel(v, s);
        if (Math.abs(r) < 0.5) {
          triggerOpen();
        } else {
          go(Math.round(T + r));
        }
      });
      stage.appendChild(el);
      tapes.push({ el, sp: el.children[0], cv: el.children[1], v, bookIndex: i, lift: 0 });
    });
  }

  let H = 270;
  let ws = 52;
  let d = 166;
  let gap = 9;
  let VW = 1200;

  function measure() {
    const rect = viewport.getBoundingClientRect();
    VW = rect.width || innerWidth;
    H = Math.max(210, Math.min(304, rect.height - 56));
    ws = H * 155 / 840;
    d = H * 540 / 900;
    gap = H * 0.032;
    stage.style.setProperty('--H', `${H}px`);
    stage.style.setProperty('--ws', `${ws}px`);
    stage.style.setProperty('--d', `${d}px`);
  }
  measure();

  const rel = (v, curS) => {
    if (!loop) return v - curS;
    let r = ((v - curS) % TOT + TOT) % TOT;
    if (r >= TOT / 2) r -= TOT;
    return r;
  };
  const B = (r) => (Math.abs(r) >= 1 ? Math.sign(r) * 0.5 : (r + Math.sin(Math.PI * r) / Math.PI) / 2);
  const F = (r) => r * (ws + gap) + (d - ws + gap * 1.6) * B(r);
  const ss = (x) => x * x * (3 - 2 * x);

  let s = loop ? START + N : START;
  let T = s;
  let hover = -1;
  let active = -1;
  let mx = 0;
  let my = 0;
  let pointerInside = false;
  let tiltX = 0;
  let tiltY = 0;
  let dragging = false;
  let dragMoved = false;
  let dx0 = 0;
  let T0 = 0;
  let wheelTimer = null;

  const clampTarget = (t) => (loop ? t : Math.max(0, Math.min(N - 1, t)));
  const go = (t) => { T = clampTarget(t); };

  function swap(el, html, dir) {
    if (!el) return;
    const olds = [...el.children];
    const nu = document.createElement('span');
    nu.innerHTML = html;
    el.appendChild(nu);
    if (!olds.length || reduce) {
      olds.forEach((o) => o.remove());
      return;
    }
    const k = { duration: 520, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'both' };
    nu.animate([{ transform: `translateY(${dir * 105}%)` }, { transform: 'translateY(0)' }], k);
    olds.forEach((old) => {
      if (old.dataset.out) return;
      old.dataset.out = '1';
      const from = getComputedStyle(old).transform;
      old.getAnimations().forEach((a) => a.cancel());
      old
        .animate([{ transform: from === 'none' ? 'translateY(0)' : from }, { transform: `translateY(${-dir * 105}%)` }], k)
        .onfinish = () => old.remove();
    });
  }

  function setActive(i, dir) {
    if (i === active || !books[i]) return;
    active = i;
    const b = books[i];
    const origOnly = isOriginalOnlyBook(b);
    swap(capT, esc(b.title), dir);
    swap(capS, `${esc(b.author)}${b.original_title ? ' · ' + esc(b.original_title) : ''}`, dir);
    swap(capY, `${esc(b.language)} · ${esc(b.era)} · ${origOnly ? '仅收录原文' : esc(b.status || '校对中')}`, dir);
  }

  function getActiveCoverRect() {
    if (!tapes.length) return null;
    const tp = tapes.reduce((a, b) => (Math.abs(rel(b.v, s)) < Math.abs(rel(a.v, s)) ? b : a));
    return tp.cv.getBoundingClientRect();
  }

  function triggerOpen() {
    const idx = active >= 0 ? active : 0;
    const b = books[idx];
    if (!b) return;
    T = clampTarget(Math.round(T));
    onOpenBook(b, { coverRect: getActiveCoverRect(), getCoverRect: getActiveCoverRect });
  }

  if (prevBtn) prevBtn.onclick = () => go(Math.round(T) - 1);
  if (nextBtn) nextBtn.onclick = () => go(Math.round(T) + 1);
  // Any interaction wakes the (otherwise sleeping) animation loop
  for (const evt of ['pointermove', 'pointerdown', 'pointerleave', 'wheel', 'click']) {
    tierEl.addEventListener(evt, wake, { passive: true });
  }

  // Dragging within this shelf viewport
  viewport.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    dragging = true;
    dragMoved = false;
    dx0 = e.clientX;
    T0 = T;
    viewport.classList.add('is-dragging');
  });
  viewport.addEventListener('pointermove', (e) => {
    const rect = viewport.getBoundingClientRect();
    mx = e.clientX - (rect.left + rect.width / 2);
    my = e.clientY - (rect.top + rect.height / 2);
    pointerInside = true;
    if (dragging) {
      const dx = e.clientX - dx0;
      if (Math.abs(dx) > 10) dragMoved = true;
      if (dragMoved) T = clampTarget(T0 - dx / (ws + gap));
    }
  });
  viewport.addEventListener('click', (e) => {
    if (dragMoved) return;
    // Fallback hit-test: clicking anywhere inside the active front cover rect always opens the book
    const r = getActiveCoverRect();
    if (r && e.clientX >= r.left - 4 && e.clientX <= r.right + 4 && e.clientY >= r.top - 4 && e.clientY <= r.bottom + 4) {
      triggerOpen();
    }
  });
  viewport.addEventListener('pointerleave', () => {
    pointerInside = false;
  });
  const onPointerUp = () => {
    if (dragging) {
      dragging = false;
      viewport.classList.remove('is-dragging');
      T = clampTarget(Math.round(T));
      setTimeout(() => { dragMoved = false; }, 0);
    }
  };
  addEventListener('pointerup', onPointerUp);

  // Horizontal trackpad scroll or Shift+wheel scrolls this shelf and blocks browser back/forward swipe
  viewport.addEventListener(
    'wheel',
    (e) => {
      const absX = Math.abs(e.deltaX);
      const absY = Math.abs(e.deltaY);
      const horiz = (absX > 1 && absX >= absY * 0.55) || e.shiftKey;
      if (!horiz) return;
      e.preventDefault();
      e.stopPropagation();
      const delta = absX >= absY * 0.55 ? e.deltaX : e.deltaY;
      T = clampTarget(T + (delta / (ws + gap)) * 0.45);
      clearTimeout(wheelTimer);
      wheelTimer = setTimeout(() => { T = clampTarget(Math.round(T)); }, 150);
    },
    { passive: false }
  );

  function tick(dt) {
    let busy = dragging;
    const k = reduce ? 1 : 1 - Math.exp(-dt * (dragging ? 18 : 5.5));
    s += (T - s) * k;
    if (Math.abs(T - s) < 1e-4) s = T;
    if (loop && (s > TOT * 4 || s < -TOT * 4)) {
      const sh = Math.round(s / TOT) * TOT;
      s -= sh;
      T -= sh;
    }

    const ai = loop ? ((Math.round(s) % N) + N) % N : Math.max(0, Math.min(N - 1, Math.round(s)));
    if (ai !== active) setActive(ai, Math.sign(T - s) || 1);

    const ka = 1 - Math.exp(-dt * 7);
    const coverHalf = d * 0.56;
    const onCover = pointerInside && Math.abs(mx) < coverHalf && Math.abs(my) < H * 0.55 && Math.abs(T - s) < 0.35;
    const targetTiltY = onCover ? (mx / coverHalf) * 9 : pointerInside ? (mx / (VW * 0.5)) * 4 : 0;
    const targetTiltX = onCover ? -(my / (H / 2)) * 6 : 0;
    tiltY += (targetTiltY - tiltY) * ka;
    tiltX += (targetTiltX - tiltX) * ka;
    if (Math.abs(T - s) > 1e-4 || Math.abs(targetTiltY - tiltY) > 0.02 || Math.abs(targetTiltX - tiltX) > 0.02) busy = true;

    for (const tp of tapes) {
      const r = rel(tp.v, s);
      const ar = Math.abs(r);
      const o = ss(Math.max(0, 1 - ar)); // 0 spine -> 1 front cover
      const targetLift = tp.v === hover && ar > 0.5 ? 1 : 0;
      tp.lift += (targetLift - tp.lift) * (reduce ? 1 : 1 - Math.exp(-dt * 12));
      if (Math.abs(targetLift - tp.lift) > 0.002) busy = true;
      const x = F(r);
      if (Math.abs(x) > VW / 2 + d * 1.5) {
        tp.el.style.visibility = 'hidden';
        continue;
      }
      tp.el.style.visibility = '';
      const rotY = -90 * o + tiltY * o;
      const rotX = tiltX * o;
      const rotZ = -4.5 * o;
      // Bring active cover strictly in front of neighboring spines (which sit at translateZ(d/2))
      // so the entire front cover surface receives pointer clicks cleanly
      const z = o * (d * 0.56 + H * 0.14);
      const y = -o * H * 0.025 - tp.lift * H * 0.05;
      tp.el.style.transform = `translate3d(${x}px,${y}px,${z}px) rotateZ(${rotZ}deg) rotateX(${rotX}deg) rotateY(${rotY}deg)`;
      tp.el.style.zIndex = ar < 0.5 ? 200 : Math.round(100 - ar * 4);
      tp.sp.style.setProperty('--shade', (o * 0.52).toFixed(3));
      tp.cv.style.setProperty('--shade', ((1 - o) * 0.45).toFixed(3));
    }
    return busy;
  }

  return {
    measure,
    tick,
    destroy: () => removeEventListener('pointerup', onPointerUp),
    focusSlug: (slug) => {
      const idx = books.findIndex((b) => b.slug === slug);
      if (idx < 0) return null;
      if (loop) {
        const base = Math.round(T);
        let diff = ((idx - base) % N + N) % N;
        if (diff > N / 2) diff -= N;
        T = base + diff;
        s = T;
      } else {
        T = idx;
        s = idx;
      }
      tick(0.016);
      wake();
      return getActiveCoverRect;
    },
  };
}

// ============================================================
// 1. Public Library Home (Multi-Row 3D Shelf Hero by Category)
// ============================================================
export async function renderLibrary(root, initialOpenSlug = null) {
  if (typeof activeShelfCleanup === 'function') {
    activeShelfCleanup();
    activeShelfCleanup = null;
  }
  root.innerHTML = loadingHtml('正在整理公共书架…');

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

  function groupBooksByCategory(books) {
    const map = new Map();
    for (const b of books) {
      const cat = b.category || '其他经典';
      if (!map.has(cat)) map.set(cat, []);
      map.get(cat).push(b);
    }
    const orderedKeys = [
      ...CATEGORY_ORDER.filter((c) => map.has(c)),
      ...[...map.keys()].filter((c) => !CATEGORY_ORDER.includes(c)),
    ];
    return orderedKeys.map((cat) => ({ category: cat, books: map.get(cat) }));
  }

  let pendingOpenSlug = initialOpenSlug;

  async function refresh() {
    if (typeof activeShelfCleanup === 'function') {
      activeShelfCleanup();
      activeShelfCleanup = null;
    }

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

    const groups = groupBooksByCategory(data.books);
    const bookBySlug = new Map(data.books.map((b) => [b.slug, b]));

    const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];

    root.innerHTML = `
      <div class="gallery-backdrop" aria-hidden="true"></div>
      <div class="shelf-page">
        ${renderActiveStrip()}
        ${
          groups.length
            ? `
          ${
            groups.length > 1
              ? `<div class="shelf-header">
                  <nav class="shelf-tabs" id="shelf-tabs" aria-label="学科书架导航">
                    <span class="shelf-tab-ind" id="shelf-tab-ind"></span>
                    ${groups
                      .map(
                        (g, gi) =>
                          `<button type="button" class="${gi === 0 ? 'on' : ''}" data-jump-tier="${gi}">${esc(g.category)}</button>`
                      )
                      .join('')}
                  </nav>
                </div>`
              : ''
          }

          <div id="shelf-tiers-root">
            ${groups
              .map(
                (g, gi) => `
              <section class="shelf-tier" id="shelf-tier-${gi}" data-tier-idx="${gi}">
                <div class="shelf-tier-head">
                  <div class="shelf-tier-label">
                    <span class="shelf-tier-num">${ROMAN[gi] || gi + 1}</span>
                    <h2 class="shelf-tier-name">${esc(g.category)}</h2>
                    <span class="shelf-tier-meta">${g.books.length} 部</span>
                  </div>
                  <div class="shelf-tier-arrows">
                    <button type="button" class="shelf-arrow-btn" data-tier-prev aria-label="上一卷">
                      <svg viewBox="0 0 18 10"><path d="M5 1L1 5l4 4M1 5h17" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>
                    </button>
                    <button type="button" class="shelf-arrow-btn" data-tier-next aria-label="下一卷">
                      <svg viewBox="0 0 18 10"><path d="M13 1l4 4-4 4M17 5H0" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>
                    </button>
                  </div>
                </div>

                <div class="shelf-3d-viewport">
                  <div class="shelf-3d-stage"></div>
                </div>
                <div class="shelf-3d-floor"></div>

                <div class="shelf-cap" aria-live="polite">
                  <span class="shelf-ln shelf-cap-t"></span>
                  <span class="shelf-ln shelf-cap-s"></span>
                  <span class="shelf-ln shelf-cap-y"></span>
                </div>
              </section>`
              )
              .join('')}
          </div>`
            : `<div class="panel empty-state">没有符合当前搜索或筛选条件的书目。</div>`
        }
      </div>
    `;

    // Initialize sliding indicator for category tabs
    const tabBtns = [...root.querySelectorAll('#shelf-tabs button')];
    const tabInd = document.getElementById('shelf-tab-ind');
    const moveTabInd = (btn) => {
      if (!btn || !tabInd) return;
      tabBtns.forEach((b) => b.classList.toggle('on', b === btn));
      tabInd.style.width = `${btn.offsetWidth}px`;
      tabInd.style.transform = `translateX(${btn.offsetLeft}px)`;
    };
    if (tabBtns[0]) requestAnimationFrame(() => moveTabInd(tabBtns[0]));
    tabBtns.forEach((btn) => {
      btn.onclick = () => {
        moveTabInd(btn);
        const sec = document.getElementById(`shelf-tier-${btn.dataset.jumpTier}`);
        if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
      };
    });

    // Mount 3D shelf engine for every category tier
    // The rAF loop only runs while something is moving and only ticks shelves that are on screen;
    // once every visible shelf has settled it sleeps until the next interaction (saves CPU/battery).
    let rafId = 0;
    let alive = true;
    let lastTs = performance.now();
    const wake = () => {
      if (!alive || rafId) return;
      lastTs = performance.now();
      rafId = requestAnimationFrame(loopFrame);
    };

    const engines = [];
    const visible = new Set();
    groups.forEach((g, gi) => {
      const tierEl = document.getElementById(`shelf-tier-${gi}`);
      if (!tierEl) return;
      const eng = createShelfTierEngine(
        tierEl,
        g.books,
        (book, opts) => {
          openBookSpread(book, opts);
        },
        wake
      );
      eng.el = tierEl;
      engines.push(eng);
      eng.tick(0.016); // paint initial layout immediately
    });

    const io =
      'IntersectionObserver' in window
        ? new IntersectionObserver(
            (entries) => {
              for (const en of entries) {
                const eng = engines.find((x) => x.el === en.target);
                if (!eng) continue;
                if (en.isIntersecting) visible.add(eng);
                else visible.delete(eng);
              }
              wake();
            },
            { rootMargin: '120px 0px' }
          )
        : null;
    if (io) engines.forEach((eng) => io.observe(eng.el));
    else engines.forEach((eng) => visible.add(eng));

    const onResize = () => {
      engines.forEach((eng) => eng.measure());
      const curTab = tabBtns.find((b) => b.classList.contains('on'));
      if (curTab) moveTabInd(curTab);
      wake();
    };
    addEventListener('resize', onResize);

    function loopFrame(now) {
      rafId = 0;
      if (!alive || !document.getElementById('shelf-tiers-root')) {
        cleanup();
        return;
      }
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;
      let busy = false;
      for (const eng of visible) if (eng.tick(dt)) busy = true;
      if (busy) rafId = requestAnimationFrame(loopFrame);
    }
    wake();

    function cleanup() {
      if (!alive) return;
      alive = false;
      cancelAnimationFrame(rafId);
      rafId = 0;
      io?.disconnect();
      removeEventListener('resize', onResize);
      engines.forEach((eng) => eng.destroy());
    }
    activeShelfCleanup = cleanup;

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

    if (pendingOpenSlug) {
      const targetSlug = pendingOpenSlug;
      pendingOpenSlug = null;
      const targetBook = bookBySlug.get(targetSlug) || { slug: targetSlug, title: '正在翻开书页…', cover_color: '#254663' };
      let getter = null;
      for (const eng of engines) {
        const res = eng.focusSlug(targetSlug);
        if (res) {
          getter = res;
          break;
        }
      }
      openBookSpread(targetBook, {
        coverRect: getter ? getter() : null,
        getCoverRect: getter,
        onClose: () => {
          if (location.hash.startsWith('#/book/')) {
            history.replaceState(null, '', '#/');
          }
        },
      });
    }
  }

  state.onLibraryFilterChange = refresh;
  await refresh();
}

// ============================================================
// 2. Book Detail Route -> Renders Shelf Home & Flips Open the Book
// ============================================================
export async function renderBookDetail(root, slug, queryParams) {
  if (queryParams.get('go') === 'workbench' || queryParams.get('go') === 'read') {
    const data = await api(`/api/books/${encodeURIComponent(slug)}`);
    const chapters = data.chapters || [];
    if (chapters.length) {
      const target = queryParams.get('go') === 'workbench' ? 'workbench' : 'read';
      location.hash = `#/${target}/${encodeURIComponent(slug)}/${chapters[0].id}`;
      return;
    }
  }
  await renderLibrary(root, slug);
}

export async function renderReader(root, slug, chapterId) {
  const enteredViaVeil = isRouteVeilActive();
  if (!enteredViaVeil) {
    root.innerHTML = loadingHtml('正在翻开书页…');
  }

  const READER_THEMES = [
    ['paper', '纸白'],
    ['sepia', '米黄'],
    ['night', '夜读'],
  ];
  let mode = localStorage.getItem('reader_mode') || 'pure'; // 'pure' | 'bilingual'
  let fontSize = Math.min(28, Math.max(15, Number(localStorage.getItem('reader_font') || 19)));
  // Margin level 1..7 (1 = narrowest margin / widest text, 4 = default, 7 = widest margin / narrowest text)
  let marginLevel = Math.min(7, Math.max(1, Number(localStorage.getItem('reader_margin') || 4)));
  let lineLevel = Math.min(3, Math.max(1, Number(localStorage.getItem('reader_line') || 2)));
  let theme = localStorage.getItem('reader_theme') || 'paper';
  if (!READER_THEMES.some(([k]) => k === theme)) theme = 'paper';
  let settingsOpen = false;
  let offset = 0;
  const limit = 80;
  let nav = { prev: null, next: null, slug };

  function computeLayoutVars() {
    const chars = 48 - (marginLevel - 1) * 4; // 48em -> 24em, scales with fontSize
    const padEm = +(1.0 + (marginLevel - 1) * 0.85).toFixed(2); // 1.0em -> 6.1em, scales with fontSize
    const lh = [1.8, 2.0, 2.25][lineLevel - 1];
    return { chars, padEm, lh };
  }

  function applyReaderLayout() {
    const body = document.getElementById('rd-body');
    if (body) {
      const { chars, padEm, lh } = computeLayoutVars();
      body.style.setProperty('--reader-font', `${fontSize}px`);
      body.style.setProperty('--reader-chars', String(chars));
      body.style.setProperty('--reader-pad-em', String(padEm));
      body.style.setProperty('--reader-lh', String(lh));
    }
    const shell = document.getElementById('rd-shell');
    if (shell) shell.dataset.readerTheme = theme;
    const setDis = (id, v) => {
      const el = document.getElementById(id);
      if (el) el.disabled = v;
    };
    setDis('rd-font-dec', fontSize <= 15);
    setDis('rd-font-inc', fontSize >= 28);
    setDis('rd-margin-dec', marginLevel <= 1);
    setDis('rd-margin-inc', marginLevel >= 7);
    setDis('rd-line-dec', lineLevel <= 1);
    setDis('rd-line-inc', lineLevel >= 3);
    const fv = document.getElementById('rd-font-val');
    if (fv) fv.textContent = `${Math.round(fontSize)}`;
    const mv = document.getElementById('rd-margin-val');
    if (mv) mv.textContent = `${8 - marginLevel}`;
    const lv = document.getElementById('rd-line-val');
    if (lv) lv.textContent = ['紧凑', '适中', '宽松'][lineLevel - 1];
    document.querySelectorAll('[data-reader-theme-btn]').forEach((b) => {
      b.classList.toggle('active', b.dataset.readerThemeBtn === theme);
      b.setAttribute('aria-pressed', b.dataset.readerThemeBtn === theme ? 'true' : 'false');
    });
  }

  // Reading progress bar + keyboard chapter navigation (cleaned up on route change)
  let progressRaf = 0;
  const onScroll = () => {
    if (progressRaf) return;
    progressRaf = requestAnimationFrame(() => {
      progressRaf = 0;
      const bar = document.getElementById('rd-progress');
      if (!bar) return;
      const max = document.documentElement.scrollHeight - innerHeight;
      bar.style.transform = `scaleX(${max > 0 ? Math.min(1, scrollY / max) : 0})`;
    });
  };
  const onKey = (e) => {
    if (!document.getElementById('rd-shell')) return;
    if (isTypingTarget(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (document.getElementById('modal-root')?.children.length || document.getElementById('drawer-root')?.children.length) return;
    if (e.key === 'ArrowLeft' && nav.prev) location.hash = `#/read/${encodeURIComponent(nav.slug)}/${nav.prev.id}`;
    else if (e.key === 'ArrowRight' && nav.next) location.hash = `#/read/${encodeURIComponent(nav.slug)}/${nav.next.id}`;
    else if (e.key === 'Escape' && settingsOpen) toggleSettings(false);
  };
  const onDocClick = (e) => {
    if (!settingsOpen) return;
    if (e.target.closest('#rd-settings-pop') || e.target.closest('#rd-settings-btn')) return;
    toggleSettings(false);
  };
  addEventListener('scroll', onScroll, { passive: true });
  document.addEventListener('keydown', onKey);
  document.addEventListener('click', onDocClick);
  state.routeCleanup = () => {
    removeEventListener('scroll', onScroll);
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('click', onDocClick);
  };

  function toggleSettings(force) {
    settingsOpen = typeof force === 'boolean' ? force : !settingsOpen;
    const pop = document.getElementById('rd-settings-pop');
    const btn = document.getElementById('rd-settings-btn');
    if (pop) pop.hidden = !settingsOpen;
    if (btn) {
      btn.classList.toggle('active', settingsOpen);
      btn.setAttribute('aria-expanded', settingsOpen ? 'true' : 'false');
    }
  }

  async function loadAndDraw() {
    const data = await api(`/api/chapters/${chapterId}/paragraphs?limit=${limit}&offset=${offset}`);
    const { book, chapter, chapters, total, paragraphs, glossary } = data;
    const glossaryById = new Map(glossary.map((g) => [String(g.id), g]));

    const curIdx = chapters.findIndex((c) => c.id === chapter.id);
    const prevCh = curIdx > 0 ? chapters[curIdx - 1] : null;
    const nextCh = curIdx >= 0 && curIdx < chapters.length - 1 ? chapters[curIdx + 1] : null;
    nav = { prev: prevCh, next: nextCh, slug: book.slug };
    try {
      localStorage.setItem(`reader_last_${book.slug}`, JSON.stringify({ id: chapter.id, index: chapter.chapter_index, title: chapter.title }));
    } catch {
      // ignore
    }
    const hasAnyTranslation = paragraphs.some((p) => String(p.current_translation || '').trim().length > 0);
    const origOnlyView = paragraphs.length > 0 && !hasAnyTranslation;
    const { chars, padEm, lh } = computeLayoutVars();
    const pageCount = Math.max(1, Math.ceil(total / limit));
    const pageNo = Math.floor(offset / limit) + 1;

    root.innerHTML = `
      <div class="reader-shell" id="rd-shell" data-reader-theme="${esc(theme)}">
        <div class="subbar reader-subbar">
          <div class="subbar-inner">
            <div class="subbar-group subbar-group-main">
              <a class="ghost-btn" id="rd-back-book" href="#/book/${encodeURIComponent(book.slug)}" title="返回书目"><span aria-hidden="true">←</span><span class="ghost-btn-label">${esc(book.title)}</span></a>
              <span class="subbar-sep"></span>
              <button type="button" class="ghost-btn icon-only" id="rd-ch-prev" ${prevCh ? '' : 'disabled'} title="上一章 (←)" aria-label="上一章">‹</button>
              <select class="ghost-select" id="rd-chapter" aria-label="选择章节">
                ${chapters.map((c) => `<option value="${c.id}" ${c.id === chapter.id ? 'selected' : ''}>${c.chapter_index}. ${esc(c.title)}</option>`).join('')}
              </select>
              <button type="button" class="ghost-btn icon-only" id="rd-ch-next" ${nextCh ? '' : 'disabled'} title="下一章 (→)" aria-label="下一章">›</button>
            </div>
            <div class="subbar-group">
              ${
                origOnlyView
                  ? `<span class="badge badge-仅原文">原文阅读 · ${esc(book.language)}</span>`
                  : `<div class="seg-toggle" role="group" aria-label="阅读模式">
                      <button type="button" class="${mode === 'pure' ? 'active' : ''}" id="rd-mode-pure" aria-pressed="${mode === 'pure'}">纯译文</button>
                      <button type="button" class="${mode === 'bilingual' ? 'active' : ''}" id="rd-mode-bi" aria-pressed="${mode === 'bilingual'}">双语对照</button>
                    </div>`
              }
              <div class="rd-settings-wrap">
                <button type="button" class="ghost-btn" id="rd-settings-btn" aria-haspopup="true" aria-expanded="false" title="排版设置"><span class="rd-aa">Aa</span><span class="ghost-btn-label">排版</span></button>
                <div class="rd-settings-pop" id="rd-settings-pop" hidden>
                  <div class="rd-set-row">
                    <span class="rd-set-label">字号</span>
                    <div class="rd-stepper">
                      <button type="button" class="ghost-btn icon-only" id="rd-font-dec" aria-label="缩小字号">A−</button>
                      <span class="rd-set-val" id="rd-font-val"></span>
                      <button type="button" class="ghost-btn icon-only" id="rd-font-inc" aria-label="增大字号">A+</button>
                    </div>
                  </div>
                  <div class="rd-set-row">
                    <span class="rd-set-label">版心宽度</span>
                    <div class="rd-stepper">
                      <button type="button" class="ghost-btn icon-only" id="rd-margin-inc" aria-label="收窄版心">−</button>
                      <span class="rd-set-val" id="rd-margin-val"></span>
                      <button type="button" class="ghost-btn icon-only" id="rd-margin-dec" aria-label="加宽版心">+</button>
                    </div>
                  </div>
                  <div class="rd-set-row">
                    <span class="rd-set-label">行距</span>
                    <div class="rd-stepper">
                      <button type="button" class="ghost-btn icon-only" id="rd-line-dec" aria-label="减小行距">−</button>
                      <span class="rd-set-val" id="rd-line-val"></span>
                      <button type="button" class="ghost-btn icon-only" id="rd-line-inc" aria-label="增大行距">+</button>
                    </div>
                  </div>
                  <div class="rd-set-row">
                    <span class="rd-set-label">底色</span>
                    <div class="rd-theme-swatches">
                      ${READER_THEMES.map(([k, label]) => `<button type="button" class="rd-swatch rd-swatch-${k}" data-reader-theme-btn="${k}" title="${label}">${label}</button>`).join('')}
                    </div>
                  </div>
                </div>
              </div>
              <span class="subbar-sep"></span>
              <a class="ghost-btn accent" href="#/workbench/${encodeURIComponent(book.slug)}/${chapter.id}" title="在翻译工作台中校译本章">${origOnlyView ? '翻译本章' : '校译本章'} →</a>
            </div>
          </div>
          <div class="rd-progress-track" aria-hidden="true"><span class="rd-progress" id="rd-progress"></span></div>
        </div>

        <article
          id="rd-body"
          class="reader-body ${!origOnlyView && mode === 'bilingual' ? 'bilingual' : ''}"
          style="--reader-font:${fontSize}px;--reader-chars:${chars};--reader-pad-em:${padEm};--reader-lh:${lh}"
        >
          <header class="reader-chapter-head">
            <div class="reader-kicker">
              <span>${esc(book.title)}</span>
              <span class="dot-sep"></span>
              <span>第 ${chapter.chapter_index} 章</span>
            </div>
            <h1>${esc(chapter.title)}</h1>
            <div class="reader-byline">${esc(book.author)}${origOnlyView ? ` · ${esc(book.language)}原著` : ''} · ${total} 段${pageCount > 1 ? ` · 第 ${pageNo}/${pageCount} 页` : ''}</div>
            <div class="reader-fleuron" aria-hidden="true">❦</div>
          </header>

          ${
            paragraphs.length
              ? paragraphs
                  .map((p) => {
                    const hasTrans = String(p.current_translation || '').trim().length > 0;
                    const renderedTrans = hasTrans
                      ? renderTranslationWithAnnotations(p.current_translation, glossary, p.annotations || [], p.id)
                      : '';
                    const hoverTools = hasTrans
                      ? `
                <div class="reader-para-hover-actions">
                  <a class="reader-micro-btn" href="#/workbench/${encodeURIComponent(book.slug)}/${chapter.id}?para=${p.id}">校译</a>
                  <button type="button" class="reader-micro-btn" data-errata-para="${p.id}">勘误</button>
                </div>`
                      : '';

                    if (origOnlyView) {
                      return `
                <div class="reader-para reader-orig-only" id="rd-p-${p.id}">
                  <div class="reader-orig-text">${esc(p.original_text)}</div>
                </div>`;
                    }

                    if (mode === 'bilingual') {
                      return `
                  <div class="reader-pair" id="rd-p-${p.id}">
                    <div class="reader-orig">${esc(p.original_text)}</div>
                    <div class="reader-trans">${hasTrans ? renderedTrans : `<span class="wb-untranslated-hint">（暂未翻译）</span>`}</div>
                    ${hoverTools}
                  </div>`;
                    }
                    return `
                <div class="reader-para" id="rd-p-${p.id}">
                  <div class="reader-trans">${hasTrans ? renderedTrans : `<span class="reader-orig-text">${esc(p.original_text)}</span>`}</div>
                  ${hoverTools}
                </div>`;
                  })
                  .join('')
              : `
                <div class="empty-state">
                  <div class="empty-title">${state.user ? '本章节尚未导入云端正文段落' : '本章节尚无已定稿译文'}</div>
                  <p class="empty-desc">
                    ${
                      state.user && state.user.role === 'admin'
                        ? '当前云端仅导入了部分试点样板章节。你可以前往「编辑 / 治理台 → 书目版权与上架」一键导入全量书库，导入后即可阅读全部章节。'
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

          ${
            pageCount > 1
              ? `<div class="reader-pager">
                  <button class="btn btn-sm" id="rd-prev-page" ${offset > 0 ? '' : 'disabled'}>← 上一页</button>
                  <span class="reader-pager-info">第 ${pageNo} / ${pageCount} 页</span>
                  <button class="btn btn-sm" id="rd-next-page" ${offset + limit < total ? '' : 'disabled'}>下一页 →</button>
                </div>`
              : ''
          }

          <nav class="reader-chapter-nav" aria-label="章节导航">
            ${
              prevCh
                ? `<a class="reader-nav-card prev" href="#/read/${encodeURIComponent(book.slug)}/${prevCh.id}">
                    <span class="reader-nav-dir">← 上一章</span>
                    <span class="reader-nav-title">${prevCh.chapter_index}. ${esc(prevCh.title)}</span>
                  </a>`
                : `<span class="reader-nav-card is-empty"><span class="reader-nav-dir">已是第一章</span></span>`
            }
            ${
              nextCh
                ? `<a class="reader-nav-card next" href="#/read/${encodeURIComponent(book.slug)}/${nextCh.id}">
                    <span class="reader-nav-dir">下一章 →</span>
                    <span class="reader-nav-title">${nextCh.chapter_index}. ${esc(nextCh.title)}</span>
                  </a>`
                : `<a class="reader-nav-card next is-end" href="#/book/${encodeURIComponent(book.slug)}">
                    <span class="reader-nav-dir">全书完</span>
                    <span class="reader-nav-title">返回书目与目录</span>
                  </a>`
            }
          </nav>
        </article>
      </div>
    `;

    // Event bindings
    const rdBack = document.getElementById('rd-back-book');
    if (rdBack) {
      rdBack.onclick = async (ev) => {
        ev.preventDefault();
        const href = rdBack.getAttribute('href');
        await beginRouteVeil('#080809');
        location.hash = href;
      };
    }
    document.getElementById('rd-chapter').onchange = (e) => {
      location.hash = `#/read/${encodeURIComponent(book.slug)}/${e.target.value}`;
    };
    const goCh = (ch) => {
      if (ch) location.hash = `#/read/${encodeURIComponent(book.slug)}/${ch.id}`;
    };
    document.getElementById('rd-ch-prev').onclick = () => goCh(prevCh);
    document.getElementById('rd-ch-next').onclick = () => goCh(nextCh);

    const setMode = (m) => {
      if (mode === m) return;
      mode = m;
      localStorage.setItem('reader_mode', mode);
      const y = scrollY;
      loadAndDraw().then(() => scrollTo(0, y));
    };
    const pureBtn = document.getElementById('rd-mode-pure');
    if (pureBtn) pureBtn.onclick = () => setMode('pure');
    const biBtn = document.getElementById('rd-mode-bi');
    if (biBtn) biBtn.onclick = () => setMode('bilingual');

    settingsOpen = false;
    document.getElementById('rd-settings-btn').onclick = () => toggleSettings();
    const step = (id, fn) => {
      const el = document.getElementById(id);
      if (el) el.onclick = () => { fn(); applyReaderLayout(); };
    };
    step('rd-margin-dec', () => {
      marginLevel = Math.max(1, marginLevel - 1);
      localStorage.setItem('reader_margin', String(marginLevel));
    });
    step('rd-margin-inc', () => {
      marginLevel = Math.min(7, marginLevel + 1);
      localStorage.setItem('reader_margin', String(marginLevel));
    });
    step('rd-font-dec', () => {
      fontSize = Math.max(15, +(fontSize - 1).toFixed(1));
      localStorage.setItem('reader_font', String(fontSize));
    });
    step('rd-font-inc', () => {
      fontSize = Math.min(28, +(fontSize + 1).toFixed(1));
      localStorage.setItem('reader_font', String(fontSize));
    });
    step('rd-line-dec', () => {
      lineLevel = Math.max(1, lineLevel - 1);
      localStorage.setItem('reader_line', String(lineLevel));
    });
    step('rd-line-inc', () => {
      lineLevel = Math.min(3, lineLevel + 1);
      localStorage.setItem('reader_line', String(lineLevel));
    });
    document.querySelectorAll('[data-reader-theme-btn]').forEach((b) => {
      b.onclick = () => {
        theme = b.dataset.readerThemeBtn;
        localStorage.setItem('reader_theme', theme);
        applyReaderLayout();
      };
    });
    applyReaderLayout();
    onScroll();

    const prevBtn = document.getElementById('rd-prev-page');
    if (prevBtn) prevBtn.onclick = () => { offset = Math.max(0, offset - limit); loadAndDraw(); window.scrollTo(0, 0); };
    const nextBtn = document.getElementById('rd-next-page');
    if (nextBtn) nextBtn.onclick = () => { offset += limit; loadAndDraw(); window.scrollTo(0, 0); };

    // Delegated clicks: glossary terms, footnote refs, errata
    const paraMap = new Map(paragraphs.map((p) => [String(p.id), p]));
    const body = document.getElementById('rd-body');
    body.addEventListener('click', (ev) => {
      const term = ev.target.closest('.term-highlight');
      if (term) {
        const t = glossaryById.get(term.dataset.termId);
        if (!t) return;
        openDrawer(
          `术语释义 · ${t.standard_translation}`,
          `
            <div class="wb-clean-item">
              <div class="flex-between mb-8">
                <span class="badge badge-neutral">${esc(t.category)}</span>
                <span class="badge ${t.is_locked ? 'badge-已定稿' : 'badge-术语待定'}">${t.is_locked ? '已锁定标准译名' : '待定术语'}</span>
              </div>
              <div class="term-card-orig">${esc(t.original_term)}</div>
              <div class="term-card-std">标准译名：${esc(t.standard_translation)}</div>
              <p class="term-card-body">${esc(t.rationale || '暂无额外学术辨析说明。')}</p>
            </div>
            <div class="mt-12">
              <a class="btn btn-sm" href="#/glossary/${encodeURIComponent(book.slug)}">查看全书术语表 →</a>
            </div>
          `
        );
        return;
      }
      const ref = ev.target.closest('.note-ref');
      if (ref) {
        const p = paraMap.get(ref.dataset.paraId);
        const a = p?.annotations?.[Number(ref.dataset.annotIdx)];
        if (!a) return;
        const typeLabel = a.note_type === 'original_note' ? '原著脚注' : a.note_type === 'allusion' ? '典故背景注' : '译注';
        openDrawer(
          `${typeLabel} · ${a.term_phrase}`,
          `
            <div class="wb-clean-item">
              <div class="term-card-orig" style="font-size:16px">${esc(a.term_phrase)}</div>
              <p class="term-card-body font-serif" style="font-size:15px;line-height:1.9">${esc(a.content)}</p>
              <div class="text-sm text-muted mt-12">整理：${esc(a.author_name || '编辑部')}</div>
            </div>
          `
        );
        return;
      }
      const errBtn = ev.target.closest('[data-errata-para]');
      if (errBtn) openErrataModal(paraMap.get(errBtn.dataset.errataPara));
    });
  }

  function openErrataModal(p) {
    if (!p) return;
    const close = openModal(
      `发起勘误 · 第 ${p.para_index} 段`,
      `
        <blockquote class="quote-excerpt">${esc(p.current_translation.slice(0, 180))}${p.current_translation.length > 180 ? '…' : ''}</blockquote>
        <form id="errata-form" class="form-stack">
          <div class="field">
            <label>勘误类型</label>
            <select class="select" name="issue_type">
              <option value="译文勘误">译文误译/漏译勘误</option>
              <option value="术语与译注勘误">术语一致性与译注勘误</option>
              <option value="标点与句读微调">标点、错别字与句读微调</option>
            </select>
          </div>
          <div class="field">
            <label>问题描述</label>
            <textarea class="textarea" name="description" rows="3" required placeholder="请简述问题及依据…"></textarea>
          </div>
          <div class="field">
            <label>建议修改（选填）</label>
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
  }

  await loadAndDraw();
  const rdBody = document.getElementById('rd-body');
  if (rdBody) rdBody.classList.add('is-reader-entering');
  finishRouteVeil();
}
