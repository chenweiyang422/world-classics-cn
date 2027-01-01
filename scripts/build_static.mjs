#!/usr/bin/env node
/**
 * 静态构建脚本（供 Cloudflare Pages / Vercel 使用）
 * 将 public/ 复制到 dist/，并从环境变量安全注入公开的 SUPABASE_URL 与 SUPABASE_ANON_KEY。
 * 内置防密钥泄露守卫：严禁将 service_role key 注入前端构建产物。
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DIST_DIR = path.join(ROOT, 'dist');

function loadDotEnvLocal() {
  const envPath = path.join(ROOT, '.env.local');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf-8').split('\n')) {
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

function decodeJwtRole(jwt) {
  try {
    const parts = String(jwt || '').split('.');
    if (parts.length !== 3) return '';
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8'));
    return payload.role || '';
  } catch {
    return '';
  }
}

loadDotEnvLocal();

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || '';
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || '';

// 安全守卫：绝对禁止将 service_role key 误配到前端公开变量！
if (decodeJwtRole(supabaseAnonKey) === 'service_role') {
  console.error('❌ [SECURITY ABORT] 检测到前端公开变量中误填了 service_role 密钥！构建已中止，请替换为 anon public key。');
  process.exit(1);
}

fs.rmSync(DIST_DIR, { recursive: true, force: true });
fs.cpSync(PUBLIC_DIR, DIST_DIR, { recursive: true });

// Load optional private-book encryption keys (gitignored; keys live behind Supabase RLS).
// Any slug listed here is stripped from public manifest.json & plaintext shards, and emitted
// strictly as AES-256-GCM ciphertext under dist/corpus/_v/<vault_id>/*.enc.
const privateKeysPath = path.join(ROOT, '.private_vault_keys.json');
const privateVaultKeys = fs.existsSync(privateKeysPath)
  ? JSON.parse(fs.readFileSync(privateKeysPath, 'utf-8'))
  : {};

function encryptJsonAesGcm(obj, keyB64) {
  const key = Buffer.from(keyB64, 'base64');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(obj), 'utf-8');
  const enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  // Web Crypto API AES-GCM expects ciphertext || 16-byte auth tag concatenated
  return JSON.stringify({
    iv: iv.toString('base64'),
    data: Buffer.concat([enc, tag]).toString('base64'),
  });
}

// Split every corpus shard into a tiny per-book meta.json + one file per chapter so the reader and
// workbench only download the chapter being viewed (the largest shard is ~11 MB; a chapter is ~100 KB).
// Full shards are kept for the admin "sync corpus to cloud" tools (except private encrypted books).
const corpusDir = path.join(DIST_DIR, 'corpus');
let splitBooks = 0;
let splitChapters = 0;
let encryptedBooks = 0;
if (fs.existsSync(corpusDir)) {
  // Strip private books from public manifest.json so unauthenticated users / crawlers see zero trace
  const manifestPath = path.join(corpusDir, 'manifest.json');
  if (fs.existsSync(manifestPath) && Object.keys(privateVaultKeys).length > 0) {
    try {
      const m = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
      const privSet = new Set(Object.keys(privateVaultKeys));
      if (Array.isArray(m.books)) {
        m.books = m.books.filter((b) => !privSet.has(b.slug));
        fs.writeFileSync(manifestPath, JSON.stringify(m), 'utf-8');
      } else if (Array.isArray(m)) {
        fs.writeFileSync(manifestPath, JSON.stringify(m.filter((b) => !privSet.has(b.slug))), 'utf-8');
      }
    } catch {
      // ignore malformed manifest
    }
  }

  for (const name of fs.readdirSync(corpusDir)) {
    if (!name.endsWith('.json') || name === 'manifest.json') continue;
    const shardFile = path.join(corpusDir, name);
    let shard;
    try {
      shard = JSON.parse(fs.readFileSync(shardFile, 'utf-8'));
    } catch {
      continue;
    }
    if (!shard || !Array.isArray(shard.chapters)) continue;
    const slug = shard.slug || name.replace(/\.json$/, '');
    const meta = {
      slug,
      title: shard.title,
      has_translation: Boolean(shard.has_translation),
      glossary: shard.glossary || [],
      chapters: shard.chapters.map((c) => ({
        chapter_index: c.chapter_index,
        title: c.title,
        start_page: c.start_page || 0,
        end_page: c.end_page || 0,
        para_count: (c.paragraphs || []).length,
      })),
    };

    const vaultCfg = privateVaultKeys[slug];
    if (vaultCfg && vaultCfg.vault_id && vaultCfg.key_b64) {
      const vaultDir = path.join(corpusDir, '_v', vaultCfg.vault_id);
      fs.mkdirSync(vaultDir, { recursive: true });
      fs.writeFileSync(path.join(vaultDir, 'meta.enc'), encryptJsonAesGcm(meta, vaultCfg.key_b64), 'utf-8');
      for (const c of shard.chapters) {
        fs.writeFileSync(path.join(vaultDir, `c${c.chapter_index}.enc`), encryptJsonAesGcm(c, vaultCfg.key_b64), 'utf-8');
        splitChapters++;
      }
      // Delete plaintext full shard from dist/ so no unencrypted copy reaches the CDN
      fs.rmSync(shardFile, { force: true });
      encryptedBooks++;
      splitBooks++;
      continue;
    }

    const outDir = path.join(corpusDir, slug);
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'meta.json'), JSON.stringify(meta), 'utf-8');
    for (const c of shard.chapters) {
      fs.writeFileSync(path.join(outDir, `c${c.chapter_index}.json`), JSON.stringify(c), 'utf-8');
      splitChapters++;
    }
    splitBooks++;
  }
}

const envConfig = {
  ...(supabaseUrl ? { SUPABASE_URL: supabaseUrl } : {}),
  ...(supabaseAnonKey ? { SUPABASE_ANON_KEY: supabaseAnonKey } : {}),
};

fs.writeFileSync(
  path.join(DIST_DIR, 'env-config.js'),
  `// Auto-generated by scripts/build_static.mjs — public anon config only\nwindow.__APP_ENV__ = ${JSON.stringify(envConfig, null, 2)};\n`,
  'utf-8'
);

// Compute content-based cache-busting version for CSS and ES modules so browsers never serve stale JS after deploy
const hash = crypto.createHash('sha256');
const jsDir = path.join(DIST_DIR, 'js');
for (const file of ['styles.css', 'env-config.js']) {
  const fp = path.join(DIST_DIR, file);
  if (fs.existsSync(fp)) hash.update(fs.readFileSync(fp));
}
if (fs.existsSync(jsDir)) {
  for (const name of fs.readdirSync(jsDir).filter((n) => n.endsWith('.js')).sort()) {
    hash.update(fs.readFileSync(path.join(jsDir, name)));
  }
}
const buildVer = hash.digest('hex').slice(0, 8);

const indexPath = path.join(DIST_DIR, 'index.html');
if (fs.existsSync(indexPath)) {
  let html = fs.readFileSync(indexPath, 'utf-8');
  const preload = ['api.js', 'supabaseAdapter.js']
    .map((n) => `  <link rel="modulepreload" href="/js/${n}?v=${buildVer}" />`)
    .join('\n');
  const preconnect = supabaseUrl ? `  <link rel="preconnect" href="${supabaseUrl.replace(/\/+$/, '')}" crossorigin />\n` : '';
  html = html
    .replace(/(href="\/styles\.css)(")/, `$1?v=${buildVer}$2`)
    .replace(/(src="\/env-config\.js)(")/, `$1?v=${buildVer}$2`)
    .replace(/(src="\/js\/app\.js)(")/, `$1?v=${buildVer}$2`)
    .replace('</head>', `${preconnect}${preload}\n</head>`);
  fs.writeFileSync(indexPath, html, 'utf-8');
}

if (fs.existsSync(jsDir)) {
  for (const name of fs.readdirSync(jsDir).filter((n) => n.endsWith('.js'))) {
    const fp = path.join(jsDir, name);
    const src = fs.readFileSync(fp, 'utf-8');
    const rewritten = src
      .replace(/(from\s+['"]\.\/[a-zA-Z0-9_-]+\.js)(['"])/g, `$1?v=${buildVer}$2`)
      .replace(/(import\(\s*['"]\.\/[a-zA-Z0-9_-]+\.js)(['"]\s*\))/g, `$1?v=${buildVer}$2`);
    if (rewritten !== src) fs.writeFileSync(fp, rewritten, 'utf-8');
  }
}

console.log(`✅ 构建完成：${DIST_DIR} (assets v=${buildVer})`);
console.log(`   书库分片：${splitBooks} 部 → ${splitChapters} 个章节文件（按章懒加载）`);
console.log(
  supabaseUrl && supabaseAnonKey
    ? `   模式：云端 Supabase (${supabaseUrl})`
    : '   模式：本地占位（未检测到 NEXT_PUBLIC_SUPABASE_URL，请在 Vercel / Cloudflare Pages 后台配置环境变量）'
);
