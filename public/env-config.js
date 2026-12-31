// 本地默认占位配置（空对象 = 使用本地 Node.js + SQLite 服务）
// 部署到 Cloudflare Pages / Vercel 时，由 npm run build 自动注入公开的 SUPABASE_URL 与 SUPABASE_ANON_KEY
window.__APP_ENV__ = window.__APP_ENV__ || {};
