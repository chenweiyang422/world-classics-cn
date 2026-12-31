#!/usr/bin/env node
/**
 * 每周一次冷备份脚本（第二阶段运维与灾备规范 5.2）
 * 将 Supabase 中的全量译文、修订记录、术语表与难点征集导出为带时间戳的 JSON 备份文件到 backups/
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

async function fetchAllRows(table) {
  const all = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${table}?select=*&limit=${pageSize}&offset=${offset}`, {
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
    });
    if (!res.ok) throw new Error(`拉取 ${table} 失败: ${res.status} ${await res.text()}`);
    const batch = await res.json();
    all.push(...batch);
    if (batch.length < pageSize) break;
  }
  return all;
}

async function main() {
  const tables = ['books', 'chapters', 'paragraphs', 'revisions', 'glossary', 'annotations', 'difficulty_requests', 'errata_tickets', 'profiles'];
  const snapshot = { exported_at: new Date().toISOString(), tables: {} };
  for (const t of tables) {
    snapshot.tables[t] = await fetchAllRows(t);
    console.log(`✓ 备份 ${t}: ${snapshot.tables[t].length} 条记录`);
  }
  const dir = path.join(ROOT, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 10);
  const outPath = path.join(dir, `worldclassics-backup-${stamp}.json`);
  fs.writeFileSync(outPath, JSON.stringify(snapshot, null, 2), 'utf-8');
  console.log(`\n✅ 冷备份已保存：${outPath}（建议同步存至本地硬盘与私有备份仓库）`);
}

main().catch((err) => {
  console.error('❌ 备份失败:', err.message);
  process.exit(1);
});
