# 世界名著校译工程 (`worldclassics`)

面向公有领域古典与近现代外文经典的 **AI 辅助初译 + 人类社区精校** 线上协作平台。同时支持**本地单机 SQLite 模式**与**零固定月费云端模式（GitHub + Supabase + Cloudflare Pages / Vercel）**。

---

## 一、本地运行（单机开发模式）

需要 Node.js >= 22.5（内置 `node:sqlite`，零外部 npm 依赖）。

```bash
npm start        # 启动本地服务：http://127.0.0.1:3456
npm run seed     # 重新初始化本地 SQLite 数据库
```

---

## 二、第二阶段公网部署（GitHub + Supabase + Cloudflare Pages / Vercel）

### 第 1 步：初始化 Supabase 数据库与认证
1. 在 Supabase 新建项目，进入 **SQL Editor**，复制运行 `supabase/schema.sql`（含全套业务表、触发器、严格 RLS 行级权限及编辑审核/回滚 RPC）。
2. 在 **Authentication → Providers** 中启用 **Email（含 Magic Link）** 与可选 **GitHub**，关闭手机号短信登录。
3. 在 **Authentication → URL Configuration** 中配置 `Site URL` 与 `Redirect URLs`（例如 `https://worldclassics.pages.dev` 或自定义域名）。

### 第 2 步：导入首批样板书到 Supabase
复制 `.env.example` 为 `.env.local`（已被 `.gitignore` 忽略，绝不上传 GitHub），填入 `NEXT_PUBLIC_SUPABASE_URL` 与 `SUPABASE_SERVICE_ROLE_KEY`：

```bash
npm run supabase:import               # 导入首本样板书《诗学》
npm run supabase:import:all           # 导入全部 14 部著作
```

### 第 3 步：部署前端到 Cloudflare Pages 或 Vercel
- **仓库**：将本目录推送至 GitHub（如 `world-classics-cn` / `worldclassics`）
- **构建命令**：`npm run build`
- **输出目录**：`dist`
- **环境变量**（仅填公开 anon 级变量，严禁填 `service_role`）：
  - `NEXT_PUBLIC_SUPABASE_URL`
  - `NEXT_PUBLIC_SUPABASE_ANON_KEY`

### 第 4 步：上线前安全自检与日常运维

```bash
npm run build                         # 生成静态发布产物 dist/
npm run check:security                # 扫描源码与 dist/，确保零密钥泄露
npm run supabase:backup               # 每周一次冷备份 -> backups/
npm run supabase:archive              # 已定稿章节自动生成 Markdown 归档 -> archives/
```
