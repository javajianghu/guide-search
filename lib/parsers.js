'use strict';
/**
 * 六个仓库 → 统一条目结构
 *
 * 统一条目：
 * {
 *   id, repo, repoName, repoUrl, branch,
 *   chapter, chapterTitle,   // 所在章节
 *   num, title,              // 条号 + 标题（标题本身即是「问题」）
 *   summary,                 // 一句话结论（给人看）
 *   body,                    // 原始 markdown 正文
 *   fields,                  // 结构化字段
 *   tags,                    // 标签
 *   grade,                   // 证据等级 / 实用等级
 *   url, file, line          // 溯源
 * }
 */
const fs = require('fs');
const path = require('path');

const REPOS_DIR = path.join(__dirname, '..', 'repos');

// ───────────────────────────── 通用小工具 ─────────────────────────────

function readText(p) {
  return fs.readFileSync(p, 'utf8');
}

/**
 * 仓库内相对路径（相对于仓库根，而不是相对于 repos/ 目录）
 *
 * repos/<仓库名>/xxx 里的文件在 GitHub 上的路径是 xxx，
 * 不能把 <仓库名>/ 也拼进 URL，否则会变成
 *   https://github.com/owner/repo/blob/main/repo/xxx  （404）
 */
function repoRel(key, file) {
  return path.relative(path.join(REPOS_DIR, key), file).split(path.sep).join('/');
}

function listFiles(dir, filter) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const st = fs.statSync(full);
    if (st.isDirectory()) out.push(...listFiles(full, filter));
    else if (!filter || filter(full)) out.push(full);
  }
  return out;
}

/** 按 markdown 标题层级切段 */
function splitByHeading(md, level) {
  const re = new RegExp('^' + '#'.repeat(level) + '\\s+(.*)$');
  const out = [];
  let cur = null;
  let startLine = 0;
  md.split('\n').forEach((line, i) => {
    const m = line.match(re);
    if (m) {
      if (cur) { cur.endLine = i; out.push(cur); }
      cur = { title: m[1].trim(), lines: [], startLine: i + 1 };
    } else if (cur) cur.lines.push(line);
  });
  if (cur) { cur.endLine = md.split('\n').length; out.push(cur); }
  return out;
}

/** 「# 8. 别把自己搭进去：法律与财产安全」 → {num:'8', title:'别把自己搭进去：法律与财产安全'} */
function parseNumTitle(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/^(\d+(?:\.\d+)*)[.、．]?\s*(.*)$/);
  if (m) return { num: m[1], title: m[2].trim() || s };
  return { num: '', title: s };
}

/** 把 "- 成本：不花钱。..." 解析成字段表，支持续行 */
function parseFields(body) {
  const fields = {};
  let cur = null;
  const re = /^[-*]\s*\*{0,2}([^：:*]{1,14})\*{0,2}\s*[:：]\s*(.*)$/;
  for (const raw of String(body || '').split('\n')) {
    const line = raw.trim();
    const m = line.match(re);
    if (m) {
      cur = m[1].trim();
      if (fields[cur] === undefined) fields[cur] = m[2].trim();
      else fields[cur] += '\n' + m[2].trim();
    } else if (cur && line) {
      fields[cur] += '\n' + line;
    }
  }
  return fields;
}

/** 提取 <!-- 成本标签: 钱=0 时间=少 ... --> / <!-- 标签: 场景=校园 ... --> */
function parseComments(body) {
  const tags = [];
  const re = /<!--\s*([^>]*?)\s*-->/g;
  let m;
  while ((m = re.exec(String(body || '')))) {
    const inner = m[1];
    const v = inner.replace(/^(成本标签|标签|成本|标签)\s*[:：]\s*/, '');
    v.split(/[\s,，、|]+/).forEach((t) => {
      const t2 = t.trim();
      if (t2) tags.push(t2);
    });
  }
  return tags;
}

