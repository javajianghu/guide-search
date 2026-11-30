'use strict';
/**
 * 构建索引：六个仓库正文 → SQLite
 *
 * 表结构：
 *   items(iid PK, id UNIQUE, ...)   —— 条目元数据 + 正文
 *   postings(term, item_id INT, tf) —— 自建 BM25 倒排索引（jieba 词 + CJK bigram + 数字/字母）
 *   items_fts (FTS5 trigram)        —— 精确子串兜底（96110 / 12333 / 20% 这类硬信息）
 *   meta(key, value)                —— 构建时间、条目数、平均长度
 *
 * 只在内容变更时跑一次（npm run build）；运行时只查不建。
 */
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const { parseAll } = require('../lib/parsers');
const { tokenize } = require('../lib/tokenize');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const DB_PATH = path.join(DATA_DIR, 'index.db');

// 各字段在检索里的权重
const FIELD_WEIGHTS = {
  title: 4.0,
  tags: 3.0,
  chapterTitle: 2.0,
  summary: 3.0,
  body: 1.0,
};

function fieldTexts(item) {
  return {
    title: item.title || '',
    tags: (item.tags || []).join(' '),
    chapterTitle: `${item.chapterTitle || ''} ${item.chapter || ''}`,
    summary: item.summary || '',
    body: item.body || '',
  };
}

function main() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  for (const f of [DB_PATH, `${DB_PATH}-wal`, `${DB_PATH}-shm`]) {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }

  console.log('› 解析仓库…');
  const items = parseAll();
  console.log(`  共 ${items.length} 条`);

  const db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.exec(`
    CREATE TABLE items (
      iid INTEGER PRIMARY KEY,
      id TEXT UNIQUE,
      repo TEXT, repo_name TEXT, repo_short TEXT, repo_color TEXT,
      num TEXT, chapter TEXT, chapter_title TEXT,
      title TEXT, summary TEXT, body TEXT,
      fields TEXT, tags TEXT, grade TEXT, url TEXT, file TEXT, line INTEGER,
      len REAL, length INTEGER
    );
    CREATE TABLE postings (
      term TEXT, item_id INTEGER, tf REAL
    );
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
  `);

  const insertItem = db.prepare(`INSERT INTO items
    (id,repo,repo_name,repo_short,repo_color,num,chapter,chapter_title,title,summary,body,fields,tags,grade,url,file,line,len,length)
    VALUES (@id,@repo,@repo_name,@repo_short,@repo_color,@num,@chapter,@chapter_title,@title,@summary,@body,@fields,@tags,@grade,@url,@file,@line,@len,@length)`);

  const postMap = new Map(); // term -> Map(iid -> tf)
  let totalLen = 0;

  const tx = db.transaction(() => {
    for (const it of items) {
      const iid = Number(insertItem.run({
        id: it.id, repo: it.repo, repo_name: it.repoName, repo_short: it.repoShort,
        repo_color: it.repoColor, num: it.num || '', chapter: it.chapter || '',
        chapter_title: it.chapterTitle || '', title: it.title || '', summary: it.summary || '',
        body: it.body || '', fields: JSON.stringify(it.fields || {}), tags: JSON.stringify(it.tags || []),
        grade: it.grade || '', url: it.url || '', file: it.file || '', line: it.line || 0,
        len: 0, length: it.body ? it.body.length : 0,
      }).lastInsertRowid);

      const ft = fieldTexts(it);
      const tfMap = new Map();
      let len = 0;
      for (const [field, text] of Object.entries(ft)) {
        if (!text) continue;
        const w = FIELD_WEIGHTS[field];
        for (const { term, weight } of tokenize(text)) {
          tfMap.set(term, (tfMap.get(term) || 0) + weight * w);
          len += weight * w;
        }
      }
      totalLen += len;
      db.prepare('UPDATE items SET len=? WHERE iid=?').run(len, iid);
      for (const [term, tf] of tfMap) {
        if (!postMap.has(term)) postMap.set(term, new Map());
        postMap.get(term).set(iid, tf);
      }
    }
  });
  tx();

  console.log(`› 写入倒排索引（${postMap.size} 个词条）…`);
  const insertPost = db.prepare('INSERT INTO postings (term,item_id,tf) VALUES (?,?,?)');
  const ptx = db.transaction(() => {
    for (const [term, m] of postMap) {
      for (const [iid, tf] of m) insertPost.run(term, iid, tf);
    }
  });
  ptx();
  db.exec('CREATE INDEX idx_postings_term ON postings(term)');
  db.exec('CREATE INDEX idx_items_repo ON items(repo)');

  console.log('› 建立 FTS5 子串索引…');
  try {
    db.exec("CREATE VIRTUAL TABLE items_fts USING fts5(id UNINDEXED, title, summary, body, tokenize='trigram')");
    const ins = db.prepare('INSERT INTO items_fts (id,title,summary,body) VALUES (?,?,?,?)');
    const ftx = db.transaction(() => {
      for (const it of items) ins.run(it.id, it.title || '', it.summary || '', (it.body || '').slice(0, 4000));
    });
    ftx();
  } catch (e) {
    console.warn('  (FTS5 trigram 不可用，跳过)：', e.message);
  }

  const avgdl = totalLen / Math.max(1, items.length);
  const meta = {
    built_at: new Date().toISOString(),
    items: String(items.length),
    terms: String(postMap.size),
    avgdl: String(avgdl),
    repos: JSON.stringify([...new Set(items.map((i) => i.repo))]),
  };
  const insMeta = db.prepare('INSERT OR REPLACE INTO meta (key,value) VALUES (?,?)');
  for (const [k, v] of Object.entries(meta)) insMeta.run(k, v);

  const stat = {};
  for (const it of items) stat[it.repo] = (stat[it.repo] || 0) + 1;
  console.log('› 完成：');
  for (const [k, v] of Object.entries(stat)) console.log(`   ${k}: ${v}`);
  console.log(`   数据库 ${DB_PATH} (${(fs.statSync(DB_PATH).size / 1048576).toFixed(1)} MB)`);
  db.close();
}

main();
