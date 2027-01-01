import { isCloudMode, cloudApi } from './supabaseAdapter.js';

export const state = {
  user: null,
  demoAccounts: [],
  cloudMode: isCloudMode(),
  libraryFilters: { q: '', era: '', category: '', language: '', status: '' },
  libraryFacets: { eras: [], categories: [], languages: [], statuses: ['筹备中', '校对中', '已定稿'] },
  onLibraryFilterChange: null,
  routeCleanup: null,
};

export async function api(path, options = {}) {
  if (isCloudMode()) {
    return await cloudApi(path, options);
  }
  const opts = {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    credentials: 'same-origin',
    ...options,
  };
  if (opts.body && typeof opts.body !== 'string') {
    opts.body = JSON.stringify(opts.body);
  }
  const res = await fetch(path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `请求失败 (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function toast(msg, type = 'default') {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast ${type === 'error' ? 'toast-error' : type === 'success' ? 'toast-success' : ''}`;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.textContent = msg;
  root.appendChild(el);
  setTimeout(() => {
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 220);
  }, 4000);
}

export function roleLabel(role) {
  const map = {
    guest: '普通读者 / 访客',
    contributor: '注册贡献者',
    reviewer: '图书审校 / 编辑',
    admin: '平台管理员',
  };
  return map[role] || role;
}

export function statusBadge(status) {
  return `<span class="badge badge-${esc(status)}">${esc(status)}</span>`;
}

export function isOriginalOnlyBook(book) {
  if (!book) return false;
  if (book.has_translation === false) return true;
  if (book.has_translation === true) return false;
  return !book.pdf_filename && book.status === '筹备中';
}

export function bookStatusBadge(book) {
  if (isOriginalOnlyBook(book)) {
    return `<span class="badge badge-仅原文">仅原文 · 待译</span>`;
  }
  return statusBadge(book.status);
}

export function renderDiffHtml(diffObj) {
  if (!diffObj || !Array.isArray(diffObj.segments)) return '';
  return diffObj.segments
    .map((s) => {
      if (s.type === 'ins') return `<ins class="diff-ins">${esc(s.text)}</ins>`;
      if (s.type === 'del') return `<del class="diff-del">${esc(s.text)}</del>`;
      return esc(s.text);
    })
    .join('');
}

export function formatTime(iso) {
  if (!iso) return '';
  return String(iso).replace('T', ' ').slice(0, 16);
}

/**
 * Highlight known glossary terms inside Chinese translation text for immersive side-drawer lookup.
 * Candidate phrases are computed once per glossary array (memoised) instead of once per paragraph.
 */
const glossaryCandidateCache = new WeakMap();
function getGlossaryCandidates(glossary) {
  let cached = glossaryCandidateCache.get(glossary);
  if (cached) return cached;
  cached = [];
  for (const g of glossary) {
    const parts = String(g.standard_translation || '')
      .split(/[\/／、;；]/)
      .map((s) => s.replace(/（[^）]*）|\([^)]*\)/g, '').trim())
      .filter((s) => s.length >= 2 && s.length <= 12);
    for (const p of parts) cached.push({ phrase: p, term: g });
  }
  cached.sort((a, b) => b.phrase.length - a.phrase.length);
  glossaryCandidateCache.set(glossary, cached);
  return cached;
}

/** Unified page-level loading placeholder used by every route while data is fetched. */
export function loadingHtml(text = '正在加载…') {
  return `<div class="page-loading" role="status" aria-live="polite"><span class="page-loading-dots" aria-hidden="true"><i></i><i></i><i></i></span><span>${esc(text)}</span></div>`;
}

