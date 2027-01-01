#!/usr/bin/env node
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { URL } = require('node:url');
const { getDb, initSchema, hashPassword } = require('./db');
const { computeDiff, checkGlossaryConsistency, evaluateProposalRisk, splitAlternatives } = require('./textUtils');

const PORT = Number(process.env.PORT || 3456);
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const db = getDb();
initSchema(db);
// Safe column migration for existing databases
try { db.exec(`ALTER TABLE micro_tasks ADD COLUMN excerpt TEXT DEFAULT ''`); } catch {}
try { db.exec(`ALTER TABLE micro_tasks ADD COLUMN created_by INTEGER`); } catch {}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

const VALID_PARA_STATUSES = ['待初校', '术语待定', '已初校', '争议中', '已定稿'];
const VALID_REASON_CATEGORIES = [
  '修正误译',
  '补全漏译',
  '统一术语',
  '优化现代汉语语体',
  '保留修辞/韵律',
  '补充/修订译注',
];

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function sendError(res, status, message, extra = {}) {
  sendJson(res, status, { error: message, ...extra });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 2 * 1024 * 1024) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf-8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie || '';
  for (const pair of header.split(';')) {
    const idx = pair.indexOf('=');
    if (idx > 0) {
      out[pair.slice(0, idx).trim()] = decodeURIComponent(pair.slice(idx + 1).trim());
    }
  }
  return out;
}

function sanitizeUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    username: u.username,
    display_name: u.display_name,
    email: u.email,
    role: u.role,
    avatar_color: u.avatar_color,
    bio: u.bio,
    agreed_license: Boolean(u.agreed_license),
    license_agreed_at: u.license_agreed_at,
    reputation_score: u.reputation_score,
    accepted_revisions: u.accepted_revisions,
    total_submissions: u.total_submissions,
    rejected_submissions: u.rejected_submissions,
    glossary_contributions: u.glossary_contributions,
    errata_accepted: u.errata_accepted,
    is_throttled: Boolean(u.is_throttled),
    is_banned: Boolean(u.is_banned),
    risk_note: u.risk_note,
  };
}

function getAuthUser(req) {
  const cookies = parseCookies(req);
  const authHeader = req.headers.authorization || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const token = bearer || cookies.classics_session;
  if (!token) return null;
  const row = db
    .prepare(
      `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token = ? AND s.expires_at > datetime('now')`
    )
    .get(token);
  if (!row || row.is_banned) return null;
  return row;
}

function createSession(userId) {
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare(`INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, datetime('now', '+30 days'))`).run(
    token,
    userId
  );
  return token;
}

function logAudit(userId, action, targetType, targetId, detail = '') {
  db.prepare(`INSERT INTO audit_logs (user_id, action, target_type, target_id, detail) VALUES (?, ?, ?, ?, ?)`).run(
    userId || null,
    action,
    targetType,
    targetId || null,
    detail
  );
}

