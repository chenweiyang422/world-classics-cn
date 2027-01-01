import {
  api,
  esc,
  state,
  statusBadge,
  renderDiffHtml,
  computeLocalDiff,
  formatTime,
  toast,
  highlightGlossaryTerms,
  renderTranslationWithAnnotations,
  resolveAnnotationOffset,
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
const NOTE_TYPES = [
  ['translator_note', '译注'],
  ['allusion', '典故注'],
  ['original_note', '原注'],
];

function getPlainOffsetFromNode(container, targetNode, targetOffset) {
  try {
    const r = document.createRange();
    r.setStart(container, 0);
    r.setEnd(targetNode, targetOffset);
    const frag = r.cloneContents();
    frag.querySelectorAll?.('.note-ref, .wb-note-caret').forEach((el) => el.remove());
    return frag.textContent.length;
  } catch {
    return -1;
  }
}

function getCaretOffsetFromPoint(container, clientX, clientY) {
  if (document.caretPositionFromPoint) {
    const pos = document.caretPositionFromPoint(clientX, clientY);
    if (pos && container.contains(pos.offsetNode)) {
      return getPlainOffsetFromNode(container, pos.offsetNode, pos.offset);
    }
  }
  if (document.caretRangeFromPoint) {
    const rng = document.caretRangeFromPoint(clientX, clientY);
    if (rng && container.contains(rng.startContainer)) {
      return getPlainOffsetFromNode(container, rng.startContainer, rng.startOffset);
    }
  }
  return -1;
}

function inferAnchorPhrase(text, offset) {
  const raw = String(text || '');
  const idx = Math.max(0, Math.min(raw.length, offset));
  const punct = /[，。！？；：、“”‘’「」『』（）【】()\[\]\s—…,.!?;:]/;
  let start = idx;
  while (start > 0 && idx - start < 12 && !punct.test(raw[start - 1])) start--;
  let phrase = raw.slice(start, idx).trim();
  if (!phrase) {
    let end = idx;
    while (end < raw.length && end - idx < 10 && !punct.test(raw[end])) end++;
    phrase = raw.slice(idx, end).trim();
  }
  return phrase || '译注';
}

function formatPositionPreviewHtml(text, offset) {
  const raw = String(text || '');
  const idx = Math.max(0, Math.min(raw.length, offset));
  const beforeStart = Math.max(0, idx - 14);
  const afterEnd = Math.min(raw.length, idx + 14);
  const before = (beforeStart > 0 ? '…' : '') + raw.slice(beforeStart, idx);
  const after = raw.slice(idx, afterEnd) + (afterEnd < raw.length ? '…' : '');
  return `${esc(before)}<span class="wb-note-caret" aria-hidden="true">注</span>${esc(after)}`;
}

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
  let editingInitialCaret = null;
  let focusedParaId = null;
  const detailCache = new Map();

  // Unified pending edits bag (persisted per-paragraph in localStorage until batch submitted from top-right)
  const pendingEdits = new Map(); // paraId -> { paraId, para_index, anchor, original_text, baseText, text, status, _static }

  // Translator-note workspace state — ALWAYS collapsed by default.
  // Same anchor position always maps to the same unified workspace (edit existing or add new).
  let noteMode = false;
  let notePickingParaId = null;
  let noteComposer = null;
  let pendingSelectionNote = null; // { paraId, anchorOffset, termPhrase, existingAnnotId }
  let suppressNextNoteClickUntil = 0;
  let hoverPopTimer = null;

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
    el.style.height = `${Math.max(40, el.scrollHeight)}px`;
  }

  function hydratePendingEditsFromDrafts() {
    if (!chapterData?.paragraphs) return;
    for (const p of chapterData.paragraphs) {
      const baseText = p.current_translation || '';
      const existing = pendingEdits.get(p.id);
      if (existing) {
        if (existing.text === baseText || (existing.baseText !== undefined && existing.baseText !== baseText)) {
          pendingEdits.delete(p.id);
          clearDraft(p.id);
        } else {
          existing.baseText = baseText;
          existing.para_index = p.para_index;
          existing.anchor = p.anchor;
          existing.status = p.status;
          existing._static = p._static;
        }
        continue;
      }
      const d = readDraft(p.id);
      if (d && typeof d.text === 'string') {
        if (d.base !== undefined && d.base !== baseText) {
          clearDraft(p.id);
        } else if (d.text !== baseText) {
          pendingEdits.set(p.id, {
            paraId: p.id,
            para_index: p.para_index,
            anchor: p.anchor,
            original_text: p.original_text || '',
            baseText,
            text: d.text,
            status: p.status,
            _static: p._static,
          });
        }
      }
    }
  }

  function setPendingEdit(p, newText) {
    if (!p) return;
    const baseText = p.current_translation || '';
    if (newText === baseText) {
      pendingEdits.delete(p.id);
      clearDraft(p.id);
    } else {
      pendingEdits.set(p.id, {
        paraId: p.id,
        para_index: p.para_index,
        anchor: p.anchor,
        original_text: p.original_text || '',
        baseText,
        text: newText,
        status: p.status,
        _static: p._static,
      });
      writeDraft(p.id, newText, baseText);
    }
    syncSubmitButton();
  }

  function discardPendingEdit(paraId) {
    pendingEdits.delete(paraId);
    clearDraft(paraId);
    syncSubmitButton();
    patchRow(paraId);
  }

  function syncSubmitButton() {
    const btn = document.getElementById('wb-batch-submit-btn');
    if (!btn) return;
    const n = pendingEdits.size;
    btn.disabled = n === 0;
    btn.classList.toggle('has-changes', n > 0);
    btn.innerHTML = n > 0 ? `提交修改 <span class="wb-submit-count">${n}</span>` : `提交修改`;
    btn.title = n > 0 ? `已暂存 ${n} 处修改，点击统一核对并提交` : '直接点击右侧译文即可原地修改，完成后统一提交';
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
    hydratePendingEditsFromDrafts();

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
    const noteBtn = document.getElementById('wb-note-mode');
    if (noteBtn) {
      noteBtn.classList.toggle('active', noteMode);
      noteBtn.setAttribute('aria-pressed', noteMode ? 'true' : 'false');
    }
    const shell = document.getElementById('wb-shell');
    if (shell) shell.classList.toggle('is-note-mode', noteMode);
    const banner = document.getElementById('wb-note-mode-bar');
    if (banner) banner.hidden = !noteMode;
    syncSubmitButton();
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
          <dt><kbd>Enter</kbd></dt><dd>直接原地编辑当前选中段落</dd>
          <dt><kbd>/</kbd></dt><dd>聚焦段落检索</dd>
          <dt><kbd>⌘</kbd>/<kbd>Ctrl</kbd> + <kbd>Enter</kbd></dt><dd>打开右上角「提交修改」面板，统一提交本次所有改动</dd>
          <dt><kbd>Alt</kbd> + <kbd>↓</kbd> / <kbd>↑</kbd></dt><dd>编辑中直接跳到下一段 / 上一段（修改自动暂存）</dd>
          <dt><kbd>Esc</kbd></dt><dd>结束当前段编辑或收起译注面板（修改保持暂存）</dd>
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
              <button type="button" class="ghost-btn ${noteMode ? 'active' : ''}" id="wb-note-mode" aria-pressed="${noteMode ? 'true' : 'false'}" title="展开译注定位模式：选定译文位置后编写译注（默认收起）">编写译注</button>
              <span class="subbar-sep"></span>
              <a class="ghost-btn" href="#/glossary/${encodeURIComponent(book.slug)}">术语表</a>
              <a class="ghost-btn" href="#/read/${encodeURIComponent(book.slug)}/${chapter.id}">阅读</a>
              <button type="button" class="ghost-btn icon-only" id="wb-help" title="键盘快捷键 ( ? )" aria-label="键盘快捷键">?</button>
              <span class="subbar-sep"></span>
              <button type="button" class="wb-submit-batch-btn" id="wb-batch-submit-btn" disabled title="直接点击右侧译文即可原地修改，完成后统一提交">提交修改</button>
            </div>
          </div>
        </div>

        <header class="wb-head" id="wb-head"></header>

        <div class="wb-note-mode-bar" id="wb-note-mode-bar" ${noteMode ? '' : 'hidden'}>
          <div class="wb-note-mode-inner">
            <span class="wb-note-mode-dot" aria-hidden="true"></span>
            <span><strong>编写译注模式</strong> · 点击任意上标或译文位置即可打开该位置的统一译注工作区（支持修改原译注或新增译注）</span>
            <span style="flex:1"></span>
            <button type="button" class="btn btn-xs btn-quiet" id="wb-note-mode-exit">收起 (Esc)</button>
          </div>
        </div>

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
    const toggleNoteMode = (force) => {
      const next = typeof force === 'boolean' ? force : !noteMode;
      noteMode = next;
      hideSelectionNotePop();
      if (!noteMode) {
        const prevComp = noteComposer?.paraId;
        const prevPick = notePickingParaId;
        noteComposer = null;
        notePickingParaId = null;
        if (prevComp) patchRow(prevComp);
        if (prevPick && prevPick !== prevComp) patchRow(prevPick);
      } else if (editingParaId) {
        exitInlineEdit();
      }
      syncToolbarState();
    };
    document.getElementById('wb-note-mode').onclick = () => toggleNoteMode();
    document.getElementById('wb-note-mode-exit').onclick = () => toggleNoteMode(false);
    document.getElementById('wb-help').onclick = openHelpModal;
    document.getElementById('wb-batch-submit-btn').onclick = () => openBatchSubmitModal();

    bindStreamDelegation(document.getElementById('wb-stream'));
    syncSubmitButton();
    renderHead();
    renderStream();
  }

  function renderInlineEditorHtml(p, detail) {
    const proposals = detail?.proposals || [];
    const glossaryWarnings = detail?.glossaryWarnings || [];
    const pendingCount = proposals.filter((x) => x.status === 'pending_discussion' || x.status === 'risk_hold').length;
    const lockedForContributor = p.status === '已定稿' && state.user && state.user.role === 'contributor';
    const isFirstTrans = !String(p.current_translation || '').trim();
    const staged = pendingEdits.get(p.id);
    const initialText = staged ? staged.text : p.current_translation || '';
    const isDirty = initialText !== (p.current_translation || '');
    const hasAi = String(p.ai_draft || '').trim() && p.ai_draft !== initialText;
    const blockedStatic = Boolean(p._static && state.user?.role !== 'admin');

    let bodyHtml = '';
    if (!canContribute()) {
      const hasTrans = String(p.current_translation || '').trim().length > 0;
      bodyHtml = `
        <div class="wb-trans-view">${hasTrans ? esc(p.current_translation) : '<span class="wb-untranslated-hint">（暂未翻译）</span>'}</div>
        <div class="wb-seamless-bar">
          <span class="wb-seamless-status">登录后即可直接在此修改译文 <button type="button" class="link-btn" data-open-login>登录 / 注册</button></span>
          <span class="wb-seamless-tools">
            <button type="button" class="wb-micro-link" id="wb-exit-edit">完成</button>
          </span>
        </div>
      `;
    } else if (lockedForContributor) {
      bodyHtml = `
        <div class="wb-trans-view">${esc(p.current_translation)}</div>
        <div class="wb-seamless-bar">
          <span class="wb-seamless-status">本段已定稿锁定；如有微瑕可在「讨论与历史」提交勘误</span>
          <span class="wb-seamless-tools">
            <button type="button" class="wb-micro-link" data-open-drawer="${p.id}" data-drawer-tab="status">提交勘误</button>
            <button type="button" class="wb-micro-link" id="wb-exit-edit">完成</button>
          </span>
        </div>
      `;
    } else if (blockedStatic) {
      bodyHtml = `
        <div class="wb-trans-view">${esc(p.current_translation)}</div>
        <div class="wb-seamless-bar">
          <span class="wb-seamless-status">本章节尚未同步至云端数据库，暂供只读预览</span>
          <span class="wb-seamless-tools">
            <button type="button" class="wb-micro-link" id="wb-exit-edit">完成</button>
          </span>
        </div>
      `;
    } else {
      bodyHtml = `
        ${state.user.is_throttled ? `<div class="alert alert-danger text-sm mb-8">当前账号处于风控限流期，提交将进入编辑待审队列。</div>` : ''}
        <textarea class="wb-seamless-textarea" id="prop-text" spellcheck="false" rows="1" placeholder="${isFirstTrans ? '对照左侧原文，直接在此撰写译文…' : '直接在此修改译文…'}">${esc(initialText)}</textarea>
        <div class="wb-seamless-bar">
          <span class="wb-seamless-status" id="prop-status-hint">${isDirty ? `已暂存修改 · ${countChars(initialText)} 字` : `${countChars(initialText)} 字 · 修改后点右上角统一提交`}</span>
          <span class="wb-seamless-tools">
            <button type="button" class="wb-micro-link" id="prop-add-note" title="在当前光标或选中词句位置编写译注">编写译注</button>
            ${hasAi ? `<button type="button" class="wb-micro-link" id="prop-insert-ai" title="填入 AI 初译草稿">填入 AI</button>` : ''}
            <button type="button" class="wb-micro-link" id="prop-reset" style="${isDirty ? '' : 'display:none'}" title="撤销本段修改">还原</button>
            <button type="button" class="wb-micro-link" data-open-diff="${p.id}">上传难点</button>
            <button type="button" class="wb-micro-link" data-open-drawer="${p.id}" data-drawer-tab="proposals">讨论与历史${pendingCount ? ` (${pendingCount})` : ''}</button>
            <button type="button" class="wb-micro-link" id="wb-exit-edit" title="结束当前段编辑 (Esc)">完成</button>
          </span>
        </div>
        <div id="prop-live-check"></div>
      `;
    }

    return `
      ${bodyHtml}
      ${
        glossaryWarnings.length
          ? `<div class="alert alert-warn text-sm mt-8">
              <strong>术语提醒：</strong>未检出 ${glossaryWarnings.map((w) => `<strong>${esc(w.standard_translation)}</strong>（${esc(w.original_term)}）`).join('、')}
            </div>`
          : ''
      }
      ${renderNoteComposerHtml(p)}
    `;
  }

  function getParaNoteEntries(p) {
    const text = String(p?.current_translation || '');
    return (p?.annotations || []).map((annot, idx) => ({
      annot,
      idx,
      offset: resolveAnnotationOffset(text, annot),
    }));
  }

  function findNotesAtPosition(p, offset, termPhrase = '') {
    const entries = getParaNoteEntries(p);
    if (!entries.length) return [];
    const cleanPhrase = String(termPhrase || '').trim();
    const matched = entries.filter((e) => {
      if (e.offset === offset) return true;
      if (Math.abs(e.offset - offset) <= 1) return true;
      if (cleanPhrase && e.annot.term_phrase && e.annot.term_phrase === cleanPhrase && Math.abs(e.offset - offset) <= 3) {
        return true;
      }
      return false;
    });
    return matched;
  }

  function canEditAnnotation(a) {
    if (!canContribute() || !a) return false;
    if (isEditor()) return true;
    if (a._static_note || !a.author_id) return true;
    return state.user?.id === a.author_id;
  }

  function canDeleteAnnotation(a) {
    if (!canContribute() || !a) return false;
    if (isEditor()) return true;
    return Boolean(a.author_id && state.user?.id === a.author_id);
  }

  function isNoteComposerDirty() {
    const c = noteComposer;
    if (!c) return false;
    if (c.editingAnnotId === null) {
      return Boolean(String(c.content || '').trim());
    }
    return (
      String(c.termPhrase || '').trim() !== String(c.origPhrase || '').trim() ||
      c.noteType !== c.origType ||
      String(c.content || '').trim() !== String(c.origContent || '').trim() ||
      c.anchorOffset !== c.origOffset
    );
  }

  async function refreshChapterSilently(oldParaId = null, newParaId = null) {
    const qs = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (statusFilter) qs.set('status', statusFilter);
    if (searchQ) qs.set('q', searchQ);
    const fresh = await api(`/api/chapters/${chapterId}/paragraphs?${qs.toString()}`);
    chapterData = fresh;
    detailCache.clear();
    hydratePendingEditsFromDrafts();
    if (oldParaId && newParaId && oldParaId !== newParaId) {
      if (focusedParaId === oldParaId) focusedParaId = newParaId;
      if (editingParaId === oldParaId) editingParaId = newParaId;
      renderStream();
    } else if (oldParaId) {
      const row = document.getElementById(`wb-row-${oldParaId}`);
      if (row) patchRow(oldParaId);
      else renderStream();
    } else {
      renderStream();
    }
    if (activeDrawerParaId && document.getElementById('drawer-root')?.children.length) {
      const targetDrawerId = activeDrawerParaId === oldParaId && newParaId ? newParaId : activeDrawerParaId;
      await openParaDrawer(targetDrawerId, activeDrawerTab, true);
    }
  }

  function renderNoteComposerHtml(p) {
    if (noteComposer && noteComposer.paraId === p.id) {
      const c = noteComposer;
      const entries = getParaNoteEntries(p);
      const samePosEntries = entries.filter((e) => Math.abs(e.offset - c.anchorOffset) <= 1);
      const activeEntry = c.editingAnnotId !== null ? entries.find((e) => String(e.annot.id) === String(c.editingAnnotId)) : null;
      const isEditingExisting = Boolean(activeEntry);
      const isOriginalSeed = Boolean(activeEntry && (activeEntry.annot._static_note || !activeEntry.annot.author_id || Number.isInteger(activeEntry.annot.source_footnote_num)));
      const editable = isEditingExisting ? canEditAnnotation(activeEntry.annot) : canContribute();
      const deletable = isEditingExisting && canDeleteAnnotation(activeEntry.annot);
      const dirty = isNoteComposerDirty();

      const modeTitle = !isEditingExisting
        ? '新建译注'
        : isOriginalSeed
          ? '修订原译注'
          : editable
            ? '编辑译注'
            : '查看译注';

      const navStripHtml = entries.length
        ? `<div class="wb-note-strip" role="tablist" aria-label="本段译注位置导航">
            ${entries
              .map((e) => {
                const isAct = isEditingExisting && String(e.annot.id) === String(c.editingAnnotId);
                const shortLabel = String(e.annot.term_phrase || `注 ${e.idx + 1}`).slice(0, 12);
                const origTag = e.annot._static_note || !e.annot.author_id ? '<span class="wb-note-pill-tag">原</span>' : '';
                return `<button type="button" class="wb-note-pill ${isAct ? 'active' : ''}" data-open-note-id="${esc(e.annot.id)}" data-note-para="${p.id}" title="${esc(e.annot.term_phrase || `注 ${e.idx + 1}`)}">${e.idx + 1} ${esc(shortLabel)}${origTag}</button>`;
              })
              .join('')}
            <button type="button" class="wb-note-pill add-new ${!isEditingExisting && !c.isRepositioning ? 'active' : ''}" data-new-note-pick="${p.id}" title="在译文中选择新位置添加译注">+ 新位置</button>
          </div>`
        : '';

      const samePosTabsHtml =
        samePosEntries.length > 1 || (samePosEntries.length >= 1 && !isEditingExisting)
          ? `<div class="wb-note-samepos-bar">
              <span class="wb-note-samepos-label">同位置译注</span>
              ${samePosEntries
                .map((e, i) => {
                  const isAct = isEditingExisting && String(e.annot.id) === String(c.editingAnnotId);
                  const typeLbl = e.annot.note_type === 'original_note' ? '原注' : e.annot.note_type === 'allusion' ? '典故注' : '译注';
                  return `<button type="button" class="wb-note-subtab ${isAct ? 'active' : ''}" data-open-note-id="${esc(e.annot.id)}" data-note-para="${p.id}">#${e.idx + 1} ${esc(typeLbl)}${i === 0 && (e.annot._static_note || !e.annot.author_id) ? '·原' : ''}</button>`;
                })
                .join('')}
              ${
                canContribute()
                  ? `<button type="button" class="wb-note-subtab ${!isEditingExisting ? 'active' : ''}" data-add-same-pos="${p.id}">+ 同位置补充</button>`
                  : ''
              }
            </div>`
          : '';

      const repositionBarHtml = c.isRepositioning
        ? `<div class="wb-note-reposition-bar">
            <span class="wb-note-mode-dot" aria-hidden="true"></span>
            <span>点击或划选上方译文，即可将本条译注锚点移至新位置</span>
            <span style="flex:1"></span>
            <button type="button" class="btn btn-xs" data-reposition-end="${p.id}">移到段末</button>
            <button type="button" class="btn btn-xs btn-quiet" data-cancel-reposition>取消调整</button>
          </div>`
        : '';

      if (!editable) {
        const a = activeEntry?.annot;
        const typeLabel = a?.note_type === 'original_note' ? '原注' : a?.note_type === 'allusion' ? '典故注' : '译注';
        return `
          <div class="wb-note-composer" id="wb-note-composer">
            ${navStripHtml}
            <div class="wb-note-composer-head">
              <div class="wb-note-composer-head-left">
                <span class="wb-note-composer-title">${esc(modeTitle)}</span>
                <span class="wb-note-pos-chip">${formatPositionPreviewHtml(p.current_translation, c.anchorOffset)}</span>
              </div>
              <button type="button" class="wb-action-btn icon-only" data-close-note-composer title="收起 (Esc)" aria-label="收起">✕</button>
            </div>
            ${samePosTabsHtml}
            <div class="wb-note-composer-body">
              ${
                a
                  ? `<div class="wb-note-readonly-head">
                      <strong>${esc(a.term_phrase || '译注')}</strong>
                      <span class="badge badge-neutral">${esc(typeLabel)}</span>
                      <span class="text-sm text-muted">· ${esc(a.author_name || '编辑部')}</span>
                    </div>
                    <div class="wb-note-readonly-body font-serif">${esc(a.content)}</div>`
                  : ''
              }
              <div class="wb-inline-note-line mt-10">
                ${
                  !state.user
                    ? `登录后即可修订原译注或在此位置编写译注。<button type="button" class="link-btn" data-open-login>登录 / 注册</button>`
                    : `此为他人译注，仅作者或审校编辑可修改。<button type="button" class="link-btn" data-add-same-pos="${p.id}">同位置补充一条</button>`
                }
              </div>
            </div>
          </div>`;
      }

      return `
        <div class="wb-note-composer" id="wb-note-composer">
          ${navStripHtml}
          <div class="wb-note-composer-head">
            <div class="wb-note-composer-head-left">
              <span class="wb-note-composer-title ${isOriginalSeed ? 'is-seed' : ''}">${esc(modeTitle)}</span>
              <span class="wb-note-pos-chip" title="当前译注锚点上下文">${formatPositionPreviewHtml(p.current_translation, c.anchorOffset)}</span>
            </div>
            <div class="flex-row" style="gap:4px">
              <button type="button" class="wb-action-btn ${c.isRepositioning ? 'primary-tint' : ''}" data-toggle-reposition="${p.id}" title="调整此译注在译文中的锚点位置">${c.isRepositioning ? '选点中…' : '调整位置'}</button>
              <button type="button" class="wb-action-btn icon-only" data-close-note-composer title="收起 (Esc)" aria-label="收起">✕</button>
            </div>
          </div>
          ${samePosTabsHtml}
          ${repositionBarHtml}
          <div class="wb-note-composer-body">
            <div class="wb-note-composer-row">
              <input type="text" class="input wb-note-phrase-input" id="wb-note-phrase" value="${esc(c.termPhrase)}" placeholder="锚点词句（如：比雷埃夫斯港）" />
              <div class="seg-toggle wb-note-type-seg" role="group" aria-label="译注类型">
                ${NOTE_TYPES.map(
                  ([val, lbl]) =>
                    `<button type="button" class="${c.noteType === val ? 'active' : ''}" data-note-type="${val}">${lbl}</button>`
                ).join('')}
              </div>
            </div>
            <textarea class="wb-note-textarea" id="wb-note-content" rows="3" placeholder="编写或修订译注内容：解释专名典故、原文语义或译法考量…">${esc(c.content)}</textarea>
            <div class="wb-note-composer-foot">
              <div class="wb-note-foot-left">
                ${deletable ? `<button type="button" class="wb-micro-link danger" id="wb-note-del-btn">删除</button>` : ''}
                ${isEditingExisting ? `<button type="button" class="wb-micro-link" id="wb-note-reset-btn" style="${dirty ? '' : 'display:none'}">还原</button>` : ''}
                ${isEditingExisting && canContribute() ? `<button type="button" class="wb-micro-link" data-add-same-pos="${p.id}" title="保留当前译注，在同一位置再补充一条">+ 同位置补充</button>` : ''}
                ${isEditingExisting && c.authorName ? `<span class="wb-note-author-meta">${esc(c.authorName)}</span>` : ''}
              </div>
              <div class="flex-row" style="gap:6px">
                <span class="wb-kbd-hint"><kbd>⌘</kbd><kbd>↵</kbd> 保存 · <kbd>Esc</kbd> 收起</span>
                <button type="button" class="btn btn-sm btn-quiet" data-close-note-composer>收起</button>
                <button type="button" class="btn btn-primary btn-sm" id="wb-note-save-btn">${isEditingExisting ? '保存修改' : '保存译注'}</button>
              </div>
            </div>
          </div>
        </div>`;
    }

    if (notePickingParaId === p.id) {
      const textLen = String(p.current_translation || '').length;
      const entries = getParaNoteEntries(p);
      return `
        <div class="wb-note-pick-bar" id="wb-note-pick-bar">
          <span class="wb-note-mode-dot" aria-hidden="true"></span>
          <span>在上方译文中<strong>点击位置</strong>或<strong>拖选词句</strong>${entries.length ? '（点击已有上标可直接编辑原译注）' : ''}</span>
          <span style="flex:1"></span>
          <button type="button" class="btn btn-xs" data-pick-para-end="${p.id}" data-end-offset="${textLen}">放在段末</button>
          <button type="button" class="btn btn-xs btn-quiet" data-close-note-composer>收起</button>
        </div>`;
    }

    return '';
  }

  function rowHtml(p) {
    const glossary = chapterData.glossary || [];
    const isEditing = p.id === editingParaId;
    const isNoteActive = (noteComposer && noteComposer.paraId === p.id) || notePickingParaId === p.id;
    const staged = pendingEdits.get(p.id);
    const displayText = staged ? staged.text : p.current_translation || '';
    const hasTrans = String(displayText).trim().length > 0;
    const hasPending = Boolean(staged);
    const isComposerHere = noteComposer && noteComposer.paraId === p.id;
    const showPendingCaret =
      isComposerHere && (noteComposer.editingAnnotId === null || noteComposer.isRepositioning || noteComposer.anchorOffset !== noteComposer.origOffset);
    const pendingOffset = showPendingCaret ? noteComposer.anchorOffset : null;
    const activeAnnotId = isComposerHere && noteComposer.editingAnnotId !== null ? noteComposer.editingAnnotId : null;
    const transHtml = !hasTrans
      ? `<span class="wb-untranslated-hint">暂未翻译 · 点击撰写首版译文</span>`
      : showAiCompare && p.ai_draft && displayText !== p.ai_draft
        ? `<span class="diff-del">${esc(p.ai_draft)}</span><br><span class="diff-ins">${esc(displayText)}</span>`
        : renderTranslationWithAnnotations(displayText, glossary, p.annotations || [], p.id, { pendingOffset, activeAnnotId });
    const discussCount = (p.pending_proposals || 0) + (p.comment_count || 0);
    const noteCount = (p.annotations || []).length;

    return `
      <article class="wb-row st-${esc(p.status)} ${isEditing ? 'editing' : ''} ${hasPending ? 'has-pending' : ''} ${isNoteActive ? 'is-annotating' : ''} ${p.id === focusedParaId ? 'is-focused' : ''} ${hasTrans ? '' : 'is-empty'}" id="wb-row-${p.id}" data-para-id="${p.id}">
        <div class="wb-gutter" data-enter-edit="${p.id}" title="第 ${p.para_index} 段 · ${esc(p.status)} · v${p.current_version}">
          <span class="wb-gutter-num"><span class="status-dot dot-${esc(p.status)}"></span>${p.para_index}</span>
          ${p.anchor ? `<span class="wb-gutter-anchor">${esc(p.anchor)}</span>` : ''}
          ${hasPending ? `<span class="wb-gutter-flag pending">待提交</span>` : ''}
          ${p.pending_proposals > 0 ? `<span class="wb-gutter-flag">${p.pending_proposals} 议</span>` : ''}
          ${p.risk_proposals > 0 && isEditor() ? `<span class="wb-gutter-flag danger">风控</span>` : ''}
        </div>

        <div class="wb-col-orig" data-enter-edit="${p.id}" lang="">${esc(p.original_text)}</div>

        <div class="wb-col-trans">
          ${
            isEditing
              ? renderInlineEditorHtml(p, editingDetail)
              : `<div class="wb-trans-view" data-trans-para="${p.id}" data-enter-edit="${p.id}">${transHtml}</div>
                 ${renderNoteComposerHtml(p)}
                 <div class="wb-hover-actions">
                   ${hasPending ? `<button type="button" class="wb-action-btn" data-discard-pending="${p.id}">还原</button>` : ''}
                   ${
                     hasTrans
                       ? `<button type="button" class="wb-action-btn ${isNoteActive ? 'primary-tint' : ''}" data-start-note="${p.id}">${noteCount ? '译注' : '编写译注'}${noteCount ? `<span class="wb-action-count muted">${noteCount}</span>` : ''}</button>`
                       : ''
                   }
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
    if (noteComposer) bindNoteComposerEvents();
  }

  // Replace a single row in place instead of re-rendering the whole page of 50 paragraphs
  function patchRow(pid) {
    const p = findPara(pid);
    const el = document.getElementById(`wb-row-${pid}`);
    if (!p || !el) return;
    el.outerHTML = rowHtml(p);
    if (pid === editingParaId) bindInlineEditorEvents();
    if (noteComposer && noteComposer.paraId === pid) bindNoteComposerEvents();
  }

  function hideNoteHoverPop() {
    if (hoverPopTimer) {
      clearTimeout(hoverPopTimer);
      hoverPopTimer = null;
    }
    document.getElementById('wb-note-hover-pop')?.remove();
  }

  function showNoteHoverPop(anchorEl, p, a, idx) {
    hideNoteHoverPop();
    const typeLabel = a.note_type === 'original_note' ? '原注' : a.note_type === 'allusion' ? '典故注' : '译注';
    const pop = document.createElement('div');
    pop.id = 'wb-note-hover-pop';
    pop.className = 'wb-note-hover-pop';
    pop.innerHTML = `
      <div class="wb-note-hover-head">
        <span class="badge badge-neutral">${esc(typeLabel)}</span>
        <strong class="wb-note-hover-phrase">${esc(a.term_phrase || `注 ${idx + 1}`)}</strong>
      </div>
      <div class="wb-note-hover-body font-serif">${esc(String(a.content || '').slice(0, 140))}${String(a.content || '').length > 140 ? '…' : ''}</div>
      <div class="wb-note-hover-foot">${esc(a.author_name || '编辑部')} · 点击打开译注工作区</div>
    `;
    document.body.appendChild(pop);
    const rect = anchorEl.getBoundingClientRect();
    const pr = pop.getBoundingClientRect();
    const top = rect.top > pr.height + 14 ? rect.top - pr.height - 8 : rect.bottom + 8;
    const left = Math.max(12, Math.min(window.innerWidth - pr.width - 12, rect.left + rect.width / 2 - pr.width / 2));
    pop.style.top = `${top}px`;
    pop.style.left = `${left}px`;
  }

  function hideSelectionNotePop() {
    pendingSelectionNote = null;
    document.getElementById('wb-sel-note-pop')?.remove();
  }

  function showSelectionNotePop(rect, info) {
    hideSelectionNotePop();
    pendingSelectionNote = info;
    const pop = document.createElement('button');
    pop.type = 'button';
    pop.id = 'wb-sel-note-pop';
    pop.className = `wb-sel-note-pop ${info.existingAnnotId !== null ? 'is-existing' : ''}`;
    pop.innerHTML =
      info.existingAnnotId !== null
        ? `<span class="wb-sel-note-plus">✎</span> 编辑此位置译注`
        : `<span class="wb-sel-note-plus">+</span> 编写译注`;
    document.body.appendChild(pop);
    const popRect = pop.getBoundingClientRect();
    const top = Math.max(8, rect.top - popRect.height - 8);
    const left = Math.max(12, Math.min(window.innerWidth - popRect.width - 12, rect.left + rect.width / 2 - popRect.width / 2));
    pop.style.top = `${top}px`;
    pop.style.left = `${left}px`;
    pop.onmousedown = (ev) => ev.preventDefault();
    pop.onclick = (ev) => {
      ev.stopPropagation();
      const target = pendingSelectionNote;
      hideSelectionNotePop();
      window.getSelection?.()?.removeAllRanges();
      if (!target) return;
      if (target.existingAnnotId !== null) {
        openNoteWorkspaceForAnnotation(target.paraId, target.existingAnnotId);
      } else {
        openNoteComposerAt(target.paraId, target.anchorOffset, target.termPhrase);
      }
    };
  }

  function closeNoteComposer() {
    const prevComp = noteComposer?.paraId;
    const prevPick = notePickingParaId;
    noteComposer = null;
    notePickingParaId = null;
    if (prevComp) patchRow(prevComp);
    if (prevPick && prevPick !== prevComp) patchRow(prevPick);
  }

  function startNotePickingForPara(pid, { forcePick = false } = {}) {
    const p = findPara(pid);
    if (!p || !String(p.current_translation || '').trim()) {
      toast('请先撰写该段译文后再添加译注');
      return;
    }
    hideSelectionNotePop();
    hideNoteHoverPop();
    // If paragraph already has notes and caller didn't explicitly ask to pick a brand-new spot,
    // toggle open its unified workspace on the first note (or close if already open on this para)
    if (!forcePick && (p.annotations || []).length > 0) {
      if (noteComposer && noteComposer.paraId === pid) {
        closeNoteComposer();
        return;
      }
      openNoteWorkspaceForAnnotation(pid, p.annotations[0].id);
      return;
    }
    const prevComp = noteComposer?.paraId;
    const prevPick = notePickingParaId;
    noteComposer = null;
    notePickingParaId = pid;
    if (prevComp && prevComp !== pid) patchRow(prevComp);
    if (prevPick && prevPick !== pid) patchRow(prevPick);
    patchRow(pid);
    setFocused(pid, false);
  }

  function openNoteWorkspaceForAnnotation(paraId, annotId, { toggleIfSame = false } = {}) {
    const p = findPara(paraId);
    if (!p) return;
    hideSelectionNotePop();
    hideNoteHoverPop();
    const entries = getParaNoteEntries(p);
    const entry = entries.find((e) => String(e.annot.id) === String(annotId));
    if (!entry) return;

    if (
      toggleIfSame &&
      noteComposer &&
      noteComposer.paraId === paraId &&
      String(noteComposer.editingAnnotId) === String(entry.annot.id) &&
      !isNoteComposerDirty()
    ) {
      closeNoteComposer();
      return;
    }

    if (
      noteComposer &&
      (noteComposer.paraId !== paraId || String(noteComposer.editingAnnotId) !== String(entry.annot.id)) &&
      isNoteComposerDirty() &&
      !confirm('当前译注有未保存的修改，确定切换吗？')
    ) {
      return;
    }

    const a = entry.annot;
    const prevComp = noteComposer?.paraId;
    const prevPick = notePickingParaId;
    const phrase = String(a.term_phrase || '').trim() || inferAnchorPhrase(p.current_translation, entry.offset);
    const noteType = a.note_type || 'translator_note';
    const content = String(a.content || '');

    notePickingParaId = null;
    noteComposer = {
      paraId,
      anchorOffset: entry.offset,
      editingAnnotId: a.id,
      sourceFootnoteNum: Number.isInteger(a.source_footnote_num) ? a.source_footnote_num : null,
      isStaticNote: Boolean(a._static_note),
      isRepositioning: false,
      termPhrase: phrase,
      noteType,
      content,
      origPhrase: phrase,
      origType: noteType,
      origContent: content,
      origOffset: entry.offset,
      authorName: a.author_name || '编辑部',
    };

    if (prevComp && prevComp !== paraId) patchRow(prevComp);
    if (prevPick && prevPick !== paraId && prevPick !== prevComp) patchRow(prevPick);
    patchRow(paraId);
    setFocused(paraId, false);
    const contentEl = document.getElementById('wb-note-content');
    if (contentEl) {
      autoSizeTextarea(contentEl);
      contentEl.focus({ preventScroll: true });
      contentEl.setSelectionRange(contentEl.value.length, contentEl.value.length);
    }
  }

  function openNoteComposerAt(paraId, anchorOffset, termPhrase, { forceNew = false } = {}) {
    const p = findPara(paraId);
    if (!p) return;
    hideSelectionNotePop();
    hideNoteHoverPop();
    const text = String(p.current_translation || '');
    const safeOffset = Math.max(0, Math.min(text.length, Number.isInteger(anchorOffset) ? anchorOffset : text.length));

    // If user is currently repositioning an existing/new note in this paragraph, move its anchor without losing content
    if (!forceNew && noteComposer && noteComposer.paraId === paraId && noteComposer.isRepositioning) {
      const livePhrase = document.getElementById('wb-note-phrase')?.value ?? noteComposer.termPhrase;
      const liveContent = document.getElementById('wb-note-content')?.value ?? noteComposer.content;
      noteComposer.anchorOffset = safeOffset;
      noteComposer.isRepositioning = false;
      noteComposer.content = liveContent;
      if (termPhrase) noteComposer.termPhrase = termPhrase;
      else if (!String(livePhrase || '').trim()) noteComposer.termPhrase = inferAnchorPhrase(text, safeOffset);
      patchRow(paraId);
      const contentEl = document.getElementById('wb-note-content');
      if (contentEl) {
        autoSizeTextarea(contentEl);
        contentEl.focus({ preventScroll: true });
      }
      return;
    }

    // Same position maps to the SAME unified workspace: if a note already exists here, open it for editing!
    if (!forceNew) {
      const matched = findNotesAtPosition(p, safeOffset, termPhrase);
      if (matched.length > 0) {
        openNoteWorkspaceForAnnotation(paraId, matched[0].annot.id);
        return;
      }
    }

    if (noteComposer && isNoteComposerDirty() && !confirm('当前译注有未保存的修改，确定切换吗？')) {
      return;
    }

    const phrase = String(termPhrase || '').trim() || inferAnchorPhrase(text, safeOffset);
    const prevComp = noteComposer?.paraId;
    const prevPick = notePickingParaId;

    notePickingParaId = null;
    noteComposer = {
      paraId,
      anchorOffset: safeOffset,
      editingAnnotId: null,
      sourceFootnoteNum: null,
      isStaticNote: false,
      isRepositioning: false,
      termPhrase: phrase,
      noteType: 'translator_note',
      content: '',
      origPhrase: phrase,
      origType: 'translator_note',
      origContent: '',
      origOffset: safeOffset,
      authorName: '',
    };

    if (prevComp && prevComp !== paraId) patchRow(prevComp);
    if (prevPick && prevPick !== paraId && prevPick !== prevComp) patchRow(prevPick);
    patchRow(paraId);
    setFocused(paraId, false);
    const contentEl = document.getElementById('wb-note-content');
    if (contentEl) {
      autoSizeTextarea(contentEl);
      contentEl.focus({ preventScroll: true });
    }
  }

  function bindNoteComposerEvents() {
    const comp = document.getElementById('wb-note-composer');
    if (!comp || !noteComposer) return;
    const p = findPara(noteComposer.paraId);
    if (!p) return;

    const phraseEl = document.getElementById('wb-note-phrase');
    const contentEl = document.getElementById('wb-note-content');
    const saveBtn = document.getElementById('wb-note-save-btn');
    const delBtn = document.getElementById('wb-note-del-btn');
    const resetBtn = document.getElementById('wb-note-reset-btn');

    if (contentEl) autoSizeTextarea(contentEl);

    const syncDirtyUI = () => {
      if (resetBtn) resetBtn.style.display = isNoteComposerDirty() ? '' : 'none';
    };

    if (phraseEl) {
      phraseEl.oninput = () => {
        if (noteComposer) noteComposer.termPhrase = phraseEl.value;
        syncDirtyUI();
      };
    }
    if (contentEl) {
      contentEl.oninput = () => {
        if (noteComposer) noteComposer.content = contentEl.value;
        autoSizeTextarea(contentEl);
        syncDirtyUI();
      };
    }
    comp.querySelectorAll('[data-note-type]').forEach((btn) => {
      btn.onclick = () => {
        if (!noteComposer) return;
        noteComposer.noteType = btn.dataset.noteType;
        comp.querySelectorAll('[data-note-type]').forEach((b) => b.classList.toggle('active', b === btn));
        syncDirtyUI();
      };
    });

    if (resetBtn) {
      resetBtn.onclick = () => {
        if (!noteComposer) return;
        noteComposer.termPhrase = noteComposer.origPhrase;
        noteComposer.noteType = noteComposer.origType;
        noteComposer.content = noteComposer.origContent;
        noteComposer.anchorOffset = noteComposer.origOffset;
        noteComposer.isRepositioning = false;
        patchRow(p.id);
      };
    }

    if (delBtn) {
      delBtn.onclick = async () => {
        if (!noteComposer || noteComposer.editingAnnotId === null) return;
        const msg = noteComposer.isStaticNote || noteComposer.sourceFootnoteNum !== null
          ? '确定移除这条原译注吗？'
          : '确定删除这条译注吗？';
        if (!confirm(msg)) return;
        delBtn.disabled = true;
        try {
          let newParaId = null;
          if (noteComposer.isStaticNote && noteComposer.sourceFootnoteNum !== null) {
            const res = await api(`/api/paragraphs/${p.id}/annotations`, {
              method: 'POST',
              body: {
                note_type: noteComposer.noteType || 'translator_note',
                term_phrase: '',
                anchor_offset: noteComposer.anchorOffset,
                content: '',
                source_footnote_num: noteComposer.sourceFootnoteNum,
                status: 'hidden',
              },
            });
            newParaId = res?.paragraph_id || null;
          } else {
            await api(`/api/annotations/${noteComposer.editingAnnotId}`, { method: 'DELETE' });
          }
          toast('译注已删除', 'success');
          noteComposer = null;
          notePickingParaId = null;
          await refreshChapterSilently(p.id, newParaId);
        } catch (err) {
          toast(err.message, 'error');
          delBtn.disabled = false;
        }
      };
    }

    const submitNote = async () => {
      if (!noteComposer) return;
      const phrase = String(phraseEl?.value || '').trim() || inferAnchorPhrase(p.current_translation, noteComposer.anchorOffset);
      const content = String(contentEl?.value || '').trim();
      if (!content) {
        toast('请输入译注正文内容', 'error');
        contentEl?.focus();
        return;
      }
      if (noteComposer.editingAnnotId !== null && !isNoteComposerDirty()) {
        closeNoteComposer();
        return;
      }
      if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.textContent = '保存中…';
      }
      try {
        let newParaId = null;
        const isEditingExisting = noteComposer.editingAnnotId !== null;
        if (isEditingExisting && !noteComposer.isStaticNote && Number(noteComposer.editingAnnotId) > 0) {
          await api(`/api/annotations/${noteComposer.editingAnnotId}`, {
            method: 'PATCH',
            body: {
              note_type: noteComposer.noteType || 'translator_note',
              term_phrase: phrase,
              anchor_offset: noteComposer.anchorOffset,
              content,
            },
          });
          toast('译注已更新', 'success');
        } else {
          const payload = {
            note_type: noteComposer.noteType || 'translator_note',
            term_phrase: phrase,
            anchor_offset: noteComposer.anchorOffset,
            content,
          };
          if (noteComposer.sourceFootnoteNum !== null) {
            payload.source_footnote_num = noteComposer.sourceFootnoteNum;
          }
          const res = await api(`/api/paragraphs/${p.id}/annotations`, {
            method: 'POST',
            body: payload,
          });
          newParaId = res?.paragraph_id || null;
          toast(noteComposer.isStaticNote ? '原译注已修订保存' : '译注已保存', 'success');
        }
        noteComposer = null;
        notePickingParaId = null;
        await refreshChapterSilently(p.id, newParaId);
      } catch (err) {
        toast(err.message, 'error');
        if (saveBtn) {
          saveBtn.disabled = false;
          saveBtn.textContent = noteComposer?.editingAnnotId !== null ? '保存修改' : '保存译注';
        }
      }
    };

    if (saveBtn) saveBtn.onclick = submitNote;
    const onInputKey = (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
        ev.preventDefault();
        submitNote();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        if (noteComposer?.isRepositioning) {
          noteComposer.isRepositioning = false;
          patchRow(p.id);
        } else {
          closeNoteComposer();
        }
      } else if (ev.altKey && (ev.key === '[' || ev.key === ']')) {
        ev.preventDefault();
        const entries = getParaNoteEntries(p);
        if (entries.length < 2) return;
        const curIdx = entries.findIndex((e) => String(e.annot.id) === String(noteComposer?.editingAnnotId));
        const step = ev.key === ']' ? 1 : -1;
        const nextIdx = curIdx < 0 ? 0 : (curIdx + step + entries.length) % entries.length;
        openNoteWorkspaceForAnnotation(p.id, entries[nextIdx].annot.id);
      }
    };
    phraseEl?.addEventListener('keydown', onInputKey);
    contentEl?.addEventListener('keydown', onInputKey);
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
    stream.addEventListener('mouseover', (ev) => {
      const ref = ev.target.closest?.('.note-ref');
      if (!ref || !stream.contains(ref)) return;
      const pid = Number(ref.dataset.paraId);
      const aidx = Number(ref.dataset.annotIdx);
      const p = findPara(pid);
      const a = p?.annotations?.[aidx];
      if (!p || !a) return;
      // Don't pop tooltip if this exact note is already open in the inline workspace
      if (noteComposer && noteComposer.paraId === pid && String(noteComposer.editingAnnotId) === String(a.id)) return;
      if (hoverPopTimer) clearTimeout(hoverPopTimer);
      hoverPopTimer = setTimeout(() => showNoteHoverPop(ref, p, a, aidx), 150);
    });

    stream.addEventListener('mouseout', (ev) => {
      const ref = ev.target.closest?.('.note-ref');
      if (ref) hideNoteHoverPop();
    });

    stream.addEventListener('mouseup', () => {
      const sel = window.getSelection?.();
      if (!sel || sel.isCollapsed || !sel.rangeCount) {
        hideSelectionNotePop();
        return;
      }
      const phrase = String(sel.toString() || '').trim();
      if (!phrase) {
        hideSelectionNotePop();
        return;
      }
      const rng = sel.getRangeAt(0);
      const startEl = rng.startContainer.nodeType === 1 ? rng.startContainer : rng.startContainer.parentElement;
      const endEl = rng.endContainer.nodeType === 1 ? rng.endContainer : rng.endContainer.parentElement;
      const transView = startEl?.closest?.('.wb-trans-view');
      if (!transView || !endEl?.closest?.('.wb-trans-view') || endEl.closest('.wb-trans-view') !== transView) {
        hideSelectionNotePop();
        return;
      }
      const pid = Number(transView.dataset.transPara);
      const endOffset = getPlainOffsetFromNode(transView, rng.endContainer, rng.endOffset);
      if (endOffset < 0) return;

      const p = findPara(pid);
      const matched = p ? findNotesAtPosition(p, endOffset, phrase) : [];
      const existingAnnotId = matched.length ? matched[0].annot.id : null;

      // In active note mode, paragraph picking mode, or repositioning, dragging text immediately pins/opens unified workspace
      if (noteMode || notePickingParaId === pid || (noteComposer && noteComposer.paraId === pid)) {
        hideSelectionNotePop();
        sel.removeAllRanges();
        suppressNextNoteClickUntil = Date.now() + 250;
        openNoteComposerAt(pid, endOffset, phrase.slice(0, 32));
        return;
      }

      // In default collapsed mode, show smart floating button ("编辑此位置译注" if existing, else "+ 编写译注")
      const rect = rng.getBoundingClientRect();
      if (rect && (rect.width > 0 || rect.height > 0)) {
        showSelectionNotePop(rect, {
          paraId: pid,
          anchorOffset: endOffset,
          termPhrase: phrase.slice(0, 32),
          existingAnnotId,
        });
      }
    });

    stream.addEventListener('click', async (ev) => {
      const el = ev.target.closest('button, .note-ref, .term-highlight, .wb-trans-view, [data-enter-edit]');
      if (!el || !stream.contains(el)) return;

      if (el.classList.contains('note-ref')) {
        ev.stopPropagation();
        hideSelectionNotePop();
        hideNoteHoverPop();
        const pid = Number(el.dataset.paraId);
        const annotId = el.dataset.annotId;
        if (annotId !== undefined && annotId !== '') {
          openNoteWorkspaceForAnnotation(pid, annotId, { toggleIfSame: true });
        } else {
          const p = findPara(pid);
          const a = p?.annotations?.[Number(el.dataset.annotIdx)];
          if (a) openNoteWorkspaceForAnnotation(pid, a.id, { toggleIfSame: true });
        }
        return;
      }
      if (el.dataset.openNoteId !== undefined) {
        ev.stopPropagation();
        openNoteWorkspaceForAnnotation(Number(el.dataset.notePara), el.dataset.openNoteId);
        return;
      }
      if (el.dataset.addSamePos) {
        ev.stopPropagation();
        const pid = Number(el.dataset.addSamePos);
        const p = findPara(pid);
        if (!p || !noteComposer) return;
        openNoteComposerAt(pid, noteComposer.anchorOffset, noteComposer.termPhrase, { forceNew: true });
        return;
      }
      if (el.dataset.newNotePick) {
        ev.stopPropagation();
        startNotePickingForPara(Number(el.dataset.newNotePick), { forcePick: true });
        return;
      }
      if (el.dataset.toggleReposition) {
        ev.stopPropagation();
        const pid = Number(el.dataset.toggleReposition);
        if (noteComposer && noteComposer.paraId === pid) {
          noteComposer.isRepositioning = !noteComposer.isRepositioning;
          patchRow(pid);
        }
        return;
      }
      if (el.hasAttribute('data-cancel-reposition')) {
        ev.stopPropagation();
        if (noteComposer) {
          noteComposer.isRepositioning = false;
          patchRow(noteComposer.paraId);
        }
        return;
      }
      if (el.dataset.repositionEnd) {
        ev.stopPropagation();
        const pid = Number(el.dataset.repositionEnd);
        const p = findPara(pid);
        if (p && noteComposer && noteComposer.paraId === pid) {
          openNoteComposerAt(pid, String(p.current_translation || '').length, '');
        }
        return;
      }
      if (el.hasAttribute('data-close-note-composer')) {
        ev.stopPropagation();
        closeNoteComposer();
        return;
      }
      if (el.dataset.startNote) {
        ev.stopPropagation();
        startNotePickingForPara(Number(el.dataset.startNote));
        return;
      }
      if (el.dataset.pickParaEnd) {
        ev.stopPropagation();
        const pid = Number(el.dataset.pickParaEnd);
        const endOff = Number(el.dataset.endOffset || 0);
        openNoteComposerAt(pid, endOff, '');
        return;
      }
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
      if (el.dataset.discardPending) {
        ev.stopPropagation();
        discardPendingEdit(Number(el.dataset.discardPending));
        toast('已还原该段修改');
        return;
      }
      if (el.id === 'wb-exit-edit' || el.id === 'prop-cancel-btn') {
        exitInlineEdit();
        return;
      }
      if (el.hasAttribute('data-open-login')) {
        if (typeof state.openAccountModal === 'function') state.openAccountModal('login');
        else document.getElementById('open-account-btn')?.click();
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
        const transView = el.closest('.wb-trans-view');
        const pid = transView ? Number(transView.dataset.transPara) : 0;
        if (transView && (noteMode || notePickingParaId === pid || (noteComposer && noteComposer.paraId === pid))) {
          ev.stopPropagation();
          const clickOff = getCaretOffsetFromPoint(transView, ev.clientX, ev.clientY);
          const p = findPara(pid);
          const safeOff = clickOff >= 0 ? clickOff : String(p?.current_translation || '').length;
          openNoteComposerAt(pid, safeOff, el.textContent.trim());
          return;
        }
        ev.stopPropagation();
        const t = (chapterData.glossary || []).find((g) => String(g.id) === el.dataset.termId);
        if (t) openTermDrawer(t);
        return;
      }
      if (el.classList.contains('wb-trans-view')) {
        const pid = Number(el.dataset.transPara);
        if (noteMode || notePickingParaId === pid || (noteComposer && noteComposer.paraId === pid)) {
          if (Date.now() < suppressNextNoteClickUntil) return;
          if (String(window.getSelection?.() || '').trim()) return;
          const p = findPara(pid);
          if (!p || !String(p.current_translation || '').trim()) {
            toast('请先撰写该段译文后再添加译注');
            return;
          }
          const clickOff = getCaretOffsetFromPoint(el, ev.clientX, ev.clientY);
          const safeOff = clickOff >= 0 ? clickOff : String(p.current_translation || '').length;
          openNoteComposerAt(pid, safeOff, '');
          return;
        }
        // Seamless direct-in-place click-to-edit right at the clicked character offset!
        if (String(window.getSelection?.() || '').trim()) return;
        const clickOff = getCaretOffsetFromPoint(el, ev.clientX, ev.clientY);
        setFocused(pid, false);
        if (pid !== editingParaId) enterInlineEdit(pid, clickOff >= 0 ? clickOff : null);
        return;
      }
      if (el.dataset.enterEdit) {
        // Don't hijack text selection (e.g. copying a phrase from the original)
        if (String(window.getSelection?.() || '').trim()) return;
        const pid = Number(el.dataset.enterEdit);
        if (noteMode) {
          const p = findPara(pid);
          if (p && String(p.current_translation || '').trim()) {
            startNotePickingForPara(pid);
          } else {
            toast('请先退出译注模式并撰写该段译文');
          }
          return;
        }
        setFocused(pid, false);
        if (pid !== editingParaId) enterInlineEdit(pid, null);
      }
    });
  }

  async function enterInlineEdit(paraId, initialCaret = null) {
    const prev = editingParaId;
    editingParaId = paraId;
    editingInitialCaret = initialCaret;
    editingDetail = detailCache.get(paraId) || null;
    if (prev && prev !== paraId) patchRow(prev);
    // Render seamless in-place textarea immediately with ZERO loading flash!
    patchRow(paraId);
    focusEditor(initialCaret);

    // Quietly fetch detail in background only to populate glossary warnings / pending count if not cached
    if (!editingDetail) {
      try {
        const detail = await fetchParaDetail(paraId, true);
        if (editingParaId !== paraId) return;
        editingDetail = detail;
        // Update glossary warnings / drawer link count without disrupting the active textarea focus
        const warnCount = detail?.glossaryWarnings?.length || 0;
        const pendCnt = (detail?.proposals || []).filter((x) => x.status === 'pending_discussion' || x.status === 'risk_hold').length;
        const drawerBtn = document.querySelector(`#wb-row-${paraId} [data-open-drawer="${paraId}"]`);
        if (drawerBtn && pendCnt > 0) drawerBtn.textContent = `讨论与历史 (${pendCnt})`;
        if (warnCount > 0) {
          const liveBox = document.getElementById('prop-live-check');
          if (liveBox && !liveBox.querySelector('.alert-warn')) {
            liveBox.insertAdjacentHTML(
              'beforeend',
              `<div class="alert alert-warn text-sm mt-8"><strong>术语提醒：</strong>未检出 ${detail.glossaryWarnings
                .map((w) => `<strong>${esc(w.standard_translation)}</strong>（${esc(w.original_term)}）`)
                .join('、')}</div>`
            );
          }
        }
      } catch {
        // ignore background detail fetch failure
      }
    }
  }

  function focusEditor(caretPos = null) {
    const ta = document.getElementById('prop-text');
    if (!ta) return;
    autoSizeTextarea(ta);
    if (document.activeElement !== ta) {
      ta.focus({ preventScroll: true });
      const pos = Number.isInteger(caretPos) && caretPos >= 0 ? Math.min(ta.value.length, caretPos) : ta.value.length;
      ta.setSelectionRange(pos, pos);
    }
  }

  function exitInlineEdit() {
    const prev = editingParaId;
    editingParaId = null;
    editingDetail = null;
    editingInitialCaret = null;
    if (prev) {
      patchRow(prev);
      setFocused(prev, false);
    }
  }

  function bindInlineEditorEvents() {
    const p = findPara(editingParaId);
    if (!p) return;

    const textEl = document.getElementById('prop-text');
    const statusHint = document.getElementById('prop-status-hint');
    const liveBox = document.getElementById('prop-live-check');
    const resetBtn = document.getElementById('prop-reset');

    if (!textEl) return;
    autoSizeTextarea(textEl);

    const baseText = p.current_translation || '';
    let checkTimer;

    const syncStatusLine = () => {
      const dirty = textEl.value !== baseText;
      if (statusHint) {
        statusHint.textContent = dirty
          ? `已暂存修改 · ${countChars(textEl.value)} 字 · 点击右上角统一提交`
          : `${countChars(textEl.value)} 字 · 修改后点右上角统一提交`;
        statusHint.classList.toggle('is-dirty', dirty);
      }
      if (resetBtn) resetBtn.style.display = dirty ? '' : 'none';
      const row = document.getElementById(`wb-row-${p.id}`);
      if (row) row.classList.toggle('has-pending', dirty);
    };
    syncStatusLine();

    const runLiveCheck = () => {
      clearTimeout(checkTimer);
      checkTimer = setTimeout(async () => {
        const val = textEl.value.trim();
        if (!val || val === baseText.trim()) {
          if (liveBox) liveBox.innerHTML = '';
          return;
        }
        try {
          const chk = await api(`/api/paragraphs/${p.id}/check-glossary`, {
            method: 'POST',
            body: { proposed_text: val, reason_category: REASON_CATEGORIES[0], reason_note: '' },
          });
          if (!liveBox || !document.body.contains(liveBox)) return;
          if (chk.warnings?.length) {
            liveBox.innerHTML = `<div class="alert alert-warn text-sm mt-8">术语提醒：建议保留 ${chk.warnings
              .map((w) => `<strong>${esc(w.standard_translation)}</strong>`)
              .join('、')}</div>`;
          } else {
            liveBox.innerHTML = '';
          }
        } catch {
          // ignore
        }
      }, 450);
    };

    const onTextChanged = () => {
      autoSizeTextarea(textEl);
      setPendingEdit(p, textEl.value);
      syncStatusLine();
      runLiveCheck();
    };

    textEl.addEventListener('input', onTextChanged);
    textEl.addEventListener('keydown', (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
        ev.preventDefault();
        setPendingEdit(p, textEl.value);
        if (pendingEdits.size > 0) openBatchSubmitModal();
        else toast('当前暂无待提交的修改');
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        setPendingEdit(p, textEl.value);
        exitInlineEdit();
      }
    });

    const insertAi = document.getElementById('prop-insert-ai');
    if (insertAi) {
      insertAi.onclick = () => {
        textEl.value = p.ai_draft || '';
        onTextChanged();
        textEl.focus();
      };
    }
    const addNoteBtn = document.getElementById('prop-add-note');
    if (addNoteBtn) {
      addNoteBtn.onclick = () => {
        const s = textEl.selectionStart ?? textEl.value.length;
        const e = textEl.selectionEnd ?? textEl.value.length;
        const selPhrase = e > s ? textEl.value.slice(s, e).trim().slice(0, 32) : '';
        const anchorOff = Math.min(String(p.current_translation || '').length, e);
        openNoteComposerAt(p.id, anchorOff, selPhrase);
      };
    }
    if (resetBtn) {
      resetBtn.onclick = () => {
        textEl.value = baseText;
        onTextChanged();
        textEl.focus();
      };
    }
  }

  function openBatchSubmitModal() {
    // Flush any active textarea first
    if (editingParaId) {
      const ta = document.getElementById('prop-text');
      const p = findPara(editingParaId);
      if (ta && p) setPendingEdit(p, ta.value);
    }
    const items = [...pendingEdits.values()].sort((a, b) => a.para_index - b.para_index);
    if (!items.length) {
      toast('当前没有待提交的修改');
      return;
    }
    if (!canContribute()) {
      toast('请先登录后再统一提交修改', 'error');
      if (typeof state.openAccountModal === 'function') state.openAccountModal('login');
      return;
    }

    const selectedIds = new Set(items.map((it) => it.paraId));

    const close = openModal(
      `提交本次修改 · 共 ${items.length} 处`,
      `
        <div class="wb-batch-intro text-sm text-muted mb-12">
          《${esc(chapterData.book.title)}》 · 第 ${chapterData.chapter.chapter_index} 章《${esc(chapterData.chapter.title)}》
        </div>

        <div class="wb-batch-list" id="wb-batch-list">
          ${items
            .map((it) => {
              const diff = computeLocalDiff(it.baseText, it.text);
              return `
              <div class="wb-batch-item" data-batch-row="${it.paraId}">
                <div class="flex-between mb-8">
                  <label class="flex-row" style="gap:8px;cursor:pointer">
                    <input type="checkbox" class="wb-batch-chk" data-batch-id="${it.paraId}" checked />
                    <span class="wb-para-tag">§${it.para_index}${it.anchor ? ' · ' + esc(it.anchor) : ''}</span>
                    <span class="text-sm text-muted">${!it.baseText.trim() ? '首译' : '修订'}</span>
                  </label>
                  <button type="button" class="wb-micro-link" data-batch-discard="${it.paraId}">撤销此段</button>
                </div>
                <div class="diff-box" style="background:var(--bg);font-size:13.5px">${renderDiffHtml(diff)}</div>
              </div>`;
            })
            .join('')}
        </div>

        <div class="wb-batch-controls mt-12">
          <div class="flex-row mb-8" style="gap:8px;flex-wrap:wrap">
            <select class="select" id="batch-reason" style="min-width:150px">
              ${REASON_CATEGORIES.map((rc) => `<option value="${esc(rc)}">${esc(rc)}</option>`).join('')}
            </select>
            <input type="text" class="input" id="batch-note" style="flex:1;min-width:200px" placeholder="本次统一修改说明（选填；大幅改动建议 ≥ 8 字）" />
          </div>

          ${
            isEditor()
              ? `<label class="wb-batch-opt mb-8">
                  <input type="checkbox" id="batch-auto-approve" checked />
                  <span>审校编辑权限：提交后<strong>直接采纳合入正式译文</strong>（取消勾选则作为讨论建议）</span>
                </label>`
              : ''
          }

          ${
            !state.user.agreed_license
              ? `<label class="wb-batch-opt mb-8">
                  <input type="checkbox" id="batch-license" />
                  <span>同意 <strong>CC BY-SA 4.0 开放共享协议</strong></span>
                </label>`
              : ''
          }

          <div class="flex-between mt-12">
            <span class="text-sm text-muted" id="batch-progress-text">已选 ${selectedIds.size} / ${items.length} 处修改</span>
            <div class="flex-row" style="gap:8px">
              <button type="button" class="btn btn-sm" id="batch-cancel-btn">继续编辑</button>
              <button type="button" class="btn btn-primary btn-sm" id="batch-confirm-btn">确认提交（${selectedIds.size}）</button>
            </div>
          </div>
        </div>
      `,
      { modalClass: 'modal-lg' }
    );

    const confirmBtn = document.getElementById('batch-confirm-btn');
    const progText = document.getElementById('batch-progress-text');
    const syncSelectedCount = () => {
      const n = selectedIds.size;
      if (progText) progText.textContent = `已选 ${n} / ${pendingEdits.size} 处修改`;
      if (confirmBtn) {
        confirmBtn.disabled = n === 0;
        confirmBtn.textContent = `确认提交（${n}）`;
      }
    };

    document.getElementById('batch-cancel-btn').onclick = close;
    document.querySelectorAll('.wb-batch-chk').forEach((chk) => {
      chk.onchange = () => {
        const pid = Number(chk.dataset.batchId);
        if (chk.checked) selectedIds.add(pid);
        else selectedIds.delete(pid);
        syncSelectedCount();
      };
    });
    document.querySelectorAll('[data-batch-discard]').forEach((btn) => {
      btn.onclick = () => {
        const pid = Number(btn.dataset.batchDiscard);
        selectedIds.delete(pid);
        discardPendingEdit(pid);
        document.querySelector(`[data-batch-row="${pid}"]`)?.remove();
        if (pendingEdits.size === 0) {
          close();
          toast('已撤销全部暂存修改');
          return;
        }
        syncSelectedCount();
      };
    });

    confirmBtn.onclick = async () => {
      const licenseBox = document.getElementById('batch-license');
      const agreedLicense = state.user.agreed_license || Boolean(licenseBox?.checked);
      if (!agreedLicense) {
        toast('请先勾选同意 CC BY-SA 4.0 开放共享协议', 'error');
        licenseBox?.focus();
        return;
      }
      const reasonCategory = document.getElementById('batch-reason')?.value || REASON_CATEGORIES[0];
      const reasonNote = document.getElementById('batch-note')?.value?.trim() || '';
      const autoApprove = Boolean(document.getElementById('batch-auto-approve')?.checked && isEditor());

      const toSubmit = items.filter((it) => selectedIds.has(it.paraId) && pendingEdits.has(it.paraId));
      if (!toSubmit.length) return;

      confirmBtn.disabled = true;
      let okCount = 0;
      let riskCount = 0;
      const errors = [];

      for (let i = 0; i < toSubmit.length; i++) {
        const it = toSubmit[i];
        confirmBtn.textContent = `正在提交 ${i + 1}/${toSubmit.length}…`;
        if (progText) progText.textContent = `正在提交第 §${it.para_index} 段（${i + 1}/${toSubmit.length}）…`;
        try {
          if (!String(it.text || '').trim()) {
            throw new Error(`§${it.para_index} 译文不能为空`);
          }
          const res = await api(`/api/paragraphs/${it.paraId}/proposals`, {
            method: 'POST',
            body: {
              proposed_text: it.text,
              reason_category: reasonCategory,
              reason_note: reasonNote,
              agreed_license: agreedLicense,
            },
          });
          if (!state.user.agreed_license) state.user.agreed_license = true;
          if (res.status === 'risk_hold') riskCount++;
          if (autoApprove && res.id) {
            await api(`/api/proposals/${res.id}/review`, {
              method: 'POST',
              body: {
                decision: 'approve',
                next_status: '已初校',
                review_note: reasonNote || '编辑统一校译直接合入',
              },
            });
          }
          pendingEdits.delete(it.paraId);
          clearDraft(it.paraId);
          okCount++;
        } catch (err) {
          errors.push(`§${it.para_index}：${err.message}`);
        }
      }

      editingParaId = null;
      editingDetail = null;
      syncSubmitButton();
      close();
      await loadChapter();

      if (errors.length) {
        toast(`已提交 ${okCount} 处，${errors.length} 处失败（${errors[0]}）`, 'error');
      } else if (autoApprove) {
        toast(`已成功提交并合入 ${okCount} 处修改！`, 'success');
      } else if (riskCount > 0) {
        toast(`已提交 ${okCount} 处修改（其中 ${riskCount} 处因改幅较大进入风控待审）`, 'success');
      } else {
        toast(`已统一提交 ${okCount} 处修改！`, 'success');
      }
    };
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
    } else if (e.key === 'Escape') {
      if (noteComposer?.isRepositioning) {
        noteComposer.isRepositioning = false;
        patchRow(noteComposer.paraId);
      } else if (noteComposer || notePickingParaId) {
        closeNoteComposer();
      } else if (noteMode) {
        noteMode = false;
        syncToolbarState();
      } else if (editingParaId) {
        exitInlineEdit();
      }
    } else if (e.key === '?') {
      openHelpModal();
    }
  };
  const onDocMouseDown = (ev) => {
    if (!ev.target.closest?.('#wb-sel-note-pop')) hideSelectionNotePop();
  };
  const onWinScroll = () => {
    hideSelectionNotePop();
    hideNoteHoverPop();
  };
  document.addEventListener('keydown', onKey);
  document.addEventListener('mousedown', onDocMouseDown);
  window.addEventListener('scroll', onWinScroll, { passive: true });
  state.routeCleanup = () => {
    hideSelectionNotePop();
    hideNoteHoverPop();
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('mousedown', onDocMouseDown);
    window.removeEventListener('scroll', onWinScroll);
  };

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
                  <div class="flex-row" style="gap:6px">
                    <span class="text-sm text-muted">${a.note_type === 'original_note' ? '原注' : a.note_type === 'allusion' ? '典故注' : '译注'}</span>
                    <button type="button" class="wb-micro-link" data-drawer-edit-note="${esc(a.id)}">${canEditAnnotation(a) ? '编辑' : '定位'}</button>
                  </div>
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
                <div class="flex-row mb-8" style="gap:6px">
                  <input class="input" style="flex:1;font-size:13px" name="term_phrase" required placeholder="锚点词句 / 典故名称" />
                  <select class="select" name="note_type" style="width:92px;padding:6px 8px;font-size:12.5px">
                    <option value="translator_note">译注</option>
                    <option value="allusion">典故注</option>
                    <option value="original_note">原注</option>
                  </select>
                </div>
                <textarea class="textarea mb-8" style="font-size:13px" name="content" rows="2" required placeholder="简明译注或典故释义…"></textarea>
                <button class="btn btn-xs" type="submit">+ 添加译注</button>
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

    tabRoot.querySelectorAll('[data-drawer-edit-note]').forEach((btn) => {
      btn.onclick = () => {
        const annotId = btn.dataset.drawerEditNote;
        document.getElementById('drawer-root').innerHTML = '';
        activeDrawerParaId = null;
        openNoteWorkspaceForAnnotation(p.id, annotId);
        scrollRowIntoView(p.id, 'nearest');
      };
    });

    const annotForm = document.getElementById('add-annot-form');
    if (annotForm) {
      annotForm.onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          await api(`/api/paragraphs/${p.id}/annotations`, {
            method: 'POST',
            body: {
              note_type: fd.get('note_type') || 'translator_note',
              term_phrase: fd.get('term_phrase'),
              content: fd.get('content'),
            },
          });
          toast('已添加译注', 'success');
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
