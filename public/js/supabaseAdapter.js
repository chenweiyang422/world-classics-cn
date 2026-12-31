/**
 * Zero-dependency Supabase Cloud Adapter (GoTrue Auth + PostgREST + RPC)
 * Automatically activated when window.__APP_ENV__.SUPABASE_URL & SUPABASE_ANON_KEY are injected at build time.
 * Keeps 100% API parity with the local SQLite server so all frontend modules work identically in cloud & local modes.
 */

const SESSION_KEY = 'worldclassics_supabase_session_v1';

let manifestPromise = null;
const shardCache = new Map();
const staticParaLookup = new Map();

async function loadCorpusManifest() {
  if (!manifestPromise) {
    manifestPromise = fetch('./corpus/manifest.json')
      .then((r) => (r.ok ? r.json() : { books: [] }))
      .catch(() => ({ books: [] }));
  }
  const data = await manifestPromise;
  const map = new Map();
  for (const b of data?.books || []) map.set(b.slug, b);
  return map;
}

async function loadBookShard(slug) {
  if (!slug) return null;
  if (shardCache.has(slug)) return shardCache.get(slug);
  const p = fetch(`./corpus/${encodeURIComponent(slug)}.json`)
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  shardCache.set(slug, p);
  return p;
}

export function isCloudMode() {
  const env = window.__APP_ENV__ || {};
  return Boolean(env.SUPABASE_URL && env.SUPABASE_ANON_KEY);
}

function getEnv() {
  const env = window.__APP_ENV__ || {};
  return {
    url: String(env.SUPABASE_URL || '').replace(/\/+$/, ''),
    anonKey: String(env.SUPABASE_ANON_KEY || ''),
  };
}

function loadSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveSession(sess) {
  if (!sess) localStorage.removeItem(SESSION_KEY);
  else localStorage.setItem(SESSION_KEY, JSON.stringify(sess));
}

export function translateAuthError(rawMsg = '', code = '') {
  const m = String(rawMsg || '').toLowerCase();
  const c = String(code || '').toLowerCase();
  if (c === 'invalid_credentials' || m.includes('invalid login credentials')) {
    return '邮箱或密码不正确。若之前使用过免密魔法链接，可切换到「邮箱免密」登录，或在下方点「忘记密码」设置密码。';
  }
  if (c === 'email_not_confirmed' || m.includes('email not confirmed')) {
    return '该邮箱尚未完成验证，请前往收件箱点击最新一封验证邮件里的确认链接。';
  }
  if (
    c === 'over_email_send_rate_limit' ||
    c === 'over_request_rate_limit' ||
    m.includes('rate limit') ||
    m.includes('only request this after')
  ) {
    return '发送过于频繁，请稍等片刻再试（默认免费邮件通道有每小时发信频次限制）。';
  }
  if (c === 'user_already_exists' || m.includes('already registered') || m.includes('already exists')) {
    return '该邮箱已注册，请直接切换到「密码登录」或「邮箱免密」登录。';
  }
  if (c === 'weak_password' || m.includes('password should be at least')) {
    return '密码长度不足，请至少输入 6 位字符。';
  }
  if (c === 'same_password' || m.includes('different from the old password')) {
    return '新密码不能与当前密码相同，请换一个密码。';
  }
  if (c === 'otp_expired' || m.includes('expired') || m.includes('one-time token')) {
    return '登录/验证链接已失效或已被更新的邮件覆盖，请点击收件箱中最新一封邮件，或重新登录。';
  }
  if (c === 'signup_disabled' || m.includes('signups not allowed')) {
    return '当前暂未开放新用户注册，请联系管理员。';
  }
  if (m.includes('unable to validate email') || m.includes('invalid email')) {
    return '请输入格式正确的电子邮箱地址。';
  }
  return rawMsg || '操作失败，请稍后重试。';
}

/**
 * Capture Supabase Magic Link / GitHub OAuth / Password Recovery redirect tokens or error params from URL hash
 */