function stripMd(s) {
  return String(s || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/[*_>~|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function firstSentence(s, n = 2) {
  const t = stripMd(s);
  const parts = t.split(/(?<=[。！？.!?])\s*/).filter(Boolean);
  return parts.slice(0, n).join('').slice(0, 400);
}

function githubUrl(repo, branch, file, line) {
  const f = encodeURI(file).replace(/%2F/g, '/');
  return `https://github.com/${repo}/blob/${branch}/${f}#L${line}`;
}

// ───────────────────────────── 仓库元信息 ─────────────────────────────

const REPO_META = {
  HowToLiveBetter: {
    repo: 'eternity4719/HowToLiveBetter', branch: 'main', name: '高性价比人生指南',
    short: '人生', color: '#3fb950', desc: '长寿防病、省钱理财、法律红线、医保社保、创业合规',
  },
  HowToGetAlong: {
    repo: 'kkk-bot/HowToGetAlong', branch: 'main', name: '人情世故指南',
    short: '人情', color: '#58a6ff', desc: '校园、职场、求人、拒绝、金钱、礼节与冲突',
  },
  'how-to-make-work-pay': {
    repo: 'goodseafly/how-to-make-work-pay', branch: 'main', name: '高性价比职场指南',
    short: '职场', color: '#d29922', desc: '工资、加班费、年假、社保、工伤、被裁与自保',
  },
  HowToAvoidScams: {
    repo: 'QERSSD/HowToAvoidScams', branch: 'main', name: '人间防骗指南',
    short: '防骗', color: '#f85149', desc: '刷单、杀猪盘、AI 换脸、养老诈骗等 16 类骗局拆解',
  },
  HowToCook: {
    repo: 'Anduin2017/HowToCook', branch: 'master', name: '程序员做饭指南',
    short: '做饭', color: '#db61a2', desc: '家常菜谱、厨房技巧与食材处理',
  },
  HowToLiveLonger: {
    repo: 'geekan/HowToLiveLonger', branch: 'main', name: '程序员延寿指南',
    short: '延寿', color: '#a371f7', desc: '饮食、运动、睡眠等 64 项循证研究综述',
  },
};

function baseItem(key, extra) {
  const m = REPO_META[key];
  return Object.assign({
    id: '', repo: key, repoName: m.name, repoShort: m.short, repoColor: m.color,
    repoUrl: `https://github.com/${m.repo}`, branch: m.branch,
    chapter: '', chapterTitle: '', num: '', title: '', summary: '', body: '',
    fields: {}, tags: [], grade: '', url: '', file: '', line: 0,
  }, extra);
}

// ───────────────────────── 1. 人生指南 / 职场指南 / 人情世故 ─────────────────────────

/** 结构相同：book/*.md，一章一文件，条目为 ### N. 标题 */
function parseBookStyle(key, dir, opts) {
  const items = [];
  const dirFull = path.join(REPOS_DIR, dir);
  for (const file of listFiles(dirFull, (f) => f.endsWith('.md'))) {
    const rel = repoRel(key, file);
    const md = readText(file);
    const lines = md.split('\n');
    const h1 = lines.find((l) => /^#\s+/.test(l)) || '';
    const chapter = parseNumTitle(h1.replace(/^#\s+/, ''));
    const sections = splitByHeading(md, 3);
    sections.forEach((sec, idx) => {
      const nt = parseNumTitle(sec.title);
      const body = sec.lines.join('\n').trim();
      if (!body) return;
      const fields = parseFields(body);
      const tags = parseComments(body);
      const item = baseItem(key, {
        id: `${key}:${rel}:${sec.startLine}`,
        chapter: chapter.num, chapterTitle: chapter.title,
        num: nt.num, title: nt.title,
        body,
        fields, tags,
        url: githubUrl(REPO_META[key].repo, REPO_META[key].branch, rel, sec.startLine),
        file: rel, line: sec.startLine,
      });
      items.push(opts.decorate(item));
    });
  }
  return items;
}

/** 人生指南 / 职场指南：成本 / 说人话 / 收益 / 证据等级 / 来源 / 备注 */
const decorateCostBenefit = (item) => {
  const f = item.fields;
  item.summary = firstSentence(f['说人话'] || f['先做什么'] || '', 2);
  item.grade = f['证据等级'] || '';
  item.cost = f['成本'] || '';
  item.gain = f['收益'] || '';
  item.evidence = f['来源'] || '';
  item.note = f['备注'] || '';
  return item;
};

/** 人情世故：情况 / 判断 / 先做什么 / 可以怎么说 / 花掉什么 / 换回什么 */
const decorateSocial = (item) => {
  const f = item.fields;
  const action = f['先做什么'] || '';
  const say = f['可以怎么说'] || '';
  item.summary = [firstSentence(action, 1), firstSentence(say, 1)].filter(Boolean).join(' ').slice(0, 400);
  item.situation = f['遇到的情况'] || '';
  item.judgement = f['判断关键'] || '';
  item.action = action;
  item.say = say;
  item.cost = f['花掉什么'] || '';
  item.gain = f['可能换回什么'] || '';
  item.evidence = f['依据'] || '';
  item.related = f['相关条目'] || '';
  item.grade = '';
  return item;
};

// ───────────────────────────── 2. 防骗指南 ─────────────────────────────

const SCAM_MARKERS = [
  ['💡', '套路拆解'], ['⚠️', '真相拆解'], ['❌', '风险提醒'], ['🛡️', '怎么防'],
  ['✅', '怎么防'], ['⚖️', '法律风险'], ['⛔', '醒脑总结'], ['🔓', '隐私风险'],
  ['⛓️', '刑责风险'], ['💸', '损失类型'], ['👴', '目标人群'], ['🎯', '目标人群'],
];

function parseScams() {
  const key = 'HowToAvoidScams';
  const items = [];
  const dirFull = path.join(REPOS_DIR, key, 'book');
  for (const file of listFiles(dirFull, (f) => f.endsWith('.md'))) {
    const rel = repoRel(key, file);
    const md = readText(file);
    const lines = md.split('\n');
    const h1 = (lines.find((l) => /^#\s+/.test(l)) || '').replace(/^#\s+/, '');
    const sections = splitByHeading(md, 2);
    sections.forEach((sec, idx) => {
      const nt = parseNumTitle(sec.title);
      const body = sec.lines.join('\n').trim();
      if (!body) return;
      const blines = body.split('\n');
      // 标签行：连续的 `xxx` 反引号
      const tags = [];
      const tagRe = /`([^`]+)`/g;
      let m;
      while ((m = tagRe.exec(blines[0] || ''))) tags.push(m[1].trim());
      // 引言：标签行之后、第一个 > 引用块之前
      let i = 1;
      while (i < blines.length && !blines[i].trim()) i++;
      const lead = [];
      while (i < blines.length && !blines[i].startsWith('>')) { lead.push(blines[i]); i++; }
      // 按 emoji 标记分段
      const sectionsMap = {};
      let curKey = null;
      const cases = [];
      let inCases = false;
      const hashtags = [];
      for (; i < blines.length; i++) {
        const line = blines[i];
        if (/^\*\*📰\s*相关案例/.test(line.trim())) { inCases = true; continue; }
        if (/^话题标签[:：]/.test(line.trim())) {
          hashtags.push(...line.replace(/^话题标签[:：]/, '').trim().split(/\s+/).map((s) => s.replace(/^#/, '')).filter(Boolean));
          continue;
        }
        if (inCases) {
          const c = line.match(/^\s*[-*]\s*\[([^\]]+)\]\(([^)]+)\)/);
          if (c) cases.push({ title: c[1], url: c[2] });
          continue;
        }
        const marker = SCAM_MARKERS.find(([em]) => line.includes(em));
        if (marker && line.trim().startsWith('>')) {
          curKey = marker[1];
          if (!sectionsMap[curKey]) sectionsMap[curKey] = '';
          sectionsMap[curKey] += line.replace(/^>\s?/, '').trim() + '\n';
          continue;
        }
        if (curKey) sectionsMap[curKey] += line.trim() + '\n';
      }
      const summary = [firstSentence(lead.join('\n'), 2), firstSentence(sectionsMap['醒脑总结'] || '', 1)]
        .filter(Boolean).join(' ').slice(0, 400);
      const item = baseItem(key, {
        id: `${key}:${rel}:${sec.startLine}`,
        chapter: nt.num, chapterTitle: h1,
        num: nt.num, title: nt.title,
        body, tags: [...tags, ...hashtags],
        summary,
        fields: Object.assign({}, sectionsMap, { 导语: lead.join('\n').trim(), 案例: cases }),
        cases,
        url: githubUrl(REPO_META[key].repo, REPO_META[key].branch, rel, sec.startLine),
        file: rel, line: sec.startLine,
      });
      items.push(item);
    });
  }
  // 长文
  const docsDir = path.join(REPOS_DIR, key, 'docs');
  for (const file of listFiles(docsDir, (f) => f.endsWith('.md') && f.includes('长文'))) {
    const rel = repoRel(key, file);
    const md = readText(file);
    const h1 = (md.match(/^#\s+(.*)$/m) || [, path.basename(file, '.md')])[1];
    const item = baseItem(key, {
      id: `${key}:doc:${path.basename(file)}`,
      chapter: '长文', chapterTitle: '长文',
      title: h1, num: '',
      body: md.replace(/^#\s+.*$/m, '').trim(),
      summary: firstSentence(md, 2),
      fields: {},
      tags: ['长文'],
      url: githubUrl(REPO_META[key].repo, REPO_META[key].branch, rel, 1),
      file: rel, line: 1,
    });
    items.push(item);
  }
  return items;
}

// ───────────────────────────── 3. 做饭指南 ─────────────────────────────

const COOK_CATS = {
  aquatic: '水产', breakfast: '早餐', condiment: '调味', dessert: '甜点', drink: '饮品',
  meat_dish: '荤菜', 'semi-finished': '半成品', soup: '汤羹', staple: '主食', template: '模板',
};

function parseCook() {
  const key = 'HowToCook';
  const items = [];
  const root = path.join(REPOS_DIR, key);
  const files = listFiles(root, (f) => f.endsWith('.md') && !f.includes('/.github/'));
  for (const file of files) {
    const rel = repoRel(key, file);
    const md = readText(file);
    const isDish = rel.startsWith('dishes/');
    const lines = md.split('\n');
    const h1i = lines.findIndex((l) => /^#\s+/.test(l));
    if (h1i < 0) continue;
    const title = lines[h1i].replace(/^#\s+/, '').trim();
    const after = lines.slice(h1i + 1);
    const firstH2 = after.findIndex((l) => /^##\s+/.test(l));
    const descBlock = (firstH2 < 0 ? after : after.slice(0, firstH2)).join('\n').trim();
    const fields = {};
    const secs = splitByHeading(md, 2);
    for (const s of secs) {
      const st = s.title.trim();
      const key2 = st.replace(/^#+\s*/, '').trim();
      fields[key2] = s.lines.join('\n').trim();
    }
    const difficulty = (descBlock.match(/预估烹饪难度[:：]\s*([^\n]+)/) || [])[1] || '';
    const calories = (descBlock.match(/预估卡路里[:：]\s*([^\n]+)/) || [])[1] || '';
    const segs = rel.split('/');
    const catDir = segs.find((s) => COOK_CATS[s]) || segs[0];
    const tags = [COOK_CATS[catDir] || catDir];
    if (isDish) tags.push('菜谱');
    else tags.push('技巧');
    const summary = [
      firstSentence(descBlock, 2),
      difficulty ? `难度 ${difficulty.trim()}` : '',
      calories ? `热量 ${calories.trim()}` : '',
    ].filter(Boolean).join(' · ').slice(0, 400);
    const item = baseItem(key, {
      id: `${key}:${rel}`,
      chapter: COOK_CATS[catDir] || catDir,
      chapterTitle: isDish ? '' : '厨房技巧',
      num: '', title,
      body: md.replace(/^#\s+.*$/m, '').trim(),
      summary, fields, tags,
      grade: '',
      url: githubUrl(REPO_META[key].repo, REPO_META[key].branch, rel, h1i + 1),
      file: rel, line: h1i + 1,
    });
    items.push(item);
  }
  return items;
}

// ───────────────────────────── 4. 延寿指南 ─────────────────────────────

function parseLongevity() {
  const key = 'HowToLiveLonger';
  const items = [];
  const jsonPath = path.join(REPOS_DIR, key, 'data', 'evidence.json');
  if (!fs.existsSync(jsonPath)) return items;
  const data = JSON.parse(readText(jsonPath));
  for (const r of data.records || []) {
    const sources = (r.sources || []).map((s) => ({ title: s.title, url: s.url, year: s.year, doi: s.doi }));
    const summary = [firstSentence(r.action || '', 1), firstSentence(r.finding || '', 1)]
      .filter(Boolean).join(' ').slice(0, 400);
    const item = baseItem(key, {
      id: `${key}:${r.id}`,
      chapter: r.category || '', chapterTitle: [r.category, r.subcategory].filter(Boolean).join(' · '),
      num: '', title: r.factor,
      summary,
      body: [
        r.originalClaim ? `**原文主张**：${r.originalClaim}` : '',
        r.finding ? `**核查结论**：${r.finding}` : '',
        r.effect ? `**效应量**：${r.effect}` : '',
        r.ci ? `**置信区间**：${r.ci}` : '',
        r.action ? `**可执行建议**：${r.action}` : '',
      ].filter(Boolean).join('\n\n'),
      fields: r,
      tags: [r.category, r.subcategory, r.grade ? `等级${r.grade}` : ''].filter(Boolean),
      grade: r.grade || '',
      url: sources[0] ? sources[0].url : `https://github.com/${REPO_META[key].repo}`,
      file: 'data/evidence.json', line: 0,
      sources,
    });
    items.push(item);
  }
  return items;
}

// ───────────────────────────── 汇总 ─────────────────────────────

function parseAll() {
  const items = [];
  items.push(...parseBookStyle('HowToLiveBetter', 'HowToLiveBetter/book', { decorate: decorateCostBenefit }));
  // 人生指南的长文
  const hltbDocs = path.join(REPOS_DIR, 'HowToLiveBetter', 'docs');
  for (const file of listFiles(hltbDocs, (f) => f.endsWith('.md') && !f.includes('核实记录'))) {
    const rel = repoRel('HowToLiveBetter', file);
    if (rel.split('/').length > 2) continue; // 只收 docs/ 顶层的正文，忽略子目录
    const md = readText(file);
    if (!/^#\s+/m.test(md)) continue;
    const h1 = (md.match(/^#\s+(.*)$/m) || [, path.basename(file, '.md')])[1];
    items.push(baseItem('HowToLiveBetter', {
      id: `HowToLiveBetter:doc:${path.basename(file)}`,
      chapter: '长文', chapterTitle: '长文', title: h1, num: '',
      body: md.replace(/^#\s+.*$/m, '').trim(),
      summary: firstSentence(md, 2),
      tags: ['长文'],
      url: githubUrl(REPO_META.HowToLiveBetter.repo, 'main', rel, 1),
      file: rel, line: 1,
    }));
  }
  items.push(...parseBookStyle('HowToGetAlong', 'HowToGetAlong/book', { decorate: decorateSocial }));
  items.push(...parseBookStyle('how-to-make-work-pay', 'how-to-make-work-pay/book', { decorate: decorateCostBenefit }));
  items.push(...parseScams());
  items.push(...parseCook());
  items.push(...parseLongevity());
  return items;
}

module.exports = { parseAll, REPO_META, stripMd, firstSentence };
