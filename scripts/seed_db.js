#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { DB_PATH, getDb, initSchema, hashPassword } = require('../src/db');

const CORPUS_PATH = path.join(__dirname, '..', 'data', 'corpus.json');

function main() {
  if (fs.existsSync(DB_PATH)) {
    fs.unlinkSync(DB_PATH);
  }
  const db = getDb();
  initSchema(db);

  const corpus = JSON.parse(fs.readFileSync(CORPUS_PATH, 'utf-8'));

  db.exec('BEGIN TRANSACTION;');
  try {
    // 1. Seed Users covering all 4 roles + realistic scholarly contributors + 1 throttled anti-spam test user
    const insertUser = db.prepare(`
      INSERT INTO users (
        username, display_name, email, password_hash, role, avatar_color, bio,
        agreed_license, license_agreed_at, reputation_score, accepted_revisions,
        total_submissions, rejected_submissions, glossary_contributions, errata_accepted,
        is_throttled, is_banned, risk_note
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '-14 days'), ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const users = [
      ['admin', '林清河（平台管理员）', 'admin@classics.org', hashPassword('admin123'), 'admin', '#7C2D26', '古典文献学背景，负责书库版权核验、公有领域准入与社区治理。', 1, 520, 18, 20, 0, 24, 5, 0, 0, ''],
      ['editor_chen', '陈墨渊（古典哲学主编）', 'editor@classics.org', hashPassword('editor123'), 'reviewer', '#284664', '古希腊哲学与德意志古典哲学译者，负责《理想国》《诗学》与《实践理性批判》终审。', 1, 1480, 64, 68, 1, 45, 12, 0, 0, ''],
      ['editor_su', '苏明微（近现代审校编辑）', 'su@classics.org', hashPassword('editor123'), 'reviewer', '#3B6B54', '德语与英语思想史研究者，负责本雅明、哈耶克及启蒙时期著作的术语统筹与定稿。', 1, 1120, 49, 53, 2, 31, 8, 0, 0, ''],
      ['translator_lin', '沈知白', 'shen@classics.org', hashPassword('user123'), 'contributor', '#5B4B8A', '古典语文学爱好者，专注柏拉图对话录与古希腊修辞比对。', 1, 690, 28, 33, 2, 16, 4, 0, 0, ''],
      ['translator_gu', '顾青川', 'gu@classics.org', hashPassword('user123'), 'contributor', '#8C5A2B', '德语文学与美学研究生，主攻本雅明、尼采与康德文本精校。', 1, 540, 21, 25, 1, 12, 3, 0, 0, ''],
      ['translator_xu', '许望舒', 'xu@classics.org', hashPassword('user123'), 'contributor', '#2E5266', '政治哲学与自由主义思想史译者，常驻《通往奴役之路》《伦理学》审校台。', 1, 430, 17, 21, 1, 9, 2, 0, 0, ''],
      ['reader_demo', '周明远（访客读者）', 'reader@classics.org', hashPassword('reader123'), 'guest', '#6B705C', '经典哲学阅读者，偏好双语对照与典故注疏阅读体验。', 0, 0, 0, 0, 0, 0, 0, 0, 0, ''],
      ['bot_spammer', 'quick_mt_user', 'spam@example.com', hashPassword('spam123'), 'contributor', '#999999', '批量机翻测试账号', 1, 0, 0, 9, 8, 0, 0, 1, 0, '连续 4 次提交整段机翻覆盖已有人工精校段落且未附有效理由，已触发自动限流待人工复核。']
    ];

    const userIds = {};
    for (const u of users) {
      const info = insertUser.run(...u);
      userIds[u[0]] = Number(info.lastInsertRowid);
    }

    // 2. Insert all 14 books, chapters, paragraphs, initial versions, footnotes, glossaries
    const insertBook = db.prepare(`
      INSERT INTO books (
        slug, title, original_title, author, author_original, author_dates, era, category,
        language, status, copyright_status, source_edition, source_url, style_guide,
        summary, cover_color, page_count, pdf_filename
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertChapter = db.prepare(`
      INSERT INTO chapters (book_id, chapter_index, title, start_page, end_page, status)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    const insertPara = db.prepare(`
      INSERT INTO paragraphs (
        book_id, chapter_id, para_index, anchor, original_text, ai_draft,
        current_translation, status, current_version, locked_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertVer = db.prepare(`
      INSERT INTO paragraph_versions (
        paragraph_id, version_num, translation_text, author_id, reviewer_id,
        reason_category, reason_note
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    const insertAnnot = db.prepare(`
      INSERT INTO annotations (paragraph_id, book_id, note_type, term_phrase, content, author_id, status)
      VALUES (?, ?, ?, ?, ?, ?, 'published')
    `);

    const insertTerm = db.prepare(`
      INSERT INTO glossary_terms (
        book_id, original_term, part_of_speech, standard_translation, rationale,
        category, is_locked, status, created_by, locked_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertCandidate = db.prepare(`
      INSERT INTO glossary_candidates (term_id, candidate_translation, rationale, author_id, votes)
      VALUES (?, ?, ?, ?, ?)
    `);

    const bookIdBySlug = {};
    const bookParasIndex = {}; // slug -> [{id, chapter_id, para_index, anchor, ai_draft}]

    for (const b of corpus.books) {
      const bRes = insertBook.run(
        b.slug, b.title, b.original_title, b.author, b.author_original || '',
        b.author_dates, b.era, b.category, b.language, b.status,
        b.copyright_status, b.source_edition, b.source_url, b.style_guide,
        b.summary, b.cover_color, b.page_count, b.pdf
      );
      const bookId = Number(bRes.lastInsertRowid);
      bookIdBySlug[b.slug] = bookId;
      bookParasIndex[b.slug] = [];

      const isFinalizedBook = b.status === '已定稿';
      const hasTranslation = b.has_translation !== false && Boolean(b.pdf);

      for (const ch of b.chapters) {
        const chStatus = isFinalizedBook
          ? '已定稿'
          : (b.status === '筹备中' ? '待初校' : (ch.chapter_index === 1 ? '校对中' : '待初校'));
        const chRes = insertChapter.run(bookId, ch.chapter_index, ch.title, ch.start_page || 0, ch.end_page || 0, chStatus);
        const chapterId = Number(chRes.lastInsertRowid);

        for (const p of ch.paragraphs) {
          // Give realistic initial paragraph status distribution (only for translated books!)
          let pStatus = '待初校';
          let lockedBy = null;
          let curVer = 1;
          const aiText = hasTranslation ? (p.ai_draft || '') : '';
          const curTrans = hasTranslation ? (p.current_translation || p.ai_draft || '') : '';

          if (hasTranslation) {
            if (isFinalizedBook) {
              pStatus = '已定稿';
              lockedBy = userIds.editor_chen;
            } else if (b.status === '校对中' && ch.chapter_index === 1) {
              if (p.para_index <= 3) {
                pStatus = '已定稿';
                lockedBy = userIds.editor_chen;
              } else if (p.para_index <= 7) {
                pStatus = '已初校';
              } else if (p.para_index === 8) {
                pStatus = '术语待定';
              }
            }
          }

          const pRes = insertPara.run(
            bookId, chapterId, p.para_index, p.anchor || null,
            p.original_text, aiText, curTrans, pStatus, curVer, lockedBy
          );
          const paraId = Number(pRes.lastInsertRowid);

          // Initial AI draft version (v1) only for translated books
          if (hasTranslation && aiText) {
            insertVer.run(paraId, 1, aiText, null, null, 'AI初译草稿', '系统按原著自然段切分并生成的初始译稿底本');
          }

          // If finalized or already proofread in chapter 1, add a realistic v2 approved human review record for the first 2 paragraphs
          if (hasTranslation && ((pStatus === '已定稿' && ch.chapter_index === 1 && p.para_index <= 2) || (isFinalizedBook && ch.chapter_index === 1 && p.para_index <= 3))) {
            db.prepare('UPDATE paragraphs SET current_version = 2 WHERE id = ?').run(paraId);
            insertVer.run(
              paraId, 2, curTrans,
              userIds.translator_lin, userIds.editor_chen,
              '优化现代汉语语体',
              '核对原著语义与术语对照表一致，句读流畅，编辑终审通过。'
            );
          }

          // Footnotes -> structured annotations (translator_note / original_note)
          if (Array.isArray(p.footnotes)) {
            for (const fn of p.footnotes) {
              const isOrig = fn.text.includes('【原注】');
              const cleanNote = fn.text.replace(/^【[译原]注】\s*/, '');
              // Try to extract a crisp term phrase from the start of the footnote
              let phrase = `注 [${fn.num}]`;
              const mPhrase = cleanNote.match(/^[“「]([^”」]{1,16})[”」]|^([\u4e00-\u9fa5A-Za-z·]{2,12})[（(]/);
              if (mPhrase) {
                phrase = mPhrase[1] || mPhrase[2];
              }
              insertAnnot.run(
                paraId, bookId,
                isOrig ? 'original_note' : 'translator_note',
                phrase, cleanNote, userIds.editor_chen
              );
            }
          }

          bookParasIndex[b.slug].push({
            id: paraId,
            chapter_id: chapterId,
            chapter_title: ch.title,
            para_index: p.para_index,
            anchor: p.anchor,
            ai_draft: p.ai_draft
          });
        }
      }

      // Insert real glossary terms for this book
      for (const gt of b.glossary) {
        const isLocked = gt.is_locked ? 1 : 0;
        const termRes = insertTerm.run(
          bookId,
          gt.original_term,
          gt.category === '人名' || gt.category === '地名' ? '专有名词' : '核心概念',
          gt.standard_translation,
          gt.rationale,
          gt.category,
          isLocked,
          isLocked ? '已锁定' : '待定',
          userIds.editor_chen,
          isLocked ? userIds.editor_chen : null
        );
        const termId = Number(termRes.lastInsertRowid);
        insertCandidate.run(termId, gt.standard_translation, gt.rationale, userIds.editor_chen, isLocked ? 14 : 6);
        // Add a secondary candidate if translation contains "/" or "（"
        if (gt.standard_translation.includes(' / ')) {
          const parts = gt.standard_translation.split(' / ').map(s => s.trim()).filter(Boolean);
          if (parts.length >= 2) {
            insertCandidate.run(termId, parts[1], '备选语境译法，视上下文哲学/日常语义酌情选用。', userIds.translator_lin, 4);
          }
        }
      }
    }

    // 3. Seed ALL 34 real editorial review items from 译著审校报告_副本.md as real Revision Proposals + Micro-tasks + Paragraph Discussions!
    const insertProposal = db.prepare(`
      INSERT INTO revision_proposals (
        paragraph_id, book_id, author_id, proposed_text, base_text,
        reason_category, reason_note, status, risk_flag, risk_reason,
        change_ratio, upvotes, downvotes, agreed_license
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);

    const insertTask = db.prepare(`
      INSERT INTO micro_tasks (
        book_id, chapter_id, paragraph_id, title, description,
        task_type, priority, est_minutes, status, claimed_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertComment = db.prepare(`
      INSERT INTO paragraph_comments (paragraph_id, user_id, content, comment_type, upvotes)
      VALUES (?, ?, ?, ?, ?)
    `);

    const updateParaStatus = db.prepare(`UPDATE paragraphs SET status = ? WHERE id = ?`);

    const contributors = [userIds.translator_lin, userIds.translator_gu, userIds.translator_xu];
    let matchedReviews = 0;

    for (let idx = 0; idx < corpus.review_items.length; idx++) {
      const rv = corpus.review_items[idx];
      const bookId = bookIdBySlug[rv.book_slug];
      const paras = bookParasIndex[rv.book_slug] || [];
      if (!bookId || !paras.length) continue;

      // Find exact paragraph by quote substring, then anchor, then section fallback
      let target = null;
      if (rv.orig_quote && rv.orig_quote.length >= 5) {
        const needle = rv.orig_quote.slice(0, Math.min(14, rv.orig_quote.length));
        target = paras.find(p => p.ai_draft.includes(needle));
      }
      if (!target && rv.anchor) {
        target = paras.find(p => p.anchor === rv.anchor || p.ai_draft.includes(`【${rv.anchor}】`));
      }
      if (!target) {
        target = paras.find(p => p.chapter_title.includes(rv.section_label)) || paras[Math.min(idx + 2, paras.length - 1)];
      }
      if (!target) continue;
      matchedReviews++;

      const authorId = contributors[idx % contributors.length];
      let proposedText = target.ai_draft;
      if (rv.orig_quote && rv.suggested_quote && target.ai_draft.includes(rv.orig_quote)) {
        proposedText = target.ai_draft.replace(rv.orig_quote, rv.suggested_quote);
      } else if (rv.suggested_quote) {
        proposedText = target.ai_draft + `\n（审校建议改译参考：${rv.suggested_quote}）`;
      }

      const taskType = rv.priority === '优先' ? '误译复核' : (rv.priority === '润色' ? '语体润色' : '术语核对');
      const estMins = rv.priority === '优先' ? 5 : 3;

    // Note: 难点征集广场 starts empty by default; contributors upload translation difficulties during proofreading.

      // Create pending revision proposal (shown as "discussion" before editor approval!)
      if (rv.suggested_quote) {
        const diffLen = Math.abs(proposedText.length - target.ai_draft.length) + 12;
        const ratio = Math.min(0.45, Number((diffLen / Math.max(20, target.ai_draft.length)).toFixed(2)));
        insertProposal.run(
          target.id, bookId, authorId, proposedText, target.ai_draft,
          rv.reason_category,
          `[${rv.priority}] ${rv.title}：${rv.analysis.replace(/\n+/g, ' ').slice(0, 220)}`,
          'pending_discussion', 0, '', ratio,
          5 + (idx % 9), idx % 2
        );
      }

      // Add an attached discussion comment & mark priority items as 争议中 or 术语待定
      insertComment.run(
        target.id, authorId,
        `【审校复核记录 · ${rv.priority}】${rv.title}。${rv.analysis.replace(/\n+/g, ' ').slice(0, 240)}`,
        rv.priority === '优先' ? 'dispute' : 'discussion',
        4 + (idx % 7)
      );

      if (rv.priority === '优先') {
        updateParaStatus.run('争议中', target.id);
      } else if (rv.priority === '复核') {
        updateParaStatus.run('术语待定', target.id);
      }
    }

    // 4. 难点征集广场 intentionally starts empty until translators post real difficulties.

    // 5. Seed 2 anti-AI-slop risk-hold proposals in the editor governance queue so Reviewers/Admins can inspect & act on them!
    const eutPara = bookParasIndex['euthyphro-apology-crito'][4];
    if (eutPara) {
      insertProposal.run(
        eutPara.id, bookIdBySlug['euthyphro-apology-crito'], userIds.bot_spammer,
        '我觉得这一段翻译得太古板了，直接用机器翻译重写：墨勒托斯是个年轻人，我不太认识他，他去告了我。',
        eutPara.ai_draft,
        '优化现代汉语语体',
        '重写',
        'risk_hold',
        1,
        '触发防 AI 垃圾风控：修改幅度 78% 超过阈值（65%）且作用于已有人工审校段落，同时修改说明不足 10 字，已拦截转入编辑待审队列。',
        0.78, 0, 3
      );
    }

    // 6. Seed 2 realistic Errata Tickets on finalized books (《诗学》 & 《第一哲学沉思集》)
    const insertErrata = db.prepare(`
      INSERT INTO errata_tickets (book_id, paragraph_id, reporter_id, issue_type, description, suggested_fix, status)
      VALUES (?, ?, ?, ?, ?, ?, 'open')
    `);
    const poeticsP = bookParasIndex['poetics'][2];
    if (poeticsP) {
      insertErrata.run(
        bookIdBySlug['poetics'], poeticsP.id, userIds.translator_lin,
        '术语与译注勘误',
        '第 3 段“阿夫洛斯管（αὐλός）”常被旧译误作长笛，本译已准确音译，建议在首次出现处增补一条 60 字以内的古希腊双簧管乐器背景注。',
        '在“阿夫洛斯管”处挂载典故背景注：古希腊常见双簧管乐器，音色激越，常用于酒神祭仪与悲剧伴奏，并非现代横笛。'
      );
    }
    const descP = bookParasIndex['meditations-descartes'][4];
    if (descP) {
      insertErrata.run(
        bookIdBySlug['meditations-descartes'], descP.id, userIds.translator_xu,
        '标点与句读微调',
        '长句中连续使用两个破折号，略显拖沓，建议将第二个破折号改为分号以利当代读者断句。',
        ''
      );
    }

    // 7. Seed a couple of rich allusion cards on Plato's Euthyphro P1 and Republic
    const eutP1 = bookParasIndex['euthyphro-apology-crito'][0];
    if (eutP1) {
      insertAnnot.run(
        eutP1.id, bookIdBySlug['euthyphro-apology-crito'], 'allusion',
        '王廊与吕克昂',
        '吕克昂体育馆是苏格拉底日常自由谈哲学的场所，而王廊是雅典王政执政官受理宗教不虔敬与凶杀案的司法圣地。对话开篇以两地对举，立刻勾勒出哲学生活与城邦司法审判之间的深层张力。',
        userIds.translator_lin
      );
    }

    // 8. Seed initial audit log entries
    const insertLog = db.prepare(`INSERT INTO audit_logs (user_id, action, target_type, target_id, detail) VALUES (?, ?, ?, ?, ?)`);
    insertLog.run(userIds.admin, 'book_import', 'book', bookIdBySlug['euthyphro-apology-crito'], '完成 translation 文件夹 14 部 AI 初译著作与原著底本入库与版权核验');
    insertLog.run(userIds.editor_chen, 'glossary_lock', 'book', bookIdBySlug['republic'], '导入并锁定《柏拉图著作术语翻译对照表》152 项标准术语');
    insertLog.run(userIds.admin, 'anti_spam_throttle', 'user', userIds.bot_spammer, '系统自动限流账号 quick_mt_user：连续提交高改幅无理由机翻覆盖建议');

    db.exec('COMMIT;');
    console.log(`Database seeded successfully at ${DB_PATH}`);
    console.log(`Matched and seeded ${matchedReviews}/${corpus.review_items.length} real review items.`);
  } catch (err) {
    db.exec('ROLLBACK;');
    console.error('Seed failed:', err);
    process.exit(1);
  }
}

main();