function requireRole(user, allowedRoles, res) {
  if (!user) {
    sendError(res, 401, '请先登录后再执行此操作');
    return false;
  }
  if (user.is_banned) {
    sendError(res, 403, '您的账号已被管理员封禁，无法执行此操作');
    return false;
  }
  if (!allowedRoles.includes(user.role)) {
    sendError(res, 403, `当前角色（${user.role}）无权执行此操作，需要角色：${allowedRoles.join(' / ')}`);
    return false;
  }
  return true;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ============================================================
// API Router
// ============================================================
async function handleApi(req, res, url) {
  const method = req.method;
  const pathname = url.pathname;
  const user = getAuthUser(req);

  // --- Auth & Demo Role Switcher ---
  if (method === 'GET' && pathname === '/api/auth/me') {
    return sendJson(res, 200, { user: sanitizeUser(user) });
  }

  if (method === 'GET' && pathname === '/api/demo-accounts') {
    const accounts = db
      .prepare(
        `SELECT id, username, display_name, role, avatar_color, bio, reputation_score, is_throttled
         FROM users WHERE username IN ('reader_demo', 'translator_lin', 'editor_chen', 'admin', 'bot_spammer')
         ORDER BY CASE role WHEN 'guest' THEN 1 WHEN 'contributor' THEN 2 WHEN 'reviewer' THEN 3 WHEN 'admin' THEN 4 ELSE 5 END, id`
      )
      .all();
    return sendJson(res, 200, { accounts });
  }

  if (method === 'POST' && pathname === '/api/auth/demo-switch') {
    const body = await readBody(req);
    const u = db.prepare(`SELECT * FROM users WHERE username = ?`).get(body.username);
    if (!u) return sendError(res, 404, '未找到该演示账号');
    if (u.is_banned) return sendError(res, 403, '该账号已被封禁');
    const token = createSession(u.id);
    return sendJson(
      res,
      200,
      { user: sanitizeUser(u), token },
      { 'Set-Cookie': `classics_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000` }
    );
  }

  if (method === 'POST' && pathname === '/api/auth/login') {
    const body = await readBody(req);
    const u = db
      .prepare(`SELECT * FROM users WHERE username = ? OR email = ?`)
      .get(body.username || '', body.username || '');
    if (!u || u.password_hash !== hashPassword(body.password || '')) {
      return sendError(res, 401, '用户名或密码不正确');
    }
    if (u.is_banned) return sendError(res, 403, '该账号已被平台管理员封禁');
    const token = createSession(u.id);
    return sendJson(
      res,
      200,
      { user: sanitizeUser(u), token },
      { 'Set-Cookie': `classics_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000` }
    );
  }

  if (method === 'POST' && pathname === '/api/auth/register') {
    const body = await readBody(req);
    const username = (body.username || '').trim();
    const displayName = (body.display_name || username).trim();
    const email = (body.email || '').trim();
    const password = body.password || '';
    if (username.length < 2 || password.length < 4 || !email.includes('@')) {
      return sendError(res, 400, '请填写有效的用户名（至少2字）、邮箱与密码（至少4位）');
    }
    const exists = db.prepare(`SELECT id FROM users WHERE username = ? OR email = ?`).get(username, email);
    if (exists) return sendError(res, 409, '用户名或邮箱已被注册');
    const colors = ['#284664', '#3B6B54', '#7C2D26', '#5B4B8A', '#8C5A2B', '#2E5266'];
    const color = colors[Math.floor(Math.random() * colors.length)];
    const agreed = body.agreed_license ? 1 : 0;
    const info = db
      .prepare(
        `INSERT INTO users (username, display_name, email, password_hash, role, avatar_color, bio, agreed_license, license_agreed_at)
         VALUES (?, ?, ?, ?, 'contributor', ?, ?, ?, ?)`
      )
      .run(
        username,
        displayName,
        email,
        hashPassword(password),
        color,
        (body.bio || '世界名著校译工程社区贡献者').trim(),
        agreed,
        agreed ? new Date().toISOString() : null
      );
    const newUser = db.prepare(`SELECT * FROM users WHERE id = ?`).get(Number(info.lastInsertRowid));
    const token = createSession(newUser.id);
    return sendJson(
      res,
      201,
      { user: sanitizeUser(newUser), token },
      { 'Set-Cookie': `classics_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000` }
    );
  }

  if (method === 'POST' && pathname === '/api/auth/logout') {
    const cookies = parseCookies(req);
    if (cookies.classics_session) {
      db.prepare(`DELETE FROM sessions WHERE token = ?`).run(cookies.classics_session);
    }
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': 'classics_session=; Path=/; Max-Age=0' });
  }

  if (method === 'POST' && pathname === '/api/auth/agree-license') {
    if (!user) return sendError(res, 401, '请先登录');
    db.prepare(`UPDATE users SET agreed_license = 1, license_agreed_at = datetime('now') WHERE id = ?`).run(user.id);
    const updated = db.prepare(`SELECT * FROM users WHERE id = ?`).get(user.id);
    return sendJson(res, 200, { user: sanitizeUser(updated) });
  }

  // --- Platform Summary Stats ---
  if (method === 'GET' && pathname === '/api/stats') {
    const stats = {
      books: db.prepare(`SELECT COUNT(*) c FROM books WHERE is_published = 1`).get().c,
      chapters: db.prepare(`SELECT COUNT(*) c FROM chapters`).get().c,
      paragraphs: db.prepare(`SELECT COUNT(*) c FROM paragraphs`).get().c,
      finalized_paragraphs: db.prepare(`SELECT COUNT(*) c FROM paragraphs WHERE status = '已定稿'`).get().c,
      glossary_terms: db.prepare(`SELECT COUNT(*) c FROM glossary_terms`).get().c,
      pending_proposals: db.prepare(`SELECT COUNT(*) c FROM revision_proposals WHERE status IN ('pending_discussion', 'risk_hold')`).get().c,
      open_tasks: db.prepare(`SELECT COUNT(*) c FROM micro_tasks WHERE status = 'open'`).get().c,
      contributors: db.prepare(`SELECT COUNT(*) c FROM users WHERE role != 'guest' AND is_banned = 0`).get().c,
    };
    return sendJson(res, 200, stats);
  }

  // --- Books Library (4.1) ---
  if (method === 'GET' && pathname === '/api/books') {
    const era = url.searchParams.get('era') || '';
    const category = url.searchParams.get('category') || '';
    const language = url.searchParams.get('language') || '';
    const status = url.searchParams.get('status') || '';
    const q = (url.searchParams.get('q') || '').trim();

    let sql = `
      SELECT b.*,
        (SELECT COUNT(*) FROM chapters c WHERE c.book_id = b.id) AS chapter_count,
        (SELECT COUNT(*) FROM paragraphs p WHERE p.book_id = b.id) AS total_paragraphs,
        (SELECT COUNT(*) FROM paragraphs p WHERE p.book_id = b.id AND p.status = '已定稿') AS finalized_paragraphs,
        (SELECT COUNT(*) FROM paragraphs p WHERE p.book_id = b.id AND p.status = '已初校') AS proofread_paragraphs,
        (SELECT COUNT(*) FROM paragraphs p WHERE p.book_id = b.id AND p.status = '争议中') AS disputed_paragraphs,
        (SELECT COUNT(*) FROM paragraphs p WHERE p.book_id = b.id AND p.status = '术语待定') AS term_pending_paragraphs,
        (SELECT COUNT(*) FROM glossary_terms g WHERE g.book_id = b.id) AS glossary_count,
        (SELECT COUNT(*) FROM revision_proposals rp WHERE rp.book_id = b.id AND rp.status = 'pending_discussion') AS pending_proposals,
        (SELECT COUNT(*) FROM micro_tasks mt WHERE mt.book_id = b.id AND mt.status = 'open') AS open_tasks
      FROM books b
      WHERE 1=1
    `;
    const params = [];
    if (!user || user.role !== 'admin') {
      sql += ` AND b.is_published = 1`;
    }
    if (era) {
      sql += ` AND b.era = ?`;
      params.push(era);
    }
    if (category) {
      sql += ` AND b.category = ?`;
      params.push(category);
    }
    if (language) {
      sql += ` AND b.language = ?`;
      params.push(language);
    }
    if (status) {
      sql += ` AND b.status = ?`;
      params.push(status);
    }
    if (q) {
      sql += ` AND (b.title LIKE ? OR b.original_title LIKE ? OR b.author LIKE ? OR b.summary LIKE ?)`;
      const like = `%${q}%`;
      params.push(like, like, like, like);
    }
    sql += ` ORDER BY CASE b.status WHEN '校对中' THEN 1 WHEN '已定稿' THEN 2 ELSE 3 END, b.id ASC`;
    const books = db.prepare(sql).all(...params);

    const facets = {
      eras: db.prepare(`SELECT DISTINCT era FROM books ORDER BY id`).all().map((r) => r.era),
      categories: db.prepare(`SELECT DISTINCT category FROM books ORDER BY category`).all().map((r) => r.category),
      languages: db.prepare(`SELECT DISTINCT language FROM books ORDER BY language`).all().map((r) => r.language),
      statuses: ['筹备中', '校对中', '已定稿'],
    };
    return sendJson(res, 200, { books, facets });
  }

  // --- Book Detail / Transparency Page (4.1) ---
  const bookDetailMatch = pathname.match(/^\/api\/books\/([^/]+)$/);
  if (method === 'GET' && bookDetailMatch) {
    const slug = decodeURIComponent(bookDetailMatch[1]);
    const book = db.prepare(`SELECT * FROM books WHERE slug = ?`).get(slug);
    if (!book) return sendError(res, 404, '未找到该书目');

    const chapters = db
      .prepare(
        `SELECT c.*,
          (SELECT COUNT(*) FROM paragraphs p WHERE p.chapter_id = c.id) AS total_paragraphs,
          (SELECT COUNT(*) FROM paragraphs p WHERE p.chapter_id = c.id AND p.status = '已定稿') AS finalized_paragraphs,
          (SELECT COUNT(*) FROM paragraphs p WHERE p.chapter_id = c.id AND p.status = '争议中') AS disputed_paragraphs,
          (SELECT COUNT(*) FROM paragraphs p WHERE p.chapter_id = c.id AND p.status = '已初校') AS proofread_paragraphs,
          (SELECT COUNT(*) FROM paragraphs p WHERE p.chapter_id = c.id AND p.status = '术语待定') AS term_pending_paragraphs
        FROM chapters c WHERE c.book_id = ? ORDER BY c.chapter_index ASC`
      )
      .all(book.id);

    const statusBreakdown = db
      .prepare(`SELECT status, COUNT(*) as count FROM paragraphs WHERE book_id = ? GROUP BY status`)
      .all(book.id);

    // Book contributors credited on transparency page
    const contributors = db
      .prepare(
        `SELECT DISTINCT u.id, u.username, u.display_name, u.role, u.avatar_color, u.reputation_score, u.accepted_revisions
         FROM users u
         WHERE u.id IN (
           SELECT author_id FROM paragraph_versions pv JOIN paragraphs p ON p.id = pv.paragraph_id WHERE p.book_id = ? AND pv.author_id IS NOT NULL
           UNION
           SELECT reviewer_id FROM paragraph_versions pv JOIN paragraphs p ON p.id = pv.paragraph_id WHERE p.book_id = ? AND pv.reviewer_id IS NOT NULL
           UNION
           SELECT author_id FROM revision_proposals WHERE book_id = ? AND status != 'risk_hold'
           UNION
           SELECT created_by FROM glossary_terms WHERE book_id = ? AND created_by IS NOT NULL
         ) AND u.is_banned = 0
         ORDER BY u.reputation_score DESC`
      )
      .all(book.id, book.id, book.id, book.id);

    const glossaryCount = db.prepare(`SELECT COUNT(*) c FROM glossary_terms WHERE book_id = ?`).get(book.id).c;
    const lockedGlossaryCount = db.prepare(`SELECT COUNT(*) c FROM glossary_terms WHERE book_id = ? AND is_locked = 1`).get(book.id).c;
    const openTasks = db
      .prepare(
        `SELECT mt.*, c.title AS chapter_title, p.para_index, p.anchor
         FROM micro_tasks mt
         LEFT JOIN chapters c ON c.id = mt.chapter_id
         LEFT JOIN paragraphs p ON p.id = mt.paragraph_id
         WHERE mt.book_id = ? AND mt.status != 'completed'
         ORDER BY CASE mt.priority WHEN '优先' THEN 1 WHEN '复核' THEN 2 ELSE 3 END, mt.id ASC
         LIMIT 12`
      )
      .all(book.id);
    const errataCount = db.prepare(`SELECT COUNT(*) c FROM errata_tickets WHERE book_id = ? AND status = 'open'`).get(book.id).c;

    return sendJson(res, 200, {
      book,
      chapters,
      statusBreakdown,
      contributors,
      glossaryCount,
      lockedGlossaryCount,
      openTasks,
      errataCount,
    });
  }

  // --- Book Export (5. Non-functional: Exportable Open Formats) ---
  const exportMatch = pathname.match(/^\/api\/books\/([^/]+)\/export$/);
  if (method === 'GET' && exportMatch) {
    const slug = decodeURIComponent(exportMatch[1]);
    const format = url.searchParams.get('format') || 'md';
    const bilingual = url.searchParams.get('bilingual') === '1';
    const book = db.prepare(`SELECT * FROM books WHERE slug = ?`).get(slug);
    if (!book) return sendError(res, 404, '未找到该书目');

    const chapters = db.prepare(`SELECT * FROM chapters WHERE book_id = ? ORDER BY chapter_index ASC`).all(book.id);
    const allParas = db
      .prepare(`SELECT * FROM paragraphs WHERE book_id = ? ORDER BY chapter_id ASC, para_index ASC`)
      .all(book.id);
    const parasByCh = new Map();
    for (const p of allParas) {
      if (!parasByCh.has(p.chapter_id)) parasByCh.set(p.chapter_id, []);
      parasByCh.get(p.chapter_id).push(p);
    }
    const glossary = db.prepare(`SELECT * FROM glossary_terms WHERE book_id = ? ORDER BY id ASC`).all(book.id);

    const safeFilename = encodeURIComponent(`${book.title}-${bilingual ? '双语对照' : '汉译定本'}.${format}`);

    if (format === 'json') {
      const payload = {
        meta: {
          title: book.title,
          original_title: book.original_title,
          author: book.author,
          author_dates: book.author_dates,
          source_edition: book.source_edition,
          license: book.license_name,
          exported_at: new Date().toISOString(),
        },
        chapters: chapters.map((c) => ({
          chapter_index: c.chapter_index,
          title: c.title,
          paragraphs: (parasByCh.get(c.id) || []).map((p) => ({
            para_index: p.para_index,
            anchor: p.anchor,
            status: p.status,
            version: p.current_version,
            original_text: p.original_text,
            translation: p.current_translation,
          })),
        })),
        glossary: glossary.map((g) => ({
          original_term: g.original_term,
          standard_translation: g.standard_translation,
          rationale: g.rationale,
          is_locked: Boolean(g.is_locked),
        })),
      };
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename*=UTF-8''${safeFilename}`,
      });
      return res.end(JSON.stringify(payload, null, 2));
    }

    if (format === 'html') {
      let bodyHtml = '';
      for (const c of chapters) {
        bodyHtml += `<section><h2>${escapeHtml(c.title)}</h2>`;
        for (const p of parasByCh.get(c.id) || []) {
          if (bilingual) {
            bodyHtml += `<div class="pair"><div class="orig">${escapeHtml(p.original_text)}</div><div class="trans">${escapeHtml(p.current_translation)}</div></div>`;
          } else {
            bodyHtml += `<p>${escapeHtml(p.current_translation)}</p>`;
          }
        }
        bodyHtml += `</section>`;
      }
      const htmlDoc = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(book.title)}</title>
<style>body{max-width:860px;margin:40px auto;padding:0 24px;font-family:"Songti SC","Noto Serif SC",Georgia,serif;line-height:1.85;background:#FBF9F5;color:#1F1D1A}
h1{font-size:2rem;margin-bottom:4px}.meta{color:#6B655D;font-size:.9rem;border-bottom:1px solid #E4DDD0;padding-bottom:16px;margin-bottom:32px}
h2{margin-top:42px;border-bottom:1px solid #E4DDD0;padding-bottom:8px}.pair{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin:18px 0;padding-bottom:14px;border-bottom:1px dashed #E9E2D6}
.orig{color:#5A544C;font-size:.94rem}</style></head><body>
<h1>${escapeHtml(book.title)}</h1><div class="meta">${escapeHtml(book.original_title)} · ${escapeHtml(book.author)}（${escapeHtml(book.author_dates)}）<br>底本：${escapeHtml(book.source_edition)}<br>开放共享协议：${escapeHtml(book.license_name)}</div>
${bodyHtml}</body></html>`;
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Disposition': `attachment; filename*=UTF-8''${safeFilename}`,
      });
      return res.end(htmlDoc);
    }

    // Default: Markdown
    const lines = [
      `# ${book.title}`,
      `> **原名**：${book.original_title}  `,
      `> **作者**：${book.author}（${book.author_dates}）  `,
      `> **底本来源**：${book.source_edition}  `,
      `> **开放共享协议**：${book.license_name}  `,
      '',
      '---',
      '',
    ];
    for (const c of chapters) {
      lines.push(`## ${c.title}`, '');
      for (const p of parasByCh.get(c.id) || []) {
        if (bilingual) {
          lines.push(`> ${p.original_text}`, '', p.current_translation, '');
        } else {
          lines.push(p.current_translation, '');
        }
      }
    }
    if (glossary.length) {
      lines.push('---', '', '## 附录：全书术语对照表', '', '| 原文词条 | 标准译名 | 说明 |', '| :--- | :--- | :--- |');
      for (const g of glossary) {
        lines.push(`| ${g.original_term} | ${g.standard_translation} | ${g.rationale.replace(/\|/g, '｜')} |`);
      }
    }
    res.writeHead(200, {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': `attachment; filename*=UTF-8''${safeFilename}`,
    });
    return res.end(lines.join('\n'));
  }

  // --- Chapter Paragraphs (Reader & Workbench) ---
  const chParasMatch = pathname.match(/^\/api\/chapters\/(\d+)\/paragraphs$/);
  if (method === 'GET' && chParasMatch) {
    const chapterId = Number(chParasMatch[1]);
    const chapter = db.prepare(`SELECT * FROM chapters WHERE id = ?`).get(chapterId);
    if (!chapter) return sendError(res, 404, '未找到该章节');
    const book = db.prepare(`SELECT * FROM books WHERE id = ?`).get(chapter.book_id);

    const statusFilter = url.searchParams.get('status') || '';
    const q = (url.searchParams.get('q') || '').trim();
    const limit = Math.min(200, Math.max(10, Number(url.searchParams.get('limit') || 60)));
    const offset = Math.max(0, Number(url.searchParams.get('offset') || 0));

    let where = `WHERE p.chapter_id = ?`;
    const params = [chapterId];
    if (statusFilter) {
      where += ` AND p.status = ?`;
      params.push(statusFilter);
    }
    if (q) {
      where += ` AND (p.current_translation LIKE ? OR p.original_text LIKE ? OR p.anchor LIKE ?)`;
      const lk = `%${q}%`;
      params.push(lk, lk, lk);
    }

    const total = db.prepare(`SELECT COUNT(*) c FROM paragraphs p ${where}`).get(...params).c;
    const rows = db
      .prepare(
        `SELECT p.*,
          (SELECT COUNT(*) FROM revision_proposals rp WHERE rp.paragraph_id = p.id AND rp.status = 'pending_discussion') AS pending_proposals,
          (SELECT COUNT(*) FROM revision_proposals rp WHERE rp.paragraph_id = p.id AND rp.status = 'risk_hold') AS risk_proposals,
          (SELECT COUNT(*) FROM paragraph_comments pc WHERE pc.paragraph_id = p.id) AS comment_count,
          (SELECT COUNT(*) FROM annotations a WHERE a.paragraph_id = p.id AND a.status = 'published') AS annotation_count,
          (SELECT COUNT(*) FROM errata_tickets et WHERE et.paragraph_id = p.id AND et.status = 'open') AS open_errata
        FROM paragraphs p
        ${where}
        ORDER BY p.para_index ASC
        LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset);

    // Fetch annotations for returned paragraphs in one query
    const paraIds = rows.map((r) => r.id);
    const annotsByPara = {};
    if (paraIds.length) {
      const placeholders = paraIds.map(() => '?').join(',');
      const annots = db
        .prepare(
          `SELECT a.*, u.display_name AS author_name
           FROM annotations a LEFT JOIN users u ON u.id = a.author_id
           WHERE a.paragraph_id IN (${placeholders}) AND a.status = 'published'
           ORDER BY a.id ASC`
        )
        .all(...paraIds);
      for (const a of annots) {
        if (!annotsByPara[a.paragraph_id]) annotsByPara[a.paragraph_id] = [];
        annotsByPara[a.paragraph_id].push(a);
      }
    }

    const paragraphs = rows.map((r) => ({
      ...r,
      annotations: annotsByPara[r.id] || [],
    }));

    const glossary = db
      .prepare(`SELECT id, original_term, standard_translation, rationale, category, is_locked, status FROM glossary_terms WHERE book_id = ?`)
      .all(book.id);

    const chapters = db
      .prepare(`SELECT id, chapter_index, title, status FROM chapters WHERE book_id = ? ORDER BY chapter_index ASC`)
      .all(book.id);

    return sendJson(res, 200, { book, chapter, chapters, total, limit, offset, paragraphs, glossary });
  }

  // --- Single Paragraph Full Detail (Versions + Diffs + Proposals + Comments + Annotations + Errata) ---
  const paraDetailMatch = pathname.match(/^\/api\/paragraphs\/(\d+)\/detail$/);
  if (method === 'GET' && paraDetailMatch) {
    const paraId = Number(paraDetailMatch[1]);
    const paragraph = db
      .prepare(
        `SELECT p.*, b.slug AS book_slug, b.title AS book_title, b.language, c.title AS chapter_title, c.chapter_index
         FROM paragraphs p
         JOIN books b ON b.id = p.book_id
         JOIN chapters c ON c.id = p.chapter_id
         WHERE p.id = ?`
      )
      .get(paraId);
    if (!paragraph) return sendError(res, 404, '未找到该段落');

    const versionsRaw = db
      .prepare(
        `SELECT pv.*, ua.display_name AS author_name, ur.display_name AS reviewer_name
         FROM paragraph_versions pv
         LEFT JOIN users ua ON ua.id = pv.author_id
         LEFT JOIN users ur ON ur.id = pv.reviewer_id
         WHERE pv.paragraph_id = ?
         ORDER BY pv.version_num DESC`
      )
      .all(paraId);

    // Compute diff vs previous version & vs AI draft
    const versionsAsc = [...versionsRaw].reverse();
    const versions = versionsAsc
      .map((v, i) => {
        const prevText = i > 0 ? versionsAsc[i - 1].translation_text : v.translation_text;
        return {
          ...v,
          diff_from_prev: i > 0 ? computeDiff(prevText, v.translation_text) : null,
          diff_from_ai: v.version_num > 1 ? computeDiff(paragraph.ai_draft, v.translation_text) : null,
        };
      })
      .reverse();

    const diffVsAi = computeDiff(paragraph.ai_draft, paragraph.current_translation);

    const proposalsRaw = db
      .prepare(
        `SELECT rp.*, u.display_name AS author_name, u.avatar_color AS author_color, u.role AS author_role,
                u.reputation_score AS author_reputation, ur.display_name AS reviewer_name
         FROM revision_proposals rp
         JOIN users u ON u.id = rp.author_id
         LEFT JOIN users ur ON ur.id = rp.reviewer_id
         WHERE rp.paragraph_id = ?
         ORDER BY CASE rp.status WHEN 'pending_discussion' THEN 1 WHEN 'risk_hold' THEN 2 WHEN 'approved' THEN 3 ELSE 4 END, rp.created_at DESC`
      )
      .all(paraId);

    const myVotes = {};
    if (user && proposalsRaw.length) {
      const ids = proposalsRaw.map((p) => p.id);
      const vs = db
        .prepare(`SELECT proposal_id, vote FROM proposal_votes WHERE user_id = ? AND proposal_id IN (${ids.map(() => '?').join(',')})`)
        .all(user.id, ...ids);
      for (const v of vs) myVotes[v.proposal_id] = v.vote;
    }

    const proposals = proposalsRaw
      .filter((rp) => {
        // Hide risk_hold from ordinary guests/contributors except the author, reviewers, and admins
        if (rp.status === 'risk_hold') {
          return user && (user.role === 'reviewer' || user.role === 'admin' || user.id === rp.author_id);
        }
        return true;
      })
      .map((rp) => ({
        ...rp,
        glossary_warnings: JSON.parse(rp.glossary_warnings || '[]'),
        diff: computeDiff(rp.base_text, rp.proposed_text),
        my_vote: myVotes[rp.id] || 0,
      }));

    const comments = db
      .prepare(
        `SELECT pc.*, u.display_name AS author_name, u.avatar_color AS author_color, u.role AS author_role
         FROM paragraph_comments pc
         JOIN users u ON u.id = pc.user_id
         WHERE pc.paragraph_id = ?
         ORDER BY pc.created_at ASC`
      )
      .all(paraId);

    const annotations = db
      .prepare(
        `SELECT a.*, u.display_name AS author_name
         FROM annotations a LEFT JOIN users u ON u.id = a.author_id
         WHERE a.paragraph_id = ? AND a.status = 'published'
         ORDER BY a.id ASC`
      )
      .all(paraId);

    const errata = db
      .prepare(
        `SELECT et.*, u.display_name AS reporter_name, ur.display_name AS reviewer_name
         FROM errata_tickets et
         LEFT JOIN users u ON u.id = et.reporter_id
         LEFT JOIN users ur ON ur.id = et.reviewer_id
         WHERE et.paragraph_id = ?
         ORDER BY et.created_at DESC`
      )
      .all(paraId);

    const lockedTerms = db
      .prepare(`SELECT * FROM glossary_terms WHERE book_id = ? AND is_locked = 1`)
      .all(paragraph.book_id);
    const glossaryWarnings = checkGlossaryConsistency(
      paragraph.original_text,
      paragraph.ai_draft,
      paragraph.current_translation,
      lockedTerms
    );

    return sendJson(res, 200, {
      paragraph,
      diffVsAi,
      versions,
      proposals,
      comments,
      annotations,
      errata,
      glossaryWarnings,
      reasonCategories: VALID_REASON_CATEGORIES,
    });
  }

  // --- Live Glossary Consistency & Risk Pre-check ---
  const checkGlossMatch = pathname.match(/^\/api\/paragraphs\/(\d+)\/check-glossary$/);
  if (method === 'POST' && checkGlossMatch) {
    const paraId = Number(checkGlossMatch[1]);
    const body = await readBody(req);
    const paragraph = db.prepare(`SELECT * FROM paragraphs WHERE id = ?`).get(paraId);
    if (!paragraph) return sendError(res, 404, '未找到该段落');
    const proposedText = (body.proposed_text || '').trim();
    const lockedTerms = db.prepare(`SELECT * FROM glossary_terms WHERE book_id = ? AND is_locked = 1`).all(paragraph.book_id);
    const warnings = checkGlossaryConsistency(
      paragraph.original_text,
      paragraph.current_translation,
      proposedText,
      lockedTerms
    );
    const diff = computeDiff(paragraph.current_translation, proposedText);
    const risk = user
      ? evaluateProposalRisk({
          user,
          paragraph,
          proposedText,
          reasonCategory: body.reason_category || '',
          reasonNote: body.reason_note || '',
          diff,
        })
      : { isRiskHold: false, riskReason: '' };
    return sendJson(res, 200, { warnings, diff, risk });
  }

  // --- Submit Structured Revision Proposal (Pre-review Discussion) ---
  const submitPropMatch = pathname.match(/^\/api\/paragraphs\/(\d+)\/proposals$/);
  if (method === 'POST' && submitPropMatch) {
    if (!requireRole(user, ['contributor', 'reviewer', 'admin'], res)) return;
    const paraId = Number(submitPropMatch[1]);
    const body = await readBody(req);
    const paragraph = db.prepare(`SELECT * FROM paragraphs WHERE id = ?`).get(paraId);
    if (!paragraph) return sendError(res, 404, '未找到该段落');

    if (paragraph.status === '已定稿' && user.role === 'contributor') {
      return sendError(res, 403, '该段落已由编辑定稿锁定，不再接受常规修订，请点击“发起勘误工单”提交勘误');
    }

    // PRD 1.3: Must agree to Open Sharing License before submitting
    if (!user.agreed_license && !body.agreed_license) {
      return sendError(res, 400, '提交修订前，请先阅读并同意平台统一的开放共享贡献协议（CC BY-SA 4.0）', {
        require_license: true,
      });
    }
    if (!user.agreed_license && body.agreed_license) {
      db.prepare(`UPDATE users SET agreed_license = 1, license_agreed_at = datetime('now') WHERE id = ?`).run(user.id);
    }

    const proposedText = (body.proposed_text || '').trim();
    const reasonCategory = (body.reason_category || '').trim();
    const reasonNote = (body.reason_note || '').trim();

    if (!proposedText) return sendError(res, 400, '修订译文不能为空');
    if (proposedText === paragraph.current_translation.trim()) {
      return sendError(res, 400, '修订译文与当前工作译文完全相同，请修改后再提交');
    }
    if (!VALID_REASON_CATEGORIES.includes(reasonCategory)) {
      return sendError(res, 400, '必须勾选有效的修改理由分类');
    }

    const diff = computeDiff(paragraph.current_translation, proposedText);
    const lockedTerms = db.prepare(`SELECT * FROM glossary_terms WHERE book_id = ? AND is_locked = 1`).all(paragraph.book_id);
    const glossaryWarnings = checkGlossaryConsistency(
      paragraph.original_text,
      paragraph.current_translation,
      proposedText,
      lockedTerms
    );

    const risk = evaluateProposalRisk({
      user,
      paragraph,
      proposedText,
      reasonCategory,
      reasonNote,
      diff,
    });

    const propStatus = risk.isRiskHold ? 'risk_hold' : 'pending_discussion';
    const info = db
      .prepare(
        `INSERT INTO revision_proposals (
          paragraph_id, book_id, author_id, proposed_text, base_text,
          reason_category, reason_note, status, risk_flag, risk_reason,
          change_ratio, glossary_warnings, agreed_license
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
      )
      .run(
        paraId,
        paragraph.book_id,
        user.id,
        proposedText,
        paragraph.current_translation,
        reasonCategory,
        reasonNote,
        propStatus,
        risk.isRiskHold ? 1 : 0,
        risk.riskReason,
        diff.changeRatio,
        JSON.stringify(glossaryWarnings)
      );

    db.prepare(`UPDATE users SET total_submissions = total_submissions + 1 WHERE id = ?`).run(user.id);

    // If multiple pending proposals exist on this paragraph from different authors, mark as 争议中
    const distinctPending = db
      .prepare(`SELECT COUNT(DISTINCT author_id) c FROM revision_proposals WHERE paragraph_id = ? AND status = 'pending_discussion'`)
      .get(paraId).c;
    if (distinctPending >= 2 && paragraph.status !== '已定稿') {
      db.prepare(`UPDATE paragraphs SET status = '争议中', updated_at = datetime('now') WHERE id = ?`).run(paraId);
    }

    logAudit(
      user.id,
      risk.isRiskHold ? 'proposal_risk_hold' : 'proposal_submit',
      'proposal',
      Number(info.lastInsertRowid),
      `${reasonCategory} (改幅 ${Math.round(diff.changeRatio * 100)}%)`
    );

    return sendJson(res, 201, {
      id: Number(info.lastInsertRowid),
      status: propStatus,
      risk,
      glossaryWarnings,
      message: risk.isRiskHold
        ? `触发防 AI 垃圾风控拦截：${risk.riskReason}。该建议已转入编辑待审风控队列，不会覆盖当前版本。`
        : '修订建议已按社区开放共享协议提交！编辑审核前，将在本段下方以“讨论与修订建议”形式公开展示。',
    });
  }

  // --- Vote on Proposal ---
  const votePropMatch = pathname.match(/^\/api\/proposals\/(\d+)\/vote$/);
  if (method === 'POST' && votePropMatch) {
    if (!requireRole(user, ['contributor', 'reviewer', 'admin'], res)) return;
    const propId = Number(votePropMatch[1]);
    const body = await readBody(req);
    const vote = body.vote === -1 ? -1 : 1;
    const prop = db.prepare(`SELECT * FROM revision_proposals WHERE id = ?`).get(propId);
    if (!prop) return sendError(res, 404, '未找到该修订建议');

    const existing = db.prepare(`SELECT * FROM proposal_votes WHERE proposal_id = ? AND user_id = ?`).get(propId, user.id);
    if (existing) {
      if (existing.vote === vote) {
        db.prepare(`DELETE FROM proposal_votes WHERE id = ?`).run(existing.id);
      } else {
        db.prepare(`UPDATE proposal_votes SET vote = ? WHERE id = ?`).run(vote, existing.id);
      }
    } else {
      db.prepare(`INSERT INTO proposal_votes (proposal_id, user_id, vote) VALUES (?, ?, ?)`).run(propId, user.id, vote);
    }

    const up = db.prepare(`SELECT COUNT(*) c FROM proposal_votes WHERE proposal_id = ? AND vote = 1`).get(propId).c;
    const down = db.prepare(`SELECT COUNT(*) c FROM proposal_votes WHERE proposal_id = ? AND vote = -1`).get(propId).c;
    // Preserve seeded baseline votes + real vote deltas cleanly by recalculating or keeping real count
    db.prepare(`UPDATE revision_proposals SET upvotes = ?, downvotes = ? WHERE id = ?`).run(
      Math.max(up, prop.upvotes + (existing ? (existing.vote === 1 ? -1 : 0) : 0) + (existing && existing.vote === vote ? 0 : vote === 1 ? 1 : 0)),
      Math.max(down, prop.downvotes + (existing ? (existing.vote === -1 ? -1 : 0) : 0) + (existing && existing.vote === vote ? 0 : vote === -1 ? 1 : 0)),
      propId
    );
    const updated = db.prepare(`SELECT upvotes, downvotes FROM revision_proposals WHERE id = ?`).get(propId);
    return sendJson(res, 200, { ...updated, my_vote: existing && existing.vote === vote ? 0 : vote });
  }

  // --- Reviewer Approves or Rejects Proposal (Merges into Formal Translation!) ---
  const reviewPropMatch = pathname.match(/^\/api\/proposals\/(\d+)\/review$/);
  if (method === 'POST' && reviewPropMatch) {
    if (!requireRole(user, ['reviewer', 'admin'], res)) return;
    const propId = Number(reviewPropMatch[1]);
    const body = await readBody(req);
    const decision = body.decision; // 'approve' | 'reject'
    const reviewNote = (body.review_note || '').trim();
    const nextParaStatus = body.next_status || '';

    const prop = db.prepare(`SELECT * FROM revision_proposals WHERE id = ?`).get(propId);
    if (!prop) return sendError(res, 404, '未找到该修订建议');
    if (!['pending_discussion', 'risk_hold'].includes(prop.status)) {
      return sendError(res, 400, '该修订建议已被处理');
    }

    const para = db.prepare(`SELECT * FROM paragraphs WHERE id = ?`).get(prop.paragraph_id);

    if (decision === 'approve') {
      const nextVer = para.current_version + 1;
      const resolvedStatus = VALID_PARA_STATUSES.includes(nextParaStatus)
        ? nextParaStatus
        : para.status === '待初校' || para.status === '争议中'
          ? '已初校'
          : para.status;

      db.exec('BEGIN TRANSACTION;');
      try {
        db.prepare(
          `UPDATE revision_proposals SET status = 'approved', reviewer_id = ?, review_note = ?, reviewed_at = datetime('now') WHERE id = ?`
        ).run(user.id, reviewNote || '编辑审校通过并正式合入译文', propId);

        db.prepare(
          `UPDATE paragraphs SET current_translation = ?, current_version = ?, status = ?, locked_by = ?, updated_at = datetime('now') WHERE id = ?`
        ).run(
          prop.proposed_text,
          nextVer,
          resolvedStatus,
          resolvedStatus === '已定稿' ? user.id : para.locked_by,
          para.id
        );

        db.prepare(
          `INSERT INTO paragraph_versions (paragraph_id, version_num, translation_text, author_id, reviewer_id, reason_category, reason_note, proposal_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(para.id, nextVer, prop.proposed_text, prop.author_id, user.id, prop.reason_category, prop.reason_note, propId);

        // Reward transparent reputation based on ACCEPTED revisions
        db.prepare(
          `UPDATE users SET accepted_revisions = accepted_revisions + 1, reputation_score = reputation_score + 20 WHERE id = ?`
        ).run(prop.author_id);

        logAudit(user.id, 'proposal_approve', 'proposal', propId, `采纳并合入段落 #${para.id} (v${nextVer})，状态→${resolvedStatus}`);
        db.exec('COMMIT;');
      } catch (e) {
        db.exec('ROLLBACK;');
        throw e;
      }
      return sendJson(res, 200, { ok: true, status: 'approved', new_version: nextVer, para_status: resolvedStatus });
    }

    if (decision === 'reject') {
      db.prepare(
        `UPDATE revision_proposals SET status = 'rejected', reviewer_id = ?, review_note = ?, reviewed_at = datetime('now') WHERE id = ?`
      ).run(user.id, reviewNote || '未采纳该修订建议', propId);

      db.prepare(`UPDATE users SET rejected_submissions = rejected_submissions + 1 WHERE id = ?`).run(prop.author_id);

      // Anti-spam check: >= 3 rejections triggers automatic throttling & admin review
      const author = db.prepare(`SELECT * FROM users WHERE id = ?`).get(prop.author_id);
      if (author && author.rejected_submissions >= 3 && author.accepted_revisions < author.rejected_submissions && !author.is_throttled) {
        db.prepare(`UPDATE users SET is_throttled = 1, risk_note = ? WHERE id = ?`).run(
          `累计 ${author.rejected_submissions} 次低质量/驳回提交，系统已自动触发限流并待管理员复核。`,
          author.id
        );
        logAudit(user.id, 'auto_throttle', 'user', author.id, '连续多次提交低质量修改，自动触发限流');
      }

      logAudit(user.id, 'proposal_reject', 'proposal', propId, reviewNote || '驳回修订建议');
      return sendJson(res, 200, { ok: true, status: 'rejected' });
    }

    return sendError(res, 400, '无效审核动作，须为 approve 或 reject');
  }

  // --- Update Paragraph Status Machine (Reviewer / Admin) ---
  const paraStatusMatch = pathname.match(/^\/api\/paragraphs\/(\d+)\/status$/);
  if (method === 'PATCH' && paraStatusMatch) {
    if (!requireRole(user, ['reviewer', 'admin'], res)) return;
    const paraId = Number(paraStatusMatch[1]);
    const body = await readBody(req);
    if (!VALID_PARA_STATUSES.includes(body.status)) {
      return sendError(res, 400, `无效段落状态，可选：${VALID_PARA_STATUSES.join('、')}`);
    }
    const para = db.prepare(`SELECT * FROM paragraphs WHERE id = ?`).get(paraId);
    if (!para) return sendError(res, 404, '未找到该段落');

    db.prepare(`UPDATE paragraphs SET status = ?, locked_by = ?, updated_at = datetime('now') WHERE id = ?`).run(
      body.status,
      body.status === '已定稿' ? user.id : null,
      paraId
    );
    logAudit(user.id, 'paragraph_status', 'paragraph', paraId, `${para.status} → ${body.status}`);
    return sendJson(res, 200, { ok: true, status: body.status });
  }

  // --- One-Click Version Rollback (Reviewer / Admin, PRD 5) ---
  const rollbackMatch = pathname.match(/^\/api\/paragraphs\/(\d+)\/rollback$/);
  if (method === 'POST' && rollbackMatch) {
    if (!requireRole(user, ['reviewer', 'admin'], res)) return;
    const paraId = Number(rollbackMatch[1]);
    const body = await readBody(req);
    const targetVerNum = Number(body.version_num);
    const para = db.prepare(`SELECT * FROM paragraphs WHERE id = ?`).get(paraId);
    if (!para) return sendError(res, 404, '未找到该段落');

    const targetVer = db
      .prepare(`SELECT * FROM paragraph_versions WHERE paragraph_id = ? AND version_num = ?`)
      .get(paraId, targetVerNum);
    if (!targetVer) return sendError(res, 404, '未找到指定的历史版本');

    const nextVer = para.current_version + 1;
    db.exec('BEGIN TRANSACTION;');
    try {
      db.prepare(`UPDATE paragraphs SET current_translation = ?, current_version = ?, updated_at = datetime('now') WHERE id = ?`).run(
        targetVer.translation_text,
        nextVer,
        paraId
      );
      db.prepare(
        `INSERT INTO paragraph_versions (paragraph_id, version_num, translation_text, author_id, reviewer_id, reason_category, reason_note, is_rollback)
         VALUES (?, ?, ?, ?, ?, '版本回滚', ?, 1)`
      ).run(paraId, nextVer, targetVer.translation_text, user.id, user.id, `一键回滚至 v${targetVerNum}（${body.note || '编辑复核回退'}）`);
      logAudit(user.id, 'paragraph_rollback', 'paragraph', paraId, `回滚至 v${targetVerNum} → 生成 v${nextVer}`);
      db.exec('COMMIT;');
    } catch (e) {
      db.exec('ROLLBACK;');
      throw e;
    }
    return sendJson(res, 200, { ok: true, new_version: nextVer, translation_text: targetVer.translation_text });
  }

  // --- Attached Paragraph Comments (4.4) ---
  const paraCommentMatch = pathname.match(/^\/api\/paragraphs\/(\d+)\/comments$/);
  if (method === 'POST' && paraCommentMatch) {
    if (!requireRole(user, ['contributor', 'reviewer', 'admin'], res)) return;
    const paraId = Number(paraCommentMatch[1]);
    const body = await readBody(req);
    const content = (body.content || '').trim();
    if (!content) return sendError(res, 400, '讨论内容不能为空');
    const cType = ['discussion', 'dispute', 'glossary_check'].includes(body.comment_type) ? body.comment_type : 'discussion';
    const info = db
      .prepare(`INSERT INTO paragraph_comments (paragraph_id, user_id, content, comment_type) VALUES (?, ?, ?, ?)`)
      .run(paraId, user.id, content, cType);
    if (cType === 'dispute') {
      const p = db.prepare(`SELECT status FROM paragraphs WHERE id = ?`).get(paraId);
      if (p && p.status !== '已定稿') {
        db.prepare(`UPDATE paragraphs SET status = '争议中' WHERE id = ?`).run(paraId);
      }
    }
    return sendJson(res, 201, { id: Number(info.lastInsertRowid) });
  }

  const voteCommentMatch = pathname.match(/^\/api\/comments\/(\d+)\/vote$/);
  if (method === 'POST' && voteCommentMatch) {
    if (!requireRole(user, ['contributor', 'reviewer', 'admin'], res)) return;
    const commentId = Number(voteCommentMatch[1]);
    const exists = db.prepare(`SELECT id FROM comment_votes WHERE comment_id = ? AND user_id = ?`).get(commentId, user.id);
    if (exists) {
      db.prepare(`DELETE FROM comment_votes WHERE id = ?`).run(exists.id);
      db.prepare(`UPDATE paragraph_comments SET upvotes = MAX(0, upvotes - 1) WHERE id = ?`).run(commentId);
    } else {
      db.prepare(`INSERT INTO comment_votes (comment_id, user_id, vote) VALUES (?, ?, 1)`).run(commentId, user.id);
      db.prepare(`UPDATE paragraph_comments SET upvotes = upvotes + 1 WHERE id = ?`).run(commentId);
    }
    const c = db.prepare(`SELECT upvotes FROM paragraph_comments WHERE id = ?`).get(commentId);
    return sendJson(res, 200, { upvotes: c ? c.upvotes : 0 });
  }

  // --- Add Translator Note / Allusion / Original Note Card (4.3) ---
  const addAnnotMatch = pathname.match(/^\/api\/paragraphs\/(\d+)\/annotations$/);
  if (method === 'POST' && addAnnotMatch) {
    if (!requireRole(user, ['contributor', 'reviewer', 'admin'], res)) return;
    const paraId = Number(addAnnotMatch[1]);
    const para = db.prepare(`SELECT * FROM paragraphs WHERE id = ?`).get(paraId);
    if (!para) return sendError(res, 404, '未找到该段落');
    const body = await readBody(req);
    const termPhrase = (body.term_phrase || '').trim();
    const content = (body.content || '').trim();
    const allowedTypes = ['translator_note', 'allusion', 'original_note'];
    const noteType = allowedTypes.includes(body.note_type) ? body.note_type : 'translator_note';
    const rawOffset = body.anchor_offset;
    const anchorOffset = Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : null;
    if (!termPhrase || !content) return sendError(res, 400, '请填写锚点词句与译注正文');
    // Ensure anchor_offset column exists on legacy local SQLite databases
    try {
      db.prepare(`SELECT anchor_offset FROM annotations LIMIT 1`).get();
    } catch {
      db.exec(`ALTER TABLE annotations ADD COLUMN anchor_offset INTEGER;`);
    }
    const info = db
      .prepare(`INSERT INTO annotations (paragraph_id, book_id, note_type, term_phrase, anchor_offset, content, author_id, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'published')`)
      .run(paraId, para.book_id, noteType, termPhrase, anchorOffset, content, user.id);
    db.prepare(`UPDATE users SET glossary_contributions = glossary_contributions + 1, reputation_score = reputation_score + 10 WHERE id = ?`).run(user.id);
    return sendJson(res, 201, { id: Number(info.lastInsertRowid) });
  }

  // --- Update Annotation (author, editor/admin, or original seed note) ---
  const patchAnnotMatch = pathname.match(/^\/api\/annotations\/(\d+)$/);
  if (method === 'PATCH' && patchAnnotMatch) {
    if (!requireRole(user, ['contributor', 'reviewer', 'admin'], res)) return;
    const annotId = Number(patchAnnotMatch[1]);
    const existing = db.prepare(`SELECT * FROM annotations WHERE id = ?`).get(annotId);
    if (!existing) return sendError(res, 404, '未找到该译注');
    if (existing.author_id && existing.author_id !== user.id && !['reviewer', 'admin'].includes(user.role)) {
      return sendError(res, 403, '仅译注作者或审校编辑可修改该译注');
    }
    const body = await readBody(req);
    const allowedTypes = ['translator_note', 'allusion', 'original_note'];
    const noteType = allowedTypes.includes(body.note_type) ? body.note_type : existing.note_type;
    const termPhrase = body.term_phrase !== undefined ? String(body.term_phrase || '').trim() : existing.term_phrase;
    const content = body.content !== undefined ? String(body.content || '').trim() : existing.content;
    const anchorOffset =
      body.anchor_offset !== undefined
        ? Number.isInteger(body.anchor_offset) && body.anchor_offset >= 0
          ? body.anchor_offset
          : null
        : existing.anchor_offset;
    if (!content) return sendError(res, 400, '译注正文不能为空');
    db.prepare(`UPDATE annotations SET note_type = ?, term_phrase = ?, anchor_offset = ?, content = ? WHERE id = ?`).run(
      noteType,
      termPhrase || existing.term_phrase,
      anchorOffset,
      content,
      annotId
    );
    return sendJson(res, 200, { ok: true, id: annotId });
  }

  // --- Delete Annotation (author or editor/admin) ---
  const delAnnotMatch = pathname.match(/^\/api\/annotations\/(\d+)$/);
  if (method === 'DELETE' && delAnnotMatch) {
    if (!requireRole(user, ['contributor', 'reviewer', 'admin'], res)) return;
    const annotId = Number(delAnnotMatch[1]);
    const existing = db.prepare(`SELECT * FROM annotations WHERE id = ?`).get(annotId);
    if (!existing) return sendError(res, 404, '未找到该译注');
    if (existing.author_id !== user.id && !['reviewer', 'admin'].includes(user.role)) {
      return sendError(res, 403, '仅译注作者或审校编辑可删除该译注');
    }
    db.prepare(`DELETE FROM annotations WHERE id = ?`).run(annotId);
    return sendJson(res, 200, { ok: true });
  }

  // --- Glossary Management (4.3) ---
  const bookGlossaryMatch = pathname.match(/^\/api\/books\/([^/]+)\/glossary$/);
  if (method === 'GET' && bookGlossaryMatch) {
    const slug = decodeURIComponent(bookGlossaryMatch[1]);
    const book = db.prepare(`SELECT * FROM books WHERE slug = ?`).get(slug);
    if (!book) return sendError(res, 404, '未找到该书目');

    const category = url.searchParams.get('category') || '';
    const locked = url.searchParams.get('locked') || '';
    const q = (url.searchParams.get('q') || '').trim();

    let sql = `SELECT g.*, u.display_name AS locked_by_name FROM glossary_terms g LEFT JOIN users u ON u.id = g.locked_by WHERE g.book_id = ?`;
    const params = [book.id];
    if (category) {
      sql += ` AND g.category = ?`;
      params.push(category);
    }
    if (locked === '1' || locked === '0') {
      sql += ` AND g.is_locked = ?`;
      params.push(Number(locked));
    }
    if (q) {
      sql += ` AND (g.original_term LIKE ? OR g.standard_translation LIKE ? OR g.rationale LIKE ?)`;
      const lk = `%${q}%`;
      params.push(lk, lk, lk);
    }
    sql += ` ORDER BY g.is_locked DESC, g.id ASC`;
    const terms = db.prepare(sql).all(...params);

    const termIds = terms.map((t) => t.id);
    const candsByTerm = {};
    const commentsByTerm = {};
    if (termIds.length) {
      const ph = termIds.map(() => '?').join(',');
      const cands = db
        .prepare(
          `SELECT gc.*, u.display_name AS author_name
           FROM glossary_candidates gc LEFT JOIN users u ON u.id = gc.author_id
           WHERE gc.term_id IN (${ph}) ORDER BY gc.votes DESC, gc.id ASC`
        )
        .all(...termIds);
      for (const c of cands) {
        if (!candsByTerm[c.term_id]) candsByTerm[c.term_id] = [];
        candsByTerm[c.term_id].push(c);
      }

      const gComs = db
        .prepare(
          `SELECT gc.*, u.display_name AS author_name, u.role AS author_role
           FROM glossary_comments gc JOIN users u ON u.id = gc.user_id
           WHERE gc.term_id IN (${ph}) ORDER BY gc.created_at ASC`
        )
        .all(...termIds);
      for (const cm of gComs) {
        if (!commentsByTerm[cm.term_id]) commentsByTerm[cm.term_id] = [];
        commentsByTerm[cm.term_id].push(cm);
      }
    }

    const categories = db
      .prepare(`SELECT DISTINCT category FROM glossary_terms WHERE book_id = ?`)
      .all(book.id)
      .map((r) => r.category);

    return sendJson(res, 200, {
      book,
      categories,
      terms: terms.map((t) => ({
        ...t,
        is_locked: Boolean(t.is_locked),
        candidates: candsByTerm[t.id] || [],
        comments: commentsByTerm[t.id] || [],
      })),
    });
  }

  if (method === 'POST' && bookGlossaryMatch) {
    if (!requireRole(user, ['contributor', 'reviewer', 'admin'], res)) return;
    const slug = decodeURIComponent(bookGlossaryMatch[1]);
    const book = db.prepare(`SELECT * FROM books WHERE slug = ?`).get(slug);
    if (!book) return sendError(res, 404, '未找到该书目');
    const body = await readBody(req);
    const originalTerm = (body.original_term || '').trim();
    const stdTrans = (body.standard_translation || '').trim();
    if (!originalTerm || !stdTrans) return sendError(res, 400, '原文词条与汉语译名不能为空');

    const isReviewer = user.role === 'reviewer' || user.role === 'admin';
    const isLocked = isReviewer && body.is_locked ? 1 : 0;
    const info = db
      .prepare(
        `INSERT INTO glossary_terms (book_id, original_term, part_of_speech, standard_translation, rationale, category, is_locked, status, created_by, locked_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        book.id,
        originalTerm,
        (body.part_of_speech || '核心概念').trim(),
        stdTrans,
        (body.rationale || '').trim(),
        (body.category || '核心术语').trim(),
        isLocked,
        isLocked ? '已锁定' : '待定',
        user.id,
        isLocked ? user.id : null
      );
    const termId = Number(info.lastInsertRowid);
    db.prepare(`INSERT INTO glossary_candidates (term_id, candidate_translation, rationale, author_id, votes) VALUES (?, ?, ?, ?, 1)`).run(
      termId,
      stdTrans,
      (body.rationale || '初始提议译名').trim(),
      user.id
    );
    db.prepare(`UPDATE users SET glossary_contributions = glossary_contributions + 1, reputation_score = reputation_score + 12 WHERE id = ?`).run(user.id);
    return sendJson(res, 201, { id: termId });
  }

  // --- Glossary Term Paragraph Occurrence Index ---
  const termOccMatch = pathname.match(/^\/api\/glossary\/(\d+)\/occurrences$/);
  if (method === 'GET' && termOccMatch) {
    const termId = Number(termOccMatch[1]);
    const term = db.prepare(`SELECT * FROM glossary_terms WHERE id = ?`).get(termId);
    if (!term) return sendError(res, 404, '未找到该术语卡');

    const stdAlts = splitAlternatives(term.standard_translation);
    const origAlts = splitAlternatives(term.original_term).filter((s) => s.length >= 3);
    const searchTokens = [...stdAlts.slice(0, 2), ...origAlts.slice(0, 2)];

    let matches = [];
    if (searchTokens.length) {
      const conds = [];
      const params = [term.book_id];
      for (const tk of searchTokens) {
        conds.push(`p.current_translation LIKE ? OR p.original_text LIKE ?`);
        params.push(`%${tk}%`, `%${tk}%`);
      }
      matches = db
        .prepare(
          `SELECT p.id, p.chapter_id, p.para_index, p.anchor, p.status, p.original_text, p.current_translation,
                  c.title AS chapter_title, c.chapter_index
           FROM paragraphs p
           JOIN chapters c ON c.id = p.chapter_id
           WHERE p.book_id = ? AND (${conds.join(' OR ')})
           ORDER BY c.chapter_index ASC, p.para_index ASC
           LIMIT 40`
        )
        .all(...params)
        .map((m) => ({
          ...m,
          has_standard: stdAlts.some((v) => m.current_translation.includes(v)),
        }));
    }
    return sendJson(res, 200, { term, total: matches.length, occurrences: matches });
  }

  // --- Add Glossary Candidate ---
  const addCandMatch = pathname.match(/^\/api\/glossary\/(\d+)\/candidates$/);
  if (method === 'POST' && addCandMatch) {
    if (!requireRole(user, ['contributor', 'reviewer', 'admin'], res)) return;
    const termId = Number(addCandMatch[1]);
    const body = await readBody(req);
    const cand = (body.candidate_translation || '').trim();
    if (!cand) return sendError(res, 400, '候选译名不能为空');
    const info = db
      .prepare(`INSERT INTO glossary_candidates (term_id, candidate_translation, rationale, author_id, votes) VALUES (?, ?, ?, ?, 1)`)
      .run(termId, cand, (body.rationale || '').trim(), user.id);
    return sendJson(res, 201, { id: Number(info.lastInsertRowid) });
  }

  // --- Vote Glossary Candidate ---
  const voteCandMatch = pathname.match(/^\/api\/glossary\/candidates\/(\d+)\/vote$/);
  if (method === 'POST' && voteCandMatch) {
    if (!requireRole(user, ['contributor', 'reviewer', 'admin'], res)) return;
    const candId = Number(voteCandMatch[1]);
    const exists = db.prepare(`SELECT id FROM glossary_candidate_votes WHERE candidate_id = ? AND user_id = ?`).get(candId, user.id);
    if (exists) {
      db.prepare(`DELETE FROM glossary_candidate_votes WHERE id = ?`).run(exists.id);
      db.prepare(`UPDATE glossary_candidates SET votes = MAX(0, votes - 1) WHERE id = ?`).run(candId);
    } else {
      db.prepare(`INSERT INTO glossary_candidate_votes (candidate_id, user_id, vote) VALUES (?, ?, 1)`).run(candId, user.id);
      db.prepare(`UPDATE glossary_candidates SET votes = votes + 1 WHERE id = ?`).run(candId);
    }
    const c = db.prepare(`SELECT votes FROM glossary_candidates WHERE id = ?`).get(candId);
    return sendJson(res, 200, { votes: c ? c.votes : 0 });
  }

  // --- Comment on Glossary Card ---
  const glossComMatch = pathname.match(/^\/api\/glossary\/(\d+)\/comments$/);
  if (method === 'POST' && glossComMatch) {
    if (!requireRole(user, ['contributor', 'reviewer', 'admin'], res)) return;
    const termId = Number(glossComMatch[1]);
    const body = await readBody(req);
    const content = (body.content || '').trim();
    if (!content) return sendError(res, 400, '评论内容不能为空');
    const info = db
      .prepare(`INSERT INTO glossary_comments (term_id, user_id, content) VALUES (?, ?, ?)`)
      .run(termId, user.id, content);
    return sendJson(res, 201, { id: Number(info.lastInsertRowid) });
  }

  // --- Lock / Adopt Standard Glossary Term (Reviewer / Admin) ---
  const lockTermMatch = pathname.match(/^\/api\/glossary\/(\d+)\/lock$/);
  if (method === 'POST' && lockTermMatch) {
    if (!requireRole(user, ['reviewer', 'admin'], res)) return;
    const termId = Number(lockTermMatch[1]);
    const term = db.prepare(`SELECT * FROM glossary_terms WHERE id = ?`).get(termId);
    if (!term) return sendError(res, 404, '未找到该术语卡');
    const body = await readBody(req);
    const newStd = (body.standard_translation || term.standard_translation).trim();
    const newRat = body.rationale !== undefined ? body.rationale.trim() : term.rationale;
    const isLocked = body.is_locked !== undefined ? (body.is_locked ? 1 : 0) : 1;
    const status = isLocked ? '已锁定' : body.status || '待定';

    db.prepare(
      `UPDATE glossary_terms SET standard_translation = ?, rationale = ?, is_locked = ?, status = ?, locked_by = ?, updated_at = datetime('now') WHERE id = ?`
    ).run(newStd, newRat, isLocked, status, isLocked ? user.id : null, termId);
    logAudit(user.id, isLocked ? 'glossary_lock' : 'glossary_unlock', 'glossary_term', termId, `${term.original_term} → ${newStd}`);
    return sendJson(res, 200, { ok: true, standard_translation: newStd, is_locked: Boolean(isLocked), status });
  }

  // --- Translation Difficulty Solicitation Plaza (难点征集广场) ---
  if (method === 'GET' && pathname === '/api/micro-tasks') {
    const bookSlug = url.searchParams.get('book') || '';
    const taskType = url.searchParams.get('type') || '';
    const status = url.searchParams.get('status') || '';

    let sql = `
      SELECT mt.*, b.slug AS book_slug, b.title AS book_title, b.language, b.cover_color,
             c.title AS chapter_title, p.para_index, p.anchor, p.original_text AS para_original, p.current_translation AS para_translation,
             ucre.display_name AS created_by_name, ucre.avatar_color AS created_by_color,
             uc.display_name AS claimed_by_name, udone.display_name AS completed_by_name,
             (SELECT COUNT(*) FROM revision_proposals rp WHERE rp.paragraph_id = mt.paragraph_id AND rp.status IN ('pending_discussion', 'approved')) AS proposal_count
      FROM micro_tasks mt
      JOIN books b ON b.id = mt.book_id
      LEFT JOIN chapters c ON c.id = mt.chapter_id
      LEFT JOIN paragraphs p ON p.id = mt.paragraph_id
      LEFT JOIN users ucre ON ucre.id = mt.created_by
      LEFT JOIN users uc ON uc.id = mt.claimed_by
      LEFT JOIN users udone ON udone.id = mt.completed_by
      WHERE 1=1
    `;
    const params = [];
    if (bookSlug) {
      sql += ` AND b.slug = ?`;
      params.push(bookSlug);
    }
    if (taskType) {
      sql += ` AND mt.task_type = ?`;
      params.push(taskType);
    }
    if (status) {
      sql += ` AND mt.status = ?`;
      params.push(status);
    }
    sql += ` ORDER BY CASE mt.status WHEN 'open' THEN 1 WHEN 'claimed' THEN 2 ELSE 3 END, mt.created_at DESC`;
    const tasks = db.prepare(sql).all(...params);
    return sendJson(res, 200, { tasks });
  }

  if (method === 'POST' && pathname === '/api/micro-tasks') {
    if (!requireRole(user, ['contributor', 'reviewer', 'admin'], res)) return;
    const body = await readBody(req);
    const book = db.prepare(`SELECT id FROM books WHERE slug = ? OR id = ?`).get(body.book_slug || '', Number(body.book_id || 0));
    if (!book) return sendError(res, 404, '未找到对应书目');
    const title = (body.title || '').trim();
    const description = (body.description || '').trim();
    if (!title || !description) return sendError(res, 400, '请填写难点标题与具体说明');
    const info = db
      .prepare(
        `INSERT INTO micro_tasks (book_id, chapter_id, paragraph_id, title, description, excerpt, task_type, priority, est_minutes, status, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, '征集中', 5, 'open', ?)`
      )
      .run(
        book.id,
        body.chapter_id || null,
        body.paragraph_id || null,
        title,
        description,
        (body.excerpt || '').trim(),
        body.task_type || '疑难句译法',
        user.id
      );
    logAudit(user.id, 'difficulty_post', 'micro_task', Number(info.lastInsertRowid), title);
    return sendJson(res, 201, { id: Number(info.lastInsertRowid), message: '已上传至难点征集广场，面向社区公开征集译法！' });
  }

  const claimTaskMatch = pathname.match(/^\/api\/micro-tasks\/(\d+)\/(claim|complete)$/);
  if (method === 'POST' && claimTaskMatch) {
    if (!requireRole(user, ['contributor', 'reviewer', 'admin'], res)) return;
    const taskId = Number(claimTaskMatch[1]);
    const action = claimTaskMatch[2];
    const task = db.prepare(`SELECT * FROM micro_tasks WHERE id = ?`).get(taskId);
    if (!task) return sendError(res, 404, '未找到该微任务');

    if (action === 'claim') {
      db.prepare(`UPDATE micro_tasks SET status = 'claimed', claimed_by = ?, updated_at = datetime('now') WHERE id = ?`).run(
        user.id,
        taskId
      );
      return sendJson(res, 200, { ok: true, status: 'claimed' });
    } else {
      db.prepare(`UPDATE micro_tasks SET status = 'completed', completed_by = ?, updated_at = datetime('now') WHERE id = ?`).run(
        user.id,
        taskId
      );
      db.prepare(`UPDATE users SET reputation_score = reputation_score + 8 WHERE id = ?`).run(user.id);
      return sendJson(res, 200, { ok: true, status: 'completed' });
    }
  }

  // --- Errata Tickets (3.6 & 4.1) ---
  if (method === 'GET' && pathname === '/api/errata') {
    const status = url.searchParams.get('status') || '';
    let sql = `
      SELECT et.*, b.slug AS book_slug, b.title AS book_title, p.para_index, p.anchor, p.chapter_id,
             u.display_name AS reporter_name, ur.display_name AS reviewer_name
      FROM errata_tickets et
      JOIN books b ON b.id = et.book_id
      JOIN paragraphs p ON p.id = et.paragraph_id
      LEFT JOIN users u ON u.id = et.reporter_id
      LEFT JOIN users ur ON ur.id = et.reviewer_id
      WHERE 1=1
    `;
    const params = [];
    if (status) {
      sql += ` AND et.status = ?`;
      params.push(status);
    }
    sql += ` ORDER BY CASE et.status WHEN 'open' THEN 1 ELSE 2 END, et.created_at DESC`;
    return sendJson(res, 200, { errata: db.prepare(sql).all(...params) });
  }

  const submitErrataMatch = pathname.match(/^\/api\/paragraphs\/(\d+)\/errata$/);
  if (method === 'POST' && submitErrataMatch) {
    const paraId = Number(submitErrataMatch[1]);
    const para = db.prepare(`SELECT * FROM paragraphs WHERE id = ?`).get(paraId);
    if (!para) return sendError(res, 404, '未找到该段落');
    const body = await readBody(req);
    const desc = (body.description || '').trim();
    if (!desc) return sendError(res, 400, '请描述您发现的勘误问题');
    const info = db
      .prepare(
        `INSERT INTO errata_tickets (book_id, paragraph_id, reporter_id, issue_type, description, suggested_fix)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        para.book_id,
        paraId,
        user ? user.id : null,
        (body.issue_type || '译文勘误').trim(),
        desc,
        (body.suggested_fix || '').trim()
      );
    return sendJson(res, 201, { id: Number(info.lastInsertRowid), message: '勘误工单已提交，编辑复核后将更新译本并保留完整历史记录。' });
  }

  const resolveErrataMatch = pathname.match(/^\/api\/errata\/(\d+)\/resolve$/);
  if (method === 'POST' && resolveErrataMatch) {
    if (!requireRole(user, ['reviewer', 'admin'], res)) return;
    const ticketId = Number(resolveErrataMatch[1]);
    const ticket = db.prepare(`SELECT * FROM errata_tickets WHERE id = ?`).get(ticketId);
    if (!ticket) return sendError(res, 404, '未找到该勘误工单');
    const body = await readBody(req);
    const status = body.status === 'dismissed' ? 'dismissed' : 'resolved';
    const note = (body.resolution_note || '').trim();

    db.prepare(`UPDATE errata_tickets SET status = ?, reviewer_id = ?, resolution_note = ?, resolved_at = datetime('now') WHERE id = ?`).run(
      status,
      user.id,
      note || (status === 'resolved' ? '编辑已核实并完成勘误更新' : '经核对维持原译'),
      ticketId
    );

    if (status === 'resolved' && body.apply_text && body.apply_text.trim()) {
      const para = db.prepare(`SELECT * FROM paragraphs WHERE id = ?`).get(ticket.paragraph_id);
      const nextVer = para.current_version + 1;
      db.prepare(`UPDATE paragraphs SET current_translation = ?, current_version = ?, updated_at = datetime('now') WHERE id = ?`).run(
        body.apply_text.trim(),
        nextVer,
        para.id
      );
      db.prepare(
        `INSERT INTO paragraph_versions (paragraph_id, version_num, translation_text, author_id, reviewer_id, reason_category, reason_note)
         VALUES (?, ?, ?, ?, ?, '定稿勘误更新', ?)`
      ).run(para.id, nextVer, body.apply_text.trim(), ticket.reporter_id || user.id, user.id, `勘误工单 #${ticketId}：${note || ticket.description}`);
    }

    if (status === 'resolved' && ticket.reporter_id) {
      db.prepare(`UPDATE users SET errata_accepted = errata_accepted + 1, reputation_score = reputation_score + 15 WHERE id = ?`).run(
        ticket.reporter_id
      );
    }
    logAudit(user.id, `errata_${status}`, 'errata', ticketId, note);
    return sendJson(res, 200, { ok: true, status });
  }

  // --- Leaderboard & Transparent Reputation System (4.5) ---
  if (method === 'GET' && pathname === '/api/leaderboard') {
    const users = db
      .prepare(
        `SELECT id, username, display_name, role, avatar_color, bio, reputation_score,
                accepted_revisions, total_submissions, rejected_submissions,
                glossary_contributions, errata_accepted, is_throttled
         FROM users
         WHERE role != 'guest' AND is_banned = 0
         ORDER BY reputation_score DESC, accepted_revisions DESC`
      )
      .all()
      .map((u) => ({
        ...u,
        acceptance_rate: u.total_submissions > 0 ? Math.round((u.accepted_revisions / u.total_submissions) * 100) : 100,
      }));
    return sendJson(res, 200, { users });
  }

  // --- Reviewer & Admin Governance Console ---
  if (method === 'GET' && pathname === '/api/governance/overview') {
    if (!requireRole(user, ['reviewer', 'admin'], res)) return;

    const pendingProposals = db
      .prepare(
        `SELECT rp.*, b.slug AS book_slug, b.title AS book_title, p.para_index, p.anchor, p.chapter_id, p.status AS para_status,
                u.display_name AS author_name, u.is_throttled AS author_throttled
         FROM revision_proposals rp
         JOIN books b ON b.id = rp.book_id
         JOIN paragraphs p ON p.id = rp.paragraph_id
         JOIN users u ON u.id = rp.author_id
         WHERE rp.status = 'pending_discussion'
         ORDER BY rp.upvotes DESC, rp.created_at DESC
         LIMIT 50`
      )
      .all()
      .map((rp) => ({ ...rp, diff: computeDiff(rp.base_text, rp.proposed_text) }));

    const riskQueue = db
      .prepare(
        `SELECT rp.*, b.slug AS book_slug, b.title AS book_title, p.para_index, p.anchor, p.chapter_id, p.status AS para_status,
                u.display_name AS author_name, u.rejected_submissions, u.is_throttled AS author_throttled
         FROM revision_proposals rp
         JOIN books b ON b.id = rp.book_id
         JOIN paragraphs p ON p.id = rp.paragraph_id
         JOIN users u ON u.id = rp.author_id
         WHERE rp.status = 'risk_hold'
         ORDER BY rp.created_at DESC`
      )
      .all()
      .map((rp) => ({ ...rp, diff: computeDiff(rp.base_text, rp.proposed_text) }));

    const openErrata = db
      .prepare(
        `SELECT et.*, b.slug AS book_slug, b.title AS book_title, p.para_index, p.anchor, p.chapter_id, p.current_translation,
                u.display_name AS reporter_name
         FROM errata_tickets et
         JOIN books b ON b.id = et.book_id
         JOIN paragraphs p ON p.id = et.paragraph_id
         LEFT JOIN users u ON u.id = et.reporter_id
         WHERE et.status = 'open'
         ORDER BY et.created_at DESC`
      )
      .all();

    const users =
      user.role === 'admin'
        ? db
            .prepare(
              `SELECT id, username, display_name, email, role, reputation_score, accepted_revisions,
                      total_submissions, rejected_submissions, is_throttled, is_banned, risk_note, created_at
               FROM users ORDER BY is_throttled DESC, is_banned DESC, id ASC`
            )
            .all()
        : [];

    const books =
      user.role === 'admin'
        ? db.prepare(`SELECT id, slug, title, author, status, copyright_status, source_edition, is_published FROM books ORDER BY id ASC`).all()
        : [];

    const auditLogs = db
      .prepare(
        `SELECT al.*, u.display_name AS actor_name
         FROM audit_logs al LEFT JOIN users u ON u.id = al.user_id
         ORDER BY al.id DESC LIMIT 30`
      )
      .all();

    return sendJson(res, 200, { pendingProposals, riskQueue, openErrata, users, books, auditLogs });
  }

  // --- Admin User Management ---
  const adminUserMatch = pathname.match(/^\/api\/admin\/users\/(\d+)$/);
  if (method === 'PATCH' && adminUserMatch) {
    if (!requireRole(user, ['admin'], res)) return;
    const targetId = Number(adminUserMatch[1]);
    const target = db.prepare(`SELECT * FROM users WHERE id = ?`).get(targetId);
    if (!target) return sendError(res, 404, '未找到该用户');
    const body = await readBody(req);

    const role = ['guest', 'contributor', 'reviewer', 'admin'].includes(body.role) ? body.role : target.role;
    const isThrottled = body.is_throttled !== undefined ? (body.is_throttled ? 1 : 0) : target.is_throttled;
    const isBanned = body.is_banned !== undefined ? (body.is_banned ? 1 : 0) : target.is_banned;
    const riskNote = body.risk_note !== undefined ? String(body.risk_note) : target.risk_note;

    db.prepare(`UPDATE users SET role = ?, is_throttled = ?, is_banned = ?, risk_note = ? WHERE id = ?`).run(
      role,
      isThrottled,
      isBanned,
      riskNote,
      targetId
    );
    logAudit(user.id, 'admin_user_update', 'user', targetId, `角色=${role}, 限流=${isThrottled}, 封禁=${isBanned}`);
    return sendJson(res, 200, { ok: true });
  }

  // --- Admin Book Compliance & Status Management ---
  const adminBookMatch = pathname.match(/^\/api\/admin\/books\/(\d+)$/);
  if (method === 'PATCH' && adminBookMatch) {
    if (!requireRole(user, ['admin'], res)) return;
    const bookId = Number(adminBookMatch[1]);
    const book = db.prepare(`SELECT * FROM books WHERE id = ?`).get(bookId);
    if (!book) return sendError(res, 404, '未找到该书目');
    const body = await readBody(req);

    const status = ['筹备中', '校对中', '已定稿'].includes(body.status) ? body.status : book.status;
    const copyrightStatus = body.copyright_status !== undefined ? String(body.copyright_status) : book.copyright_status;
    const isPublished = body.is_published !== undefined ? (body.is_published ? 1 : 0) : book.is_published;

    db.prepare(`UPDATE books SET status = ?, copyright_status = ?, is_published = ? WHERE id = ?`).run(
      status,
      copyrightStatus,
      isPublished,
      bookId
    );
    logAudit(user.id, 'admin_book_update', 'book', bookId, `${book.title}: 状态=${status}, 上架=${isPublished}`);
    return sendJson(res, 200, { ok: true });
  }

  return sendError(res, 404, 'API endpoint not found');
}

// ============================================================
// Static File Server + SPA Fallback
// ============================================================
function serveStatic(req, res, url) {
  let reqPath = decodeURIComponent(url.pathname);
  if (reqPath === '/') reqPath = '/index.html';
  const safePath = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '');
  let fullPath = path.join(PUBLIC_DIR, safePath);

  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    // SPA fallback to index.html
    fullPath = path.join(PUBLIC_DIR, 'index.html');
  }

  const ext = path.extname(fullPath);
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': contentType });
  fs.createReadStream(fullPath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else {
      serveStatic(req, res, url);
    }
  } catch (err) {
    console.error('[SERVER ERROR]', err);
    if (!res.headersSent) {
      sendError(res, 500, err.message || '服务器内部错误');
    }
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`世界名著校译工程协作平台已启动：http://127.0.0.1:${PORT}`);
});
