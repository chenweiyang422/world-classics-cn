import {
  api,
  esc,
  state,
  statusBadge,
  renderDiffHtml,
  formatTime,
  roleLabel,
  toast,
  openDrawer,
  openModal,
} from './api.js';
import { importCorpusToCloud } from './supabaseAdapter.js';

const isEditor = () => state.user && (state.user.role === 'reviewer' || state.user.role === 'admin');
const isAdmin = () => state.user && state.user.role === 'admin';
const canContribute = () => state.user && ['contributor', 'reviewer', 'admin'].includes(state.user.role);

// ============================================================
// 1. Glossary Manager & Paragraph Occurrence Index (PRD 4.3)
// ============================================================
export async function renderGlossary(root, slugParam) {
  root.innerHTML = `<div class="container"><div class="empty-state">正在加载全书术语表…</div></div>`;
  const booksRes = await api('/api/books');
  const books = booksRes.books;
  let currentSlug = slugParam || books[0]?.slug || 'euthyphro-apology-crito';
  let categoryFilter = '';
  let lockedFilter = '';
  let searchQ = '';

  async function draw() {
    const qs = new URLSearchParams();
    if (categoryFilter) qs.set('category', categoryFilter);
    if (lockedFilter) qs.set('locked', lockedFilter);
    if (searchQ) qs.set('q', searchQ);

    const data = await api(`/api/books/${encodeURIComponent(currentSlug)}/glossary?${qs.toString()}`);
    const { book, categories, terms } = data;

    root.innerHTML = `
      <div class="container">
        <div class="flex-between mb-12">
          <div>
            <h1 class="font-serif" style="margin:0;font-size:24px">全书术语卡（Glossary）</h1>
            <div class="text-sm text-muted">统一管理人名、地名、历史称谓、哲学概念与重复意象；已锁定标准术语将自动触发审校台一致性提醒。</div>
          </div>
          <div class="flex-row">
            <a class="btn btn-sm" href="#/book/${encodeURIComponent(book.slug)}">书目详情</a>
            ${canContribute() ? `<button class="btn btn-sm btn-primary" id="gl-new-btn">+ 新建术语卡</button>` : ''}
          </div>
        </div>

        <section class="filter-bar">
          <select class="select" id="gl-book-sel" style="min-width:220px">
            ${books.map((b) => `<option value="${esc(b.slug)}" ${b.slug === currentSlug ? 'selected' : ''}>${esc(b.title)} (${b.glossary_count})</option>`).join('')}
          </select>
          <input type="search" class="input" id="gl-search" value="${esc(searchQ)}" placeholder="检索原文词条、译名或辨析说明…" style="flex:1;min-width:180px" />
          <select class="select" id="gl-cat-sel">
            <option value="">全部分类</option>
            ${categories.map((c) => `<option value="${esc(c)}" ${categoryFilter === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
          </select>
          <select class="select" id="gl-lock-sel">
            <option value="">全部状态</option>
            <option value="1" ${lockedFilter === '1' ? 'selected' : ''}>已锁定标准</option>
            <option value="0" ${lockedFilter === '0' ? 'selected' : ''}>待定 / 讨论中</option>
          </select>
        </section>

        <div class="text-sm text-muted mb-12">当前展示《${esc(book.title)}》共 <strong>${terms.length}</strong> 张术语卡</div>

        ${
          terms.length
            ? `<div class="glossary-grid">${terms
                .map(
                  (t) => `
              <article class="panel" style="padding:16px 18px;display:flex;flex-direction:column;gap:10px">
                <div class="flex-between">
                  <div class="flex-row">
                    <span class="badge badge-neutral">${esc(t.category)}</span>
                    <span class="badge ${t.is_locked ? 'badge-已定稿' : 'badge-术语待定'}">${t.is_locked ? '🔒 已锁定标准' : '⏳ 待定讨论'}</span>
                  </div>
                  <button class="btn btn-xs" data-occ-term="${t.id}">出现段落索引 ↗</button>
                </div>

                <div>
                  <div class="font-serif" style="font-size:18px;font-weight:700">${esc(t.original_term)}</div>
                  <div style="font-size:15px;color:var(--accent);font-weight:700;margin-top:2px">标准译名：${esc(t.standard_translation)}</div>
                </div>

                <div class="text-sm" style="color:var(--ink-secondary);line-height:1.65">${esc(t.rationale || '暂无辨析说明')}</div>

                <div style="border-top:1px solid var(--border);padding-top:10px">
                  <div class="flex-between mb-8">
                    <span class="text-sm text-muted" style="font-weight:600">候选译名与社区投票（${t.candidates.length}）</span>
                    ${canContribute() ? `<button class="btn btn-xs" data-add-cand="${t.id}">+ 提议候选译名</button>` : ''}
                  </div>
                  ${t.candidates
                    .map(
                      (c) => `
                    <div class="flex-between" style="padding:5px 8px;background:var(--bg);border-radius:5px;margin-bottom:5px">
                      <div class="text-sm">
                        <strong>${esc(c.candidate_translation)}</strong>
                        ${c.rationale ? `<span class="text-muted"> — ${esc(c.rationale.slice(0, 48))}${c.rationale.length > 48 ? '…' : ''}</span>` : ''}
                      </div>
                      <div class="flex-row" style="flex-shrink:0">
                        <button class="btn btn-xs" data-vote-cand="${c.id}">▲ ${c.votes}</button>
                        ${
                          isEditor() && c.candidate_translation !== t.standard_translation
                            ? `<button class="btn btn-xs btn-sage" data-adopt-cand="${t.id}" data-cand-text="${esc(c.candidate_translation)}">采纳锁定</button>`
                            : ''
                        }
                      </div>
                    </div>`
                    )
                    .join('')}
                </div>

                <div class="flex-between" style="margin-top:auto;padding-top:8px;border-top:1px solid var(--border)">
                  <button class="btn btn-xs" data-comment-term="${t.id}">附着讨论 (${t.comments.length})</button>
                  ${
                    isEditor()
                      ? `<button class="btn btn-xs ${t.is_locked ? '' : 'btn-sage'}" data-toggle-lock="${t.id}" data-next-lock="${t.is_locked ? 0 : 1}">
                          ${t.is_locked ? '解锁以便复议' : '锁定为全书标准'}
                        </button>`
                      : `<span class="text-sm text-muted">${t.locked_by_name ? '审定：' + esc(t.locked_by_name) : ''}</span>`
                  }
                </div>
              </article>`
                )
                .join('')}</div>`
            : `<div class="panel empty-state">未找到符合条件的术语卡。</div>`
        }
      </div>
    `;

    // Events
    document.getElementById('gl-book-sel').onchange = (e) => {
      currentSlug = e.target.value;
      categoryFilter = '';
      location.hash = `#/glossary/${encodeURIComponent(currentSlug)}`;
    };
    let sTimer;
    document.getElementById('gl-search').oninput = (e) => {
      searchQ = e.target.value.trim();
      clearTimeout(sTimer);
      sTimer = setTimeout(draw, 220);
    };
    document.getElementById('gl-cat-sel').onchange = (e) => { categoryFilter = e.target.value; draw(); };
    document.getElementById('gl-lock-sel').onchange = (e) => { lockedFilter = e.target.value; draw(); };

    // New Glossary Card Modal
    const newBtn = document.getElementById('gl-new-btn');
    if (newBtn) {
      newBtn.onclick = () => {
        const close = openModal(
          `新建术语卡 · 《${book.title}》`,
          `
            <form id="new-term-form">
              <div class="mb-8"><label class="text-sm" style="font-weight:600">原文词条（必填）</label><input class="input" style="width:100%" name="original_term" required placeholder="例如：οὐσία / Allegorie / Rule of Law" /></div>
              <div class="mb-8"><label class="text-sm" style="font-weight:600">建议汉语译名（必填）</label><input class="input" style="width:100%" name="standard_translation" required placeholder="例如：实体 / 寓言 / 法治" /></div>
              <div class="mb-8">
                <label class="text-sm" style="font-weight:600">术语分类</label>
                <select class="select" name="category" style="width:100%">
                  <option value="核心术语">核心术语</option>
                  <option value="哲学概念">哲学概念</option>
                  <option value="人名">人名</option>
                  <option value="地名">地名</option>
                  <option value="历史称谓与制度">历史称谓与制度</option>
                  <option value="神话与典故">神话与典故</option>
                  <option value="重复意象">重复意象</option>
                </select>
              </div>
              <div class="mb-12"><label class="text-sm" style="font-weight:600">采纳理由与语境辨析</label><textarea class="textarea" name="rationale" rows="3" placeholder="说明词源、学界定译及与相近词的区分…"></textarea></div>
              ${isEditor() ? `<label class="flex-row mb-12 text-sm"><input type="checkbox" name="is_locked" checked /> 直接锁定为全书标准术语</label>` : ''}
              <button class="btn btn-primary" type="submit">创建术语卡 (+12 积分)</button>
            </form>
          `
        );
        document.getElementById('new-term-form').onsubmit = async (ev) => {
          ev.preventDefault();
          const fd = new FormData(ev.target);
          try {
            await api(`/api/books/${encodeURIComponent(book.slug)}/glossary`, {
              method: 'POST',
              body: {
                original_term: fd.get('original_term'),
                standard_translation: fd.get('standard_translation'),
                category: fd.get('category'),
                rationale: fd.get('rationale'),
                is_locked: fd.get('is_locked') === 'on',
              },
            });
            toast('新术语卡已创建！', 'success');
            close();
            draw();
          } catch (err) {
            toast(err.message, 'error');
          }
        };
      };
    }

    // Occurrence Index Drawer
    root.querySelectorAll('[data-occ-term]').forEach((btn) => {
      btn.onclick = async () => {
        openDrawer('正在检索全书出现段落索引…', `<div class="empty-state">检索中…</div>`);
        const res = await api(`/api/glossary/${btn.dataset.occTerm}/occurrences`);
        openDrawer(
          `出现段落索引 · ${res.term.standard_translation}`,
          `
            <div class="subcard">
              <div class="font-serif" style="font-weight:700">${esc(res.term.original_term)} → ${esc(res.term.standard_translation)}</div>
              <div class="text-sm text-muted mt-8">全书共检出 ${res.total} 处相关段落（点击可直接跳转审校台排查一致性）</div>
            </div>
            ${
              res.occurrences.length
                ? res.occurrences
                    .map(
                      (o) => `
                  <div class="subcard">
                    <div class="flex-between mb-8">
                      <span class="anchor-chip">${esc(o.chapter_title.slice(0, 14))} · #${o.para_index}${o.anchor ? ' ' + esc(o.anchor) : ''}</span>
                      <span class="badge ${o.has_standard ? 'badge-已定稿' : 'badge-争议中'}">${o.has_standard ? '已用标准译名' : '疑未统一'}</span>
                    </div>
                    <div class="font-serif text-sm mb-8" style="color:var(--ink-secondary)">${esc(o.current_translation.slice(0, 140))}${o.current_translation.length > 140 ? '…' : ''}</div>
                    <a class="btn btn-xs btn-indigo" href="#/workbench/${encodeURIComponent(book.slug)}/${o.chapter_id}?para=${o.id}" onclick="document.getElementById('drawer-root').innerHTML=''">跳转至该段审校 →</a>
                  </div>`
                    )
                    .join('')
                : `<div class="empty-state">暂未在正文中匹配到该词条。</div>`
            }
          `
        );
      };
    });

    // Add candidate
    root.querySelectorAll('[data-add-cand]').forEach((btn) => {
      btn.onclick = async () => {
        const cand = prompt('请输入新的候选汉语译名：');
        if (!cand || !cand.trim()) return;
        const rat = prompt('请输入提议理由（选填）：', '') || '';
        try {
          await api(`/api/glossary/${btn.dataset.addCand}/candidates`, {
            method: 'POST',
            body: { candidate_translation: cand.trim(), rationale: rat.trim() },
          });
          toast('已添加候选译名', 'success');
          draw();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    });

    // Vote candidate
    root.querySelectorAll('[data-vote-cand]').forEach((btn) => {
      btn.onclick = async () => {
        try {
          await api(`/api/glossary/candidates/${btn.dataset.voteCand}/vote`, { method: 'POST' });
          draw();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    });

    // Adopt candidate & lock
    root.querySelectorAll('[data-adopt-cand]').forEach((btn) => {
      btn.onclick = async () => {
        try {
          await api(`/api/glossary/${btn.dataset.adoptCand}/lock`, {
            method: 'POST',
            body: { standard_translation: btn.dataset.candText, is_locked: true },
          });
          toast(`已将「${btn.dataset.candText}」锁定为全书标准译名`, 'success');
          draw();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    });

    // Toggle lock
    root.querySelectorAll('[data-toggle-lock]').forEach((btn) => {
      btn.onclick = async () => {
        const nextLock = btn.dataset.nextLock === '1';
        try {
          await api(`/api/glossary/${btn.dataset.toggleLock}/lock`, {
            method: 'POST',
            body: { is_locked: nextLock },
          });
          toast(nextLock ? '已锁定为全书标准术语' : '已解锁术语，允许社区继续讨论', 'success');
          draw();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    });

    // Term comments drawer
    const termById = new Map(terms.map((t) => [String(t.id), t]));
    root.querySelectorAll('[data-comment-term]').forEach((btn) => {
      btn.onclick = () => {
        const t = termById.get(btn.dataset.commentTerm);
        if (!t) return;
        openDrawer(
          `术语附着讨论 · ${t.standard_translation}`,
          `
            <div class="subcard"><strong>${esc(t.original_term)}</strong> → ${esc(t.standard_translation)}</div>
            ${
              t.comments.length
                ? t.comments
                    .map(
                      (cm) => `<div class="subcard"><div class="flex-between mb-8"><strong>${esc(cm.author_name)}</strong><span class="text-sm text-muted">${formatTime(cm.created_at)}</span></div><div class="text-sm">${esc(cm.content)}</div></div>`
                    )
                    .join('')
                : `<p class="text-sm text-muted">暂无讨论，欢迎就该术语译法发表学术意见。</p>`
            }
            ${
              canContribute()
                ? `<form id="gl-com-form" class="mt-12">
                    <textarea class="textarea mb-8" name="content" rows="3" required placeholder="输入针对该术语卡的讨论意见…"></textarea>
                    <button class="btn btn-sm btn-primary" type="submit">发表评论</button>
                  </form>`
                : ''
            }
          `
        );
        const f = document.getElementById('gl-com-form');
        if (f) {
          f.onsubmit = async (ev) => {
            ev.preventDefault();
            const fd = new FormData(ev.target);
            try {
              await api(`/api/glossary/${t.id}/comments`, { method: 'POST', body: { content: fd.get('content') } });
              toast('术语讨论已发表', 'success');
              document.getElementById('drawer-root').innerHTML = '';
              draw();
            } catch (err) {
              toast(err.message, 'error');
            }
          };
        }
      };
    });
  }

  await draw();
}

// ============================================================
// 2. Translation Difficulty Solicitation Plaza (翻译难点公开征集广场)
// ============================================================
export async function renderMicroTasks(root, queryParams) {
  root.innerHTML = `<div class="container"><div class="empty-state">正在加载难点征集广场…</div></div>`;
  const books = (await api('/api/books')).books;
  const DIFF_TYPES = ['疑难句译法', '核心术语', '语体与修辞', '典故考据', '底本异文'];
  const filters = {
    book: queryParams.get('book') || '',
    type: '',
    status: 'open',
  };

  async function draw() {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) if (v) qs.set(k, v);
    const { tasks } = await api(`/api/micro-tasks?${qs.toString()}`);

    root.innerHTML = `
      <div class="container">
        <div class="flex-between mb-16">
          <div>
            <h1 class="font-serif" style="margin:0;font-size:24px">翻译难点征集广场</h1>
            <div class="text-sm text-muted">校译过程中遇到疑难句、难译术语或典故考据困难时，可上传至此公开征集社区译法。</div>
          </div>
          <div class="flex-row">
            <select class="select" id="mt-book" style="padding:6px 10px;font-size:13px">
              <option value="">全部书目</option>
              ${books.map((b) => `<option value="${esc(b.slug)}" ${filters.book === b.slug ? 'selected' : ''}>${esc(b.title)}</option>`).join('')}
            </select>
            <select class="select" id="mt-type" style="padding:6px 10px;font-size:13px">
              <option value="">全部类型</option>
              ${DIFF_TYPES.map((v) => `<option value="${v}" ${filters.type === v ? 'selected' : ''}>${v}</option>`).join('')}
            </select>
            <select class="select" id="mt-status" style="padding:6px 10px;font-size:13px">
              <option value="">全部状态</option>
              <option value="open" ${filters.status === 'open' ? 'selected' : ''}>征集中</option>
              <option value="completed" ${filters.status === 'completed' ? 'selected' : ''}>已解决</option>
            </select>
            <button class="btn btn-sm btn-primary" id="mt-new-btn">+ 发起难点征集</button>
          </div>
        </div>

        ${
          tasks.length
            ? `<div class="task-grid">${tasks
                .map(
                  (t) => `
              <article class="panel" style="padding:18px 20px;display:flex;flex-direction:column;gap:10px;border-left:4px solid ${esc(t.cover_color)}">
                <div class="flex-between">
                  <div class="flex-row">
                    <span class="badge ${t.status === 'completed' ? 'badge-已定稿' : 'badge-复核'}">${t.status === 'completed' ? '已解决' : '公开征集中'}</span>
                    <span class="badge badge-neutral">${esc(t.task_type)}</span>
                  </div>
                  <span class="text-sm text-muted">${formatTime(t.created_at)}</span>
                </div>

                <div class="text-sm text-muted">《${esc(t.book_title)}》${t.chapter_title ? ` · ${esc(t.chapter_title)}` : ''}${t.para_index ? ` · 第 ${t.para_index} 段` : ''}</div>
                <h3 class="font-serif" style="margin:0;font-size:17px;line-height:1.45">${esc(t.title)}</h3>
                ${
                  t.excerpt || t.para_original
                    ? `<blockquote class="font-serif text-sm" style="margin:0;padding:8px 12px;background:var(--bg);border-left:2px solid var(--border-strong);color:var(--ink-secondary)">${esc((t.excerpt || t.para_original).slice(0, 180))}${(t.excerpt || t.para_original).length > 180 ? '…' : ''}</blockquote>`
                    : ''
                }
                <p class="text-sm" style="margin:0;color:var(--ink-secondary);line-height:1.7;flex:1">${esc(t.description)}</p>

                <div class="flex-between mt-8" style="padding-top:10px;border-top:1px solid var(--border)">
                  <span class="text-sm text-muted">发起：${esc(t.created_by_name || '社区译者')}</span>
                  <div class="flex-row">
                    ${t.chapter_id ? `<a class="btn btn-xs btn-primary" href="#/workbench/${encodeURIComponent(t.book_slug)}/${t.chapter_id}?para=${t.paragraph_id || ''}">前往段落提供译法 →</a>` : `<a class="btn btn-xs" href="#/book/${encodeURIComponent(t.book_slug)}">查看书目</a>`}
                    ${t.status !== 'completed' && canContribute() ? `<button class="btn btn-xs btn-sage" data-done-task="${t.id}">标记已解决</button>` : ''}
                  </div>
                </div>
              </article>`
                )
                .join('')}</div>`
            : `<div class="panel empty-state" style="padding:72px 24px">
                <div class="font-serif" style="font-size:19px;color:var(--ink);margin-bottom:8px">当前暂无公开征集中的翻译难点</div>
                <p class="text-sm text-muted" style="max-width:460px;margin:0 auto 20px">
                  在校译工作区遇到棘手的原文句式、难定术语或典故考据时，可点击右侧栏的「征集难点」一键上传至此；也可以直接在此发起征集。
                </p>
                <div class="flex-row" style="justify-content:center">
                  <button class="btn btn-primary btn-sm" id="mt-empty-new-btn">+ 发起首个难点征集</button>
                  <a class="btn btn-sm" href="#/">前往书库开始校译</a>
                </div>
              </div>`
        }
      </div>
    `;

    document.getElementById('mt-book').onchange = (e) => { filters.book = e.target.value; draw(); };
    document.getElementById('mt-type').onchange = (e) => { filters.type = e.target.value; draw(); };
    document.getElementById('mt-status').onchange = (e) => { filters.status = e.target.value; draw(); };

    root.querySelectorAll('[data-done-task]').forEach((btn) => {
      btn.onclick = async () => {
        try {
          await api(`/api/micro-tasks/${btn.dataset.doneTask}/complete`, { method: 'POST' });
          toast('已标记为解决！', 'success');
          draw();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    });

    const openNewModal = () => {
      if (!canContribute()) {
        toast('请先在右上角登录或切换为贡献者/编辑角色，再发起难点征集', 'error');
        return;
      }
      const close = openModal(
        '发起翻译难点公开征集',
        `
          <form id="new-mt-form">
            <div class="mb-8">
              <label class="text-sm" style="font-weight:600;display:block;margin-bottom:4px">所属书目</label>
              <select class="select" name="book_slug" style="width:100%">
                ${books.map((b) => `<option value="${esc(b.slug)}" ${filters.book === b.slug ? 'selected' : ''}>${esc(b.title)}</option>`).join('')}
              </select>
            </div>
            <div class="mb-8">
              <label class="text-sm" style="font-weight:600;display:block;margin-bottom:4px">难点类型</label>
              <select class="select" name="task_type" style="width:100%">
                ${DIFF_TYPES.map((v) => `<option value="${v}">${v}</option>`).join('')}
              </select>
            </div>
            <div class="mb-8">
              <label class="text-sm" style="font-weight:600;display:block;margin-bottom:4px">难点简题（必填）</label>
              <input class="input" style="width:100%" name="title" required placeholder="例如：《理想国》33a 否定结构应如何忠实传达？" />
            </div>
            <div class="mb-8">
              <label class="text-sm" style="font-weight:600;display:block;margin-bottom:4px">原文片段（选填）</label>
              <textarea class="textarea font-serif" name="excerpt" rows="2" placeholder="可粘贴对应的外文原句…"></textarea>
            </div>
            <div class="mb-12">
              <label class="text-sm" style="font-weight:600;display:block;margin-bottom:4px">具体困惑与征集说明（必填）</label>
              <textarea class="textarea" name="description" rows="3" required placeholder="请描述翻译难点、已尝试的译法及拿不准之处…"></textarea>
            </div>
            <button class="btn btn-primary btn-sm" type="submit">发布至难点征集广场</button>
          </form>
        `
      );
      document.getElementById('new-mt-form').onsubmit = async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target);
        try {
          const res = await api('/api/micro-tasks', {
            method: 'POST',
            body: {
              book_slug: fd.get('book_slug'),
              task_type: fd.get('task_type'),
              title: fd.get('title'),
              excerpt: fd.get('excerpt'),
              description: fd.get('description'),
            },
          });
          toast(res.message || '已发布至难点征集广场', 'success');
          close();
          filters.status = 'open';
          draw();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    };

    document.getElementById('mt-new-btn').onclick = openNewModal;
    const emptyBtn = document.getElementById('mt-empty-new-btn');
    if (emptyBtn) emptyBtn.onclick = openNewModal;
  }

  await draw();
}

// ============================================================
// 3. Transparent Contribution & Reputation Board (PRD 4.5)
// ============================================================
export async function renderContributors(root) {
  root.innerHTML = `<div class="container"><div class="empty-state">正在加载贡献者信誉榜…</div></div>`;
  const { users } = await api('/api/leaderboard');

  root.innerHTML = `
    <div class="container">
      <div class="mb-12">
        <h1 class="font-serif" style="margin:0;font-size:24px">社区贡献与透明信誉体系</h1>
        <div class="text-sm text-muted">依据「被编辑采纳的修订数」「高质量术语/典故贡献」「勘误采纳数」透明累计信誉积分与书目署名权；纯提交次数不直接等同于贡献度。</div>
      </div>

      <div class="alert alert-info">
        <strong>积分与防灌水透明规则：</strong>修订经编辑审核采纳 +20 分 · 新增术语卡 +12 分 · 典故背景注 +10 分 · 勘误工单采纳 +15 分 · 微任务完成 +8 分。连续多次提交低质量/被驳回修改将自动触发风控限流并转交管理员复核。
      </div>

      <section class="panel" style="overflow-x:auto">
        <table class="data-table">
          <thead>
            <tr>
              <th>排名</th>
              <th>贡献者</th>
              <th>角色</th>
              <th>信誉积分</th>
              <th>采纳修订 / 总提交</th>
              <th>采纳率</th>
              <th>术语与注释</th>
              <th>勘误采纳</th>
              <th>状态</th>
            </tr>
          </thead>
          <tbody>
            ${users
              .map(
                (u, i) => `
              <tr>
                <td><strong>#${i + 1}</strong></td>
                <td>
                  <div class="flex-row">
                    <span class="avatar" style="background:${esc(u.avatar_color)}">${esc(u.display_name.slice(0, 1))}</span>
                    <div>
                      <div style="font-weight:600">${esc(u.display_name)}</div>
                      <div class="text-sm text-muted">${esc(u.bio || '')}</div>
                    </div>
                  </div>
                </td>
                <td><span class="badge badge-neutral">${esc(roleLabel(u.role))}</span></td>
                <td><strong style="font-family:var(--font-serif);font-size:17px;color:var(--accent)">${u.reputation_score}</strong></td>
                <td><strong>${u.accepted_revisions}</strong> / ${u.total_submissions} <span class="text-sm text-muted">(驳回 ${u.rejected_submissions})</span></td>
                <td><span class="badge ${u.acceptance_rate >= 70 ? 'badge-已定稿' : 'badge-risk'}">${u.acceptance_rate}%</span></td>
                <td>${u.glossary_contributions}</td>
                <td>${u.errata_accepted}</td>
                <td>${u.is_throttled ? `<span class="badge badge-risk">风控限流中</span>` : `<span class="badge badge-已定稿">信誉良好</span>`}</td>
              </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </section>
    </div>
  `;
}

// ============================================================
// 4. Reviewer & Admin Governance Console (PRD 2, 4.5)
// ============================================================
export async function renderGovernance(root) {
  if (!isEditor()) {
    root.innerHTML = `
      <div class="container">
        <div class="panel empty-state">
          <h2 class="font-serif">需要审校编辑或管理员权限</h2>
          <p>${
            state.cloudMode
              ? '请点击页面右上角「<strong>访客 · 登录</strong>」，使用已获审校编辑（reviewer）或管理员（admin）授权的账号登录后进入治理台。'
              : '请点击页面右上角账号菜单，一键切换为「<strong>陈墨渊（图书审校/编辑）</strong>」或「<strong>林清河（平台管理员）</strong>」以体验审核队列、防 AI 垃圾风控拦截与全局内容治理功能。'
          }</p>
        </div>
      </div>`;
    return;
  }

  let activeTab = 'pending';

  async function draw() {
    const data = await api('/api/governance/overview');
    const { pendingProposals, riskQueue, openErrata, users, books, auditLogs } = data;

    root.innerHTML = `
      <div class="container">
        <div class="flex-between mb-12">
          <div>
            <h1 class="font-serif" style="margin:0;font-size:24px">${isAdmin() ? '编辑审校与平台治理中心' : '图书审校编辑工作中心'}</h1>
            <div class="text-sm text-muted">集中审核社区修订建议、处置防 AI 垃圾风控拦截队列、复核定稿勘误工单${isAdmin() ? '、管理书目版权准入与用户角色权限' : ''}。</div>
          </div>
          <span class="badge badge-已初校">${esc(roleLabel(state.user.role))}</span>
        </div>

        <div class="tabs">
          <button class="tab-btn ${activeTab === 'pending' ? 'active' : ''}" data-gtab="pending">待审修订队列 (${pendingProposals.length})</button>
          <button class="tab-btn ${activeTab === 'risk' ? 'active' : ''}" data-gtab="risk">防 AI 垃圾风控队列 (${riskQueue.length})</button>
          <button class="tab-btn ${activeTab === 'errata' ? 'active' : ''}" data-gtab="errata">定稿勘误工单 (${openErrata.length})</button>
          ${isAdmin() ? `<button class="tab-btn ${activeTab === 'users' ? 'active' : ''}" data-gtab="users">用户与限流封禁 (${users.length})</button>` : ''}
          ${isAdmin() ? `<button class="tab-btn ${activeTab === 'books' ? 'active' : ''}" data-gtab="books">书目版权与上架 (${books.length})</button>` : ''}
          <button class="tab-btn ${activeTab === 'logs' ? 'active' : ''}" data-gtab="logs">审计追溯日志 (${auditLogs.length})</button>
        </div>

        <div id="gov-body"></div>
      </div>
    `;

    root.querySelectorAll('[data-gtab]').forEach((b) => {
      b.onclick = () => { activeTab = b.dataset.gtab; draw(); };
    });

    const body = document.getElementById('gov-body');

    if (activeTab === 'pending' || activeTab === 'risk') {
      const list = activeTab === 'pending' ? pendingProposals : riskQueue;
      body.innerHTML = list.length
        ? list
            .map(
              (rp) => `
          <div class="panel mb-12 ${rp.risk_flag ? 'risk-card' : ''}">
            <div class="flex-between mb-8">
              <div class="flex-row">
                <strong>《${esc(rp.book_title)}》 · 第 ${rp.para_index} 段${rp.anchor ? ' (' + esc(rp.anchor) + ')' : ''}</strong>
                ${statusBadge(rp.para_status)}
                <span class="badge badge-neutral">${esc(rp.reason_category)}</span>
                <span class="badge ${rp.risk_flag ? 'badge-risk' : 'badge-复核'}">改幅 ${Math.round(rp.change_ratio * 100)}%</span>
              </div>
              <div class="flex-row text-sm text-muted">
                <span>提交者：${esc(rp.author_name)}</span>
                <span>▲ ${rp.upvotes} / ▼ ${rp.downvotes}</span>
                <a class="btn btn-xs" href="#/workbench/${encodeURIComponent(rp.book_slug)}/${rp.chapter_id}?para=${rp.paragraph_id}">在审校台查看 ↗</a>
              </div>
            </div>
            ${rp.risk_reason ? `<div class="alert alert-danger">${esc(rp.risk_reason)}</div>` : ''}
            ${rp.reason_note ? `<div class="text-sm mb-8"><strong>修改理由：</strong>${esc(rp.reason_note)}</div>` : ''}
            <div class="diff-box mb-12">${renderDiffHtml(rp.diff)}</div>
            <div class="flex-row">
              <button class="btn btn-sm btn-sage" data-gov-approve="${rp.id}" data-next="已初校">采纳合入（标为已初校）</button>
              <button class="btn btn-sm btn-indigo" data-gov-approve="${rp.id}" data-next="已定稿">采纳并终审定稿</button>
              <button class="btn btn-sm btn-danger-outline" data-gov-reject="${rp.id}">驳回建议</button>
            </div>
          </div>`
            )
            .join('')
        : `<div class="panel empty-state">该队列当前已清空，无待处理条目。</div>`;

      body.querySelectorAll('[data-gov-approve]').forEach((btn) => {
        btn.onclick = async () => {
          await api(`/api/proposals/${btn.dataset.govApprove}/review`, {
            method: 'POST',
            body: { decision: 'approve', next_status: btn.dataset.next, review_note: '治理中心审核采纳' },
          });
          toast('已采纳并合入正式译文', 'success');
          draw();
        };
      });
      body.querySelectorAll('[data-gov-reject]').forEach((btn) => {
        btn.onclick = async () => {
          const note = prompt('驳回理由：', '修改幅度过大或不符合译文信度标准');
          if (note === null) return;
          await api(`/api/proposals/${btn.dataset.govReject}/review`, {
            method: 'POST',
            body: { decision: 'reject', review_note: note },
          });
          toast('已驳回该条建议', 'success');
          draw();
        };
      });
    } else if (activeTab === 'errata') {
      body.innerHTML = openErrata.length
        ? openErrata
            .map(
              (et) => `
          <div class="panel mb-12">
            <div class="flex-between mb-8">
              <div class="flex-row">
                <strong>《${esc(et.book_title)}》 · 第 ${et.para_index} 段</strong>
                <span class="badge badge-争议中">${esc(et.issue_type)}</span>
              </div>
              <a class="btn btn-xs" href="#/workbench/${encodeURIComponent(et.book_slug)}/${et.chapter_id}?para=${et.paragraph_id}">定位原文 ↗</a>
            </div>
            <div class="text-sm mb-8"><strong>读者反馈（${esc(et.reporter_name || '匿名')}）：</strong>${esc(et.description)}</div>
            ${et.suggested_fix ? `<div class="subcard text-sm"><strong>建议修正：</strong>${esc(et.suggested_fix)}</div>` : ''}
            <div class="flex-row mt-8">
              <button class="btn btn-sm btn-sage" data-gov-errata="${et.id}" data-act="resolved">核实并标记已解决</button>
              <button class="btn btn-sm" data-gov-errata="${et.id}" data-act="dismissed">维持原译关闭</button>
            </div>
          </div>`
            )
            .join('')
        : `<div class="panel empty-state">当前没有待处理的定稿勘误工单。</div>`;

      body.querySelectorAll('[data-gov-errata]').forEach((btn) => {
        btn.onclick = async () => {
          await api(`/api/errata/${btn.dataset.govErrata}/resolve`, {
            method: 'POST',
            body: { status: btn.dataset.act, resolution_note: btn.dataset.act === 'resolved' ? '编辑已复核并更新处理' : '核对原著维持现有定译' },
          });
          toast('勘误工单已更新', 'success');
          draw();
        };
      });
    } else if (activeTab === 'users' && isAdmin()) {
      body.innerHTML = `
        <div class="panel" style="overflow-x:auto">
          <table class="data-table">
            <thead><tr><th>用户</th><th>角色授权</th><th>采纳/总计/驳回</th><th>风控备注</th><th>操作</th></tr></thead>
            <tbody>
              ${users
                .map(
                  (u) => `
                <tr>
                  <td><strong>${esc(u.display_name)}</strong><br><span class="text-sm text-muted">@${esc(u.username)} · ${esc(u.email)}</span></td>
                  <td>
                    <select class="select" data-role-user="${u.id}" style="padding:4px 8px;font-size:12.5px">
                      ${['guest', 'contributor', 'reviewer', 'admin'].map((r) => `<option value="${r}" ${u.role === r ? 'selected' : ''}>${roleLabel(r)}</option>`).join('')}
                    </select>
                  </td>
                  <td>${u.accepted_revisions} / ${u.total_submissions} / <span style="color:var(--danger)">${u.rejected_submissions}</span></td>
                  <td class="text-sm text-muted" style="max-width:260px">${esc(u.risk_note || '—')}</td>
                  <td>
                    <div class="flex-row">
                      <button class="btn btn-xs ${u.is_throttled ? 'btn-sage' : 'btn-danger-outline'}" data-throttle-user="${u.id}" data-val="${u.is_throttled ? 0 : 1}">${u.is_throttled ? '解除限流' : '设为限流'}</button>
                      <button class="btn btn-xs ${u.is_banned ? 'btn-sage' : 'btn-danger-outline'}" data-ban-user="${u.id}" data-val="${u.is_banned ? 0 : 1}">${u.is_banned ? '解封账号' : '封禁账号'}</button>
                    </div>
                  </td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>`;

      body.querySelectorAll('[data-role-user]').forEach((sel) => {
        sel.onchange = async () => {
          await api(`/api/admin/users/${sel.dataset.roleUser}`, { method: 'PATCH', body: { role: sel.value } });
          toast('用户角色已更新', 'success');
          draw();
        };
      });
      body.querySelectorAll('[data-throttle-user]').forEach((btn) => {
        btn.onclick = async () => {
          await api(`/api/admin/users/${btn.dataset.throttleUser}`, {
            method: 'PATCH',
            body: { is_throttled: btn.dataset.val === '1', risk_note: btn.dataset.val === '1' ? '管理员手动限流' : '' },
          });
          toast('限流状态已更新', 'success');
          draw();
        };
      });
      body.querySelectorAll('[data-ban-user]').forEach((btn) => {
        btn.onclick = async () => {
          await api(`/api/admin/users/${btn.dataset.banUser}`, { method: 'PATCH', body: { is_banned: btn.dataset.val === '1' } });
          toast('封禁状态已更新', 'success');
          draw();
        };
      });
    } else if (activeTab === 'books' && isAdmin()) {
      body.innerHTML = `
        ${
          state.cloudMode
            ? `
        <div class="panel mb-12">
          <div class="flex-between">
            <div>
              <div style="font-weight:700;font-size:15px" class="font-serif">一键导入全量书库数据（corpus.json）</div>
              <div class="text-sm text-muted mt-8">选择本地生成的 <code>platform/data/corpus.json</code>，直接通过管理员权限将全部 14 部名著、98 章节、8,494 对齐段落与 460 条术语同步至云端数据库。</div>
            </div>
            <div class="flex-row">
              <input type="file" id="gov-corpus-file" accept=".json,application/json" style="display:none" />
              <button type="button" class="btn btn-primary btn-sm" id="gov-import-corpus-btn">选择 corpus.json 并导入</button>
            </div>
          </div>
          <div id="gov-import-progress" class="mt-8 text-sm text-muted" style="display:none"></div>
        </div>`
            : ''
        }
        <div class="panel" style="overflow-x:auto">
          <table class="data-table">
            <thead><tr><th>书目</th><th>生命周期进度</th><th>版权核验状态</th><th>上架状态</th></tr></thead>
            <tbody>
              ${books
                .map(
                  (b) => `
                <tr>
                  <td><strong>${esc(b.title)}</strong><br><span class="text-sm text-muted">${esc(b.author)}</span></td>
                  <td>
                    <select class="select" data-book-status="${b.id}" style="padding:4px 8px;font-size:12.5px">
                      ${['筹备中', '校对中', '已定稿'].map((s) => `<option value="${s}" ${b.status === s ? 'selected' : ''}>${s}</option>`).join('')}
                    </select>
                  </td>
                  <td class="text-sm" style="max-width:360px">${esc(b.copyright_status)}</td>
                  <td>
                    <button class="btn btn-xs ${b.is_published ? 'btn-sage' : ''}" data-book-pub="${b.id}" data-val="${b.is_published ? 0 : 1}">${b.is_published ? '已上架展示' : '已下架'}</button>
                  </td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>`;

      const importBtn = document.getElementById('gov-import-corpus-btn');
      const fileInp = document.getElementById('gov-corpus-file');
      const progEl = document.getElementById('gov-import-progress');
      if (importBtn && fileInp) {
        importBtn.onclick = () => fileInp.click();
        fileInp.onchange = async () => {
          const file = fileInp.files?.[0];
          if (!file) return;
          importBtn.disabled = true;
          importBtn.textContent = '正在导入云端…';
          progEl.style.display = 'block';
          progEl.textContent = '正在解析 corpus.json…';
          try {
            const text = await file.text();
            const corpus = JSON.parse(text);
            const res = await importCorpusToCloud(corpus, (p) => {
              progEl.textContent = `正在导入 [${p.bookIndex}/${p.totalBooks}]《${p.bookTitle}》 · 已写入 ${p.importedParas} 段 / 新增术语 ${p.importedGlossary} 条…`;
            });
            progEl.innerHTML = `<span style="color:var(--sage);font-weight:600">✅ 全量导入完成！共处理 ${res.totalBooks} 部书、同步 ${res.importedParas} 个段落、新增 ${res.importedGlossary} 条术语。</span>`;
            toast(`全量书库导入完成（${res.importedParas} 段）！`, 'success');
          } catch (err) {
            progEl.innerHTML = `<span style="color:var(--danger)">导入失败：${esc(err.message)}</span>`;
            toast(err.message, 'error');
          } finally {
            importBtn.disabled = false;
            importBtn.textContent = '选择 corpus.json 并导入';
            fileInp.value = '';
          }
        };
      }

      body.querySelectorAll('[data-book-status]').forEach((sel) => {
        sel.onchange = async () => {
          await api(`/api/admin/books/${sel.dataset.bookStatus}`, { method: 'PATCH', body: { status: sel.value } });
          toast('书目进度状态已更新', 'success');
          draw();
        };
      });
      body.querySelectorAll('[data-book-pub]').forEach((btn) => {
        btn.onclick = async () => {
          await api(`/api/admin/books/${btn.dataset.bookPub}`, { method: 'PATCH', body: { is_published: btn.dataset.val === '1' } });
          toast('书目上架状态已更新', 'success');
          draw();
        };
      });
    } else if (activeTab === 'logs') {
      body.innerHTML = `
        <div class="panel" style="overflow-x:auto">
          <table class="data-table">
            <thead><tr><th>时间</th><th>操作人</th><th>动作</th><th>对象</th><th>详情</th></tr></thead>
            <tbody>
              ${auditLogs
                .map(
                  (l) => `<tr><td class="text-sm text-muted">${formatTime(l.created_at)}</td><td>${esc(l.actor_name || '系统')}</td><td><span class="badge badge-neutral">${esc(l.action)}</span></td><td class="text-sm">${esc(l.target_type)} #${l.target_id || ''}</td><td class="text-sm">${esc(l.detail)}</td></tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>`;
    }
  }

  await draw();
}
