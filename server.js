'use strict';
/**
 * 服务端
 *
 * 两个检索入口，前端分两步用：
 *   GET  /api/search   —— 只跑本地 BM25，30ms 内出结果（永远可用）
 *   POST /api/answer   —— 跑完整的大模型链路（改写 → 判定/重排 → 组织答案），较慢，异步补上
 *
 * 完整链路：
 *   用户问题
 *     → （可选）大模型改写成多个检索式
 *     → 本地 BM25 倒排检索（jieba 分词 + bigram）
 *     → （可选）大模型判定「这些条目里到底有没有能回答的」+ 重排
 *     → （可选）大模型把命中条目组织成中文答案（带出处）
 *     → 没命中就明确说「这几个项目里没有现成的解决办法」
 */
const path = require('path');
const express = require('express');
const { Searcher } = require('./lib/search');
const { LLM, loadConfig, saveConfig } = require('./lib/llm');
const { REPO_META } = require('./lib/parsers');

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 5173;
const searcher = new Searcher();
let config = loadConfig();
const llm = new LLM(config.llm);

const REPO_LIST = Object.entries(REPO_META).map(([key, m]) => ({
  key, name: m.name, short: m.short, color: m.color, desc: m.desc, url: m.repoUrl,
  count: searcher.repoStats()[key] || 0,
}));

/* ───────────────────── 本地检索 ───────────────────── */

function localSearch(q, repo, limit) {
  const res = searcher.search(q, { limit, repo });
  const verdict = searcher.judge(res);
  const maxScore = res.hits.length ? res.hits[0].score : 0;
  for (const h of res.hits) h.rel = maxScore > 0 ? h.score / maxScore : 0;
  return {
    query: q,
    found: verdict.found,
    reason: verdict.reason,
    hits: res.hits.map((h) => packHit(h)),
    suggestions: verdict.found ? [] : res.hits.slice(0, 3).map((h) => packHit(h)),
    terms: res.terms,
    tookMs: res.tookMs,
    notes: [],
  };
}

function packHit(h) {
  return {
    score: Number(h.score.toFixed(3)),
    rel: Number((h.rel || 0).toFixed(3)),
    match: Math.round((h.rel || 0) * 100),
    coverage: Number((h.coverage || 0).toFixed(3)),
    matched: h.matched || [],
    aiReason: h.aiReason || '',
    item: h.item,
  };
}

app.get('/api/meta', (req, res) => {
  res.json({
    repos: REPO_LIST,
    items: searcher.N,
    terms: Number(searcher.meta.terms || 0),
    builtAt: searcher.meta.built_at,
    llm: {
      ready: llm.ready,
      provider: config.llm.provider,
      model: config.llm.model,
      baseUrl: config.llm.baseUrl,
      maskedKey: llm.maskedKey,
      useRewrite: config.llm.useRewrite,
      useJudge: config.llm.useJudge,
      useAnswer: config.llm.useAnswer,
      noThinking: config.llm.noThinking,
    },
  });
});

app.get('/api/search', (req, res) => {
  const q = String(req.query.q || '').trim();
  const repo = req.query.repo && req.query.repo !== 'all' ? String(req.query.repo) : null;
  const limit = Math.min(20, Math.max(1, parseInt(req.query.limit || '8', 10)));
  if (!q) return res.json({ query: '', empty: true, found: false, hits: [], suggestions: [], terms: [], tookMs: 0 });
  const r = localSearch(q, repo, limit);
  r.notes.push(llm.ready ? '本地关键词结果（可在顶部开启大模型做精确判定）' : '未配置大模型：纯本地关键词匹配');
  res.json(r);
});

/* ───────────────────── 大模型完整链路 ───────────────────── */

