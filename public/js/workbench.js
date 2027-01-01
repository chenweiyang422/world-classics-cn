import {
  api,
  esc,
  state,
  statusBadge,
  renderDiffHtml,
  formatTime,
  toast,
  highlightGlossaryTerms,
  openDrawer,
  openModal,
  loadingHtml,
  isTypingTarget,
} from './api.js';
import { syncChapterShardToCloud } from './supabaseAdapter.js';

const ALL_STATUSES = ['待初校', '术语待定', '已初校', '争议中', '已定稿'];
// Progress bar order: most finished first
const PROGRESS_ORDER = ['已定稿', '已初校', '争议中', '术语待定', '待初校'];
const REASON_CATEGORIES = [
  '修正误译',
  '补全漏译',
  '统一术语',
  '优化现代汉语语体',
  '保留修辞/韵律',
  '补充/修订译注',
];
const DIFFICULTY_TYPES = ['疑难句译法', '核心术语', '语体与修辞', '典故考据', '底本异文'];

// ---- Local draft autosave: unsent edits survive navigation, refresh and accidental Esc ----
const DRAFT_PREFIX = 'wb_draft_';
function readDraft(pid) {
  try {
    const raw = localStorage.getItem(DRAFT_PREFIX + pid);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
function writeDraft(pid, text, base) {
  try {
    if (!String(text || '').trim() || text === base) localStorage.removeItem(DRAFT_PREFIX + pid);
    else localStorage.setItem(DRAFT_PREFIX + pid, JSON.stringify({ text, base, t: Date.now() }));
  } catch {
    // storage full / private mode — ignore
  }
}
function clearDraft(pid) {
  try {
    localStorage.removeItem(DRAFT_PREFIX + pid);
  } catch {
    // ignore
  }
}
function countChars(text) {
  return String(text || '').replace(/\s+/g, '').length;
}
function countWords(text) {
  const t = String(text || '').trim();
  if (!t) return 0;
  const cjk = (t.match(/[\u3400-\u9fff]/g) || []).length;
  const words = (t.replace(/[\u3400-\u9fff]/g, ' ').match(/[^\s]+/g) || []).length;
  return cjk + words;
}

export async function renderWorkbench(root, slug, chapterId, queryParams) {
  root.innerHTML = loadingHtml('正在加载翻译工作台…');

  let statusFilter = queryParams.get('status') || '';
  let searchQ = '';
  let showAiCompare = false;
  let wbFontSize = Number(localStorage.getItem('wb_font') || 18);
  let autoAdvance = localStorage.getItem('wb_auto_next') !== '0';
  let offset = 0;
  const limit = 50;

  // Only open inline editor automatically when navigated via ?para=ID; otherwise keep pure clean dual-column view
  let editingParaId = queryParams.get('para') ? Number(queryParams.get('para')) : null;
  let editingDetail = null;
  let focusedParaId = null;
  const detailCache = new Map();

  let activeDrawerParaId = null;
  let activeDrawerTab = 'proposals'; // 'proposals' | 'history' | 'notes' | 'status'
  let chapterData = null;
  let shellMounted = false;
  let lastBookSlug = null;
  let lastChapterId = null;

  const isEditor = () => state.user && (state.user.role === 'reviewer' || state.user.role === 'admin');
  const canContribute = () => state.user && ['contributor', 'reviewer', 'admin'].includes(state.user.role);

  function autoSizeTextarea(el) {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(120, el.scrollHeight)}px`;
  }

  async function fetchParaDetail(paraId, force = false) {
    if (!force && detailCache.has(paraId)) return detailCache.get(paraId);
    const detail = await api(`/api/paragraphs/${paraId}/detail`);
    detailCache.set(paraId, detail);
    return detail;
  }

  function findPara(pid) {
    return chapterData?.paragraphs.find((p) => p.id === pid) || null;
  }

  async function loadChapter({ scrollToTarget = false } = {}) {
    const qs = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (statusFilter) qs.set('status', statusFilter);
    if (searchQ) qs.set('q', searchQ);
    chapterData = await api(`/api/chapters/${chapterId}/paragraphs?${qs.toString()}`);
    detailCache.clear();

    if (editingParaId && !chapterData.paragraphs.some((p) => p.id === editingParaId)) {
      try {
        const d = await fetchParaDetail(editingParaId, true);
        if (d.paragraph && d.paragraph.chapter_id === Number(chapterId) && !statusFilter && !searchQ) {
          const targetOffset = Math.floor((d.paragraph.para_index - 1) / limit) * limit;
          if (targetOffset !== offset) {
            offset = targetOffset;
            const qs2 = new URLSearchParams({ limit: String(limit), offset: String(offset) });
            chapterData = await api(`/api/chapters/${chapterId}/paragraphs?${qs2.toString()}`);
          }
        }
      } catch {
        editingParaId = null;
      }
    }

    if (editingParaId && chapterData.paragraphs.some((p) => p.id === editingParaId)) {
      try {
        editingDetail = await fetchParaDetail(editingParaId, true);
      } catch {
        editingDetail = null;
        editingParaId = null;
      }
    } else {
      editingDetail = null;
      editingParaId = null;
    }

    if (!shellMounted || lastBookSlug !== chapterData.book.slug || lastChapterId !== chapterData.chapter.id) {
      mountShell();
    } else {
      syncToolbarState();
      renderHead();
      renderStream();
    }

    if (scrollToTarget && editingParaId) scrollRowIntoView(editingParaId);

    // Keep open drawer synchronized after any mutation
    if (activeDrawerParaId && document.getElementById('drawer-root')?.children.length) {
      await openParaDrawer(activeDrawerParaId, activeDrawerTab, true);
    } else {
      activeDrawerParaId = null;
    }
  }

  function scrollRowIntoView(pid, block = 'center') {
    const rowEl = document.getElementById(`wb-row-${pid}`);
    if (rowEl) rowEl.scrollIntoView({ behavior: 'smooth', block });
  }

  function syncToolbarState() {
    const aiBtn = document.getElementById('wb-toggle-ai');
    if (aiBtn) {
      const hasAnyAiDraft = chapterData.paragraphs.some((p) => String(p.ai_draft || '').trim().length > 0);
      aiBtn.style.display = hasAnyAiDraft ? '' : 'none';
      aiBtn.classList.toggle('active', showAiCompare);
      aiBtn.setAttribute('aria-pressed', showAiCompare ? 'true' : 'false');
    }
    const autoBtn = document.getElementById('wb-auto-next');
    if (autoBtn) {
      autoBtn.classList.toggle('active', autoAdvance);
      autoBtn.setAttribute('aria-pressed', autoAdvance ? 'true' : 'false');
    }
  }

  function getChapterStats() {
    const { paragraphs, total } = chapterData;
    let counts = chapterData.statusCounts;
    let chapterTotal = chapterData.chapterTotal;
    let translated = chapterData.translatedCount;
    if (!counts) {
      // Local server fallback: derive from the current page when no filter is active
      counts = {};
      for (const p of paragraphs) counts[p.status] = (counts[p.status] || 0) + 1;
      chapterTotal = statusFilter || searchQ ? null : total;
      translated = paragraphs.filter((p) => String(p.current_translation || '').trim()).length;
    }
    return { counts, chapterTotal: chapterTotal ?? total, translated };
  }

  function renderHead() {
    const head = document.getElementById('wb-head');
    if (!head || !chapterData) return;
    const { book, chapter, chapters, total } = chapterData;
    const { counts, chapterTotal, translated } = getChapterStats();
    const denom = Math.max(1, chapterTotal);
    const finalized = counts['已定稿'] || 0;
    const curIdx = chapters.findIndex((c) => c.id === chapter.id);

    head.innerHTML = `
      <div class="wb-head-inner">
        <div class="wb-head-title">
          <div class="wb-kicker">
            <span>第 ${chapter.chapter_index} 章${chapters.length ? ` / 共 ${chapters.length} 章` : ''}</span>
            <span class="dot-sep"></span>
            <span>${esc(book.language || '原文')} → 现代汉语</span>
          </div>
          <h1 class="wb-title">${esc(chapter.title)}</h1>
        </div>
        <div class="wb-progress" title="本章段落审校进度">
          <div class="wb-progress-bar" role="img" aria-label="本章进度：已定稿 ${finalized} / ${chapterTotal}">
            ${PROGRESS_ORDER.map((st) => {
              const n = counts[st] || 0;
              return n ? `<span class="seg st-${esc(st)}" style="width:${((n / denom) * 100).toFixed(2)}%"></span>` : '';
            }).join('')}
          </div>
          <div class="wb-progress-legend">
            <span><strong>${translated ?? '—'}</strong> / ${chapterTotal} 段已有译文</span>
            <span class="dot-sep"></span>
            <span>已定稿 <strong>${finalized}</strong>（${Math.round((finalized / denom) * 100)}%）</span>
          </div>
        </div>
      </div>
      <div class="wb-chips" role="toolbar" aria-label="按状态筛选段落">
        <button type="button" class="chip ${!statusFilter ? 'active' : ''}" data-status-chip="">全部 <span class="chip-count">${chapterTotal}</span></button>
        ${ALL_STATUSES.map((st) => {
          const n = counts[st] || 0;
          if (!n && statusFilter !== st) return '';
          return `<button type="button" class="chip ${statusFilter === st ? 'active' : ''}" data-status-chip="${esc(st)}"><span class="status-dot dot-${esc(st)}"></span>${esc(st)} <span class="chip-count">${n}</span></button>`;
        }).join('')}
        ${searchQ ? `<span class="chip chip-ghost">检索「${esc(searchQ)}」 · ${total} 段</span>` : ''}
        <span class="wb-chips-spacer"></span>
        ${curIdx >= 0 ? `<span class="wb-chips-hint">按 <kbd>J</kbd>/<kbd>K</kbd> 切换段落，<kbd>Enter</kbd> 开始校译</span>` : ''}
      </div>
    `;

    head.querySelectorAll('[data-status-chip]').forEach((btn) => {
      btn.onclick = () => {
        statusFilter = btn.dataset.statusChip;
        offset = 0;
        loadChapter();
      };
    });
  }

  function openHelpModal() {
    openModal(
      '键盘快捷键',
      `
        <dl class="kbd-list">
          <dt><kbd>J</kbd> / <kbd>K</kbd></dt><dd>下一段 / 上一段（浏览模式）</dd>
          <dt><kbd>Enter</kbd></dt><dd>校译当前选中段落</dd>
          <dt><kbd>/</kbd></dt><dd>聚焦段落检索</dd>
          <dt><kbd>⌘</kbd>/<kbd>Ctrl</kbd> + <kbd>Enter</kbd></dt><dd>提交本段译文（开启「连续校译」时自动进入下一段）</dd>
          <dt><kbd>Alt</kbd> + <kbd>↓</kbd> / <kbd>↑</kbd></dt><dd>编辑中直接跳到下一段 / 上一段（草稿自动保留）</dd>
          <dt><kbd>Esc</kbd></dt><dd>退出编辑（未提交内容自动存为本地草稿）</dd>
          <dt><kbd>?</kbd></dt><dd>打开本帮助</dd>
        </dl>
      `,
      { modalClass: 'modal-sm' }
    );
  }

  function mountShell() {
    const { book, chapter, chapters, paragraphs } = chapterData;
    const hasAnyAiDraft = paragraphs.some((p) => String(p.ai_draft || '').trim().length > 0);
    const curIdx = chapters.findIndex((c) => c.id === chapter.id);
    const prevCh = curIdx > 0 ? chapters[curIdx - 1] : null;
    const nextCh = curIdx >= 0 && curIdx < chapters.length - 1 ? chapters[curIdx + 1] : null;
    shellMounted = true;
    lastBookSlug = book.slug;
    lastChapterId = chapter.id;

    root.innerHTML = `
      <div class="wb-shell" id="wb-shell" style="--wb-font-size:${wbFontSize}px">
        <div class="subbar">
          <div class="subbar-inner">
            <div class="subbar-group subbar-group-main">
              <a class="ghost-btn" href="#/book/${encodeURIComponent(book.slug)}" title="返回书目"><span aria-hidden="true">←</span><span class="ghost-btn-label">${esc(book.title)}</span></a>
              <span class="subbar-sep"></span>
              <button type="button" class="ghost-btn icon-only" id="wb-ch-prev" ${prevCh ? '' : 'disabled'} title="上一章" aria-label="上一章">‹</button>
              <select class="ghost-select" id="wb-chapter-sel" aria-label="选择章节">
                ${chapters.map((c) => `<option value="${c.id}" ${c.id === chapter.id ? 'selected' : ''}>${c.chapter_index}. ${esc(c.title)}</option>`).join('')}
              </select>
              <button type="button" class="ghost-btn icon-only" id="wb-ch-next" ${nextCh ? '' : 'disabled'} title="下一章" aria-label="下一章">›</button>
            </div>
            <div class="subbar-group">
              <label class="subbar-search" title="检索原文或译文 ( / )">
                <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10.5 10.5L14 14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
                <input type="search" id="wb-search" placeholder="检索原文或译文…" value="${esc(searchQ)}" />
              </label>
              <span class="ghost-seg" title="调节工作台字号">
                <button type="button" class="ghost-btn" id="wb-font-dec" aria-label="缩小字号">A−</button>
                <button type="button" class="ghost-btn" id="wb-font-inc" aria-label="放大字号">A+</button>
              </span>
              <button type="button" class="ghost-btn ${showAiCompare ? 'active' : ''}" id="wb-toggle-ai" style="${hasAnyAiDraft ? '' : 'display:none'}" title="在译文栏中显示与 AI 初译草稿的差异">AI 对比</button>
              <button type="button" class="ghost-btn ${autoAdvance ? 'active' : ''}" id="wb-auto-next" title="提交后自动进入下一段继续校译">连续校译</button>
              <span class="subbar-sep"></span>
              <a class="ghost-btn" href="#/glossary/${encodeURIComponent(book.slug)}">术语表</a>
              <a class="ghost-btn" href="#/read/${encodeURIComponent(book.slug)}/${chapter.id}">阅读</a>
              <button type="button" class="ghost-btn icon-only" id="wb-help" title="键盘快捷键 ( ? )" aria-label="键盘快捷键">?</button>
            </div>
          </div>
        </div>

        <header class="wb-head" id="wb-head"></header>

        <div class="wb-layout">
          <section class="wb-stream" id="wb-stream" aria-label="原文与译文对照"></section>
        </div>
      </div>
    `;

    document.getElementById('wb-chapter-sel').onchange = (e) => {
      location.hash = `#/workbench/${encodeURIComponent(book.slug)}/${e.target.value}`;
    };
    const goCh = (ch) => {
      if (ch) location.hash = `#/workbench/${encodeURIComponent(book.slug)}/${ch.id}`;
    };
    document.getElementById('wb-ch-prev').onclick = () => goCh(prevCh);
    document.getElementById('wb-ch-next').onclick = () => goCh(nextCh);

    let searchTimer;
    document.getElementById('wb-search').oninput = (e) => {
      searchQ = e.target.value.trim();
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        offset = 0;
        loadChapter();
      }, 220);
    };
    const applyFontSize = (next) => {
      wbFontSize = Math.max(15, Math.min(25, Math.round(next * 2) / 2));
      localStorage.setItem('wb_font', String(wbFontSize));
      const shell = document.getElementById('wb-shell');
      if (shell) shell.style.setProperty('--wb-font-size', `${wbFontSize}px`);
      const ta = document.getElementById('prop-text');
      if (ta) autoSizeTextarea(ta);
    };
    document.getElementById('wb-font-dec').onclick = () => applyFontSize(wbFontSize - 1);
    document.getElementById('wb-font-inc').onclick = () => applyFontSize(wbFontSize + 1);

    document.getElementById('wb-toggle-ai').onclick = () => {
      showAiCompare = !showAiCompare;
      syncToolbarState();
      renderStream();
    };
    document.getElementById('wb-auto-next').onclick = () => {
      autoAdvance = !autoAdvance;
      localStorage.setItem('wb_auto_next', autoAdvance ? '1' : '0');
      syncToolbarState();
      toast(autoAdvance ? '已开启连续校译：提交后自动进入下一段' : '已关闭连续校译');
    };
    document.getElementById('wb-help').onclick = openHelpModal;

    bindStreamDelegation(document.getElementById('wb-stream'));
    renderHead();
    renderStream();
  }

  function renderInlineEditorHtml(p, detail) {
    const proposals = detail?.proposals || [];
    const versions = detail?.versions || [];
    const comments = detail?.comments || [];
    const annotations = detail?.annotations || [];
    const errata = detail?.errata || [];
    const glossaryWarnings = detail?.glossaryWarnings || [];
    const pendingCount = proposals.filter((x) => x.status === 'pending_discussion' || x.status === 'risk_hold').length;
    const notesCount = comments.length + annotations.length;
    const lockedForContributor = p.status === '已定稿' && state.user && state.user.role === 'contributor';
    const isFirstTrans = !String(p.current_translation || '').trim();
    const draft = readDraft(p.id);
    const useDraft = draft && draft.text && draft.text !== p.current_translation;
    const initialText = useDraft ? draft.text : p.current_translation || '';
    const hasAi = String(p.ai_draft || '').trim() && p.ai_draft !== p.current_translation;

    let bodyHtml = '';
    if (!detail) {
      bodyHtml = `<div class="wb-subtle-empty">正在打开编辑区…</div>`;
    } else if (p._static) {
      bodyHtml = `
        <div class="wb-inline-editor wb-inline-note">
          <div class="wb-note-title">本章当前为原著只读预览</div>
          <p class="wb-note-text">
            ${
              state.user?.role === 'admin'
                ? '本章节原文已就绪，点击下方按钮即可一键写入云端数据库并开放直接校译。'
                : '本章节原文已开放阅读，正在等待管理员激活云端数据库后提交首译或修订。'
            }
          </p>
          ${
            state.user?.role === 'admin'
              ? `<button type="button" class="btn btn-primary btn-sm" id="wb-activate-chapter-btn">激活本章云端校译</button>`
              : ''
          }
        </div>`;
    } else if (!canContribute()) {
      const hasTrans = String(p.current_translation || '').trim().length > 0;
      bodyHtml = `
        <div class="mb-8">${hasTrans ? esc(p.current_translation) : '<span class="wb-untranslated-hint">（暂未翻译）</span>'}</div>
        <div class="wb-inline-note-line">登录后即可在此直接修改译文或参与讨论。<button type="button" class="link-btn" data-open-login>登录 / 注册</button></div>
      `;
    } else if (lockedForContributor) {
      bodyHtml = `
        <div class="mb-8">${esc(p.current_translation)}</div>
        <div class="wb-inline-note-line">本段已定稿锁定；如有微瑕，可在「讨论与历史 → 状态」中提交勘误工单。</div>
      `;
    } else {
      bodyHtml = `
        ${state.user.is_throttled ? `<div class="alert alert-danger text-sm">当前账号处于风控限流期，提交将进入编辑待审队列。</div>` : ''}
        ${
          useDraft
            ? `<div class="wb-draft-note" id="wb-draft-note">
                <span>已恢复本段未提交的本地草稿${draft.t ? `（${new Date(draft.t).toLocaleString('zh-CN', { hour12: false }).slice(0, 16)}）` : ''}</span>
                <button type="button" class="link-btn" id="prop-discard-draft">放弃草稿</button>
              </div>`
            : ''
        }
        <div class="wb-inline-editor">
          <div class="wb-editor-tools">
            <span class="wb-editor-label">${isFirstTrans ? '撰写首译' : '修订译文'}</span>
            <span class="wb-editor-tools-spacer"></span>
            ${hasAi ? `<button type="button" class="wb-tool-btn" id="prop-insert-ai" title="用 AI 初译草稿替换编辑框内容">填入 AI 初译</button>` : ''}
            ${!isFirstTrans ? `<button type="button" class="wb-tool-btn" id="prop-reset" title="还原为当前正式译文">还原</button>` : ''}
            <span class="wb-char-count" id="prop-count">${countChars(initialText)} 字</span>
          </div>
          <textarea class="wb-editor-textarea" id="prop-text" spellcheck="false" placeholder="${isFirstTrans ? '对照左侧原文，直接撰写首版中文译文…' : '在此直接修改译文…'}">${esc(initialText)}</textarea>
          <div id="prop-live-check"></div>

          <div class="wb-editor-controls">
            <select class="select" id="prop-reason" aria-label="修改类型">
              ${REASON_CATEGORIES.map((rc) => `<option value="${esc(rc)}">${esc(rc)}</option>`).join('')}
            </select>
            <input type="text" class="input" id="prop-note" placeholder="${isFirstTrans ? '首译说明或术语备注（选填）' : '修改依据（大幅改动建议 ≥ 8 字）'}" />
          </div>

          ${
            !state.user.agreed_license
              ? `<label class="wb-license">
                  <input type="checkbox" id="prop-license" />
                  <span>同意 <strong>CC BY-SA 4.0</strong> 开放共享协议</span>
                </label>`
              : ''
          }

          <div class="wb-editor-foot">
            <span class="wb-kbd-hint"><kbd>⌘</kbd><kbd>↵</kbd> 提交 · <kbd>⌥</kbd><kbd>↓</kbd> 下一段 · <kbd>Esc</kbd> 退出</span>
            <div class="flex-row" style="gap:6px">
              <button type="button" class="btn btn-sm btn-quiet" id="prop-cancel-btn">取消</button>
              <button type="button" class="btn btn-primary btn-sm" id="prop-submit-btn">${isFirstTrans ? '提交首译' : '提交修订'}${autoAdvance ? ' · 下一段' : ''}</button>
            </div>
          </div>
        </div>
      `;
    }

    return `
      <div class="wb-inline-head">
        <div class="wb-inline-meta">
          <span class="wb-para-tag">§${p.para_index}${p.anchor ? ' · ' + esc(p.anchor) : ''}</span>
          ${statusBadge(p.status)}
          <span class="wb-ver-tag">v${p.current_version}</span>
        </div>
        <div class="wb-inline-tools">
          <button type="button" class="wb-action-btn" data-open-diff="${p.id}" title="将本段疑难处上传至难点征集广场">上传难点</button>
          <button type="button" class="wb-action-btn ${pendingCount ? 'has-badge' : ''}" data-open-drawer="${p.id}" data-drawer-tab="proposals" title="查看社区修订建议与审核">
            修订${pendingCount ? `<span class="wb-action-count">${pendingCount}</span>` : ''}
          </button>
          <button type="button" class="wb-action-btn" data-open-drawer="${p.id}" data-drawer-tab="notes" title="查看典故译注与段落批注">
            批注${notesCount ? `<span class="wb-action-count muted">${notesCount}</span>` : ''}
          </button>
          <button type="button" class="wb-action-btn" data-open-drawer="${p.id}" data-drawer-tab="history" title="查看版本历史与 AI 对比">
            历史${versions.length ? `<span class="wb-action-count muted">${versions.length}</span>` : ''}
          </button>
          <button type="button" class="wb-action-btn" data-open-drawer="${p.id}" data-drawer-tab="status" title="切换审校状态或提交勘误">
            状态${errata.length ? `<span class="wb-action-count">${errata.length}</span>` : ''}
          </button>
          <button type="button" class="wb-action-btn icon-only" id="wb-exit-edit" title="退出编辑 (Esc)" aria-label="退出编辑">✕</button>
        </div>
      </div>

      ${
        glossaryWarnings.length
          ? `<div class="alert alert-warn text-sm">
              <strong>术语提醒：</strong>未检出 ${glossaryWarnings.map((w) => `<strong>${esc(w.standard_translation)}</strong>（${esc(w.original_term)}）`).join('、')}
            </div>`
          : ''
      }

      ${bodyHtml}

      ${
        pendingCount > 0
          ? `<div class="wb-inline-pending-strip">
              <span>本段有 <strong>${pendingCount}</strong> 条社区修订建议待处理</span>
              <button type="button" class="wb-action-btn primary-tint" data-open-drawer="${p.id}" data-drawer-tab="proposals">查看与审核 →</button>
            </div>`
          : ''
      }
    `;
  }

  function rowHtml(p) {
    const glossary = chapterData.glossary || [];
    const isEditing = p.id === editingParaId;
    const hasTrans = String(p.current_translation || '').trim().length > 0;
    const hasDraft = !isEditing && canContribute() && readDraft(p.id);
    const transHtml = !hasTrans
      ? `<span class="wb-untranslated-hint">暂未翻译 · 点击撰写首版译文</span>`
      : showAiCompare && p.ai_draft && p.current_translation !== p.ai_draft
        ? `<span class="diff-del">${esc(p.ai_draft)}</span><br><span class="diff-ins">${esc(p.current_translation)}</span>`
        : highlightGlossaryTerms(p.current_translation, glossary);
    const discussCount = (p.pending_proposals || 0) + (p.comment_count || 0);

    return `
      <article class="wb-row st-${esc(p.status)} ${isEditing ? 'editing' : ''} ${p.id === focusedParaId ? 'is-focused' : ''} ${hasTrans ? '' : 'is-empty'}" id="wb-row-${p.id}" data-para-id="${p.id}">
        <div class="wb-gutter" data-enter-edit="${p.id}" title="第 ${p.para_index} 段 · ${esc(p.status)} · v${p.current_version}">
          <span class="wb-gutter-num"><span class="status-dot dot-${esc(p.status)}"></span>${p.para_index}</span>
          ${p.anchor ? `<span class="wb-gutter-anchor">${esc(p.anchor)}</span>` : ''}
          ${hasDraft ? `<span class="wb-gutter-flag draft">草稿</span>` : ''}
          ${p.pending_proposals > 0 ? `<span class="wb-gutter-flag">${p.pending_proposals} 议</span>` : ''}
          ${p.risk_proposals > 0 && isEditor() ? `<span class="wb-gutter-flag danger">风控</span>` : ''}
        </div>

        <div class="wb-col-orig" data-enter-edit="${p.id}" lang="">${esc(p.original_text)}</div>

        <div class="wb-col-trans">
          ${
            isEditing
              ? renderInlineEditorHtml(p, editingDetail)
              : `<div class="wb-trans-view" data-enter-edit="${p.id}">${transHtml}</div>
                 <div class="wb-hover-actions">
                   <button type="button" class="wb-action-btn primary-tint" data-enter-edit="${p.id}">${hasTrans ? '修改' : '撰写译文'}</button>
                   <button type="button" class="wb-action-btn" data-open-diff="${p.id}">上传难点</button>
                   <button type="button" class="wb-action-btn ${p.pending_proposals > 0 ? 'has-badge' : ''}" data-open-drawer="${p.id}" data-drawer-tab="proposals">
                     讨论与历史${discussCount > 0 ? `<span class="wb-action-count">${discussCount}</span>` : ''}
                   </button>
                 </div>`
          }
        </div>
      </article>`;
  }

  function renderStream() {
    const stream = document.getElementById('wb-stream');
    if (!stream || !chapterData) return;
    const { book, total, paragraphs } = chapterData;
    const pageInfo = paragraphs.length ? `${offset + 1}–${Math.min(offset + paragraphs.length, total)} / ${total}` : `0 / ${total}`;

    stream.innerHTML = `
      <div class="wb-col-header">
        <div>§</div>
        <div>原文 · ${esc(book.language)}</div>
        <div class="flex-between">
          <span>译文 · 现代汉语</span>
          <span class="wb-col-page">${pageInfo}</span>
        </div>
      </div>

      ${
        paragraphs.length
          ? paragraphs.map(rowHtml).join('')
          : `<div class="empty-state">
              <div class="empty-title">当前筛选条件下暂无段落</div>
              <button type="button" class="btn btn-sm mt-12" id="wb-clear-filter">清除筛选</button>
            </div>`
      }

      ${
        total > limit
          ? `<div class="wb-pager">
              <span class="text-sm text-muted">第 ${offset + 1}–${Math.min(offset + paragraphs.length, total)} 段 / 共 ${total} 段</span>
              <div class="flex-row">
                <button class="btn btn-sm" id="wb-prev" ${offset > 0 ? '' : 'disabled'}>← 上一页</button>
                <button class="btn btn-sm" id="wb-next" ${offset + limit < total ? '' : 'disabled'}>下一页 →</button>
              </div>
            </div>`
          : ''
      }
    `;

    if (editingParaId) bindInlineEditorEvents();
  }

  // Replace a single row in place instead of re-rendering the whole page of 50 paragraphs
  function patchRow(pid) {
    const p = findPara(pid);
    const el = document.getElementById(`wb-row-${pid}`);
    if (!p || !el) return;
    el.outerHTML = rowHtml(p);
    if (pid === editingParaId) bindInlineEditorEvents();
  }

  function setFocused(pid, scroll = true) {
    const prev = focusedParaId;
    focusedParaId = pid;
    if (prev) document.getElementById(`wb-row-${prev}`)?.classList.remove('is-focused');
    const el = document.getElementById(`wb-row-${pid}`);
    if (el) {
      el.classList.add('is-focused');
      if (scroll) el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  function moveFocus(dir) {
    const list = chapterData?.paragraphs || [];
    if (!list.length) return;
    const base = focusedParaId ?? editingParaId;
    const idx = list.findIndex((p) => p.id === base);
    const next = idx < 0 ? list[dir > 0 ? 0 : list.length - 1] : list[Math.max(0, Math.min(list.length - 1, idx + dir))];
    if (next) setFocused(next.id);
  }

  async function editAdjacent(dir, fromId = editingParaId) {
    if (!chapterData) return;
    const list = chapterData.paragraphs;
    const idx = list.findIndex((p) => p.id === fromId);
    let target = idx >= 0 ? list[idx + dir] : null;
    if (!target) {
      if (dir > 0 && offset + limit < chapterData.total) {
        offset += limit;
        editingParaId = null;
        await loadChapter();
        target = chapterData.paragraphs[0];
      } else if (dir < 0 && offset > 0) {
        offset = Math.max(0, offset - limit);
        editingParaId = null;
        await loadChapter();
        target = chapterData.paragraphs[chapterData.paragraphs.length - 1];
      }
    }
    if (target) {
      setFocused(target.id, false);
      await enterInlineEdit(target.id);
      scrollRowIntoView(target.id);
    } else {
      exitInlineEdit();
      toast(dir > 0 ? '已是本章最后一段' : '已是本章第一段');
    }
  }

  function openTermDrawer(t) {
    activeDrawerParaId = null;
    openDrawer(
      `术语 · ${t.standard_translation}`,
      `<div class="wb-clean-item">
        <div class="flex-between mb-8">
          <span class="badge badge-neutral">${esc(t.category)}</span>
          <span class="badge ${t.is_locked ? 'badge-已定稿' : 'badge-术语待定'}">${t.is_locked ? '已锁定标准' : '待定'}</span>
        </div>
        <div class="term-card-orig">${esc(t.original_term)}</div>
        <div class="term-card-std">标准译名：${esc(t.standard_translation)}</div>
        <p class="term-card-body">${esc(t.rationale || '暂无额外学术辨析说明。')}</p>
      </div>
      <div class="mt-12"><a class="btn btn-sm" href="#/glossary/${encodeURIComponent(chapterData.book.slug)}">查看全书术语表 →</a></div>`
    );
  }

  // One delegated listener for the whole stream (rows are patched in place, so per-node
  // listeners would have to be re-attached on every edit).
  function bindStreamDelegation(stream) {
    stream.addEventListener('click', async (ev) => {
      const el = ev.target.closest('button, .term-highlight, [data-enter-edit]');
      if (!el || !stream.contains(el)) return;

      if (el.id === 'wb-prev' || el.id === 'wb-next') {
        offset = el.id === 'wb-prev' ? Math.max(0, offset - limit) : offset + limit;
        await loadChapter();
        document.getElementById('wb-head')?.scrollIntoView({ block: 'start' });
        return;
      }
      if (el.id === 'wb-clear-filter') {
        statusFilter = '';
        searchQ = '';
        const s = document.getElementById('wb-search');
        if (s) s.value = '';
        offset = 0;
        loadChapter();
        return;
      }
      if (el.id === 'wb-exit-edit' || el.id === 'prop-cancel-btn') {
        exitInlineEdit();
        return;
      }
      if (el.hasAttribute('data-open-login')) {
        document.getElementById('open-account-btn')?.click();
        return;
      }
      if (el.dataset.openDiff) {
        ev.stopPropagation();
        try {
          const detail = await fetchParaDetail(Number(el.dataset.openDiff));
          openDifficultyModal(detail.paragraph);
        } catch (err) {
          toast(err.message, 'error');
        }
        return;
      }
      if (el.dataset.openDrawer) {
        ev.stopPropagation();
        openParaDrawer(Number(el.dataset.openDrawer), el.dataset.drawerTab || 'proposals');
        return;
      }
      if (el.classList.contains('term-highlight')) {
        ev.stopPropagation();
        const t = (chapterData.glossary || []).find((g) => String(g.id) === el.dataset.termId);
        if (t) openTermDrawer(t);
        return;
      }
      if (el.dataset.enterEdit) {
        // Don't hijack text selection (e.g. copying a phrase from the original)
        if (String(window.getSelection?.() || '').trim()) return;
        const pid = Number(el.dataset.enterEdit);
        setFocused(pid, false);
        if (pid !== editingParaId) enterInlineEdit(pid);
      }
    });
  }

  async function enterInlineEdit(paraId) {
    const prev = editingParaId;
    editingParaId = paraId;
    editingDetail = detailCache.get(paraId) || null;
    if (prev && prev !== paraId) patchRow(prev);
    patchRow(paraId);
    if (editingDetail) focusEditor();
    try {
      const detail = await fetchParaDetail(paraId, true);
      if (editingParaId !== paraId) return;
      const ta = document.getElementById('prop-text');
      const hadFocus = ta && document.activeElement === ta;
      const typed = ta ? ta.value : null;
      editingDetail = detail;
      patchRow(paraId);
      const ta2 = document.getElementById('prop-text');
      if (ta2 && typed !== null && typed !== ta2.value && hadFocus) ta2.value = typed;
      focusEditor();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function focusEditor() {
    const ta = document.getElementById('prop-text');
    if (!ta) return;
    autoSizeTextarea(ta);
    if (document.activeElement !== ta) {
      ta.focus({ preventScroll: true });
      ta.setSelectionRange(ta.value.length, ta.value.length);
    }
  }

  function exitInlineEdit() {
    const prev = editingParaId;
    editingParaId = null;
    editingDetail = null;
    if (prev) {
      patchRow(prev);
      setFocused(prev, false);
    }
  }

  function bindInlineEditorEvents() {
    const p = editingDetail?.paragraph ? { ...findPara(editingParaId), ...editingDetail.paragraph } : null;
    if (!p) return;

    const actBtn = document.getElementById('wb-activate-chapter-btn');
    if (actBtn) {
      actBtn.onclick = async () => {
        actBtn.disabled = true;
        actBtn.textContent = '正在同步章节至云端数据库…';
        try {
          const res = await syncChapterShardToCloud(p.book_id, p.chapter_id, p.book_slug, p.chapter_index);
          toast(`已激活本章云端校译（同步 ${res.count} 段）`, 'success');
          if (res.chapterId && Number(res.chapterId) !== Number(chapterId)) {
            location.hash = `#/workbench/${encodeURIComponent(p.book_slug)}/${res.chapterId}`;
            return;
          }
          editingParaId = null;
          editingDetail = null;
          await loadChapter();
        } catch (err) {
          toast(err.message, 'error');
          actBtn.disabled = false;
          actBtn.textContent = '激活本章云端校译';
        }
      };
    }

    const textEl = document.getElementById('prop-text');
    const reasonSel = document.getElementById('prop-reason');
    const noteEl = document.getElementById('prop-note');
    const liveBox = document.getElementById('prop-live-check');
    const submitBtn = document.getElementById('prop-submit-btn');
    const countEl = document.getElementById('prop-count');

    if (!textEl) return;
    autoSizeTextarea(textEl);

    const baseText = p.current_translation || '';
    let selectedReason = reasonSel ? reasonSel.value : REASON_CATEGORIES[0];
    let checkTimer;
    let draftTimer;

    const syncCount = () => {
      if (countEl) countEl.textContent = `${countChars(textEl.value)} 字 · 原文 ${countWords(p.original_text)} 词`;
    };
    syncCount();

    const runLiveCheck = () => {
      clearTimeout(checkTimer);
      checkTimer = setTimeout(async () => {
        const val = textEl.value.trim();
        if (!val || val === baseText.trim()) {
          liveBox.innerHTML = '';
          return;
        }
        try {
          const chk = await api(`/api/paragraphs/${p.id}/check-glossary`, {
            method: 'POST',
            body: { proposed_text: val, reason_category: selectedReason, reason_note: noteEl?.value || '' },
          });
          if (!document.body.contains(liveBox)) return;
          let html = `<div class="diff-box wb-live-diff">${renderDiffHtml(chk.diff)}</div>`;
          if (chk.warnings?.length) {
            html += `<div class="alert alert-warn text-sm">术语提醒：建议保留 ${chk.warnings.map((w) => `<strong>${esc(w.standard_translation)}</strong>`).join('、')}</div>`;
          }
          if (chk.risk?.isRiskHold) {
            html += `<div class="alert alert-danger text-sm">${esc(chk.risk.riskReason)}</div>`;
          }
          liveBox.innerHTML = html;
        } catch {
          // ignore
        }
      }, 350);
    };

    const onTextChanged = () => {
      autoSizeTextarea(textEl);
      syncCount();
      clearTimeout(draftTimer);
      draftTimer = setTimeout(() => writeDraft(p.id, textEl.value, baseText), 400);
      runLiveCheck();
    };

    const submitProposal = async () => {
      const licenseBox = document.getElementById('prop-license');
      const agreedLicense = state.user.agreed_license || Boolean(licenseBox?.checked);
      if (!agreedLicense) {
        toast('请先勾选同意 CC BY-SA 4.0 开放共享协议', 'error');
        licenseBox?.focus();
        return;
      }
      if (!textEl.value.trim()) {
        toast('译文不能为空', 'error');
        return;
      }
      if (textEl.value.trim() === baseText.trim()) {
        toast('译文未作修改');
        return;
      }
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = '提交中…';
      }
      try {
        const res = await api(`/api/paragraphs/${p.id}/proposals`, {
          method: 'POST',
          body: {
            proposed_text: textEl.value,
            reason_category: selectedReason,
            reason_note: noteEl?.value || '',
            agreed_license: agreedLicense,
          },
        });
        clearTimeout(draftTimer);
        clearDraft(p.id);
        if (!state.user.agreed_license) state.user.agreed_license = true;
        toast(res.message, res.status === 'risk_hold' ? 'error' : 'success');
        editingParaId = null;
        editingDetail = null;
        await loadChapter();
        if (autoAdvance) await editAdjacent(1, p.id);
        else setFocused(p.id, false);
      } catch (err) {
        toast(err.message, 'error');
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = '重新提交';
        }
      }
    };

    textEl.addEventListener('input', onTextChanged);
    textEl.addEventListener('keydown', (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
        ev.preventDefault();
        submitProposal();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        writeDraft(p.id, textEl.value, baseText);
        exitInlineEdit();
      }
    });
    if (reasonSel) {
      reasonSel.onchange = () => {
        selectedReason = reasonSel.value;
        runLiveCheck();
      };
    }
    noteEl?.addEventListener('input', runLiveCheck);
    if (submitBtn) submitBtn.onclick = submitProposal;

    const insertAi = document.getElementById('prop-insert-ai');
    if (insertAi) {
      insertAi.onclick = () => {
        textEl.value = p.ai_draft || '';
        onTextChanged();
        textEl.focus();
      };
    }
    const resetBtn = document.getElementById('prop-reset');
    if (resetBtn) {
      resetBtn.onclick = () => {
        textEl.value = baseText;
        onTextChanged();
        textEl.focus();
      };
    }
    const discardBtn = document.getElementById('prop-discard-draft');
    if (discardBtn) {
      discardBtn.onclick = () => {
        clearDraft(p.id);
        textEl.value = baseText;
        document.getElementById('wb-draft-note')?.remove();
        onTextChanged();
        textEl.focus();
      };
    }
    if (textEl.value !== baseText) runLiveCheck();
  }

  // Global keyboard shortcuts while the workbench is mounted
  const onKey = (e) => {
    if (!document.getElementById('wb-shell')) return;
    if (document.getElementById('modal-root')?.children.length || document.getElementById('drawer-root')?.children.length) return;
    if (isTypingTarget(e.target)) {
      if (e.target.id === 'prop-text' && e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        editAdjacent(e.key === 'ArrowDown' ? 1 : -1);
      }
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'j' || e.key === 'k') {
      e.preventDefault();
      moveFocus(e.key === 'j' ? 1 : -1);
    } else if (e.key === 'Enter' && focusedParaId) {
      e.preventDefault();
      enterInlineEdit(focusedParaId);
    } else if (e.key === '/') {
      e.preventDefault();
      document.getElementById('wb-search')?.focus();
    } else if (e.key === 'Escape' && editingParaId) {
      exitInlineEdit();
    } else if (e.key === '?') {
      openHelpModal();
    }
  };
  document.addEventListener('keydown', onKey);
  state.routeCleanup = () => document.removeEventListener('keydown', onKey);

  function openDifficultyModal(p) {
    if (!canContribute()) {
      toast('请先在右上角登录或切换为贡献者/编辑角色，再上传难点征集', 'error');
      return;
    }
    const close = openModal(
      `上传翻译难点征集 · 第 ${p.para_index} 段`,
      `
        <div class="wb-clean-item" style="padding-top:0">
          <div class="text-sm text-muted mb-8">《${esc(p.book_title)}》 · ${esc(p.chapter_title)} · 第 ${p.para_index} 段${p.anchor ? ' (' + esc(p.anchor) + ')' : ''}</div>
          <div class="font-serif text-sm" style="color:var(--ink-secondary);line-height:1.7">${esc(p.original_text.slice(0, 220))}${p.original_text.length > 220 ? '…' : ''}</div>
        </div>
        <form id="post-diff-form" class="mt-12">
          <div class="mb-8">
            <label class="text-sm" style="font-weight:600;display:block;margin-bottom:4px">难点类型</label>
            <select class="select" name="task_type" style="width:100%">
              ${DIFFICULTY_TYPES.map((t) => `<option value="${t}">${t}</option>`).join('')}
            </select>
          </div>
          <div class="mb-8">
            <label class="text-sm" style="font-weight:600;display:block;margin-bottom:4px">难点简题（必填）</label>
            <input class="input" style="width:100%" name="title" required placeholder="例如：此句虚拟式语气如何在现代汉语中自然传达？" />
          </div>
          <div class="mb-12">
            <label class="text-sm" style="font-weight:600;display:block;margin-bottom:4px">具体困惑与现有试译说明（必填）</label>
            <textarea class="textarea" name="description" rows="4" required placeholder="请说明原文难处、争议词义或您目前的试译思路，方便社区译者精准协助…"></textarea>
          </div>
          <div class="flex-between">
            <span class="text-sm text-muted">发布后将公开展示在「难点征集」广场</span>
            <button class="btn btn-primary btn-sm" type="submit">公开征集翻译</button>
          </div>
        </form>
      `
    );
    document.getElementById('post-diff-form').onsubmit = async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      try {
        const res = await api('/api/micro-tasks', {
          method: 'POST',
          body: {
            book_slug: p.book_slug,
            chapter_id: p.chapter_id,
            paragraph_id: p.id,
            task_type: fd.get('task_type'),
            title: fd.get('title'),
            description: fd.get('description'),
            excerpt: p.original_text.slice(0, 260),
          },
        });
        toast(res.message || '已上传至难点征集广场！', 'success');
        close();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  }

  async function openParaDrawer(paraId, tab = 'proposals', forceRefresh = false) {
    activeDrawerParaId = paraId;
    activeDrawerTab = tab;

    if (!detailCache.has(paraId) || forceRefresh) {
      if (!document.getElementById('drawer-root')?.children.length) {
        openDrawer('加载段落信息…', `<div class="empty-state">加载中…</div>`);
      }
    }

    try {
      const detail = await fetchParaDetail(paraId, forceRefresh);
      renderParaDrawer(detail);
    } catch (err) {
      openDrawer('加载失败', `<div class="alert alert-danger">${esc(err.message)}</div>`);
    }
  }

  function renderParaDrawer(detail) {
    const { paragraph: p, versions, proposals, comments, annotations, errata } = detail;
    const pendingCount = proposals.filter((x) => x.status === 'pending_discussion' || x.status === 'risk_hold').length;
    const notesCount = comments.length + annotations.length;

    const closeDrawer = openDrawer(
      `第 ${p.para_index} 段${p.anchor ? ' · ' + p.anchor : ''}`,
      `
        <div class="flex-between mb-12">
          <div class="flex-row" style="gap:7px">
            ${statusBadge(p.status)}
            <span class="wb-ver-tag">v${p.current_version}</span>
          </div>
          <div class="flex-row" style="gap:6px">
            <button type="button" class="btn btn-xs" id="drawer-inline-edit-btn">直接修改</button>
            <button type="button" class="btn btn-xs" id="drawer-post-diff-btn">上传难点</button>
          </div>
        </div>

        <div class="tabs">
          <button class="tab-btn ${activeDrawerTab === 'proposals' ? 'active' : ''}" data-dtab="proposals">修订${pendingCount ? ` (${pendingCount})` : ''}</button>
          <button class="tab-btn ${activeDrawerTab === 'notes' ? 'active' : ''}" data-dtab="notes">批注${notesCount ? ` (${notesCount})` : ''}</button>
          <button class="tab-btn ${activeDrawerTab === 'history' ? 'active' : ''}" data-dtab="history">历史 (${versions.length})</button>
          <button class="tab-btn ${activeDrawerTab === 'status' ? 'active' : ''}" data-dtab="status">状态/勘误${errata.length ? ` (${errata.length})` : ''}</button>
        </div>

        <div id="wb-drawer-tab-body"></div>
      `
    );

    const wrappedClose = () => {
      activeDrawerParaId = null;
      closeDrawer();
    };
    const bg = document.getElementById('drawer-close-bg');
    const closeBtn = document.getElementById('drawer-close-btn');
    if (bg) bg.onclick = wrappedClose;
    if (closeBtn) closeBtn.onclick = wrappedClose;

    const editJump = document.getElementById('drawer-inline-edit-btn');
    if (editJump) {
      editJump.onclick = () => {
        wrappedClose();
        enterInlineEdit(p.id);
      };
    }
    const diffBtn = document.getElementById('drawer-post-diff-btn');
    if (diffBtn) diffBtn.onclick = () => openDifficultyModal(p);

    document.querySelectorAll('#drawer-root [data-dtab]').forEach((btn) => {
      btn.onclick = () => {
        activeDrawerTab = btn.dataset.dtab;
        renderParaDrawer(detail);
      };
    });

    const bodyRoot = document.getElementById('wb-drawer-tab-body');
    if (activeDrawerTab === 'proposals') renderProposalsListTab(bodyRoot, detail);
    if (activeDrawerTab === 'history') renderHistoryTab(bodyRoot, detail);
    if (activeDrawerTab === 'notes') renderNotesTab(bodyRoot, detail);
    if (activeDrawerTab === 'status') renderStatusTab(bodyRoot, detail);
  }

  function renderProposalsListTab(tabRoot, detail) {
    const { paragraph: p, proposals } = detail;
    tabRoot.innerHTML = proposals.length
      ? proposals
          .map((rp) => {
            const stMap = {
              pending_discussion: ['badge-复核', '讨论中'],
              risk_hold: ['badge-risk', '风控待审'],
              approved: ['badge-已定稿', '已合入'],
              rejected: ['badge-neutral', '未采纳'],
            };
            const [cls, lbl] = stMap[rp.status] || ['badge-neutral', rp.status];
            return `
            <div class="wb-clean-item">
              <div class="flex-between mb-8">
                <div class="flex-row">
                  <strong class="text-sm">${esc(rp.author_name)}</strong>
                  <span class="badge ${cls}">${lbl}</span>
                  <span class="text-sm text-muted">${esc(rp.reason_category)}</span>
                </div>
                <span class="text-sm text-muted">${formatTime(rp.created_at)}</span>
              </div>

              ${rp.risk_flag ? `<div class="alert alert-danger text-sm" style="padding:6px 10px">${esc(rp.risk_reason)}</div>` : ''}
              ${rp.reason_note ? `<div class="text-sm mb-8" style="color:var(--ink-secondary)">${esc(rp.reason_note)}</div>` : ''}
              <div class="diff-box" style="background:var(--bg)">${renderDiffHtml(rp.diff)}</div>

              <div class="flex-between mt-8">
                <div class="flex-row">
                  <button class="btn btn-xs ${rp.my_vote === 1 ? 'btn-sage' : ''}" data-vote-prop="${rp.id}" data-vote="1">▲ ${rp.upvotes}</button>
                  <button class="btn btn-xs ${rp.my_vote === -1 ? 'btn-danger-outline' : ''}" data-vote-prop="${rp.id}" data-vote="-1">▼ ${rp.downvotes}</button>
                </div>
                ${
                  isEditor() && (rp.status === 'pending_discussion' || rp.status === 'risk_hold')
                    ? `<div class="flex-row">
                        <button class="btn btn-xs btn-sage" data-approve-prop="${rp.id}">采纳合入</button>
                        <button class="btn btn-xs btn-danger-outline" data-reject-prop="${rp.id}">驳回</button>
                      </div>`
                    : rp.reviewer_name
                      ? `<span class="text-sm text-muted">审核：${esc(rp.reviewer_name)}</span>`
                      : ''
                }
              </div>
            </div>`;
          })
          .join('')
      : `<div class="wb-subtle-empty">本段暂无社区修订建议，点击译文即可直接修改提交。</div>`;

    tabRoot.querySelectorAll('[data-vote-prop]').forEach((btn) => {
      btn.onclick = async () => {
        try {
          await api(`/api/proposals/${btn.dataset.voteProp}/vote`, {
            method: 'POST',
            body: { vote: Number(btn.dataset.vote) },
          });
          await openParaDrawer(p.id, 'proposals', true);
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    });

    tabRoot.querySelectorAll('[data-approve-prop]').forEach((btn) => {
      btn.onclick = async () => {
        const finalize = confirm('是否同时将该段标为「已定稿」？\n确定 = 合入并定稿；取消 = 合入并标为已初校。');
        try {
          await api(`/api/proposals/${btn.dataset.approveProp}/review`, {
            method: 'POST',
            body: {
              decision: 'approve',
              next_status: finalize ? '已定稿' : '已初校',
              review_note: finalize ? '终审采纳定稿' : '审校采纳合入',
            },
          });
          toast('已采纳并合入译文', 'success');
          await loadChapter();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    });

    tabRoot.querySelectorAll('[data-reject-prop]').forEach((btn) => {
      btn.onclick = async () => {
        const reason = prompt('请输入驳回理由：', '与原著义理或术语标准不符');
        if (reason === null) return;
        try {
          await api(`/api/proposals/${btn.dataset.rejectProp}/review`, {
            method: 'POST',
            body: { decision: 'reject', review_note: reason },
          });
          toast('已驳回', 'success');
          await loadChapter();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    });
  }

  function renderHistoryTab(tabRoot, detail) {
    const { paragraph: p, diffVsAi, versions } = detail;
    tabRoot.innerHTML = `
      <div class="wb-clean-item" style="padding-top:0">
        <div class="text-sm text-muted mb-8">当前 (v${p.current_version}) 对比 AI 初译 (v1)</div>
        <div class="diff-box" style="background:var(--bg);font-size:13.5px">${renderDiffHtml(diffVsAi)}</div>
      </div>
      ${versions
        .map(
          (v) => `
        <div class="wb-clean-item">
          <div class="flex-between mb-8">
            <div class="flex-row">
              <span class="anchor-chip">v${v.version_num}</span>
              <span class="text-sm" style="font-weight:600">${esc(v.reason_category)}</span>
            </div>
            <span class="text-sm text-muted">${formatTime(v.created_at)}</span>
          </div>
          <div class="text-sm text-muted mb-8">${esc(v.author_name || 'AI 初译')}${v.reviewer_name ? ` · 审核 ${esc(v.reviewer_name)}` : ''}</div>
          ${v.reason_note ? `<div class="text-sm mb-8">${esc(v.reason_note)}</div>` : ''}
          <div class="diff-box" style="background:var(--bg);font-size:13px">${v.diff_from_prev ? renderDiffHtml(v.diff_from_prev) : esc(v.translation_text)}</div>
          ${
            isEditor() && v.version_num !== p.current_version
              ? `<div class="mt-8" style="text-align:right">
                  <button class="btn btn-xs btn-danger-outline" data-rollback-ver="${v.version_num}">↺ 回滚至 v${v.version_num}</button>
                </div>`
              : ''
          }
        </div>`
        )
        .join('')}
    `;

    tabRoot.querySelectorAll('[data-rollback-ver]').forEach((btn) => {
      btn.onclick = async () => {
        const ver = Number(btn.dataset.rollbackVer);
        if (!confirm(`确定一键回滚至 v${ver} 吗？`)) return;
        try {
          await api(`/api/paragraphs/${p.id}/rollback`, { method: 'POST', body: { version_num: ver } });
          toast(`已回滚至 v${ver}`, 'success');
          await loadChapter();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    });
  }

  function renderNotesTab(tabRoot, detail) {
    const { paragraph: p, comments, annotations } = detail;
    tabRoot.innerHTML = `
      <div class="mb-12">
        <div class="text-sm text-muted mb-8" style="font-weight:600">典故与译注（${annotations.length}）</div>
        ${
          annotations.length
            ? annotations
                .map(
                  (a) => `
              <div class="wb-clean-item">
                <div class="flex-between mb-8">
                  <strong class="text-sm">${esc(a.term_phrase)}</strong>
                  <span class="text-sm text-muted">${a.note_type === 'original_note' ? '原注' : a.note_type === 'allusion' ? '典故注' : '译注'}</span>
                </div>
                <div class="font-serif text-sm" style="line-height:1.75;color:var(--ink-secondary)">${esc(a.content)}</div>
              </div>`
                )
                .join('')
            : `<div class="text-sm text-muted mb-8">暂无典故或译注。</div>`
        }
        ${
          canContribute()
            ? `<form id="add-annot-form" class="mt-8">
                <input class="input mb-8" style="width:100%;font-size:13px" name="term_phrase" required placeholder="新增典故/难词名称" />
                <textarea class="textarea mb-8" style="font-size:13px" name="content" rows="2" required placeholder="简明背景释义（2–3 句）…"></textarea>
                <button class="btn btn-xs" type="submit">+ 添加背景注</button>
              </form>`
            : ''
        }
      </div>

      <hr class="wb-section-divider" />

      <div>
        <div class="text-sm text-muted mb-8" style="font-weight:600">段落讨论（${comments.length}）</div>
        ${
          comments.length
            ? comments
                .map(
                  (c) => `
              <div class="wb-clean-item">
                <div class="flex-between mb-8">
                  <div class="flex-row">
                    <strong class="text-sm">${esc(c.author_name)}</strong>
                    ${c.comment_type === 'dispute' ? `<span class="badge badge-争议中">争议</span>` : ''}
                  </div>
                  <span class="text-sm text-muted">${formatTime(c.created_at)}</span>
                </div>
                <div class="text-sm" style="line-height:1.65">${esc(c.content)}</div>
                <div class="mt-8"><button class="btn btn-xs" data-vote-comment="${c.id}">👍 ${c.upvotes}</button></div>
              </div>`
                )
                .join('')
            : `<div class="text-sm text-muted mb-8">暂无段落讨论。</div>`
        }
        ${
          canContribute()
            ? `<form id="add-comment-form" class="mt-8">
                <textarea class="textarea mb-8" style="font-size:13px" name="content" rows="2" required placeholder="输入针对本段的批注或讨论…"></textarea>
                <div class="flex-between">
                  <select class="select" name="comment_type" style="padding:4px 8px;font-size:12px">
                    <option value="discussion">常规批注</option>
                    <option value="dispute">标记争议</option>
                  </select>
                  <button class="btn btn-xs btn-primary" type="submit">发表</button>
                </div>
              </form>`
            : ''
        }
      </div>
    `;

    const annotForm = document.getElementById('add-annot-form');
    if (annotForm) {
      annotForm.onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          await api(`/api/paragraphs/${p.id}/annotations`, {
            method: 'POST',
            body: { term_phrase: fd.get('term_phrase'), content: fd.get('content') },
          });
          toast('已添加背景注', 'success');
          await loadChapter();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    }

    const comForm = document.getElementById('add-comment-form');
    if (comForm) {
      comForm.onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          await api(`/api/paragraphs/${p.id}/comments`, {
            method: 'POST',
            body: { content: fd.get('content'), comment_type: fd.get('comment_type') },
          });
          toast('批注已发布', 'success');
          await loadChapter();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    }

    tabRoot.querySelectorAll('[data-vote-comment]').forEach((btn) => {
      btn.onclick = async () => {
        try {
          await api(`/api/comments/${btn.dataset.voteComment}/vote`, { method: 'POST' });
          await openParaDrawer(p.id, 'notes', true);
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    });
  }

  function renderStatusTab(tabRoot, detail) {
    const { paragraph: p, errata } = detail;
    tabRoot.innerHTML = `
      <div class="wb-clean-item" style="padding-top:0">
        <div class="text-sm text-muted mb-8" style="font-weight:600">段落审校状态</div>
        ${
          isEditor()
            ? `<div class="flex-row">${ALL_STATUSES.map(
                (st) => `<button class="btn btn-xs ${p.status === st ? 'btn-primary' : ''}" data-set-status="${st}">${st}</button>`
              ).join('')}</div>`
            : `<div class="text-sm text-muted">当前为「${esc(p.status)}」，仅编辑可变更锁定状态。</div>`
        }
      </div>

      <div class="mt-12">
        <div class="text-sm text-muted mb-8" style="font-weight:600">勘误工单（${errata.length}）</div>
        ${
          errata.length
            ? errata
                .map(
                  (et) => `
              <div class="wb-clean-item">
                <div class="flex-between mb-8">
                  <span class="badge ${et.status === 'open' ? 'badge-争议中' : 'badge-已定稿'}">${et.status === 'open' ? '待复核' : et.status === 'resolved' ? '已解决' : '维持原译'}</span>
                  <span class="text-sm text-muted">${esc(et.reporter_name || '读者')}</span>
                </div>
                <div class="text-sm">${esc(et.description)}</div>
                ${
                  isEditor() && et.status === 'open'
                    ? `<div class="flex-row mt-8">
                        <button class="btn btn-xs btn-sage" data-resolve-errata="${et.id}">标记已解决</button>
                        <button class="btn btn-xs" data-dismiss-errata="${et.id}">关闭</button>
                      </div>`
                    : ''
                }
              </div>`
                )
                .join('')
            : `<div class="text-sm text-muted mb-8">暂无勘误工单。</div>`
        }
        <form id="wb-errata-form" class="mt-8">
          <textarea class="textarea mb-8" style="font-size:13px" name="description" rows="2" required placeholder="提交定稿勘误说明…"></textarea>
          <button class="btn btn-xs btn-primary" type="submit">提交勘误</button>
        </form>
      </div>
    `;

    tabRoot.querySelectorAll('[data-set-status]').forEach((btn) => {
      btn.onclick = async () => {
        try {
          await api(`/api/paragraphs/${p.id}/status`, { method: 'PATCH', body: { status: btn.dataset.setStatus } });
          toast(`状态已更新为「${btn.dataset.setStatus}」`, 'success');
          await loadChapter();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    });

    const ef = document.getElementById('wb-errata-form');
    if (ef) {
      ef.onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          await api(`/api/paragraphs/${p.id}/errata`, {
            method: 'POST',
            body: { issue_type: '译文勘误', description: fd.get('description') },
          });
          toast('勘误已提交', 'success');
          await loadChapter();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    }

    tabRoot.querySelectorAll('[data-resolve-errata]').forEach((btn) => {
      btn.onclick = async () => {
        await api(`/api/errata/${btn.dataset.resolveErrata}/resolve`, {
          method: 'POST',
          body: { status: 'resolved', resolution_note: '编辑已核实勘误' },
        });
        toast('勘误已解决', 'success');
        await loadChapter();
      };
    });

    tabRoot.querySelectorAll('[data-dismiss-errata]').forEach((btn) => {
      btn.onclick = async () => {
        await api(`/api/errata/${btn.dataset.dismissErrata}/resolve`, {
          method: 'POST',
          body: { status: 'dismissed', resolution_note: '维持原译' },
        });
        toast('勘误已关闭', 'success');
        await loadChapter();
      };
    });
  }

  await loadChapter({ scrollToTarget: Boolean(queryParams.get('para')) });
}
