# 世界名著校译工程

面向公有领域古典与近现代外文经典的 **AI 辅助初译 + 人类社区精校** 线上协作平台。

## 启动与运行

需要 Node.js >= 22.5（内置 `node:sqlite`，零外部 npm 依赖）。

```bash
cd platform
npm start
```

默认访问地址：http://127.0.0.1:3456

## 重新生成语料与初始化数据库

若需从 `translation/` 中的 PDF 与原著书库 EPUB 重新抽取、对齐并初始化数据库：

```bash
# 1. 从 PDF 抽取原文与目录大纲
TMPDIR=/tmp swift -module-cache-path /tmp/swift-mc scripts/extract_pdfs.swift

# 2. 对齐外文 EPUB、导入术语对照表与审校记录
python3 scripts/build_corpus.py

# 3. 初始化 SQLite 数据库
npm run seed
```