app.post('/api/answer', async (req, res) => {
  const q = String(req.body?.q || '').trim();
  const repo = req.body?.repo && req.body.repo !== 'all' ? String(req.body.repo) : null;
  const limit = Math.min(12, Math.max(1, parseInt(req.body?.limit || '5', 10)));
  if (!q) return res.json({ query: '', empty: true, found: false, hits: [], answer: null, notes: [], tookMs: 0 });
  if (!llm.ready) {
    const r = localSearch(q, repo, limit);
    r.notes.push('大模型未配置，已退回纯本地检索');
    r.answer = null;
    return res.json(r);
  }

  const started = Date.now();
  const notes = [];
  const queries = [q];

  // 1) 首轮检索 与 查询改写 并行；首轮已经很确定时跳过改写省一次模型调用
  const firstPass = searcher.search(q, { limit: Math.max(10, limit * 2), repo });
  const confident = firstPass.hits.length > 0 && firstPass.hits[0].score >= 18 && firstPass.hits[0].rel >= 0.9;
  const extra = (config.llm.useRewrite && !confident)
    ? await llm.rewrite(q, REPO_LIST.map((r) => r.name)).catch((e) => {
      notes.push(`查询改写失败（${String(e.message).slice(0, 120)}），已用原问题检索`);
      return [];
    })
    : [];
  let result = firstPass;
  if (confident) notes.push('首轮命中很确定，已跳过查询改写');
  if (extra && extra.length) {
    for (const e of extra) {
      if (!e || e === q) continue;
      queries.push(e);
      const r2 = searcher.search(e, { limit: 8, repo });
      for (const h of r2.hits) {
        const exist = result.hits.find((x) => x.iid === h.iid);
        if (exist) { exist.score += h.score * 0.5; exist.rel = 0; }
        else result.hits.push(h);
      }
    }
    notes.push(`已用大模型扩展 ${extra.length} 个检索式`);
  }
  result.hits.sort((a, b) => b.score - a.score);
  const maxScore = result.hits.length ? result.hits[0].score : 0;
  for (const h of result.hits) h.rel = maxScore > 0 ? h.score / maxScore : 0;

  const candidates = result.hits.slice(0, 10);
  let finalHits = candidates.slice(0, limit);
  let answer = null;
  let found = false;

  // 2) 判定「有没有能回答的」+ 重排
  if (config.llm.useJudge && candidates.length) {
    try {
      const verdict = await llm.judge(q, candidates.map((h) => h.item));
      if (verdict.answerable) {
        found = true;
        finalHits = verdict.selected.map((s) => {
          const h = candidates[s.i];
          h.aiReason = s.reason || '';
          return h;
        });
        notes.push(`大模型从 ${candidates.length} 个候选里确认 ${finalHits.length} 条能回答`);
      } else {
        found = false;
        notes.push('大模型判定：候选条目都不能回答这个问题');
        finalHits = candidates.slice(0, 3);
      }
    } catch (e) {
      notes.push(`大模型判定失败（${String(e.message).slice(0, 120)}），已退回纯本地检索`);
      const j = searcher.judge(result);
      found = j.found;
      finalHits = candidates.slice(0, limit);
    }
  } else {
    const j = searcher.judge(result);
    found = j.found;
    finalHits = candidates.slice(0, limit);
  }

  // 3) 组织答案
  if (found && config.llm.useAnswer && finalHits.length) {
    try {
      answer = await llm.compose(
        q,
        finalHits.map((h) => h.item),
        finalHits.map((h) => h.aiReason),
      );
    } catch (e) {
      notes.push(`答案生成失败（${String(e.message).slice(0, 120)}），已返回原始条目`);
    }
  }

  res.json({
    query: q,
    queries,
    found,
    answer,
    hits: finalHits.map(packHit),
    suggestions: found ? [] : candidates.slice(0, 3).map(packHit),
    terms: result.terms,
    notes,
    tookMs: Date.now() - started,
  });
});

/* ───────────────────── 条目 / 设置 ───────────────────── */

app.get('/api/item', (req, res) => {
  const id = String(req.query.id || '');
  const item = searcher.getById(id);
  if (!item) return res.status(404).json({ error: '条目不存在' });
  res.json(item);
});

app.get('/api/settings', (req, res) => {
  res.json({
    llm: {
      ...config.llm,
      apiKey: llm.maskedKey,
      hasKey: Boolean(config.llm.apiKey),
      ready: llm.ready,
    },
  });
});

app.post('/api/settings', (req, res) => {
  const incoming = req.body?.llm || {};
  const next = { ...config.llm };
  const keys = ['provider', 'baseUrl', 'model', 'temperature', 'maxTokens', 'timeoutMs',
    'useRewrite', 'useJudge', 'useAnswer', 'enabled', 'noThinking'];
  for (const k of keys) {
    if (incoming[k] !== undefined) next[k] = incoming[k];
  }
  if (typeof incoming.apiKey === 'string' && incoming.apiKey && !incoming.apiKey.includes('***')) {
    next.apiKey = incoming.apiKey;
  }
  config.llm = next;
  saveConfig(config);
  llm.cfg = config.llm;
  res.json({ ok: true, llm: { ...config.llm, apiKey: llm.maskedKey, hasKey: Boolean(config.llm.apiKey), ready: llm.ready } });
});

app.post('/api/test-llm', async (req, res) => {
  if (!llm.ready) return res.status(400).json({ ok: false, error: '请先填写 API Key、Base URL 和模型名' });
  try {
    const t0 = Date.now();
    const out = await llm.chat([
      { role: 'system', content: '你是连通性测试助手，只回复四个字：连接正常' },
      { role: 'user', content: '测试' },
    ], { maxTokens: 64, temperature: 0 });
    res.json({ ok: true, reply: out.slice(0, 100), ms: Date.now() - t0 });
  } catch (e) {
    res.json({ ok: false, error: String(e.message).slice(0, 200) });
  }
});

app.listen(PORT, () => {
  console.log('\n  指南问答已启动： http://localhost:' + PORT);
  console.log('  条目 ' + searcher.N + ' 条，词条 ' + searcher.meta.terms + ' 个，构建于 ' + searcher.meta.built_at);
  console.log('  大模型：' + (llm.ready ? `已配置（${config.llm.provider} / ${config.llm.model}）` : '未配置（纯本地检索）') + '\n');
});