export function captureAuthRedirectFromHash() {
  if (!isCloudMode()) return { ok: false };
  const h = location.hash || '';
  if (h.includes('access_token=')) {
    const params = new URLSearchParams(h.replace(/^#\/?/, ''));
    const access_token = params.get('access_token');
    const refresh_token = params.get('refresh_token');
    const type = params.get('type') || '';
    if (access_token) {
      saveSession({ access_token, refresh_token, saved_at: Date.now() });
      history.replaceState(null, '', location.pathname + '#/');
      return { ok: true, recovery: type === 'recovery' };
    }
  }
  if (h.includes('error=') || h.includes('error_code=')) {
    const params = new URLSearchParams(h.replace(/^#\/?/, ''));
    const code = params.get('error_code') || params.get('error') || '';
    const desc = (params.get('error_description') || '').replace(/\+/g, ' ');
    history.replaceState(null, '', location.pathname + '#/');
    return { ok: false, error: translateAuthError(desc, code) };
  }
  return { ok: false };
}

async function sbFetch(endpoint, { method = 'GET', body, headers = {}, prefer } = {}) {
  const { url, anonKey } = getEnv();
  const sess = loadSession();
  const reqHeaders = {
    apikey: anonKey,
    ...headers,
  };
  if (sess?.access_token) {
    reqHeaders.Authorization = `Bearer ${sess.access_token}`;
  } else if (anonKey.startsWith('eyJ')) {
    reqHeaders.Authorization = `Bearer ${anonKey}`;
  }
  if (body !== undefined && !reqHeaders['Content-Type']) {
    reqHeaders['Content-Type'] = 'application/json';
  }
  if (prefer) reqHeaders.Prefer = prefer;

  const res = await fetch(`${url}${endpoint}`, {
    method,
    headers: reqHeaders,
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });

  if (res.status === 204) return null;
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { message: text };
  }

  if (!res.ok) {
    // Handle expired token cleanly
    if (res.status === 401 && sess?.refresh_token && !endpoint.includes('/auth/v1/token')) {
      const refreshed = await refreshAccessToken(sess.refresh_token);
      if (refreshed) return sbFetch(endpoint, { method, body, headers, prefer });
      saveSession(null);
    }
    const rawMsg = json?.message || json?.error_description || json?.msg || json?.error || `云端请求失败 (${res.status})`;
    const errCode = json?.error_code || json?.code || '';
    const msg = endpoint.startsWith('/auth/') ? translateAuthError(rawMsg, errCode) : rawMsg;
    const err = new Error(msg);
    err.status = res.status;
    err.data = json;
    throw err;
  }
  return json;
}

async function refreshAccessToken(refreshToken) {
  try {
    const { url, anonKey } = getEnv();
    const res = await fetch(`${url}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { apikey: anonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
    if (!res.ok) return false;
    const data = await res.json();
    if (data.access_token) {
      saveSession({ access_token: data.access_token, refresh_token: data.refresh_token || refreshToken, saved_at: Date.now() });
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

// --- Client-side Diff & Glossary Consistency Helper (mirrors src/textUtils.js) ---
function computeDiff(oldText = '', newText = '') {
  if (oldText === newText) {
    return { segments: oldText ? [{ type: 'equal', text: oldText }] : [], addedChars: 0, removedChars: 0, changeRatio: 0 };
  }
  const tok = (t) => t.match(/[A-Za-z0-9_\u0370-\u03ff\u1f00-\u1fff]+|\s+|./gu) || [];
  let a = tok(oldText);
  let b = tok(newText);
  if (a.length * b.length > 140000) {
    a = oldText.split(/(?<=[。？！；，,.!?;:\n])/u).filter(Boolean);
    b = newText.split(/(?<=[。？！；，,.!?;:\n])/u).filter(Boolean);
  }
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const ma = a.slice(p, a.length - s);
  const mb = b.slice(p, b.length - s);
  const dp = Array.from({ length: ma.length + 1 }, () => new Uint16Array(mb.length + 1));
  for (let i = ma.length - 1; i >= 0; i--) {
    for (let j = mb.length - 1; j >= 0; j--) {
      dp[i][j] = ma[i] === mb[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const raw = [];
  if (p > 0) raw.push({ type: 'equal', text: a.slice(0, p).join('') });
  let i = 0, j = 0;
  while (i < ma.length && j < mb.length) {
    if (ma[i] === mb[j]) { raw.push({ type: 'equal', text: ma[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { raw.push({ type: 'del', text: ma[i++] }); }
    else { raw.push({ type: 'ins', text: mb[j++] }); }
  }
  while (i < ma.length) raw.push({ type: 'del', text: ma[i++] });
  while (j < mb.length) raw.push({ type: 'ins', text: mb[j++] });
  if (s > 0) raw.push({ type: 'equal', text: a.slice(a.length - s).join('') });

  const segments = [];
  let addedChars = 0, removedChars = 0;
  for (const seg of raw) {
    if (!seg.text) continue;
    if (seg.type === 'ins') addedChars += seg.text.length;
    if (seg.type === 'del') removedChars += seg.text.length;
    const last = segments[segments.length - 1];
    if (last && last.type === seg.type) last.text += seg.text;
    else segments.push({ ...seg });
  }
  const baseLen = Math.max(1, oldText.length, newText.length);
  const changeRatio = Math.min(1, Number(((addedChars + removedChars) / (baseLen * 1.4)).toFixed(3)));
  return { segments, addedChars, removedChars, changeRatio };
}

function splitAlts(str) {
  return String(str || '')
    .split(/[\/／、;；]/)
    .map((s) => s.replace(/（[^）]*）|\([^)]*\)/g, '').trim())
    .filter((s) => s.length >= 2);
}

function checkGlossary(orig, base, prop, lockedTerms) {
  const warnings = [];
  const origL = (orig || '').toLowerCase();
  for (const t of lockedTerms || []) {
    if (!t.is_locked) continue;
    const oAlts = splitAlts(t.original_term).map((v) => v.toLowerCase());
    const sAlts = splitAlts(t.standard_translation);
    if (!sAlts.length) continue;
    const relevant = oAlts.some((v) => v.length >= 3 && origL.includes(v)) || sAlts.some((v) => (base || '').includes(v));
    if (relevant && !sAlts.some((v) => (prop || '').includes(v))) {
      warnings.push({ term_id: t.id, original_term: t.original_term, standard_translation: t.standard_translation, rationale: t.rationale });
    }
  }
  return warnings;
}

function mapProfile(p) {
  if (!p) return null;
  return {
    ...p,
    is_throttled: p.status === 'throttled',
    is_banned: p.status === 'banned',
  };
}

async function getCurrentProfile() {
  const sess = loadSession();
  if (!sess?.access_token) return null;
  try {
    const authUser = await sbFetch('/auth/v1/user');
    if (!authUser?.id) return null;
    const rows = await sbFetch(`/rest/v1/profiles?id=eq.${authUser.id}&select=*`);
    if (rows?.[0]) return mapProfile(rows[0]);
    return {
      id: authUser.id,
      email: authUser.email,
      display_name: authUser.email?.split('@')[0] || '译者',
      role: 'contributor',
      avatar_color: '#284664',
      agreed_license: false,
      reputation_score: 0,
      is_throttled: false,
      is_banned: false,
    };
  } catch {
    saveSession(null);
    return null;
  }
}

export async function sendMagicLink(email) {
  const cleanEmail = String(email || '').trim();
  const redirectTo = `${location.origin}${location.pathname}`;
  await sbFetch('/auth/v1/otp', {
    method: 'POST',
    body: { email: cleanEmail, create_user: true, options: { emailRedirectTo: redirectTo } },
  });
  return { ok: true, message: `一次性登录链接已发送至 ${cleanEmail}，请打开收件箱中最新一封邮件点击确认。` };
}

export async function sendPasswordReset(email) {
  const cleanEmail = String(email || '').trim();
  const redirectTo = `${location.origin}${location.pathname}`;
  await sbFetch('/auth/v1/recover', {
    method: 'POST',
    body: { email: cleanEmail, redirect_to: redirectTo },
  });
  return { ok: true, message: `重设密码邮件已发送至 ${cleanEmail}，点击邮件中的链接后即可设置新密码。` };
}

export async function updateMyPassword(newPassword) {
  if (!newPassword || String(newPassword).length < 6) {
    throw new Error('新密码至少需要 6 位字符。');
  }
  await sbFetch('/auth/v1/user', {
    method: 'PUT',
    body: { password: String(newPassword) },
  });
  return { ok: true, message: '登录密码已更新，下次可直接使用邮箱与密码登录。' };
}

export async function updateMyProfile({ display_name }) {
  const cleanName = String(display_name || '').trim();
  if (!cleanName || cleanName.length < 2) {
    throw new Error('署名昵称至少需要 2 个字符。');
  }
  const me = await getCurrentProfile();
  if (!me) throw new Error('请先登录后再修改资料。');
  await sbFetch(`/rest/v1/profiles?id=eq.${me.id}`, {
    method: 'PATCH',
    body: { display_name: cleanName },
  });
  return { ok: true, user: await getCurrentProfile() };
}

export function getGitHubOAuthUrl() {
  const { url } = getEnv();
  const redirectTo = encodeURIComponent(`${location.origin}${location.pathname}`);
  return `${url}/auth/v1/authorize?provider=github&redirect_to=${redirectTo}`;
}

/**
 * Main cloud API dispatcher mirroring local /api/* routes
 */
export async function cloudApi(pathWithQuery, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const body = typeof options.body === 'string' ? JSON.parse(options.body || '{}') : options.body || {};
  const u = new URL(pathWithQuery, 'http://local');
  const pathname = u.pathname;
  const qp = u.searchParams;

  // --- Auth ---
  if (method === 'GET' && pathname === '/api/auth/me') {
    return { user: await getCurrentProfile() };
  }
  if (method === 'GET' && pathname === '/api/demo-accounts') {
    return { accounts: [] };
  }
  if (method === 'POST' && pathname === '/api/auth/login') {
    const data = await sbFetch('/auth/v1/token?grant_type=password', {
      method: 'POST',
      body: { email: body.username, password: body.password },
    });
    saveSession({ access_token: data.access_token, refresh_token: data.refresh_token, saved_at: Date.now() });
    return { user: await getCurrentProfile() };
  }
  if (method === 'POST' && pathname === '/api/auth/register') {
    const cleanEmail = String(body.email || '').trim();
    const cleanDisplay = String(body.display_name || '').trim() || cleanEmail.split('@')[0] || '译者';
    const cleanUser =
      String(body.username || '').trim() ||
      cleanEmail
        .split('@')[0]
        .replace(/[^a-zA-Z0-9_-]/g, '')
        .slice(0, 24) ||
      `user_${Date.now().toString(36)}`;
    const data = await sbFetch('/auth/v1/signup', {
      method: 'POST',
      body: {
        email: cleanEmail,
        password: body.password,
        data: { username: cleanUser, display_name: cleanDisplay },
      },
    });
    if (data?.access_token) {
      saveSession({ access_token: data.access_token, refresh_token: data.refresh_token, saved_at: Date.now() });
      const me = await getCurrentProfile();
      if (me && body.agreed_license) {
        await sbFetch(`/rest/v1/profiles?id=eq.${me.id}`, {
          method: 'PATCH',
          body: { agreed_license: true, license_agreed_at: new Date().toISOString() },
        });
      }
      return { user: await getCurrentProfile() };
    }
    return {
      user: null,
      needs_verification: true,
      message: `验证邮件已发送至 ${cleanEmail}，请点击收件箱中最新一封邮件里的链接完成激活。`,
    };
  }
  if (method === 'POST' && pathname === '/api/auth/logout') {
    try { await sbFetch('/auth/v1/logout', { method: 'POST' }); } catch {}
    saveSession(null);
    return { ok: true };
  }

  // --- Books Library ---
  if (method === 'GET' && pathname === '/api/books') {
    const [allBooks, allGlossary, manifestMap] = await Promise.all([
      sbFetch('/rest/v1/books?select=*&order=id.asc'),
      sbFetch('/rest/v1/glossary?select=book_id'),
      loadCorpusManifest(),
    ]);
    const glCountByBook = {};
    for (const g of allGlossary || []) {
      glCountByBook[g.book_id] = (glCountByBook[g.book_id] || 0) + 1;
    }
    const enriched = (allBooks || []).map((b) => {
      const m = manifestMap.get(b.slug);
      const hasTranslation = Boolean(b.pdf_filename) || Boolean(m?.has_translation);
      return {
        ...b,
        has_translation: hasTranslation,
        glossary_count: glCountByBook[b.id] || m?.glossary_count || 0,
        chapter_count: m?.chapter_count || 0,
        paragraph_count: m?.paragraph_count || 0,
      };
    });

    // Sort translated books first (已定稿 -> 校对中 -> translated 筹备中 -> original-only 筹备中), then id asc
    const rank = (b) => {
      if (b.status === '已定稿') return 0;
      if (b.status === '校对中') return 1;
      if (b.has_translation) return 2;
      return 3;
    };
    enriched.sort((a, b) => rank(a) - rank(b) || a.id - b.id);

    const q = (qp.get('q') || '').trim().toLowerCase();
    const era = qp.get('era') || '';
    const category = qp.get('category') || '';
    const language = qp.get('language') || '';
    const status = qp.get('status') || '';

    const filtered = enriched.filter((b) => {
      if (era && b.era !== era) return false;
      if (category && b.category !== category) return false;
      if (language && b.language !== language) return false;
      if (status === '仅原文' && b.has_translation) return false;
      if (status && status !== '仅原文' && b.status !== status) return false;
      if (q && !`${b.title} ${b.original_title} ${b.author} ${b.author_original} ${b.summary}`.toLowerCase().includes(q)) return false;
      return true;
    });

    const facets = {
      eras: [...new Set(enriched.map((b) => b.era))],
      categories: [...new Set(enriched.map((b) => b.category))],
      languages: [...new Set(enriched.map((b) => b.language))],
      statuses: ['已定稿', '校对中', '筹备中', '仅原文'],
    };
    return { books: filtered, facets };
  }

  // --- Book Detail ---
  const bookMatch = pathname.match(/^\/api\/books\/([^/]+)$/);
  if (method === 'GET' && bookMatch) {
    const slug = decodeURIComponent(bookMatch[1]);
    const books = await sbFetch(`/rest/v1/books?slug=eq.${encodeURIComponent(slug)}&select=*`);
    const book = books?.[0];
    if (!book) throw new Error('未找到该书目');

    const [chapters, paras, glossary, openTasks, profiles, shard] = await Promise.all([
      sbFetch(`/rest/v1/chapters?book_id=eq.${book.id}&select=*&order=chapter_index.asc`),
      sbFetch(`/rest/v1/paragraphs?book_id=eq.${book.id}&select=id,chapter_id,status`),
      sbFetch(`/rest/v1/glossary?book_id=eq.${book.id}&select=id,is_locked`),
      sbFetch(`/rest/v1/difficulty_requests?book_id=eq.${book.id}&status=neq.completed&select=*&order=created_at.desc&limit=10`),
      sbFetch(`/rest/v1/profiles?reputation_score=gt.0&select=id,username,display_name,role,avatar_color,reputation_score,accepted_revisions&order=reputation_score.desc&limit=8`),
      loadBookShard(slug),
    ]);

    const hasTranslation = Boolean(book.pdf_filename) || Boolean(shard?.has_translation);
    const shardChByIdx = new Map((shard?.chapters || []).map((c) => [c.chapter_index, c]));

    const statusCounts = {};
    const chStats = {};
    for (const p of paras || []) {
      statusCounts[p.status] = (statusCounts[p.status] || 0) + 1;
      chStats[p.chapter_id] = chStats[p.chapter_id] || { total: 0, final: 0, proof: 0, disp: 0 };
      chStats[p.chapter_id].total++;
      if (p.status === '已定稿') chStats[p.chapter_id].final++;
      if (p.status === '已初校') chStats[p.chapter_id].proof++;
      if (p.status === '争议中') chStats[p.chapter_id].disp++;
    }

    let mappedChapters = (chapters || []).map((c) => {
      const dbTotal = chStats[c.id]?.total || 0;
      const sc = shardChByIdx.get(c.chapter_index);
      const shardTotal = sc?.paragraphs?.length || 0;
      const total = dbTotal > 0 ? dbTotal : shardTotal;
      if (dbTotal === 0 && shardTotal > 0) {
        const fallbackSt = hasTranslation && book.status === '已定稿' ? '已定稿' : '待初校';
        statusCounts[fallbackSt] = (statusCounts[fallbackSt] || 0) + shardTotal;
      }
      return {
        ...c,
        total_paragraphs: total,
        finalized_paragraphs: dbTotal > 0 ? chStats[c.id]?.final || 0 : hasTranslation && book.status === '已定稿' ? shardTotal : 0,
        proofread_paragraphs: chStats[c.id]?.proof || 0,
        disputed_paragraphs: chStats[c.id]?.disp || 0,
      };
    });

    if (!mappedChapters.length && shard?.chapters?.length) {
      mappedChapters = shard.chapters.map((sc) => {
        const total = sc.paragraphs?.length || 0;
        const fallbackSt = hasTranslation && book.status === '已定稿' ? '已定稿' : '待初校';
        statusCounts[fallbackSt] = (statusCounts[fallbackSt] || 0) + total;
        return {
          id: -(book.id * 10000 + sc.chapter_index),
          book_id: book.id,
          chapter_index: sc.chapter_index,
          title: sc.title,
          start_page: sc.start_page || 0,
          end_page: sc.end_page || 0,
          status: fallbackSt,
          total_paragraphs: total,
          finalized_paragraphs: hasTranslation && book.status === '已定稿' ? total : 0,
          proofread_paragraphs: 0,
          disputed_paragraphs: 0,
        };
      });
    }

    return {
      book: { ...book, has_translation: hasTranslation },
      chapters: mappedChapters,
      statusBreakdown: Object.entries(statusCounts).map(([status, count]) => ({ status, count })),
      contributors: profiles || [],
      glossaryCount: Math.max((glossary || []).length, (shard?.glossary || []).length),
      lockedGlossaryCount: (glossary || []).filter((g) => g.is_locked).length,
      openTasks: openTasks || [],
      errataCount: 0,
    };
  }

  // --- Chapter Paragraphs ---
  const chMatch = pathname.match(/^\/api\/chapters\/(-?\d+)\/paragraphs$/);
  if (method === 'GET' && chMatch) {
    const chId = Number(chMatch[1]);
    let chapter = null;
    let book = null;
    let chapters = [];
    let glossary = [];

    if (chId < 0) {
      const absId = -chId;
      const bookId = Math.floor(absId / 10000);
      const chIdx = absId % 10000;
      const [books, dbChapters, dbGlossary] = await Promise.all([
        sbFetch(`/rest/v1/books?id=eq.${bookId}&select=*`),
        sbFetch(`/rest/v1/chapters?book_id=eq.${bookId}&select=id,chapter_index,title,status&order=chapter_index.asc`),
        sbFetch(`/rest/v1/glossary?book_id=eq.${bookId}&select=id,original_term,standard_translation,rationale,category,is_locked,status`),
      ]);
      book = books?.[0];
      if (!book) throw new Error('未找到该书目');
      glossary = dbGlossary || [];
      const shard = await loadBookShard(book.slug);
      const shardChs = shard?.chapters || [];
      const matched = shardChs.find((c) => c.chapter_index === chIdx);
      if (!matched) throw new Error('未找到该章节');
      chapters = (dbChapters || []).length
        ? dbChapters
        : shardChs.map((sc) => ({
            id: -(book.id * 10000 + sc.chapter_index),
            chapter_index: sc.chapter_index,
            title: sc.title,
            status: '待初校',
          }));
      chapter = {
        id: chId,
        book_id: book.id,
        chapter_index: matched.chapter_index,
        title: matched.title,
        start_page: matched.start_page || 0,
        end_page: matched.end_page || 0,
        status: '待初校',
      };
    } else {
      const chs = await sbFetch(`/rest/v1/chapters?id=eq.${chId}&select=*`);
      chapter = chs?.[0];
      if (!chapter) throw new Error('未找到该章节');

      const [books, dbChapters, dbGlossary] = await Promise.all([
        sbFetch(`/rest/v1/books?id=eq.${chapter.book_id}&select=*`),
        sbFetch(`/rest/v1/chapters?book_id=eq.${chapter.book_id}&select=id,chapter_index,title,status&order=chapter_index.asc`),
        sbFetch(`/rest/v1/glossary?book_id=eq.${chapter.book_id}&select=id,original_term,standard_translation,rationale,category,is_locked,status`),
      ]);
      book = books?.[0];
      chapters = dbChapters || [];
      glossary = dbGlossary || [];
    }

    const limit = Math.min(200, Number(qp.get('limit') || 60));
    const offset = Number(qp.get('offset') || 0);
    const statusFilter = qp.get('status') || '';
    const q = (qp.get('q') || '').trim();

    let paras = [];
    if (chId > 0) {
      let query = `/rest/v1/paragraphs?chapter_id=eq.${chId}&select=*&order=para_index.asc&limit=${limit}&offset=${offset}`;
      if (statusFilter) query += `&status=eq.${encodeURIComponent(statusFilter)}`;
      if (q) query += `&or=(current_translation.ilike.*${encodeURIComponent(q)}*,original_text.ilike.*${encodeURIComponent(q)}*)`;
      paras = (await sbFetch(query)) || [];
    }
    if (paras.length > 0) {
      const pIds = paras.map((p) => p.id);
      const annotsByPara = {};
      const annots = await sbFetch(`/rest/v1/annotations?paragraph_id=in.(${pIds.join(',')})&status=eq.published&select=*&order=id.asc`);
      for (const a of annots || []) {
        (annotsByPara[a.paragraph_id] = annotsByPara[a.paragraph_id] || []).push({ ...a, author_name: a.author_name_snapshot });
      }
      return {
        book: { ...book, has_translation: Boolean(book?.pdf_filename) },
        chapter,
        chapters: chapters || [],
        total: paras.length < limit && offset === 0 ? paras.length : offset + paras.length + (paras.length === limit ? 1 : 0),
        limit,
        offset,
        paragraphs: paras.map((p) => ({
          ...p,
          annotations: annotsByPara[p.id] || [],
          pending_proposals: 0,
          risk_proposals: 0,
          comment_count: 0,
          annotation_count: (annotsByPara[p.id] || []).length,
          open_errata: 0,
        })),
        glossary: glossary || [],
      };
    }

    // Fallback to static sharded corpus when this chapter is not yet synced into Postgres paragraphs
    const shard = await loadBookShard(book?.slug);
    const shardCh = shard?.chapters?.find((c) => c.chapter_index === chapter.chapter_index);
    const hasTranslation = Boolean(book?.pdf_filename) || Boolean(shard?.has_translation);
    let shardParas = (shardCh?.paragraphs || []).map((p) => {
      const tr = hasTranslation ? (p.current_translation ?? p.ai_draft ?? '') : '';
      const ai = hasTranslation ? (p.ai_draft ?? '') : '';
      const st = hasTranslation && book?.status === '已定稿' ? '已定稿' : '待初校';
      const pid = -(Math.abs(chId) * 100000 + p.para_index);
      const annots = (p.footnotes || []).map((fn, idx) => ({
        id: pid * 100 - idx,
        note_type: String(fn.text || '').includes('【原注】') ? 'original_note' : 'translator_note',
        term_phrase: `注 [${fn.num}]`,
        content: String(fn.text || '').replace(/^【[译原]注】\s*/, ''),
        author_name: '编辑部',
      }));
      const obj = {
        id: pid,
        _static: true,
        book_id: book.id,
        chapter_id: chId,
        book_slug: book.slug,
        book_title: book.title,
        language: book.language,
        chapter_title: chapter.title,
        chapter_index: chapter.chapter_index,
        para_index: p.para_index,
        anchor: p.anchor || null,
        original_text: p.original_text || '',
        ai_draft: ai,
        current_translation: tr,
        status: st,
        current_version: 1,
        annotations: annots,
        pending_proposals: 0,
        risk_proposals: 0,
        comment_count: 0,
        annotation_count: annots.length,
        open_errata: 0,
      };
      staticParaLookup.set(pid, obj);
      return obj;
    });

    if (statusFilter) shardParas = shardParas.filter((p) => p.status === statusFilter);
    if (q) {
      const ql = q.toLowerCase();
      shardParas = shardParas.filter(
        (p) => p.original_text.toLowerCase().includes(ql) || p.current_translation.toLowerCase().includes(ql)
      );
    }

    const total = shardParas.length;
    const sliced = shardParas.slice(offset, offset + limit);
    const mergedGlossary = (glossary || []).length
      ? glossary
      : (shard?.glossary || []).map((g, idx) => ({ id: -(idx + 1), ...g }));

    return {
      book: { ...book, has_translation: hasTranslation },
      chapter,
      chapters: chapters || [],
      total,
      limit,
      offset,
      paragraphs: sliced,
      glossary: mergedGlossary,
      fromStaticShard: true,
    };
  }

  // --- Paragraph Detail ---
  const pDetailMatch = pathname.match(/^\/api\/paragraphs\/(-?\d+)\/detail$/);
  if (method === 'GET' && pDetailMatch) {
    const pid = Number(pDetailMatch[1]);
    if (pid < 0 && staticParaLookup.has(pid)) {
      const para = staticParaLookup.get(pid);
      return {
        paragraph: para,
        diffVsAi: computeDiff(para.ai_draft, para.current_translation),
        versions: para.current_translation
          ? [
              {
                version_num: 1,
                translation_text: para.current_translation,
                author_name: '书库底稿',
                reason_category: '初始入库',
                reason_note: '静态原著书库只读预览',
                created_at: '',
                diff_from_prev: null,
              },
            ]
          : [],
        proposals: [],
        comments: [],
        annotations: para.annotations || [],
        errata: [],
        glossaryWarnings: [],
      };
    }
    const ps = await sbFetch(`/rest/v1/paragraphs?id=eq.${pid}&select=*`);
    const para = ps?.[0];
    if (!para) throw new Error('未找到该段落（未登录访客仅可浏览已定稿段落）');

    const [books, chs, revs, comments, annots, errata, glossary] = await Promise.all([
      sbFetch(`/rest/v1/books?id=eq.${para.book_id}&select=slug,title,language`),
      sbFetch(`/rest/v1/chapters?id=eq.${para.chapter_id}&select=title,chapter_index`),
      sbFetch(`/rest/v1/revisions?paragraph_id=eq.${pid}&select=*&order=created_at.desc`),
      sbFetch(`/rest/v1/paragraph_comments?paragraph_id=eq.${pid}&select=*,profiles(display_name,avatar_color,role)&order=created_at.asc`),
      sbFetch(`/rest/v1/annotations?paragraph_id=eq.${pid}&select=*&order=id.asc`),
      sbFetch(`/rest/v1/errata_tickets?paragraph_id=eq.${pid}&select=*&order=created_at.desc`),
      sbFetch(`/rest/v1/glossary?book_id=eq.${para.book_id}&is_locked=eq.true&select=*`),
    ]);

    const paragraph = {
      ...para,
      book_slug: books?.[0]?.slug || '',
      book_title: books?.[0]?.title || '',
      language: books?.[0]?.language || '',
      chapter_title: chs?.[0]?.title || '',
      chapter_index: chs?.[0]?.chapter_index || 1,
    };

    const approved = (revs || []).filter((r) => r.status === 'approved' && r.version_num).sort((a, b) => a.version_num - b.version_num);
    const versions = [
      {
        version_num: 1,
        translation_text: para.ai_draft,
        author_name: 'AI 初译引擎',
        reason_category: 'AI初译草稿',
        reason_note: '初始对齐底稿',
        created_at: para.updated_at,
        diff_from_prev: null,
      },
      ...approved.map((r) => ({
        version_num: r.version_num,
        translation_text: r.after_text,
        author_name: r.author_name_snapshot,
        reason_category: r.reason_category,
        reason_note: r.reason_note,
        is_rollback: r.is_rollback,
        created_at: r.reviewed_at || r.created_at,
        diff_from_prev: computeDiff(r.before_text, r.after_text),
      })),
    ].reverse();

    const proposals = (revs || []).map((r) => ({
      ...r,
      proposed_text: r.after_text,
      base_text: r.before_text,
      author_name: r.author_name_snapshot || '社区译者',
      author_color: '#284664',
      diff: computeDiff(r.before_text, r.after_text),
      my_vote: 0,
    }));

    return {
      paragraph,
      diffVsAi: computeDiff(para.ai_draft, para.current_translation),
      versions,
      proposals,
      comments: (comments || []).map((c) => ({
        ...c,
        author_name: c.profiles?.display_name || '译者',
        author_color: c.profiles?.avatar_color || '#284664',
      })),
      annotations: (annots || []).map((a) => ({ ...a, author_name: a.author_name_snapshot || '编辑部' })),
      errata: errata || [],
      glossaryWarnings: checkGlossary(para.original_text, para.ai_draft, para.current_translation, glossary),
    };
  }

  // --- Live Glossary Check ---
  const chkMatch = pathname.match(/^\/api\/paragraphs\/(\d+)\/check-glossary$/);
  if (method === 'POST' && chkMatch) {
    const pid = Number(chkMatch[1]);
    const ps = await sbFetch(`/rest/v1/paragraphs?id=eq.${pid}&select=*`);
    const para = ps?.[0];
    const glossary = await sbFetch(`/rest/v1/glossary?book_id=eq.${para.book_id}&is_locked=eq.true&select=*`);
    const diff = computeDiff(para.current_translation, body.proposed_text || '');
    const warnings = checkGlossary(para.original_text, para.current_translation, body.proposed_text || '', glossary);
    const isRiskHold =
      (['已初校', '已定稿', '争议中'].includes(para.status) && diff.changeRatio >= 0.65) ||
      (diff.changeRatio >= 0.45 && (!body.reason_note || body.reason_note.trim().length < 8));
    return {
      warnings,
      diff,
      risk: {
        isRiskHold,
        riskReason: isRiskHold ? '修改幅度较大或未附足够说明（≥8字），提交后将进入编辑风控待审队列' : '',
      },
    };
  }

  // --- Submit Revision Proposal (enforced by RLS!) ---
  const propMatch = pathname.match(/^\/api\/paragraphs\/(\d+)\/proposals$/);
  if (method === 'POST' && propMatch) {
    const me = await getCurrentProfile();
    if (!me) throw new Error('请先登录后再提交修订');
    const pid = Number(propMatch[1]);
    const ps = await sbFetch(`/rest/v1/paragraphs?id=eq.${pid}&select=*`);
    const para = ps?.[0];
    if (!para) throw new Error('未找到该段落');
    if (body.agreed_license && !me.agreed_license) {
      await sbFetch(`/rest/v1/profiles?id=eq.${me.id}`, {
        method: 'PATCH',
        body: { agreed_license: true, license_agreed_at: new Date().toISOString() },
      });
    }
    const diff = computeDiff(para.current_translation, body.proposed_text || '');
    const glossary = await sbFetch(`/rest/v1/glossary?book_id=eq.${para.book_id}&is_locked=eq.true&select=*`);
    const warnings = checkGlossary(para.original_text, para.current_translation, body.proposed_text || '', glossary);
    const isRiskHold =
      me.is_throttled ||
      (['已初校', '已定稿', '争议中'].includes(para.status) && diff.changeRatio >= 0.65) ||
      (diff.changeRatio >= 0.45 && (!body.reason_note || body.reason_note.trim().length < 8));

    const inserted = await sbFetch('/rest/v1/revisions', {
      method: 'POST',
      prefer: 'return=representation',
      body: {
        paragraph_id: pid,
        book_id: para.book_id,
        author_id: me.id,
        author_name_snapshot: me.display_name,
        before_text: para.current_translation,
        after_text: (body.proposed_text || '').trim(),
        reason_category: body.reason_category,
        reason_note: (body.reason_note || '').trim(),
        status: isRiskHold ? 'risk_hold' : 'pending_discussion',
        risk_flag: isRiskHold,
        risk_reason: isRiskHold ? '触发防 AI 垃圾风控规则，已转入编辑待审队列' : '',
        change_ratio: diff.changeRatio,
        glossary_warnings: warnings,
        agreed_license: true,
      },
    });
    return {
      id: inserted?.[0]?.id,
      status: isRiskHold ? 'risk_hold' : 'pending_discussion',
      message: isRiskHold ? '触发风控拦截，已转入编辑待审队列' : '修订建议已提交！编辑审核前将以讨论形式展示。',
    };
  }

  // --- Review Revision (RPC) ---
  const revMatch = pathname.match(/^\/api\/proposals\/(\d+)\/review$/);
  if (method === 'POST' && revMatch) {
    return await sbFetch('/rest/v1/rpc/review_revision', {
      method: 'POST',
      body: {
        p_revision_id: Number(revMatch[1]),
        p_decision: body.decision,
        p_next_status: body.next_status || null,
        p_review_note: body.review_note || '',
      },
    });
  }

  // --- Paragraph Status Update (RLS blocks contributors, allows reviewers/admins) ---
  const stMatch = pathname.match(/^\/api\/paragraphs\/(\d+)\/status$/);
  if (method === 'PATCH' && stMatch) {
    await sbFetch(`/rest/v1/paragraphs?id=eq.${stMatch[1]}`, {
      method: 'PATCH',
      body: { status: body.status, updated_at: new Date().toISOString() },
    });
    return { ok: true, status: body.status };
  }

  // --- Rollback Paragraph (RPC) ---
  const rbMatch = pathname.match(/^\/api\/paragraphs\/(\d+)\/rollback$/);
  if (method === 'POST' && rbMatch) {
    return await sbFetch('/rest/v1/rpc/rollback_paragraph', {
      method: 'POST',
      body: { p_paragraph_id: Number(rbMatch[1]), p_target_version: Number(body.version_num) },
    });
  }

  // --- Comments & Annotations & Errata ---
  const comMatch = pathname.match(/^\/api\/paragraphs\/(\d+)\/comments$/);
  if (method === 'POST' && comMatch) {
    const me = await getCurrentProfile();
    if (!me) throw new Error('请先登录');
    await sbFetch('/rest/v1/paragraph_comments', {
      method: 'POST',
      body: { paragraph_id: Number(comMatch[1]), user_id: me.id, content: body.content, comment_type: body.comment_type || 'discussion' },
    });
    return { ok: true };
  }

  const annotMatch = pathname.match(/^\/api\/paragraphs\/(\d+)\/annotations$/);
  if (method === 'POST' && annotMatch) {
    const me = await getCurrentProfile();
    if (!me) throw new Error('请先登录');
    const ps = await sbFetch(`/rest/v1/paragraphs?id=eq.${annotMatch[1]}&select=book_id`);
    await sbFetch('/rest/v1/annotations', {
      method: 'POST',
      body: {
        paragraph_id: Number(annotMatch[1]),
        book_id: ps?.[0]?.book_id,
        note_type: 'allusion',
        term_phrase: body.term_phrase,
        content: body.content,
        author_id: me.id,
        author_name_snapshot: me.display_name,
      },
    });
    return { ok: true };
  }

  const errataMatch = pathname.match(/^\/api\/paragraphs\/(\d+)\/errata$/);
  if (method === 'POST' && errataMatch) {
    const me = await getCurrentProfile();
    if (!me) throw new Error('请先登录后提交勘误工单');
    const ps = await sbFetch(`/rest/v1/paragraphs?id=eq.${errataMatch[1]}&select=book_id`);
    await sbFetch('/rest/v1/errata_tickets', {
      method: 'POST',
      body: {
        book_id: ps?.[0]?.book_id,
        paragraph_id: Number(errataMatch[1]),
        reporter_id: me.id,
        issue_type: body.issue_type || '译文勘误',
        description: body.description,
        suggested_fix: body.suggested_fix || '',
      },
    });
    return { ok: true, message: '勘误工单已提交' };
  }

  // --- Glossary ---
  const glMatch = pathname.match(/^\/api\/books\/([^/]+)\/glossary$/);
  if (glMatch) {
    const slug = decodeURIComponent(glMatch[1]);
    const books = await sbFetch(`/rest/v1/books?slug=eq.${encodeURIComponent(slug)}&select=*`);
    const book = books?.[0];
    if (!book) throw new Error('未找到书目');

    if (method === 'GET') {
      const terms = (await sbFetch(`/rest/v1/glossary?book_id=eq.${book.id}&select=*&order=is_locked.desc,id.asc`)) || [];
      const q = (qp.get('q') || '').trim().toLowerCase();
      const cat = qp.get('category') || '';
      const locked = qp.get('locked') || '';
      const filtered = terms.filter((t) => {
        if (cat && t.category !== cat) return false;
        if (locked === '1' && !t.is_locked) return false;
        if (locked === '0' && t.is_locked) return false;
        if (q && !`${t.original_term} ${t.standard_translation} ${t.rationale}`.toLowerCase().includes(q)) return false;
        return true;
      });
      return {
        book,
        categories: [...new Set(terms.map((t) => t.category))],
        terms: filtered.map((t) => ({ ...t, candidates: Array.isArray(t.candidates) ? t.candidates : [], comments: [] })),
      };
    }

    if (method === 'POST') {
      const me = await getCurrentProfile();
      if (!me) throw new Error('请先登录');
      await sbFetch('/rest/v1/glossary', {
        method: 'POST',
        body: {
          book_id: book.id,
          original_term: body.original_term,
          standard_translation: body.standard_translation,
          category: body.category || '核心术语',
          rationale: body.rationale || '',
          is_locked: Boolean(body.is_locked && ['reviewer', 'admin'].includes(me.role)),
          status: body.is_locked && ['reviewer', 'admin'].includes(me.role) ? '已锁定' : '待定',
          created_by: me.id,
        },
      });
      return { ok: true };
    }
  }

  // --- Difficulty Plaza (难点征集) ---
  if (pathname === '/api/micro-tasks') {
    if (method === 'GET') {
      let query = '/rest/v1/difficulty_requests?select=*,books(slug,title,language,cover_color),chapters(title),paragraphs(para_index,anchor,original_text),profiles!difficulty_requests_created_by_fkey(display_name)&order=created_at.desc';
      const st = qp.get('status') || '';
      const tp = qp.get('type') || '';
      if (st) query += `&status=eq.${encodeURIComponent(st)}`;
      if (tp) query += `&task_type=eq.${encodeURIComponent(tp)}`;
      const rows = (await sbFetch(query)) || [];
      const bookSlug = qp.get('book') || '';
      const tasks = rows
        .filter((r) => !bookSlug || r.books?.slug === bookSlug)
        .map((r) => ({
          ...r,
          book_slug: r.books?.slug || '',
          book_title: r.books?.title || '',
          language: r.books?.language || '',
          cover_color: r.books?.cover_color || '#284664',
          chapter_title: r.chapters?.title || '',
          para_index: r.paragraphs?.para_index || null,
          para_original: r.paragraphs?.original_text || '',
          created_by_name: r.profiles?.display_name || '社区译者',
        }));
      return { tasks };
    }
    if (method === 'POST') {
      const me = await getCurrentProfile();
      if (!me) throw new Error('请先登录后再发起难点征集');
      const books = await sbFetch(`/rest/v1/books?slug=eq.${encodeURIComponent(body.book_slug)}&select=id`);
      await sbFetch('/rest/v1/difficulty_requests', {
        method: 'POST',
        body: {
          book_id: books?.[0]?.id,
          chapter_id: body.chapter_id || null,
          paragraph_id: body.paragraph_id || null,
          title: body.title,
          description: body.description,
          excerpt: body.excerpt || '',
          task_type: body.task_type || '疑难句译法',
          created_by: me.id,
        },
      });
      return { ok: true, message: '已上传至难点征集广场！' };
    }
  }

  const doneDiffMatch = pathname.match(/^\/api\/micro-tasks\/(\d+)\/complete$/);
  if (method === 'POST' && doneDiffMatch) {
    const me = await getCurrentProfile();
    await sbFetch(`/rest/v1/difficulty_requests?id=eq.${doneDiffMatch[1]}`, {
      method: 'PATCH',
      body: { status: 'completed', completed_by: me?.id || null, updated_at: new Date().toISOString() },
    });
    return { ok: true };
  }

  // --- Leaderboard ---
  if (method === 'GET' && pathname === '/api/leaderboard') {
    const users = (await sbFetch('/rest/v1/profiles?status=neq.banned&select=*&order=reputation_score.desc')) || [];
    return {
      users: users.map((u) => ({
        ...mapProfile(u),
        acceptance_rate: u.total_submissions > 0 ? Math.round((u.accepted_revisions / u.total_submissions) * 100) : 100,
      })),
    };
  }

  // --- Governance Overview ---
  if (method === 'GET' && pathname === '/api/governance/overview') {
    const [pending, risk, errata, users, books, auditLogs] = await Promise.all([
      sbFetch('/rest/v1/revisions?status=eq.pending_discussion&select=*,books(slug,title),paragraphs(para_index,anchor,chapter_id,status)&order=created_at.desc&limit=50'),
      sbFetch('/rest/v1/revisions?status=eq.risk_hold&select=*,books(slug,title),paragraphs(para_index,anchor,chapter_id,status)&order=created_at.desc'),
      sbFetch('/rest/v1/errata_tickets?status=eq.open&select=*,books(slug,title),paragraphs(para_index,anchor,chapter_id)&order=created_at.desc'),
      sbFetch('/rest/v1/profiles?select=*&order=created_at.desc'),
      sbFetch('/rest/v1/books?select=id,slug,title,author,status,copyright_status,source_edition,is_published&order=id.asc'),
      sbFetch('/rest/v1/audit_logs?select=*&order=id.desc&limit=30'),
    ]);
    const fmtRev = (r) => ({
      ...r,
      book_slug: r.books?.slug || '',
      book_title: r.books?.title || '',
      para_index: r.paragraphs?.para_index || 0,
      anchor: r.paragraphs?.anchor || '',
      chapter_id: r.paragraphs?.chapter_id || 0,
      para_status: r.paragraphs?.status || '',
      author_name: r.author_name_snapshot || '译者',
      diff: computeDiff(r.before_text, r.after_text),
    });
    return {
      pendingProposals: (pending || []).map(fmtRev),
      riskQueue: (risk || []).map(fmtRev),
      openErrata: (errata || []).map((e) => ({
        ...e,
        book_slug: e.books?.slug || '',
        book_title: e.books?.title || '',
        para_index: e.paragraphs?.para_index || 0,
        chapter_id: e.paragraphs?.chapter_id || 0,
      })),
      users: (users || []).map(mapProfile),
      books: books || [],
      auditLogs: auditLogs || [],
    };
  }

  // --- Admin User Management ---
  const admUserMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)$/);
  if (method === 'PATCH' && admUserMatch) {
    const uid = decodeURIComponent(admUserMatch[1]);
    const patch = {};
    if (body.role) patch.role = body.role;
    if (body.is_banned !== undefined) patch.status = body.is_banned ? 'banned' : 'active';
    else if (body.is_throttled !== undefined) patch.status = body.is_throttled ? 'throttled' : 'active';
    await sbFetch(`/rest/v1/profiles?id=eq.${encodeURIComponent(uid)}`, { method: 'PATCH', body: patch });
    return { ok: true };
  }

  // --- Admin Book Management ---
  const admBookMatch = pathname.match(/^\/api\/admin\/books\/(\d+)$/);
  if (method === 'PATCH' && admBookMatch) {
    const patch = {};
    if (body.status !== undefined) patch.status = body.status;
    if (body.is_published !== undefined) patch.is_published = Boolean(body.is_published);
    await sbFetch(`/rest/v1/books?id=eq.${admBookMatch[1]}`, { method: 'PATCH', body: patch });
    return { ok: true };
  }

  // --- Resolve Errata Ticket ---
  const resErrMatch = pathname.match(/^\/api\/errata\/(\d+)\/resolve$/);
  if (method === 'POST' && resErrMatch) {
    const me = await getCurrentProfile();
    await sbFetch(`/rest/v1/errata_tickets?id=eq.${resErrMatch[1]}`, {
      method: 'PATCH',
      body: {
        status: body.status || 'resolved',
        resolution_note: body.resolution_note || '',
        resolved_by: me?.id || null,
        resolved_at: new Date().toISOString(),
      },
    });
    return { ok: true };
  }

  throw new Error(`云端模式暂未支持该接口：${method} ${pathname}`);
}

/**
 * Admin-only browser importer: upserts full corpus.json (14 books, 98 chapters, 8,494 paragraphs, 460 glossary cards)
 * directly to Supabase via authenticated Admin JWT + RLS.
 */
export async function importCorpusToCloud(corpus, onProgress = () => {}) {
  const me = await getCurrentProfile();
  if (!me || me.role !== 'admin') {
    throw new Error('仅平台管理员可执行全量书库导入操作。');
  }
  const booksList = Array.isArray(corpus?.books) ? corpus.books : [];
  if (!booksList.length) {
    throw new Error('无效的 corpus.json 文件（未找到 books 数组）。');
  }

  const dbBooks = (await sbFetch('/rest/v1/books?select=id,slug')) || [];
  const bookIdBySlug = new Map(dbBooks.map((b) => [b.slug, b.id]));

  let importedParas = 0;
  let importedGlossary = 0;
  const totalBooks = booksList.length;

  for (let bi = 0; bi < totalBooks; bi++) {
    const b = booksList[bi];
    onProgress({
      stage: 'book',
      bookIndex: bi + 1,
      totalBooks,
      bookTitle: b.title,
      importedParas,
      importedGlossary,
    });

    let bookId = bookIdBySlug.get(b.slug);
    if (!bookId) {
      const inserted = await sbFetch('/rest/v1/books?on_conflict=slug', {
        method: 'POST',
        prefer: 'resolution=merge-duplicates,return=representation',
        body: {
          slug: b.slug,
          title: b.title,
          original_title: b.original_title || '',
          author: b.author || '',
          author_original: b.author_original || '',
          author_dates: b.author_dates || '',
          era: b.era || '',
          category: b.category || '',
          language: b.language || '',
          source_edition: b.source_edition || '',
          source_url: b.source_url || '',
          copyright_status: b.copyright_status || '',
          license_name: b.license_name || 'CC BY-SA 4.0',
          status: b.status || '校对中',
          cover_color: b.cover_color || '#284664',
          summary: b.summary || '',
          style_guide: b.style_guide || '',
          pdf_filename: b.pdf_filename || '',
          page_count: b.page_count || 0,
          is_published: true,
        },
      });
      bookId = inserted?.[0]?.id;
      if (bookId) bookIdBySlug.set(b.slug, bookId);
    }
    if (!bookId) continue;

    // Fetch existing chapters for this book
    const dbChs = (await sbFetch(`/rest/v1/chapters?book_id=eq.${bookId}&select=id,chapter_index`)) || [];
    const chIdByIdx = new Map(dbChs.map((c) => [c.chapter_index, c.id]));

    for (const ch of b.chapters || []) {
      let chId = chIdByIdx.get(ch.chapter_index);
      if (!chId) {
        const insCh = await sbFetch('/rest/v1/chapters?on_conflict=book_id,chapter_index', {
          method: 'POST',
          prefer: 'resolution=merge-duplicates,return=representation',
          body: {
            book_id: bookId,
            chapter_index: ch.chapter_index,
            title: ch.title || `第 ${ch.chapter_index} 章`,
            status: ch.status || (b.slug === 'poetics' ? '已定稿' : '校对中'),
            start_page: ch.start_page || 0,
            end_page: ch.end_page || 0,
          },
        });
        chId = insCh?.[0]?.id;
        if (chId) chIdByIdx.set(ch.chapter_index, chId);
      }
      if (!chId) continue;

      const paras = ch.paragraphs || [];
      const hasTranslation = b.has_translation !== false && Boolean(b.pdf || b.pdf_filename || paras.some((x) => (x.current_translation || x.ai_draft || '').trim()));
      const BATCH = 120;
      for (let i = 0; i < paras.length; i += BATCH) {
        const slice = paras.slice(i, i + BATCH).map((p) => {
          const tr = hasTranslation ? (p.current_translation || p.ai_draft || '') : '';
          const ai = hasTranslation ? (p.ai_draft || tr) : '';
          const st = !hasTranslation
            ? '待初校'
            : b.slug === 'poetics' || b.status === '已定稿'
              ? '已定稿'
              : p.status || (ch.chapter_index === 1 && p.para_index <= 3 ? '已定稿' : '待初校');
          return {
            book_id: bookId,
            chapter_id: chId,
            para_index: p.para_index,
            anchor: p.anchor || '',
            original_text: p.original_text || '',
            ai_draft: ai,
            current_translation: tr,
            status: st,
            current_version: st === '已定稿' ? 2 : 1,
          };
        });
        await sbFetch('/rest/v1/paragraphs?on_conflict=chapter_id,para_index', {
          method: 'POST',
          prefer: 'resolution=merge-duplicates,return=minimal',
          body: slice,
        });
        importedParas += slice.length;
        onProgress({
          stage: 'paragraphs',
          bookIndex: bi + 1,
          totalBooks,
          bookTitle: b.title,
          importedParas,
          importedGlossary,
        });
      }
    }

    // Glossary (skip duplicates by original_term)
    const existingGl = (await sbFetch(`/rest/v1/glossary?book_id=eq.${bookId}&select=original_term`)) || [];
    const existingSet = new Set(existingGl.map((g) => g.original_term));
    const newGl = (b.glossary || [])
      .filter((g) => g.original_term && !existingSet.has(g.original_term))
      .map((g) => ({
        book_id: bookId,
        original_term: g.original_term,
        standard_translation: g.standard_translation || '',
        category: g.category || '核心术语',
        rationale: g.rationale || '',
        is_locked: Boolean(g.is_locked),
        status: g.is_locked ? '已锁定' : '待定',
      }));
    if (newGl.length) {
      for (let i = 0; i < newGl.length; i += 100) {
        await sbFetch('/rest/v1/glossary', {
          method: 'POST',
          prefer: 'return=minimal',
          body: newGl.slice(i, i + 100),
        });
        importedGlossary += Math.min(100, newGl.length - i);
      }
    }
  }

  return { ok: true, importedParas, importedGlossary, totalBooks };
}

/**
 * Admin-only: hydrate a single chapter from its static shard into Supabase public.paragraphs
 * so Workbench collaborative editing immediately activates.
 */
export async function syncChapterShardToCloud(bookId, chapterId, slug, chapterIndex) {
  const me = await getCurrentProfile();
  if (!me || me.role !== 'admin') {
    throw new Error('仅平台管理员可将静态章节激活写入云端数据库。');
  }
  const shard = await loadBookShard(slug);
  const shardCh = shard?.chapters?.find((c) => c.chapter_index === chapterIndex);
  if (!shardCh?.paragraphs?.length) throw new Error('未在内置书库中找到该章节内容。');

  let realChapterId = chapterId;
  if (!realChapterId || realChapterId < 0) {
    const insCh = await sbFetch('/rest/v1/chapters?on_conflict=book_id,chapter_index', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=representation',
      body: {
        book_id: bookId,
        chapter_index: chapterIndex,
        title: shardCh.title || `第 ${chapterIndex} 章`,
        start_page: shardCh.start_page || 0,
        end_page: shardCh.end_page || 0,
        status: shard?.has_translation && slug === 'poetics' ? '已定稿' : '待初校',
      },
    });
    realChapterId = insCh?.[0]?.id;
    if (!realChapterId) throw new Error('创建云端章节失败。');
  }

  const hasTranslation = Boolean(shard?.has_translation);
  const BATCH = 120;
  let count = 0;
  for (let i = 0; i < shardCh.paragraphs.length; i += BATCH) {
    const slice = shardCh.paragraphs.slice(i, i + BATCH).map((p) => {
      const tr = hasTranslation ? (p.current_translation || p.ai_draft || '') : '';
      const ai = hasTranslation ? (p.ai_draft || tr) : '';
      const st = !hasTranslation ? '待初校' : slug === 'poetics' ? '已定稿' : '待初校';
      return {
        book_id: bookId,
        chapter_id: realChapterId,
        para_index: p.para_index,
        anchor: p.anchor || '',
        original_text: p.original_text || '',
        ai_draft: ai,
        current_translation: tr,
        status: st,
        current_version: 1,
      };
    });
    await sbFetch('/rest/v1/paragraphs?on_conflict=chapter_id,para_index', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=minimal',
      body: slice,
    });
    count += slice.length;
  }
  return { ok: true, count, chapterId: realChapterId };
}

/**
 * Admin-only: sync built-in deployed ./corpus/ shards directly to Supabase without selecting a local file.
 */
export async function syncBuiltInCorpusToCloud({ onlyTranslated = false, slugs = null, onProgress = () => {} } = {}) {
  const me = await getCurrentProfile();
  if (!me || me.role !== 'admin') {
    throw new Error('仅平台管理员可执行云端同步操作。');
  }
  const manifestMap = await loadCorpusManifest();
  let targets = [...manifestMap.values()];
  if (onlyTranslated) targets = targets.filter((b) => b.has_translation);
  if (Array.isArray(slugs) && slugs.length) {
    const set = new Set(slugs);
    targets = targets.filter((b) => set.has(b.slug));
  }
  if (!targets.length) throw new Error('未找到可同步的内置书库分片。');

  let importedParas = 0;
  let importedGlossary = 0;
  for (let i = 0; i < targets.length; i++) {
    const meta = targets[i];
    onProgress({
      stage: 'book',
      bookIndex: i + 1,
      totalBooks: targets.length,
      bookTitle: meta.title,
      importedParas,
      importedGlossary,
    });
    const shard = await loadBookShard(meta.slug);
    if (!shard) continue;
    const res = await importCorpusToCloud(
      {
        books: [
          {
            ...meta,
            chapters: shard.chapters || [],
            glossary: shard.glossary || [],
          },
        ],
      },
      (p) =>
        onProgress({
          ...p,
          bookIndex: i + 1,
          totalBooks: targets.length,
          importedParas: importedParas + p.importedParas,
          importedGlossary: importedGlossary + p.importedGlossary,
        })
    );
    importedParas += res.importedParas;
    importedGlossary += res.importedGlossary;
  }
  return { ok: true, totalBooks: targets.length, importedParas, importedGlossary };
}
