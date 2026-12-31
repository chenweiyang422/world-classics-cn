import { isCloudMode, cloudApi } from './supabaseAdapter.js';

export const state = {
  user: null,
  demoAccounts: [],
  cloudMode: isCloudMode(),
  libraryFilters: { q: '', era: '', category: '', language: '', status: '' },
  libraryFacets: { eras: [], categories: [], languages: [], statuses: ['筹备中', '校对中', '已定稿'] },
  onLibraryFilterChange: null,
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
  el.textContent = msg;
  root.appendChild(el);
  setTimeout(() => el.remove(), 4200);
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
 */
export function highlightGlossaryTerms(text, glossary = []) {
  if (!text || !glossary.length) return esc(text);

  // Build map of clean Chinese phrases -> term object (longest first)
  const candidates = [];
  for (const g of glossary) {
    const parts = String(g.standard_translation || '')
      .split(/[\/／、;；]/)
      .map((s) => s.replace(/（[^）]*）|\([^)]*\)/g, '').trim())
      .filter((s) => s.length >= 2 && s.length <= 12);
    for (const p of parts) {
      candidates.push({ phrase: p, term: g });
    }
  }
  candidates.sort((a, b) => b.phrase.length - a.phrase.length);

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
      <div class="flex-between mb-12" style="padding-bottom:10px;border-bottom:1px solid var(--border)">
        <h3 class="panel-title">${esc(title)}</h3>
        <button class="btn btn-sm" id="drawer-close-btn">关闭 ✕</button>
      </div>
      <div>${bodyHtml}</div>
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
            : `<div class="flex-between mb-12" style="padding-bottom:10px;border-bottom:1px solid var(--border)">
                 <h3 class="panel-title">${esc(title)}</h3>
                 <button type="button" class="btn btn-sm" id="modal-close-btn">关闭 ✕</button>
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
