import {
  api,
  esc,
  state,
  statusBadge,
  renderDiffHtml,
  formatTime,
  toast,
  highlightGlossaryTerms,
  openDrawer,
  openModal,
} from './api.js';
import { syncChapterShardToCloud } from './supabaseAdapter.js';

const ALL_STATUSES = ['待初校', '术语待定', '已初校', '争议中', '已定稿'];
const REASON_CATEGORIES = [
  '修正误译',
  '补全漏译',
  '统一术语',
  '优化现代汉语语体',
  '保留修辞/韵律',
  '补充/修订译注',
];
const DIFFICULTY_TYPES = ['疑难句译法', '核心术语', '语体与修辞', '典故考据', '底本异文'];

export async function renderWorkbench(root, slug, chapterId, queryParams) {
  root.innerHTML = `<div class="container"><div class="empty-state">正在加载校译工作区…</div></div>`;

  let statusFilter = queryParams.get('status') || '';
  let searchQ = '';
  let inspectorOpen = true;
  let showAiCompare = false;
  let offset = 0;
  const limit = 50;
  let selectedParaId = queryParams.get('para') ? Number(queryParams.get('para')) : null;
  let activeTab = 'proposals'; // 'proposals' | 'history' | 'notes' | 'status'
  let chapterData = null;

  const isEditor = () => state.user && (state.user.role === 'reviewer' || state.user.role === 'admin');
  const canContribute = () => state.user && ['contributor', 'reviewer', 'admin'].includes(state.user.role);

  async function loadChapter() {
    const qs = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (statusFilter) qs.set('status', statusFilter);
    if (searchQ) qs.set('q', searchQ);
    chapterData = await api(`/api/chapters/${chapterId}/paragraphs?${qs.toString()}`);

    if (selectedParaId && !chapterData.paragraphs.some((p) => p.id === selectedParaId)) {
      try {
        const d = await api(`/api/paragraphs/${selectedParaId}/detail`);
        if (d.paragraph && d.paragraph.chapter_id === Number(chapterId) && !statusFilter && !searchQ) {
          const targetOffset = Math.floor((d.paragraph.para_index - 1) / limit) * limit;
          if (targetOffset !== offset) {
            offset = targetOffset;
            const qs2 = new URLSearchParams({ limit: String(limit), offset: String(offset) });
            chapterData = await api(`/api/chapters/${chapterId}/paragraphs?${qs2.toString()}`);
          }
        }
      } catch {
        // ignore
      }
    }

    if (!selectedParaId || !chapterData.paragraphs.some((p) => p.id === selectedParaId)) {
      const interesting = chapterData.paragraphs.find((p) => p.pending_proposals > 0 || p.status === '争议中');
      selectedParaId = (interesting || chapterData.paragraphs[0])?.id || null;
    }

    renderShell();
    if (selectedParaId && inspectorOpen) {
      await loadInspector(selectedParaId);
      const rowEl = document.getElementById(`wb-row-${selectedParaId}`);
      if (rowEl && queryParams.get('para')) {
        rowEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }

  function renderShell() {
    const { book, chapter, chapters, total, paragraphs, glossary } = chapterData;
    const glossaryById = new Map(glossary.map((g) => [String(g.id), g]));
    const hasAnyAiDraft = paragraphs.some((p) => String(p.ai_draft || '').trim().length > 0);

    root.innerHTML = `
      <div class="wb-toolbar">
        <div class="wb-toolbar-inner">
          <div class="flex-row">
            <a class="btn btn-sm" style="border-color:transparent;background:transparent" href="#/book/${encodeURIComponent(book.slug)}">← ${esc(book.title)}</a>
            <select class="select" id="wb-chapter-sel" style="max-width:240px;padding:5px 10px;font-size:13px">
              ${chapters.map((c) => `<option value="${c.id}" ${c.id === chapter.id ? 'selected' : ''}>${c.chapter_index}. ${esc(c.title)}</option>`).join('')}
            </select>
            <select class="select" id="wb-status-sel" style="padding:5px 9px;font-size:13px">
              <option value="">全部状态 (${total})</option>
              ${ALL_STATUSES.map((s) => `<option value="${s}" ${statusFilter === s ? 'selected' : ''}>${s}</option>`).join('')}
            </select>
          </div>
          <div class="flex-row">
            <input type="search" id="wb-search" class="input" placeholder="检索本章段落…" value="${esc(searchQ)}" style="width:165px;padding:5px 10px;font-size:13px;border-radius:999px" />
            ${hasAnyAiDraft ? `<button class="btn btn-sm ${showAiCompare ? 'btn-indigo' : ''}" id="wb-toggle-ai" title="在译文栏中显示与 AI 初译草稿的差异">AI 对比</button>` : ''}
            <a class="btn btn-sm" href="#/glossary/${encodeURIComponent(book.slug)}">术语</a>
            <a class="btn btn-sm" href="#/read/${encodeURIComponent(book.slug)}/${chapter.id}">阅读</a>
          </div>
        </div>
      </div>

      <div class="wb-layout ${inspectorOpen ? '' : 'inspector-closed'}">
        <section class="wb-stream" id="wb-stream">
          <div class="wb-col-header">
            <div>段</div>
            <div>原文 · ${esc(book.language)}</div>
            <div class="flex-between">
              <span>译文 · ${esc(chapter.title)}</span>
              <span style="font-weight:400">${offset + 1}–${Math.min(offset + paragraphs.length, total)} / ${total}</span>
            </div>
          </div>

          ${
            paragraphs.length
              ? paragraphs
                  .map((p) => {
                    const isSel = p.id === selectedParaId && inspectorOpen;
                    const hasTrans = String(p.current_translation || '').trim().length > 0;
                    const transHtml = !hasTrans
                      ? `<span class="wb-untranslated-hint">（暂未翻译 · 点击右侧填写首版中文译文）</span>`
                      : showAiCompare && p.ai_draft && p.current_translation !== p.ai_draft
                        ? `<span class="diff-del">${esc(p.ai_draft)}</span><br><span class="diff-ins">${esc(p.current_translation)}</span>`
                        : highlightGlossaryTerms(p.current_translation, glossary);
                    return `
                    <article class="wb-row ${isSel ? 'selected' : ''}" id="wb-row-${p.id}" data-para-id="${p.id}">
                      <div class="wb-gutter" title="状态：${esc(p.status)} · v${p.current_version}">
                        <span class="flex-row" style="gap:5px">
                          <span class="status-dot dot-${esc(p.status)}"></span>
                          <span>${p.para_index}</span>
                        </span>
                        ${p.anchor ? `<span style="font-size:10px;opacity:.75">${esc(p.anchor)}</span>` : ''}
                        ${p.pending_proposals > 0 ? `<span class="wb-gutter-flag">${p.pending_proposals} 议</span>` : ''}
                        ${p.risk_proposals > 0 && isEditor() ? `<span class="wb-gutter-flag" style="color:var(--danger)">风控</span>` : ''}
                      </div>
                      <div class="wb-col-orig">${esc(p.original_text)}</div>
                      <div class="wb-col-trans">${transHtml}</div>
                    </article>`;
                  })
                  .join('')
              : `<div class="empty-state">当前筛选条件下暂无段落。</div>`
          }

          ${
            total > limit
              ? `<div class="flex-between" style="padding:18px 24px">
                  <span class="text-sm text-muted">第 ${offset + 1}–${Math.min(offset + paragraphs.length, total)} 段 / 共 ${total} 段</span>
                  <div class="flex-row">
                    ${offset > 0 ? `<button class="btn btn-sm" id="wb-prev">← 上一页</button>` : ''}
                    ${offset + limit < total ? `<button class="btn btn-sm" id="wb-next">下一页 →</button>` : ''}
                  </div>
                </div>`
              : ''
          }
        </section>

        ${inspectorOpen ? `<aside class="wb-inspector" id="wb-inspector"><div class="empty-state">点击左侧任意段落开始校译</div></aside>` : ''}
      </div>
    `;

    document.getElementById('wb-chapter-sel').onchange = (e) => {
      location.hash = `#/workbench/${encodeURIComponent(book.slug)}/${e.target.value}`;
    };
    document.getElementById('wb-status-sel').onchange = (e) => {
      statusFilter = e.target.value;
      offset = 0;
      loadChapter();
    };
    let searchTimer;
    document.getElementById('wb-search').oninput = (e) => {
      searchQ = e.target.value.trim();
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        offset = 0;
        loadChapter();
      }, 240);
    };
    const aiToggleBtn = document.getElementById('wb-toggle-ai');
    if (aiToggleBtn) {
      aiToggleBtn.onclick = () => {
        showAiCompare = !showAiCompare;
        renderShell();
        if (selectedParaId && inspectorOpen) loadInspector(selectedParaId);
      };
    }

    const prevBtn = document.getElementById('wb-prev');
    if (prevBtn) prevBtn.onclick = () => { offset = Math.max(0, offset - limit); loadChapter(); window.scrollTo(0, 0); };
    const nextBtn = document.getElementById('wb-next');
    if (nextBtn) nextBtn.onclick = () => { offset += limit; loadChapter(); window.scrollTo(0, 0); };

    root.querySelectorAll('.term-highlight').forEach((el) => {
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const t = glossaryById.get(el.dataset.termId);
        if (!t) return;
        openDrawer(
          `术语 · ${t.standard_translation}`,
          `<div class="wb-clean-item">
            <div class="flex-between mb-8">
              <span class="badge badge-neutral">${esc(t.category)}</span>
              <span class="badge ${t.is_locked ? 'badge-已定稿' : 'badge-术语待定'}">${t.is_locked ? '已锁定标准' : '待定'}</span>
            </div>
            <div class="font-serif" style="font-size:18px;font-weight:700">${esc(t.original_term)}</div>
            <div style="color:var(--accent);font-weight:600;margin:6px 0">标准译名：${esc(t.standard_translation)}</div>
            <p class="text-sm" style="margin:0;line-height:1.75">${esc(t.rationale)}</p>
          </div>`
        );
      });
    });

    root.querySelectorAll('.wb-row').forEach((row) => {
      row.addEventListener('click', () => {
        const pid = Number(row.dataset.paraId);
        selectedParaId = pid;
        if (!inspectorOpen) {
          inspectorOpen = true;
          renderShell();
        } else {
          root.querySelectorAll('.wb-row').forEach((r) => r.classList.toggle('selected', Number(r.dataset.paraId) === pid));
        }
        loadInspector(pid);
      });
    });
  }

  async function loadInspector(paraId) {
    const panel = document.getElementById('wb-inspector');
    if (!panel) return;
    panel.innerHTML = `<div class="empty-state">加载中…</div>`;
    const detail = await api(`/api/paragraphs/${paraId}/detail`);
    renderInspector(panel, detail);
  }

  function openDifficultyModal(p) {
    if (!canContribute()) {
      toast('请先在右上角登录或切换为贡献者/编辑角色，再上传难点征集', 'error');
      return;
    }
    const close = openModal(
      `上传翻译难点征集 · 第 ${p.para_index} 段`,
      `
        <div class="wb-clean-item" style="padding-top:0">
          <div class="text-sm text-muted mb-8">《${esc(p.book_title)}》 · ${esc(p.chapter_title)} · 第 ${p.para_index} 段${p.anchor ? ' (' + esc(p.anchor) + ')' : ''}</div>
          <div class="font-serif text-sm" style="color:var(--ink-secondary);line-height:1.7">${esc(p.original_text.slice(0, 220))}${p.original_text.length > 220 ? '…' : ''}</div>
        </div>
        <form id="post-diff-form" class="mt-12">
          <div class="mb-8">
            <label class="text-sm" style="font-weight:600;display:block;margin-bottom:4px">难点类型</label>
            <select class="select" name="task_type" style="width:100%">
              ${DIFFICULTY_TYPES.map((t) => `<option value="${t}">${t}</option>`).join('')}
            </select>
          </div>
          <div class="mb-8">
            <label class="text-sm" style="font-weight:600;display:block;margin-bottom:4px">难点简题（必填）</label>
            <input class="input" style="width:100%" name="title" required placeholder="例如：此句虚拟式语气如何在现代汉语中自然传达？" />
          </div>
          <div class="mb-12">
            <label class="text-sm" style="font-weight:600;display:block;margin-bottom:4px">具体困惑与现有试译说明（必填）</label>
            <textarea class="textarea" name="description" rows="4" required placeholder="请说明原文难处、争议词义或您目前的试译思路，方便社区译者精准协助…"></textarea>
          </div>
          <div class="flex-between">
            <span class="text-sm text-muted">发布后将公开展示在「难点征集」广场</span>
            <button class="btn btn-primary btn-sm" type="submit">公开征集翻译</button>
          </div>
        </form>
      `
    );
    document.getElementById('post-diff-form').onsubmit = async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      try {
        const res = await api('/api/micro-tasks', {
          method: 'POST',
          body: {
            book_slug: p.book_slug,
            chapter_id: p.chapter_id,
            paragraph_id: p.id,
            task_type: fd.get('task_type'),
            title: fd.get('title'),
            description: fd.get('description'),
            excerpt: p.original_text.slice(0, 260),
          },
        });
        toast(res.message || '已上传至难点征集广场！', 'success');
        close();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  }

  function renderInspector(panel, detail) {
    const { paragraph: p, versions, proposals, comments, annotations, errata, glossaryWarnings } = detail;
    const pendingCount = proposals.filter((x) => x.status === 'pending_discussion' || x.status === 'risk_hold').length;

    panel.innerHTML = `
      <div class="flex-between mb-12">
        <div class="flex-row">
          <strong style="font-family:var(--font-mono);font-size:13px">#${p.para_index}${p.anchor ? ' · ' + esc(p.anchor) : ''}</strong>
          ${statusBadge(p.status)}
          <span class="text-sm text-muted">v${p.current_version}</span>
        </div>
        <div class="flex-row">
          <button class="btn btn-xs" id="wb-post-difficulty" title="将本段疑难处上传至难点征集广场公开求助">征集难点</button>
          <button class="btn btn-xs" id="wb-close-inspector" title="收起侧栏，专注双栏对照">✕</button>
        </div>
      </div>

      ${
        glossaryWarnings.length
          ? `<div class="alert alert-warn text-sm">
              <strong>术语提醒：</strong>未检出 ${glossaryWarnings.map((w) => `<strong>${esc(w.standard_translation)}</strong>（${esc(w.original_term)}）`).join('、')}
            </div>`
          : ''
      }

      <div class="tabs">
        <button class="tab-btn ${activeTab === 'proposals' ? 'active' : ''}" data-tab="proposals">修订${pendingCount ? ` (${pendingCount})` : ''}</button>
        <button class="tab-btn ${activeTab === 'history' ? 'active' : ''}" data-tab="history">历史 (${versions.length})</button>
        <button class="tab-btn ${activeTab === 'notes' ? 'active' : ''}" data-tab="notes">批注 (${comments.length + annotations.length})</button>
        <button class="tab-btn ${activeTab === 'status' ? 'active' : ''}" data-tab="status">状态/勘误${errata.length ? ` (${errata.length})` : ''}</button>
      </div>

      <div id="wb-tab-content"></div>
    `;

    document.getElementById('wb-post-difficulty').onclick = () => openDifficultyModal(p);
    document.getElementById('wb-close-inspector').onclick = () => {
      inspectorOpen = false;
      renderShell();
    };

    panel.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.onclick = () => {
        activeTab = btn.dataset.tab;
        renderInspector(panel, detail);
      };
    });

    const tabRoot = document.getElementById('wb-tab-content');
    if (activeTab === 'proposals') renderProposalsTab(tabRoot, detail);
    if (activeTab === 'history') renderHistoryTab(tabRoot, detail);
    if (activeTab === 'notes') renderNotesTab(tabRoot, detail);
    if (activeTab === 'status') renderStatusTab(tabRoot, detail);
  }

  function renderProposalsTab(tabRoot, detail) {
    const { paragraph: p, proposals } = detail;
    let selectedReason = REASON_CATEGORIES[0];
    const lockedForContributor = p.status === '已定稿' && state.user && state.user.role === 'contributor';

    let formHtml = '';
    if (p._static) {
      formHtml = `
        <div class="mb-12" style="padding:12px 0;border-bottom:1px solid var(--border)">
          <div class="text-sm" style="font-weight:600;margin-bottom:6px">本章当前为原著只读预览</div>
          <p class="text-sm text-muted" style="margin:0 0 10px;line-height:1.7">
            ${
              state.user?.role === 'admin'
                ? '本章节原文已就绪，点击下方按钮即可一键写入云端数据库并立即开放社区翻译与修订留痕。'
                : '本章节原文已开放阅读，正在等待管理员激活云端数据库协作表后提交首译或修订。'
            }
          </p>
          ${
            state.user?.role === 'admin'
              ? `<button type="button" class="btn btn-primary btn-sm" id="wb-activate-chapter-btn">激活本章云端校译（同步入库）</button>`
              : ''
          }
        </div>`;
    } else if (!canContribute()) {
      formHtml = `<div class="text-sm text-muted mb-12" style="padding:10px 0;border-bottom:1px solid var(--border)">当前为访客浏览模式；点击右上角登录或切换为贡献者即可提交${p.current_translation ? '修订建议' : '首版中文译文'}。</div>`;
    } else if (lockedForContributor) {
      formHtml = `<div class="text-sm text-muted mb-12" style="padding:10px 0;border-bottom:1px solid var(--border)">本段已定稿锁定；如有微瑕，请在「状态/勘误」中提交勘误工单。</div>`;
    } else {
      const isFirstTrans = !String(p.current_translation || '').trim();
      formHtml = `
        <div class="mb-12" style="padding-bottom:14px;border-bottom:1px solid var(--border)">
          ${state.user.is_throttled ? `<div class="alert alert-danger text-sm">当前账号处于风控限流期，提交将进入编辑待审队列。</div>` : ''}
          <textarea class="textarea font-serif" id="prop-text" rows="5" style="background:var(--surface)" placeholder="${isFirstTrans ? '对照左侧原文，撰写首版中文译文…' : '编辑译文内容…'}">${esc(p.current_translation)}</textarea>
          <div id="prop-live-check" class="mt-8"></div>

          <div class="reason-chips" id="reason-chips">
            ${REASON_CATEGORIES.map(
              (rc, i) => `<button type="button" class="reason-chip ${i === 0 ? 'selected' : ''}" data-reason="${esc(rc)}">${esc(rc)}</button>`
            ).join('')}
          </div>

          <input type="text" class="input" id="prop-note" style="width:100%;font-size:13px" placeholder="${isFirstTrans ? '首译说明或术语备注（选填）' : '简述修改依据（选填；大改幅建议至少 8 字）'}" />

          ${
            !state.user.agreed_license
              ? `<label class="flex-row mt-8 text-sm" style="align-items:flex-start;cursor:pointer">
                  <input type="checkbox" id="prop-license" style="margin-top:3px" />
                  <span>同意 <strong>CC BY-SA 4.0 开放共享协议</strong>（审核前作为讨论展示）</span>
                </label>`
              : ''
          }

          <div class="flex-between mt-8">
            <span class="text-sm text-muted">审核前以讨论形式展示</span>
            <button class="btn btn-primary btn-sm" id="prop-submit-btn">${isFirstTrans ? '提交首译' : '提交修订'}</button>
          </div>
        </div>
      `;
    }

    const listHtml = proposals.length
      ? proposals
          .map((rp) => {
            const stMap = {
              pending_discussion: ['badge-复核', '讨论中'],
              risk_hold: ['badge-risk', '风控待审'],
              approved: ['badge-已定稿', '已合入'],
              rejected: ['badge-neutral', '未采纳'],
            };
            const [cls, lbl] = stMap[rp.status] || ['badge-neutral', rp.status];
            return `
            <div class="wb-clean-item">
              <div class="flex-between mb-8">
                <div class="flex-row">
                  <strong class="text-sm">${esc(rp.author_name)}</strong>
                  <span class="badge ${cls}">${lbl}</span>
                  <span class="text-sm text-muted">${esc(rp.reason_category)}</span>
                </div>
                <span class="text-sm text-muted">${formatTime(rp.created_at)}</span>
              </div>

              ${rp.risk_flag ? `<div class="alert alert-danger text-sm" style="padding:6px 10px">${esc(rp.risk_reason)}</div>` : ''}
              ${rp.reason_note ? `<div class="text-sm mb-8" style="color:var(--ink-secondary)">${esc(rp.reason_note)}</div>` : ''}
              <div class="diff-box" style="background:var(--surface)">${renderDiffHtml(rp.diff)}</div>

              <div class="flex-between mt-8">
                <div class="flex-row">
                  <button class="btn btn-xs ${rp.my_vote === 1 ? 'btn-sage' : ''}" data-vote-prop="${rp.id}" data-vote="1">▲ ${rp.upvotes}</button>
                  <button class="btn btn-xs ${rp.my_vote === -1 ? 'btn-danger-outline' : ''}" data-vote-prop="${rp.id}" data-vote="-1">▼ ${rp.downvotes}</button>
                </div>
                ${
                  isEditor() && (rp.status === 'pending_discussion' || rp.status === 'risk_hold')
                    ? `<div class="flex-row">
                        <button class="btn btn-xs btn-sage" data-approve-prop="${rp.id}">采纳合入</button>
                        <button class="btn btn-xs btn-danger-outline" data-reject-prop="${rp.id}">驳回</button>
                      </div>`
                    : rp.reviewer_name
                      ? `<span class="text-sm text-muted">审核：${esc(rp.reviewer_name)}</span>`
                      : ''
                }
              </div>
            </div>`;
          })
          .join('')
      : `<div class="text-sm text-muted" style="padding:18px 0">暂无修订建议。</div>`;

    tabRoot.innerHTML = `${formHtml}${listHtml}`;

    const actBtn = document.getElementById('wb-activate-chapter-btn');
    if (actBtn) {
      actBtn.onclick = async () => {
        actBtn.disabled = true;
        actBtn.textContent = '正在同步章节至云端数据库…';
        try {
          const res = await syncChapterShardToCloud(p.book_id, p.chapter_id, p.book_slug, p.chapter_index);
          toast(`已激活本章云端校译（同步 ${res.count} 段）`, 'success');
          if (res.chapterId && Number(res.chapterId) !== Number(chapterId)) {
            location.hash = `#/workbench/${encodeURIComponent(p.book_slug)}/${res.chapterId}`;
            return;
          }
          selectedParaId = null;
          await loadChapter();
        } catch (err) {
          toast(err.message, 'error');
          actBtn.disabled = false;
          actBtn.textContent = '激活本章云端校译（同步入库）';
        }
      };
    }

    const textEl = document.getElementById('prop-text');
    const noteEl = document.getElementById('prop-note');
    const liveBox = document.getElementById('prop-live-check');

    if (textEl) {
      document.querySelectorAll('#reason-chips .reason-chip').forEach((chip) => {
        chip.onclick = () => {
          selectedReason = chip.dataset.reason;
          document.querySelectorAll('#reason-chips .reason-chip').forEach((c) => c.classList.toggle('selected', c === chip));
        };
      });

      let checkTimer;
      const runLiveCheck = () => {
        clearTimeout(checkTimer);
        checkTimer = setTimeout(async () => {
          const val = textEl.value.trim();
          if (!val || val === p.current_translation.trim()) {
            liveBox.innerHTML = '';
            return;
          }
          try {
            const chk = await api(`/api/paragraphs/${p.id}/check-glossary`, {
              method: 'POST',
              body: { proposed_text: val, reason_category: selectedReason, reason_note: noteEl?.value || '' },
            });
            let html = `<div class="diff-box mb-8" style="background:var(--surface);font-size:13px">${renderDiffHtml(chk.diff)}</div>`;
            if (chk.warnings?.length) {
              html += `<div class="alert alert-warn text-sm">术语提醒：建议保留 ${chk.warnings.map((w) => `<strong>${esc(w.standard_translation)}</strong>`).join('、')}</div>`;
            }
            if (chk.risk?.isRiskHold) {
              html += `<div class="alert alert-danger text-sm">${esc(chk.risk.riskReason)}</div>`;
            }
            liveBox.innerHTML = html;
          } catch {
            // ignore
          }
        }, 300);
      };
      textEl.addEventListener('input', runLiveCheck);
      noteEl?.addEventListener('input', runLiveCheck);

      document.getElementById('prop-submit-btn').onclick = async () => {
        const licenseBox = document.getElementById('prop-license');
        const agreedLicense = state.user.agreed_license || Boolean(licenseBox?.checked);
        if (!agreedLicense) {
          toast('请先勾选同意 CC BY-SA 4.0 开放共享协议', 'error');
          return;
        }
        try {
          const res = await api(`/api/paragraphs/${p.id}/proposals`, {
            method: 'POST',
            body: {
              proposed_text: textEl.value,
              reason_category: selectedReason,
              reason_note: noteEl?.value || '',
              agreed_license: agreedLicense,
            },
          });
          if (!state.user.agreed_license) state.user.agreed_license = true;
          toast(res.message, res.status === 'risk_hold' ? 'error' : 'success');
          await loadChapter();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    }

    tabRoot.querySelectorAll('[data-vote-prop]').forEach((btn) => {
      btn.onclick = async () => {
        try {
          await api(`/api/proposals/${btn.dataset.voteProp}/vote`, {
            method: 'POST',
            body: { vote: Number(btn.dataset.vote) },
          });
          await loadInspector(p.id);
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    });

    tabRoot.querySelectorAll('[data-approve-prop]').forEach((btn) => {
      btn.onclick = async () => {
        const finalize = confirm('是否同时将该段标为「已定稿」？\n确定 = 合入并定稿；取消 = 合入并标为已初校。');
        try {
          await api(`/api/proposals/${btn.dataset.approveProp}/review`, {
            method: 'POST',
            body: {
              decision: 'approve',
              next_status: finalize ? '已定稿' : '已初校',
              review_note: finalize ? '终审采纳定稿' : '审校采纳合入',
            },
          });
          toast('已采纳并合入译文', 'success');
          await loadChapter();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    });

    tabRoot.querySelectorAll('[data-reject-prop]').forEach((btn) => {
      btn.onclick = async () => {
        const reason = prompt('请输入驳回理由：', '与原著义理或术语标准不符');
        if (reason === null) return;
        try {
          await api(`/api/proposals/${btn.dataset.rejectProp}/review`, {
            method: 'POST',
            body: { decision: 'reject', review_note: reason },
          });
          toast('已驳回', 'success');
          await loadChapter();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    });
  }

  function renderHistoryTab(tabRoot, detail) {
    const { paragraph: p, diffVsAi, versions } = detail;
    tabRoot.innerHTML = `
      <div class="wb-clean-item" style="padding-top:0">
        <div class="text-sm text-muted mb-8">当前 (v${p.current_version}) 对比 AI 初译 (v1)</div>
        <div class="diff-box" style="background:var(--surface);font-size:13.5px">${renderDiffHtml(diffVsAi)}</div>
      </div>
      ${versions
        .map(
          (v) => `
        <div class="wb-clean-item">
          <div class="flex-between mb-8">
            <div class="flex-row">
              <span class="anchor-chip">v${v.version_num}</span>
              <span class="text-sm" style="font-weight:600">${esc(v.reason_category)}</span>
            </div>
            <span class="text-sm text-muted">${formatTime(v.created_at)}</span>
          </div>
          <div class="text-sm text-muted mb-8">${esc(v.author_name || 'AI 初译')}${v.reviewer_name ? ` · 审核 ${esc(v.reviewer_name)}` : ''}</div>
          ${v.reason_note ? `<div class="text-sm mb-8">${esc(v.reason_note)}</div>` : ''}
          <div class="diff-box" style="background:var(--surface);font-size:13px">${v.diff_from_prev ? renderDiffHtml(v.diff_from_prev) : esc(v.translation_text)}</div>
          ${
            isEditor() && v.version_num !== p.current_version
              ? `<div class="mt-8" style="text-align:right">
                  <button class="btn btn-xs btn-danger-outline" data-rollback-ver="${v.version_num}">↺ 回滚至 v${v.version_num}</button>
                </div>`
              : ''
          }
        </div>`
        )
        .join('')}
    `;

    tabRoot.querySelectorAll('[data-rollback-ver]').forEach((btn) => {
      btn.onclick = async () => {
        const ver = Number(btn.dataset.rollbackVer);
        if (!confirm(`确定一键回滚至 v${ver} 吗？`)) return;
        try {
          await api(`/api/paragraphs/${p.id}/rollback`, { method: 'POST', body: { version_num: ver } });
          toast(`已回滚至 v${ver}`, 'success');
          await loadChapter();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    });
  }

  function renderNotesTab(tabRoot, detail) {
    const { paragraph: p, comments, annotations } = detail;
    tabRoot.innerHTML = `
      <div class="mb-12">
        <div class="text-sm text-muted mb-8" style="font-weight:600">典故与译注（${annotations.length}）</div>
        ${
          annotations.length
            ? annotations
                .map(
                  (a) => `
              <div class="wb-clean-item">
                <div class="flex-between mb-8">
                  <strong class="text-sm">${esc(a.term_phrase)}</strong>
                  <span class="text-sm text-muted">${a.note_type === 'original_note' ? '原注' : a.note_type === 'allusion' ? '典故注' : '译注'}</span>
                </div>
                <div class="font-serif text-sm" style="line-height:1.75;color:var(--ink-secondary)">${esc(a.content)}</div>
              </div>`
                )
                .join('')
            : `<div class="text-sm text-muted mb-8">暂无典故或译注。</div>`
        }
        ${
          canContribute()
            ? `<form id="add-annot-form" class="mt-8">
                <input class="input mb-8" style="width:100%;font-size:13px" name="term_phrase" required placeholder="新增典故/难词名称" />
                <textarea class="textarea mb-8" style="font-size:13px" name="content" rows="2" required placeholder="简明背景释义（2–3 句）…"></textarea>
                <button class="btn btn-xs" type="submit">+ 添加背景注</button>
              </form>`
            : ''
        }
      </div>

      <hr class="wb-section-divider" />

      <div>
        <div class="text-sm text-muted mb-8" style="font-weight:600">段落讨论（${comments.length}）</div>
        ${
          comments.length
            ? comments
                .map(
                  (c) => `
              <div class="wb-clean-item">
                <div class="flex-between mb-8">
                  <div class="flex-row">
                    <strong class="text-sm">${esc(c.author_name)}</strong>
                    ${c.comment_type === 'dispute' ? `<span class="badge badge-争议中">争议</span>` : ''}
                  </div>
                  <span class="text-sm text-muted">${formatTime(c.created_at)}</span>
                </div>
                <div class="text-sm" style="line-height:1.65">${esc(c.content)}</div>
                <div class="mt-8"><button class="btn btn-xs" data-vote-comment="${c.id}">👍 ${c.upvotes}</button></div>
              </div>`
                )
                .join('')
            : `<div class="text-sm text-muted mb-8">暂无段落讨论。</div>`
        }
        ${
          canContribute()
            ? `<form id="add-comment-form" class="mt-8">
                <textarea class="textarea mb-8" style="font-size:13px" name="content" rows="2" required placeholder="输入针对本段的批注或讨论…"></textarea>
                <div class="flex-between">
                  <select class="select" name="comment_type" style="padding:4px 8px;font-size:12px">
                    <option value="discussion">常规批注</option>
                    <option value="dispute">标记争议</option>
                  </select>
                  <button class="btn btn-xs btn-primary" type="submit">发表</button>
                </div>
              </form>`
            : ''
        }
      </div>
    `;

    const annotForm = document.getElementById('add-annot-form');
    if (annotForm) {
      annotForm.onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          await api(`/api/paragraphs/${p.id}/annotations`, {
            method: 'POST',
            body: { term_phrase: fd.get('term_phrase'), content: fd.get('content') },
          });
          toast('已添加背景注', 'success');
          await loadChapter();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    }

    const comForm = document.getElementById('add-comment-form');
    if (comForm) {
      comForm.onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          await api(`/api/paragraphs/${p.id}/comments`, {
            method: 'POST',
            body: { content: fd.get('content'), comment_type: fd.get('comment_type') },
          });
          toast('批注已发布', 'success');
          await loadChapter();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    }

    tabRoot.querySelectorAll('[data-vote-comment]').forEach((btn) => {
      btn.onclick = async () => {
        try {
          await api(`/api/comments/${btn.dataset.voteComment}/vote`, { method: 'POST' });
          await loadInspector(p.id);
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    });
  }

  function renderStatusTab(tabRoot, detail) {
    const { paragraph: p, errata } = detail;
    tabRoot.innerHTML = `
      <div class="wb-clean-item" style="padding-top:0">
        <div class="text-sm text-muted mb-8" style="font-weight:600">段落审校状态</div>
        ${
          isEditor()
            ? `<div class="flex-row">${ALL_STATUSES.map(
                (st) => `<button class="btn btn-xs ${p.status === st ? 'btn-primary' : ''}" data-set-status="${st}">${st}</button>`
              ).join('')}</div>`
            : `<div class="text-sm text-muted">当前为「${esc(p.status)}」，仅编辑可变更锁定状态。</div>`
        }
      </div>

      <div class="mt-12">
        <div class="text-sm text-muted mb-8" style="font-weight:600">勘误工单（${errata.length}）</div>
        ${
          errata.length
            ? errata
                .map(
                  (et) => `
              <div class="wb-clean-item">
                <div class="flex-between mb-8">
                  <span class="badge ${et.status === 'open' ? 'badge-争议中' : 'badge-已定稿'}">${et.status === 'open' ? '待复核' : et.status === 'resolved' ? '已解决' : '维持原译'}</span>
                  <span class="text-sm text-muted">${esc(et.reporter_name || '读者')}</span>
                </div>
                <div class="text-sm">${esc(et.description)}</div>
                ${
                  isEditor() && et.status === 'open'
                    ? `<div class="flex-row mt-8">
                        <button class="btn btn-xs btn-sage" data-resolve-errata="${et.id}">标记已解决</button>
                        <button class="btn btn-xs" data-dismiss-errata="${et.id}">关闭</button>
                      </div>`
                    : ''
                }
              </div>`
                )
                .join('')
            : `<div class="text-sm text-muted mb-8">暂无勘误工单。</div>`
        }
        <form id="wb-errata-form" class="mt-8">
          <textarea class="textarea mb-8" style="font-size:13px" name="description" rows="2" required placeholder="提交定稿勘误说明…"></textarea>
          <button class="btn btn-xs btn-primary" type="submit">提交勘误</button>
        </form>
      </div>
    `;

    tabRoot.querySelectorAll('[data-set-status]').forEach((btn) => {
      btn.onclick = async () => {
        try {
          await api(`/api/paragraphs/${p.id}/status`, { method: 'PATCH', body: { status: btn.dataset.setStatus } });
          toast(`状态已更新为「${btn.dataset.setStatus}」`, 'success');
          await loadChapter();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    });

    const ef = document.getElementById('wb-errata-form');
    if (ef) {
      ef.onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          await api(`/api/paragraphs/${p.id}/errata`, {
            method: 'POST',
            body: { issue_type: '译文勘误', description: fd.get('description') },
          });
          toast('勘误已提交', 'success');
          await loadChapter();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    }

    tabRoot.querySelectorAll('[data-resolve-errata]').forEach((btn) => {
      btn.onclick = async () => {
        await api(`/api/errata/${btn.dataset.resolveErrata}/resolve`, {
          method: 'POST',
          body: { status: 'resolved', resolution_note: '编辑已核实勘误' },
        });
        toast('勘误已解决', 'success');
        await loadChapter();
      };
    });

    tabRoot.querySelectorAll('[data-dismiss-errata]').forEach((btn) => {
      btn.onclick = async () => {
        await api(`/api/errata/${btn.dataset.dismissErrata}/resolve`, {
          method: 'POST',
          body: { status: 'dismissed', resolution_note: '维持原译' },
        });
        toast('勘误已关闭', 'success');
        await loadChapter();
      };
    });
  }

  await loadChapter();
}
