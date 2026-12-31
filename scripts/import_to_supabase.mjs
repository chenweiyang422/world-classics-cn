#!/usr/bin/env node
/**
 * 本地数据导入脚本：将 data/corpus.json 中的样板书或全量 14 部著作幂等导入 Supabase PostgreSQL
 * 用法：
 *   node scripts/import_to_supabase.mjs --book=poetics     # 仅导入首本样板书《诗学》
 *   node scripts/import_to_supabase.mjs --all              # 导入全部 14 部著作
 * 需在本地 .env.local 配置 NEXT_PUBLIC_SUPABASE_URL 与 SUPABASE_SERVICE_ROLE_KEY
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CORPUS_PATH = path.join(ROOT, 'data', 'corpus.json');

function loadEnv() {
  for (const name of ['.env.local', '.env']) {
    const p = path.join(ROOT, name);
    if (!fs.existsSync(p)) continue;
    for (const line of fs.readFileSync(p, 'utf-8').split('\n')) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      const eq = t.indexOf('=');
      if (eq > 0) {
        const k = t.slice(0, eq).trim();
        const v = t.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
        if (!process.env[k]) process.env[k] = v;
      }
    }
  }
}

loadEnv();

const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

if (!SUPABASE_URL || !SERVICE_KEY) {
  console.error('❌ 缺少环境变量：请在 .env.local 中配置 NEXT_PUBLIC_SUPABASE_URL 与 SUPABASE_SERVICE_ROLE_KEY');
  process.exit(1);
}

const args = process.argv.slice(2);
const importAll = args.includes('--all');
const bookArg = args.find((a) => a.startsWith('--book='))?.split('=')[1] || 'poetics';

async function sbRest(endpoint, { method = 'GET', body, prefer } = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1${endpoint}`, {
    method,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      'Content-Type': 'application/json',
      ...(prefer ? { Prefer: prefer } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const txt = await res.text();
  if (!res.ok) throw new Error(`Supabase API ${method} ${endpoint} -> ${res.status}: ${txt}`);
  return txt ? JSON.parse(txt) : null;
}

async function main() {
  const corpus = JSON.parse(fs.readFileSync(CORPUS_PATH, 'utf-8'));
  const targetBooks = importAll ? corpus.books : corpus.books.filter((b) => b.slug === bookArg);
  if (!targetBooks.length) {
    console.error(`❌ 未找到书目 slug="${bookArg}"`);
    process.exit(1);
  }

  for (const b of targetBooks) {
    console.log(`\n📖 导入书目：《${b.title}》 (${b.slug})...`);
    const [bookRow] = await sbRest('/books?on_conflict=slug', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=representation',
      body: {
        slug: b.slug,
        title: b.title,
        original_title: b.original_title,
        author: b.author,
        author_original: b.author_original || '',
        author_dates: b.author_dates,
        era: b.era,
        category: b.category,
        language: b.language,
        status: b.status,
        copyright_status: b.copyright_status,
        source_edition: b.source_edition,
        source_url: b.source_url || '',
        style_guide: b.style_guide || '',
        summary: b.summary || '',
        cover_color: b.cover_color,
        page_count: b.page_count,
        pdf_filename: b.pdf,
        is_published: true,
      },
    });
    const bookId = bookRow.id;
    const isFinalized = b.status === '已定稿';

    // Chapters + Paragraphs + Annotations
    for (const ch of b.chapters) {
      const [chRow] = await sbRest('/chapters?on_conflict=book_id,chapter_index', {
        method: 'POST',
        prefer: 'resolution=merge-duplicates,return=representation',
        body: {
          book_id: bookId,
          chapter_index: ch.chapter_index,
          title: ch.title,
          start_page: ch.start_page,
          end_page: ch.end_page,
          status: isFinalized ? '已定稿' : '校对中',
        },
      });
      const chapterId = chRow.id;

      // Batch upsert paragraphs in chunks of 100
      const hasTranslation = b.has_translation !== false && Boolean(b.pdf);
      for (let i = 0; i < ch.paragraphs.length; i += 100) {
        const chunk = ch.paragraphs.slice(i, i + 100);
        const rows = chunk.map((p) => {
          const tr = hasTranslation ? (p.current_translation || p.ai_draft || '') : '';
          const ai = hasTranslation ? (p.ai_draft || '') : '';
          return {
            book_id: bookId,
            chapter_id: chapterId,
            para_index: p.para_index,
            anchor: p.anchor || null,
            original_text: p.original_text,
            ai_draft: ai,
            current_translation: tr,
            status: !hasTranslation ? '待初校' : isFinalized ? '已定稿' : ch.chapter_index === 1 && p.para_index <= 3 ? '已定稿' : '待初校',
            current_version: 1,
          };
        });
        const insertedParas = await sbRest('/paragraphs?on_conflict=chapter_id,para_index', {
          method: 'POST',
          prefer: 'resolution=merge-duplicates,return=representation',
          body: rows,
        });

        // Insert annotations for this chunk
        const paraIdByIdx = new Map(insertedParas.map((r) => [r.para_index, r.id]));
        const annotRows = [];
        for (const p of chunk) {
          const pid = paraIdByIdx.get(p.para_index);
          for (const fn of p.footnotes || []) {
            const isOrig = fn.text.includes('【原注】');
            annotRows.push({
              paragraph_id: pid,
              book_id: bookId,
              note_type: isOrig ? 'original_note' : 'translator_note',
              term_phrase: `注 [${fn.num}]`,
              content: fn.text.replace(/^【[译原]注】\s*/, ''),
              author_name_snapshot: '编辑部',
              status: 'published',
            });
          }
        }
        if (annotRows.length) {
          await sbRest('/annotations', { method: 'POST', body: annotRows });
        }
      }
      console.log(`   ✓ 第 ${ch.chapter_index} 章《${ch.title}》 (${ch.paragraphs.length} 段)`);
    }

    // Glossary terms
    if (b.glossary?.length) {
      const gRows = b.glossary.map((g) => ({
        book_id: bookId,
        original_term: g.original_term,
        standard_translation: g.standard_translation,
        rationale: g.rationale || '',
        category: g.category || '核心术语',
        is_locked: Boolean(g.is_locked),
        status: g.is_locked ? '已锁定' : '待定',
        candidates: [{ candidate_translation: g.standard_translation, rationale: g.rationale || '', votes: g.is_locked ? 10 : 3 }],
      }));
      for (let i = 0; i < gRows.length; i += 80) {
        await sbRest('/glossary?on_conflict=book_id,original_term', {
          method: 'POST',
          prefer: 'resolution=merge-duplicates',
          body: gRows.slice(i, i + 80),
        });
      }
      console.log(`   ✓ 术语卡 ${gRows.length} 条`);
    }
  }
  console.log('\n🎉 云端导入全部完成！');
}

main().catch((err) => {
  console.error('❌ 导入失败:', err.message);
  process.exit(1);
});