export function isTypingTarget(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

/**
 * Highlight known glossary terms inside Chinese translation text for immersive side-drawer lookup.
 */
export function highlightGlossaryTerms(text, glossary = []) {
  if (!text || !glossary.length) return esc(text);

  const candidates = getGlossaryCandidates(glossary);

  // Pick up to 12 unique phrases actually present in this paragraph
  const found = [];
  const seen = new Set();
  for (const c of candidates) {
    if (!seen.has(c.phrase) && text.includes(c.phrase)) {
      seen.add(c.phrase);
      found.push(c);
      if (found.length >= 12) break;
    }
  }
  if (!found.length) return esc(text);

  const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(${found.map((f) => escapeRegex(f.phrase)).join('|')})`, 'g');
  const mapByPhrase = new Map(found.map((f) => [f.phrase, f.term]));

  return text
    .split(pattern)
    .map((part) => {
      const t = mapByPhrase.get(part);
      if (t) {
        return `<span class="term-highlight" data-term-id="${t.id}" title="点击查看术语释义：${esc(t.original_term)}">${esc(part)}</span>`;
      }
      return esc(part);
    })
    .join('');
}

export function openDrawer(title, bodyHtml) {
  const root = document.getElementById('drawer-root');
  root.innerHTML = `
    <div class="drawer-backdrop" id="drawer-close-bg"></div>
    <aside class="side-drawer" role="dialog" aria-label="${esc(title)}">
      <div class="drawer-head">
        <h3 class="panel-title">${esc(title)}</h3>
        <button class="icon-btn" id="drawer-close-btn" aria-label="关闭" title="关闭 (Esc)">✕</button>
      </div>
      <div class="drawer-body">${bodyHtml}</div>
    </aside>
  `;
  const onKey = (e) => {
    if (e.key === 'Escape') close();
  };
  const close = () => {
    document.removeEventListener('keydown', onKey);
    root.innerHTML = '';
  };
  document.addEventListener('keydown', onKey);
  document.getElementById('drawer-close-bg').onclick = close;
  document.getElementById('drawer-close-btn').onclick = close;
  return close;
}

export function openModal(title, bodyHtml, opts = {}) {
  const root = document.getElementById('modal-root');
  const modalClass = opts.modalClass ? `modal ${opts.modalClass}` : 'modal';
  root.innerHTML = `
    <div class="overlay" id="modal-overlay">
      <div class="${modalClass}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        ${
          opts.hideHeader
            ? ''
            : `<div class="modal-head">
                 <h3 class="panel-title">${esc(title)}</h3>
                 <button type="button" class="icon-btn" id="modal-close-btn" aria-label="关闭" title="关闭 (Esc)">✕</button>
               </div>`
        }
        <div id="modal-body">${bodyHtml}</div>
      </div>
    </div>
  `;
  const onKey = (e) => {
    if (e.key === 'Escape') close();
  };
  const close = () => {
    document.removeEventListener('keydown', onKey);
    root.innerHTML = '';
  };
  document.addEventListener('keydown', onKey);
  const closeBtn = document.getElementById('modal-close-btn');
  if (closeBtn) closeBtn.onclick = close;
  document.getElementById('modal-overlay').onclick = (e) => {
    if (e.target.id === 'modal-overlay') close();
  };
  return close;
}

// Smooth cross-theme route transition veil (dark bookshelf <-> warm paper reader)
let veilSafetyTimer = null;

export function getReaderPaperColor() {
  const t = localStorage.getItem('reader_theme') || 'paper';
  if (t === 'sepia') return '#F3EAD8';
  if (t === 'night') return '#161618';
  return '#FAF7F2';
}

export function isRouteVeilActive() {
  const el = document.getElementById('route-veil');
  return Boolean(el && el.classList.contains('is-visible'));
}

export function beginRouteVeil(color = '#FAF7F2') {
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  clearTimeout(veilSafetyTimer);
  let el = document.getElementById('route-veil');
  if (!el) {
    el = document.createElement('div');
    el.id = 'route-veil';
    el.className = 'route-veil';
    el.setAttribute('aria-hidden', 'true');
    document.body.appendChild(el);
  }
  el.classList.remove('is-leaving');
  el.style.backgroundColor = color;
  if (reduce) {
    el.classList.add('is-visible');
    veilSafetyTimer = setTimeout(() => finishRouteVeil(), 2500);
    return Promise.resolve();
  }
  // Force reflow so opacity transition always runs cleanly
  void el.offsetWidth;
  el.classList.add('is-visible');
  veilSafetyTimer = setTimeout(() => finishRouteVeil(), 3200);
  return new Promise((resolve) => setTimeout(resolve, 330));
}

export function finishRouteVeil() {
  clearTimeout(veilSafetyTimer);
  const el = document.getElementById('route-veil');
  if (!el || el.classList.contains('is-leaving')) return;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (!el.isConnected) return;
      el.classList.remove('is-visible');
      el.classList.add('is-leaving');
      setTimeout(() => {
        if (el.isConnected && el.classList.contains('is-leaving')) el.remove();
      }, 480);
    });
  });
}
