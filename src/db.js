const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const DB_PATH = path.join(__dirname, '..', 'data', 'classics.db');

let dbInstance = null;

function getDb() {
  if (!dbInstance) {
    dbInstance = new DatabaseSync(DB_PATH);
    dbInstance.exec('PRAGMA journal_mode = WAL;');
    dbInstance.exec('PRAGMA foreign_keys = ON;');
  }
  return dbInstance;
}

function hashPassword(password) {
  return crypto.createHash('sha256').update(`classics_salt_v1:${password}`).digest('hex');
}

function initSchema(db = getDb()) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      display_name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'contributor',
      avatar_color TEXT NOT NULL DEFAULT '#284664',
      bio TEXT DEFAULT '',
      agreed_license INTEGER NOT NULL DEFAULT 0,
      license_agreed_at TEXT,
      reputation_score INTEGER NOT NULL DEFAULT 0,
      accepted_revisions INTEGER NOT NULL DEFAULT 0,
      total_submissions INTEGER NOT NULL DEFAULT 0,
      rejected_submissions INTEGER NOT NULL DEFAULT 0,
      glossary_contributions INTEGER NOT NULL DEFAULT 0,
      errata_accepted INTEGER NOT NULL DEFAULT 0,
      is_throttled INTEGER NOT NULL DEFAULT 0,
      is_banned INTEGER NOT NULL DEFAULT 0,
      risk_note TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      expires_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS books (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      original_title TEXT NOT NULL,
      author TEXT NOT NULL,
      author_original TEXT DEFAULT '',
      author_dates TEXT NOT NULL,
      era TEXT NOT NULL,
      category TEXT NOT NULL,
      language TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT '校对中',
      copyright_status TEXT NOT NULL,
      source_edition TEXT NOT NULL,
      source_url TEXT DEFAULT '',
      style_guide TEXT DEFAULT '',
      summary TEXT DEFAULT '',
      license_name TEXT NOT NULL DEFAULT 'CC BY-SA 4.0 国际许可协议',
      cover_color TEXT NOT NULL DEFAULT '#284664',
      page_count INTEGER NOT NULL DEFAULT 0,
      pdf_filename TEXT DEFAULT '',
      is_published INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS chapters (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id INTEGER NOT NULL,
      chapter_index INTEGER NOT NULL,
      title TEXT NOT NULL,
      start_page INTEGER DEFAULT 0,
      end_page INTEGER DEFAULT 0,
      status TEXT NOT NULL DEFAULT '校对中',
      FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS paragraphs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id INTEGER NOT NULL,
      chapter_id INTEGER NOT NULL,
      para_index INTEGER NOT NULL,
      anchor TEXT,
      original_text TEXT NOT NULL,
      ai_draft TEXT NOT NULL,
      current_translation TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT '待初校',
      current_version INTEGER NOT NULL DEFAULT 1,
      locked_by INTEGER,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE,
      FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS paragraph_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      paragraph_id INTEGER NOT NULL,
      version_num INTEGER NOT NULL,
      translation_text TEXT NOT NULL,
      author_id INTEGER,
      reviewer_id INTEGER,
      reason_category TEXT NOT NULL,
      reason_note TEXT DEFAULT '',
      proposal_id INTEGER,
      is_rollback INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (paragraph_id) REFERENCES paragraphs(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS revision_proposals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      paragraph_id INTEGER NOT NULL,
      book_id INTEGER NOT NULL,
      author_id INTEGER NOT NULL,
      proposed_text TEXT NOT NULL,
      base_text TEXT NOT NULL,
      reason_category TEXT NOT NULL,
      reason_note TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending_discussion',
      risk_flag INTEGER NOT NULL DEFAULT 0,
      risk_reason TEXT DEFAULT '',
      change_ratio REAL NOT NULL DEFAULT 0,
      glossary_warnings TEXT DEFAULT '[]',
      upvotes INTEGER NOT NULL DEFAULT 0,
      downvotes INTEGER NOT NULL DEFAULT 0,
      agreed_license INTEGER NOT NULL DEFAULT 1,
      reviewer_id INTEGER,
      review_note TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      reviewed_at TEXT,
      FOREIGN KEY (paragraph_id) REFERENCES paragraphs(id) ON DELETE CASCADE,
      FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE,
      FOREIGN KEY (author_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS proposal_votes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      proposal_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      vote INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(proposal_id, user_id),
      FOREIGN KEY (proposal_id) REFERENCES revision_proposals(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS glossary_terms (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id INTEGER NOT NULL,
      original_term TEXT NOT NULL,
      part_of_speech TEXT DEFAULT '名词/概念',
      standard_translation TEXT NOT NULL,
      rationale TEXT DEFAULT '',
      category TEXT NOT NULL DEFAULT '核心术语',
      is_locked INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT '已锁定',
      created_by INTEGER,
      locked_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS glossary_candidates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      term_id INTEGER NOT NULL,
      candidate_translation TEXT NOT NULL,
      rationale TEXT DEFAULT '',
      author_id INTEGER,
      votes INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (term_id) REFERENCES glossary_terms(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS glossary_candidate_votes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      candidate_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      vote INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(candidate_id, user_id),
      FOREIGN KEY (candidate_id) REFERENCES glossary_candidates(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS glossary_comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      term_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (term_id) REFERENCES glossary_terms(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS annotations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      paragraph_id INTEGER NOT NULL,
      book_id INTEGER NOT NULL,
      note_type TEXT NOT NULL DEFAULT 'allusion',
      term_phrase TEXT NOT NULL,
      anchor_offset INTEGER,
      content TEXT NOT NULL,
      author_id INTEGER,
      status TEXT NOT NULL DEFAULT 'published',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (paragraph_id) REFERENCES paragraphs(id) ON DELETE CASCADE,
      FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS paragraph_comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      paragraph_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      content TEXT NOT NULL,
      comment_type TEXT NOT NULL DEFAULT 'discussion',
      upvotes INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (paragraph_id) REFERENCES paragraphs(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS comment_votes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      comment_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      vote INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(comment_id, user_id),
      FOREIGN KEY (comment_id) REFERENCES paragraph_comments(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS micro_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id INTEGER NOT NULL,
      chapter_id INTEGER,
      paragraph_id INTEGER,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      excerpt TEXT DEFAULT '',
      task_type TEXT NOT NULL DEFAULT '疑难句译法',
      priority TEXT NOT NULL DEFAULT '征集中',
      est_minutes INTEGER NOT NULL DEFAULT 5,
      status TEXT NOT NULL DEFAULT 'open',
      created_by INTEGER,
      claimed_by INTEGER,
      completed_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS errata_tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id INTEGER NOT NULL,
      paragraph_id INTEGER NOT NULL,
      reporter_id INTEGER,
      issue_type TEXT NOT NULL DEFAULT '译文勘误',
      description TEXT NOT NULL,
      suggested_fix TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open',
      reviewer_id INTEGER,
      resolution_note TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      resolved_at TEXT,
      FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE,
      FOREIGN KEY (paragraph_id) REFERENCES paragraphs(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id INTEGER,
      detail TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_chapters_book ON chapters(book_id, chapter_index);
    CREATE INDEX IF NOT EXISTS idx_paragraphs_chapter ON paragraphs(chapter_id, para_index);
    CREATE INDEX IF NOT EXISTS idx_paragraphs_book_status ON paragraphs(book_id, status);
    CREATE INDEX IF NOT EXISTS idx_proposals_para ON revision_proposals(paragraph_id, status);
    CREATE INDEX IF NOT EXISTS idx_proposals_book_status ON revision_proposals(book_id, status);
    CREATE INDEX IF NOT EXISTS idx_glossary_book ON glossary_terms(book_id);
    CREATE INDEX IF NOT EXISTS idx_annotations_para ON annotations(paragraph_id);
    CREATE INDEX IF NOT EXISTS idx_tasks_status ON micro_tasks(status, book_id);
  `);
}

module.exports = {
  DB_PATH,
  getDb,
  initSchema,
  hashPassword,
};
