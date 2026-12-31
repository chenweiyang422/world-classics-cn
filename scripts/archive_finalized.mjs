#!/usr/bin/env node
/**
 * 章节定稿即归档脚本（第二阶段运维与灾备规范 5.3）
 * 扫描全部段落均进入「已定稿」的章节，生成附带底本来源、贡献者署名与 CC BY-SA 4.0 协议的干净 Markdown，
 * 输出到 archives/<book-slug>/ 以便推送到 GitHub 公开仓库长期归档。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function loadEnv() {
  const p = path.join(ROOT, '.env.local');
  if (!fs.existsSync(p)) return;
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

loadEnv();
const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

if (!SUPABASE_URL || !SERVICE_KEY) {
  console.error('❌ 请在 .env.local 中配置 NEXT_PUBLIC_SUPABASE_URL 与 SUPABASE_SERVICE_ROLE_KEY');
  process.exit(1);
}

async function sbGet(endpoint) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1${endpoint}`, {
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
  });
  if (!res.ok) throw new Error(`${endpoint} -> ${res.status}`);
  return res.json();
}

async function main() {
  const books = await sbGet('/books?is_published=eq.true&select=*&order=id.asc');
  let archivedCount = 0;

  for (const book of books) {
    const chapters = await sbGet(`/chapters?book_id=eq.${book.id}&select=*&order=chapter_index.asc`);
    for (const ch of chapters) {
      const paras = await sbGet(`/paragraphs?chapter_id=eq.${ch.id}&select=*&order=para_index.asc`);
      if (!paras.length || paras.some((p) => p.status !== '已定稿')) continue;

      const revs = await sbGet(`/revisions?book_id=eq.${book.id}&status=eq.approved&select=author_name_snapshot`);
      const contributors = [...new Set(revs.map((r) => r.author_name_snapshot).filter(Boolean))];

      const lines = [
        `# ${book.title} · ${ch.title}`,
        '',
        `> **原著**：${book.original_title}（${book.author}，${book.author_dates}）  `,
        `> **公有领域底本**：${book.source_edition}  `,
        `> **参与贡献者**：${contributors.length ? contributors.join('、') : '世界名著校译工程社区'}  `,
        `> **开放共享协议**：${book.license_name}  `,
        `> **归档日期**：${new Date().toISOString().slice(0, 10)}`,
        '',
        '---',
        '',
        ...paras.flatMap((p) => [p.current_translation, '']),
      ];

      const dir = path.join(ROOT, 'archives', book.slug);
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${String(ch.chapter_index).padStart(2, '0')}-${ch.title.replace(/[\\/:*?"<>|]/g, '_')}.md`);
      fs.writeFileSync(file, lines.join('\n'), 'utf-8');
      archivedCount++;
      console.log(`✓ 已归档定稿章节：${path.relative(ROOT, file)}`);
    }
  }
  console.log(`\n✅ 定稿归档完成，共输出 ${archivedCount} 个定稿章节 Markdown。`);
}

main().catch((err) => {
  console.error('❌ 归档失败:', err.message);
  process.exit(1);
});
