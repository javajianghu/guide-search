'use strict';
/**
 * 检索引擎：BM25 自建倒排 + FTS5 trigram 兜底
 *
 * 「每次都要重新查吗？」——不用。索引在 build 阶段一次性落盘，
 * 运行时只做：词 → 倒排表 → BM25 打分（SQLite 走 term 索引，毫秒级）。
 */
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const { queryTokens, normalize } = require('./tokenize');

const DB_PATH = path.join(__dirname, '..', 'data', 'index.db');

const K1 = 1.2;
const B = 0.75;
// 低于该分数视为「没找到」
const MIN_SCORE = 2.2;
// 命中的查询词权重占比低于该值视为「没找到」
const MIN_COVERAGE = 0.18;

class Searcher {
  constructor(dbPath = DB_PATH) {
    if (!fs.existsSync(dbPath)) {
      throw new Error(`索引不存在：${dbPath}，请先运行 npm run build`);
    }
    this.db = new Database(dbPath, { readonly: true });
    this.db.pragma('journal_mode = WAL');
    const meta = {};
    for (const row of this.db.prepare('SELECT key,value FROM meta').all()) meta[row.key] = row.value;
    this.meta = meta;
    this.N = Number(meta.items || 0);
    this.avgdl = Number(meta.avgdl || 1);
    this.stPost = this.db.prepare('SELECT item_id, tf FROM postings WHERE term = ?');
    this.stItem = this.db.prepare('SELECT * FROM items WHERE iid = ?');
    this.stItemById = this.db.prepare('SELECT * FROM items WHERE id = ?');
    this.stRepoCount = this.db.prepare('SELECT repo, COUNT(*) c FROM items GROUP BY repo');
    this.stFts = this.db.prepare("SELECT id, bm25(items_fts) s FROM items_fts WHERE items_fts MATCH ? ORDER BY s LIMIT 60");
  }

  repoStats() {
    const rows = this.stRepoCount.all();
    const map = {};
    for (const r of rows) map[r.repo] = r.c;
    return map;
  }

  /** 精确子串兜底：FTS5 trigram */
  ftsSearch(q, limit = 30) {
    if (!q || q.length < 3) return [];
    const norm = normalize(q);
    const phrase = `"${norm.replace(/"/g, '""')}"`;
    try {
      return this.stFts.all(phrase).slice(0, limit);
    } catch {
      return [];
    }
  }

  /**
   * 主检索
   * @returns {{hits:Array, terms:Array, coverage:number, tookMs:number, fts:Array}}
   */
  search(query, opts = {}) {
    const t0 = Date.now();
    const limit = opts.limit || 8;
    const repoFilter = opts.repo && opts.repo !== 'all' ? opts.repo : null;
    const tokens = queryTokens(query);
    if (!tokens.length) {
      return { hits: [], terms: [], coverage: 0, tookMs: Date.now() - t0, fts: [] };
    }

    const scores = new Map(); // iid -> {score, matched:Set}
    let totalWeight = 0;
    const matchedWeight = new Map();

    for (const { term, weight, kind } of tokens) {
      totalWeight += weight;
      const rows = this.stPost.all(term);
      if (!rows.length) continue;
      const df = rows.length;
      const idf = Math.log(1 + (this.N - df + 0.5) / (df + 0.5));
      for (const r of rows) {
        const doc = this.itemCache(r.item_id);
        if (!doc) continue;
        if (repoFilter && doc.repo !== repoFilter) continue;
        const denom = r.tf + K1 * (1 - B + B * (doc.len / this.avgdl));
        const s = idf * (r.tf * (K1 + 1)) / denom * weight;
        let e = scores.get(r.item_id);
        if (!e) { e = { score: 0, matched: new Set() }; scores.set(r.item_id, e); }
        e.score += s;
        if (kind !== 'bigram') e.matched.add(term);
        matchedWeight.set(r.item_id, (matchedWeight.get(r.item_id) || 0) + weight);
      }
    }

    // FTS5 精确子串命中也并进来（数字/术语）
    const ftsHits = this.ftsSearch(query, 40);
    const ftsIds = new Map();
    for (const f of ftsHits) {
      const row = this.stItemById.get(f.id);
      if (!row) continue;
      if (repoFilter && row.repo !== repoFilter) continue;
      ftsIds.set(row.iid, f);
    }

    // 取候选条目
    const cands = [...scores.keys()];
    const hits = [];
    for (const iid of cands) {
      const doc = this.itemCache(iid);
      if (!doc) continue;
      const e = scores.get(iid);
      const cov = (matchedWeight.get(iid) || 0) / Math.max(totalWeight, 0.001);
      const ftsBonus = ftsIds.has(iid) ? 1.5 + Math.min(3, ftsIds.get(iid).s * -0.15) : 0;
      hits.push({
        iid,
        score: e.score + ftsBonus,
        bm25: e.score,
        coverage: cov,
        matched: [...e.matched],
        item: this.toItem(doc),
      });
    }
    hits.sort((a, b) => b.score - a.score);
    const top = hits.slice(0, limit);

    const maxScore = top.length ? top[0].score : 0;
    for (const h of top) h.rel = maxScore > 0 ? h.score / maxScore : 0;

    return {
      hits: top,
      terms: tokens.map((t) => t.term),
      coverage: top.length ? top[0].coverage : 0,
      tookMs: Date.now() - t0,
      ftsCount: ftsIds.size,
    };
  }

  /** 判定「有答案 / 没答案」 */
  judge(result, opts = {}) {
    if (!result.hits.length) return { found: false, reason: 'empty' };
    const top = result.hits[0];
    if (top.bm25 < MIN_SCORE && top.coverage < MIN_COVERAGE) {
      return { found: false, reason: 'low-score', best: top };
    }
    if (top.coverage < MIN_COVERAGE && top.rel < 0.6) {
      return { found: false, reason: 'low-coverage', best: top };
    }
    return { found: true, best: top };
  }

  itemCache(iid) {
    if (!this._cache) this._cache = new Map();
    let it = this._cache.get(iid);
    if (it === undefined) {
      it = this.stItem.get(iid);
      this._cache.set(iid, it || null);
    }
    return it;
  }

  toItem(row) {
    return {
      id: row.id,
      repo: row.repo,
      repoName: row.repo_name,
      repoShort: row.repo_short,
      repoColor: row.repo_color,
      num: row.num,
      chapter: row.chapter,
      chapterTitle: row.chapter_title,
      title: row.title,
      summary: row.summary,
      body: row.body,
      fields: safeParse(row.fields),
      tags: safeParse(row.tags),
      grade: row.grade,
      url: row.url,
      file: row.file,
      line: row.line,
    };
  }

  getById(id) {
    const row = this.stItemById.get(id);
    return row ? this.toItem(row) : null;
  }
}

function safeParse(s) {
  try { return JSON.parse(s || '{}'); } catch { return {}; }
}

module.exports = { Searcher, MIN_SCORE, MIN_COVERAGE, K1, B };
