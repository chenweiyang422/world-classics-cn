#!/usr/bin/env node
/**
 * 上线前密钥泄露自检脚本（第二阶段验收清单第 5 项）
 * 扫描仓库源码与 dist/ 前端构建产物，确保绝不包含 service_role key、真实 API Key 或硬编码敏感密钥。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const IGNORE_DIRS = new Set(['.git', 'node_modules', 'data', 'backups']);
const IGNORE_FILES = new Set(['.env.local', '.env']);

const DANGEROUS_PATTERNS = [
  { name: 'Supabase service_role JWT', regex: /eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9\.[A-Za-z0-9_-]*InJvbGUiOiJzZXJ2aWNlX3JvbGUi[A-Za-z0-9_.-]*/g },
  { name: 'Supabase secret key (sb_secret_)', regex: /sb_secret_[A-Za-z0-9_-]{16,}/g },
  { name: 'OpenAI / Anthropic / Gemini API Key', regex: /\b(sk-[A-Za-z0-9]{24,}|sk-ant-[A-Za-z0-9_-]{20,}|AIzaSy[A-Za-z0-9_-]{30,})\b/g },
  { name: 'GitHub PAT', regex: /\b(ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/g },
];

let hits = 0;

function scanDir(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORE_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      scanDir(full);
    } else if (!IGNORE_FILES.has(entry.name)) {
      const content = fs.readFileSync(full, 'utf-8');
      for (const pat of DANGEROUS_PATTERNS) {
        if (pat.regex.test(content)) {
          console.error(`❌ 发现疑似泄露 [${pat.name}] -> ${path.relative(ROOT, full)}`);
          hits++;
        }
      }
      // Extra check: dist/ must never mention SUPABASE_SERVICE_ROLE_KEY or LLM_API_KEY
      if (full.includes(`${path.sep}dist${path.sep}`) && /(SUPABASE_SERVICE_ROLE_KEY|LLM_API_KEY|service_role)/i.test(content)) {
        console.error(`❌ 前端构建产物包含敏感字段名 -> ${path.relative(ROOT, full)}`);
        hits++;
      }
    }
  }
}

scanDir(ROOT);
if (hits > 0) {
  console.error(`\n❌ 密钥泄露检查未通过（共 ${hits} 处风险）！`);
  process.exit(1);
}
console.log('✅ 密钥泄露检查通过：源码仓库与 dist/ 构建产物均未检出 service_role key 或第三方 API 密钥。');
