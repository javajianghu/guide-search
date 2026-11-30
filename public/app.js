/* 指南问答 前端 */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

let META = null;
let currentRepo = 'all';
let lastQuery = '';

/* ───────────── 轻量 Markdown 渲染 ───────────── */
function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function inline(s) {
  return escapeHtml(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img alt="$1" src="$2">')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|\s)\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>');
}
function renderMd(md) {
  const lines = String(md || '').split('\n');
  let out = '';
  let inList = false, inQuote = false, inTable = false;
  const closeList = () => { if (inList) { out += '</ul>'; inList = false; } };
  const closeQuote = () => { if (inQuote) { out += '</blockquote>'; inQuote = false; } };
  const closeTable = () => { if (inTable) { out += '</tbody></table>'; inTable = false; } };
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.trim();
    // 表格
    if (/^\|.*\|\s*$/.test(line) && /^\|[\s:|-]+\|\s*$/.test((lines[i + 1] || '').trim())) {
      closeList(); closeQuote();
      const head = line.split('|').slice(1, -1).map((c) => c.trim());
      out += '<table><thead><tr>' + head.map((h) => `<th>${inline(h)}</th>`).join('') + '</tr></thead><tbody>';
      inTable = true; i++;
      continue;
    }
    if (inTable && /^\|.*\|\s*$/.test(line)) {
      out += '<tr>' + line.split('|').slice(1, -1).map((c) => `<td>${inline(c.trim())}</td>`).join('') + '</tr>';
      continue;
    }
    closeTable();
    if (!line) { closeList(); closeQuote(); continue; }
    let m;
    if ((m = line.match(/^(#{1,6})\s+(.*)$/))) { closeList(); closeQuote(); out += `<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`; continue; }
    if (/^(---+|\*\*\*+)$/.test(line)) { closeList(); closeQuote(); out += '<hr>'; continue; }
    if (/^>\s?/.test(line)) {
      closeList();
      if (!inQuote) { out += '<blockquote>'; inQuote = true; }
      out += inline(line.replace(/^>\s?/, '')) + '<br>';
      continue;
    }
    closeQuote();
    if ((m = line.match(/^[-*+]\s+(.*)$/))) {
      if (!inList) { out += '<ul>'; inList = true; }
      out += `<li>${inline(m[1])}</li>`;
      continue;
    }
    if ((m = line.match(/^\d+[.)]\s+(.*)$/))) {
      if (!inList) { out += '<ul>'; inList = true; }
      out += `<li>${inline(m[1])}</li>`;
      continue;
    }
    closeList();
    out += `<p>${inline(line)}</p>`;
  }
  closeList(); closeQuote(); closeTable();
  return out;
}

/* ───────────── 高亮 ───────────── */
function highlight(text, terms) {
  let html = escapeHtml(text || '');
  if (!terms || !terms.length) return html;
  const uniq = [...new Set(terms.filter((t) => t && t.length >= 2))].sort((a, b) => b.length - a.length).slice(0, 12);
  for (const t of uniq) {
    const re = new RegExp(`(${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'g');
    html = html.replace(re, '<mark>$1</mark>');
  }
  return html;
}

/* ───────────── 初始化 ───────────── */
async function boot() {
  META = await (await fetch('/api/meta')).json();
  $('#brandSub').textContent =
    `${META.items} 条现成办法 · ${META.repos.length} 个项目 · 本地分词倒排检索`;
  renderChips();
  renderExamples();
  syncAiState();
  const q = new URLSearchParams(location.search).get('q');
  if (q) { $('#q').value = q; doSearch(q); }
}

function renderChips() {
  const box = $('#repoChips');
  box.innerHTML = '';
  const all = document.createElement('div');
  all.className = 'chip on';
  all.dataset.repo = 'all';
  all.innerHTML = `<span class="dot" style="background:#8b949e"></span>全部<span class="n">${META.items}</span>`;
  all.onclick = () => selectRepo('all');
  box.appendChild(all);
  META.repos.forEach((r) => {
    const c = document.createElement('div');
    c.className = 'chip';
    c.dataset.repo = r.key;
    c.innerHTML = `<span class="dot" style="background:${r.color}"></span>${r.name}<span class="n">${r.count}</span>`;
    c.onclick = () => selectRepo(r.key);
    box.appendChild(c);
  });
}

function selectRepo(key) {
  currentRepo = key;
  $$('#repoChips .chip').forEach((c) => c.classList.toggle('on', c.dataset.repo === key));
  if (lastQuery) doSearch(lastQuery);
}

function renderExamples() {
  const ex = [
    '工资被公司少发了怎么办', '被公司裁员了先做什么', '遇到刷单兼职怎么防',
    '同学一直让我帮忙写作业怎么办', '公司能查个人信息到哪一步', '清蒸鲈鱼怎么做',
    '每天熬夜对身体有什么影响', '借钱出去对方不还怎么办',
  ];
  const box = $('#examples');
  box.innerHTML = '<span style="font-size:12px;color:var(--fg3);align-self:center">试试：</span>';
  ex.forEach((e) => {
    const s = document.createElement('span');
    s.className = 'ex';
    s.textContent = e;
    s.onclick = () => { $('#q').value = e; doSearch(e); };
    box.appendChild(s);
  });
}

function syncAiState() {
  const el = $('#aiState');
  const ready = META.llm.ready;
  el.textContent = ready ? `已连接：${META.llm.model}` : '未配置（纯本地检索）';
  el.className = ready ? 'ok' : 'off';
  $('#aiToggle').disabled = !ready;
  if (!ready) $('#aiToggle').checked = false;
}

/* ───────────── 搜索（两步：本地先出，大模型后补） ───────────── */
let aiSeq = 0;

async function doSearch(query) {
  query = (query || '').trim();
  if (!query) return;
  lastQuery = query;
  const seq = ++aiSeq;
  const repo = currentRepo !== 'all' ? currentRepo : '';
  const limit = 8;

  const box = $('#result');
  box.innerHTML = '<div class="state busy"><div class="spinner"></div><div>正在本地检索…</div></div>';
  try {
    const u = new URL('/api/search', location.origin);
    u.searchParams.set('q', query);
    if (repo) u.searchParams.set('repo', repo);
    u.searchParams.set('limit', limit);
    const local = await (await fetch(u)).json();
    if (seq !== aiSeq) return;
    render(local, true);
  } catch (e) {
    box.innerHTML = `<div class="state none"><h3>出错了</h3><p>${escapeHtml(e.message)}</p></div>`;
    return;
  }

  if (!$('#aiToggle').checked) return;

  // 大模型链路（较慢，异步补上）
  const pending = document.createElement('div');
  pending.className = 'state busy';
  pending.id = 'aiPending';
  pending.innerHTML = '<div class="spinner"></div><div>正在用大模型核对「这本书里到底有没有这个办法」…</div>';
  $('#result').appendChild(pending);

  try {
    const r = await (await fetch('/api/answer', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ q: query, repo, limit }),
    })).json();
    if (seq !== aiSeq) return;
    render(r, false);
  } catch (e) {
    if (seq !== aiSeq) return;
    const p = document.getElementById('aiPending');
    if (p) p.innerHTML = `<div>大模型链路失败：${escapeHtml(String(e.message).slice(0, 120))}（下方仍是本地检索结果）</div>`;
  }
}

function render(res, isLocal) {
  const box = $('#result');
  box.innerHTML = '';
  const head = document.createElement('div');
  head.className = 'state';
  const secs = (res.tookMs / 1000).toFixed(2);
  const label = isLocal ? '本地关键词命中' : '大模型核对结果';
  head.innerHTML = res.empty
    ? '<h3>输入一个问题</h3><p>这六本书里都是「具体问题 → 具体办法」，换个说法描述你的处境，命中率更高。</p>'
    : `<h3>${res.found ? `找到 ${res.hits.length} 条相关办法` : '这几个项目里没有现成的解决办法'}</h3>
       <p>${label} · 用时 ${secs}s，匹配 ${res.terms.length} 个检索词${res.queries && res.queries.length > 1 ? `（已扩展到 ${res.queries.length} 个检索式）` : ''}。</p>`;
  box.appendChild(head);

  if (res.notes && res.notes.length) {
    const n = document.createElement('div');
    n.className = 'notes';
    n.innerHTML = res.notes.map((x) => `<span>· ${escapeHtml(x)}</span>`).join('');
    box.appendChild(n);
  }

  if (!res.found && !res.empty) {
    const st = document.createElement('div');
    st.className = 'state none';
    st.innerHTML = `<h3>没有找到现成的解决办法</h3>
      <p>这六个项目（${META.repos.map((r) => r.name).join('、')}）里没有覆盖你这个问题。</p>
      <p style="font-size:13px">换一种说法再试，或者把问题拆细一点（例如只问「第一步先做什么」）。</p>`;
    box.appendChild(st);
    if (res.suggestions && res.suggestions.length) {
      const t = document.createElement('div');
      t.className = 'suggest-title';
      t.textContent = '相近但不完全对得上的条目，仅供参考：';
      box.appendChild(t);
      res.suggestions.forEach((s, i) => box.appendChild(hitCard(s.item, { score: s.score, matched: [], rank: i + 1, muted: true })));
    }
    return;
  }

  if (res.answer) {
    const a = document.createElement('div');
    a.className = 'ai-answer';
    a.innerHTML = `<div class="badge">✦ 大模型作答（依据下方条目）</div><div class="md">${renderMd(res.answer)}</div>`;
    box.appendChild(a);
  }

  res.hits.forEach((h, i) => box.appendChild(hitCard(h.item, { ...h, rank: i + 1 })));
}

function hitCard(item, opt) {
  const el = document.createElement('article');
  el.className = 'hit';
  const terms = opt.matched || [];
  const meta = [];
  meta.push(`<span class="repo-tag" style="color:${item.repoColor}"><span class="dot"></span>${item.repoName}</span>`);
  if (item.chapterTitle) meta.push(`<span>${escapeHtml(item.chapterTitle)}</span>`);
  if (item.num) meta.push(`<span>第 ${escapeHtml(item.num)} 条</span>`);
  if (item.grade) meta.push(`<span>证据等级 ${escapeHtml(item.grade)}</span>`);

  el.innerHTML = `
    <div class="hit-head">
      <div class="hit-rank">${opt.rank || 1}</div>
      <div class="hit-main">
        <div class="hit-meta">${meta.join('')}</div>
        <h3>${highlight(item.title, terms)}</h3>
        ${item.summary ? `<p class="hit-summary">${highlight(item.summary, terms)}</p>` : ''}
        ${opt.aiReason ? `<p class="hit-reason">匹配理由：${escapeHtml(opt.aiReason)}</p>` : ''}
      </div>
    </div>
    <div class="hit-actions">
      <button class="btn ghost" data-act="toggle">展开全文</button>
      ${item.url ? `<a class="btn ghost" href="${item.url}" target="_blank" rel="noopener">查看原文</a>` : ''}
      ${item.file ? `<span class="hit-score">${opt.match !== undefined ? `匹配度 ${opt.match}% · ` : ''}${escapeHtml(item.file)}${item.line ? ':' + item.line : ''}</span>` : ''}
    </div>
    <div class="hit-body md" hidden>${renderMd(item.body || item.summary || '')}</div>`;

  const btn = el.querySelector('[data-act="toggle"]');
  const body = el.querySelector('.hit-body');
  btn.onclick = () => {
    const hidden = body.hasAttribute('hidden');
    if (hidden) body.removeAttribute('hidden'); else body.setAttribute('hidden', '');
    btn.textContent = hidden ? '收起' : '展开全文';
  };
  return el;
}

/* ───────────── 设置 ───────────── */
async function openSettings() {
  const s = await (await fetch('/api/settings')).json();
  const c = s.llm;
  $('#s_provider').value = c.provider || 'openai';
  $('#s_baseUrl').value = c.baseUrl || '';
  $('#s_apiKey').value = c.apiKey || '';
  $('#s_apiKey').placeholder = c.hasKey ? `已保存：${c.apiKey}` : 'sk-…';
  $('#s_model').value = c.model || '';
  $('#s_temperature').value = c.temperature ?? 0.2;
  $('#s_maxTokens').value = c.maxTokens ?? 2048;
  $('#s_timeoutMs').value = c.timeoutMs ?? 60000;
  $('#s_useRewrite').checked = c.useRewrite !== false;
  $('#s_useJudge').checked = c.useJudge !== false;
  $('#s_useAnswer').checked = c.useAnswer !== false;
  $('#s_noThinking').checked = c.noThinking !== false;
  $('#testResult').textContent = '';
  $('#settingsModal').hidden = false;
}

async function saveSettings() {
  const llm = {
    provider: $('#s_provider').value,
    baseUrl: $('#s_baseUrl').value.trim(),
    model: $('#s_model').value.trim(),
    temperature: parseFloat($('#s_temperature').value || '0.2'),
    maxTokens: parseInt($('#s_maxTokens').value || '2048', 10),
    timeoutMs: parseInt($('#s_timeoutMs').value || '60000', 10),
    useRewrite: $('#s_useRewrite').checked,
    useJudge: $('#s_useJudge').checked,
    useAnswer: $('#s_useAnswer').checked,
    noThinking: $('#s_noThinking').checked,
    enabled: true,
  };
  const key = $('#s_apiKey').value.trim();
  if (key && !key.includes('***')) llm.apiKey = key;
  const r = await (await fetch('/api/settings', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ llm }),
  })).json();
  if (r.ok) {
    $('#testResult').textContent = '已保存';
    $('#testResult').className = 'test-result ok';
    META = await (await fetch('/api/meta')).json();
    syncAiState();
    $('#s_apiKey').value = '';
    $('#s_apiKey').placeholder = `已保存：${r.llm.apiKey}`;
  }
}

/* ───────────── 事件 ───────────── */
$('#searchForm').addEventListener('submit', (e) => { e.preventDefault(); doSearch($('#q').value); });
$('#btnClear').onclick = () => { $('#q').value = ''; $('#q').focus(); };
$('#btnSettings').onclick = openSettings;
$('#btnCloseSettings').onclick = () => { $('#settingsModal').hidden = true; };
$('#settingsModal').addEventListener('click', (e) => { if (e.target.id === 'settingsModal') $('#settingsModal').hidden = true; });
$('#btnSaveSettings').onclick = saveSettings;
$('#btnTest').onclick = async () => {
  const el = $('#testResult');
  el.textContent = '测试中…'; el.className = 'test-result';
  await saveSettings();
  const r = await (await fetch('/api/test-llm', { method: 'POST' })).json();
  if (r.ok) { el.textContent = `连接正常（${r.ms}ms）：${r.reply}`; el.className = 'test-result ok'; }
  else { el.textContent = `连接失败：${r.error}`; el.className = 'test-result err'; }
};
$('#q').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSearch($('#q').value); } });

boot();
