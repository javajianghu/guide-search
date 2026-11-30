'use strict';
/**
 * 准备六个仓库的正文到 repos/
 *
 * 两种模式：
 *   1. repos/ 为空 → 直接解压仓库内置快照 assets/guides-corpus.zip（秒级，离线可用）
 *   2. repos/ 已有内容 → 走联网增量抓取（只补缺失/空文件）
 *
 *   node scripts/fetch-repos.js            # 自动选择
 *   node scripts/fetch-repos.js --force    # 忽略已有文件，全部重新联网抓取
 *   node scripts/fetch-repos.js --net      # 跳过快照，强制联网抓取
 *
 * 联网抓取做法：先用 GitHub Trees API 拿到文件清单，再只下载 Markdown 正文，
 * 跳过图片/视频等大文件（HowToCook 仓库本体 500MB+，全量克隆不现实）。
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const REPOS_DIR = path.join(ROOT, 'repos');
const ZIP_PATH = path.join(ROOT, 'assets', 'guides-corpus.zip');
const CONCURRENCY = 8;

const REPOS = [
  { dir: 'HowToLiveBetter', repo: 'eternity4719/HowToLiveBetter', branch: 'main' },
  { dir: 'HowToGetAlong', repo: 'kkk-bot/HowToGetAlong', branch: 'main' },
  { dir: 'how-to-make-work-pay', repo: 'goodseafly/how-to-make-work-pay', branch: 'main' },
  { dir: 'HowToAvoidScams', repo: 'QERSSD/HowToAvoidScams', branch: 'main' },
  { dir: 'HowToCook', repo: 'Anduin2017/HowToCook', branch: 'master' },
  { dir: 'HowToLiveLonger', repo: 'geekan/HowToLiveLonger', branch: 'main' },
];

// 这些路径不需要（文档杂项、翻译版、skills、记忆文件……）
const SKIP = [
  'docs/readme/', 'docs/Morris', 'docs/孙子', 'docs/抖音', 'docs/平台素材',
  'docs/更新记录', 'docs/交流复盘', '.workbuddy/', '.claude/', '.github/', 'skills/',
];

const args = process.argv.slice(2);
const FORCE = args.includes('--force');
const NET_ONLY = args.includes('--net');

// ───────────────────────────── 工具 ─────────────────────────────

function getOnce(url, binary) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: { 'User-Agent': 'guide-search', 'Accept': binary ? '*/*' : 'application/vnd.github+json' },
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return getOnce(res.headers.location, binary).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`${res.statusCode} ${url}`));
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(binary ? Buffer.concat(chunks) : Buffer.concat(chunks).toString('utf8')));
    });
    req.on('error', reject);
    req.setTimeout(120000, () => req.destroy(new Error('timeout ' + url)));
  });
}

/** 带重试的 GET：网络抖动（ECONNRESET / 5xx）时自动补拉 */
async function get(url, binary = false, retries = 3) {
  let lastErr;
  for (let i = 1; i <= retries; i++) {
    try {
      return await getOnce(url, binary);
    } catch (e) {
      lastErr = e;
      if (i < retries) await new Promise((r) => setTimeout(r, 400 * i));
    }
  }
  throw lastErr;
}

/**
 * 下载单个文件：raw.githubusercontent 优先，它不通时改走 api.github.com 的 contents 接口。
 * （部分网络环境 raw 域会被重置，api 域反而通）
 */
async function fetchFile(repo, branch, filePath) {
  const rawUrl = `https://raw.githubusercontent.com/${repo}/${branch}/${encodeURI(filePath).replace(/%2F/g, '/')}`;
  try {
    return await get(rawUrl, true);
  } catch (rawErr) {
    const apiUrl = `https://api.github.com/repos/${repo}/contents/${encodeURI(filePath).replace(/%2F/g, '/')}?ref=${encodeURI(branch)}`;
    const raw = await get(apiUrl);
    const json = JSON.parse(raw);
    if (!json.content) throw rawErr;
    return Buffer.from(json.content.replace(/\n/g, ''), 'base64');
  }
}

function run(cmd, cmdArgs) {
  return new Promise((resolve) => {
    const p = spawn(cmd, cmdArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d.toString(); });
    p.on('error', (e) => resolve({ code: -1, err: String(e) }));
    p.on('close', (code) => resolve({ code, err }));
  });
}

function fmtBytes(n) {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)}KB`;
  return `${(n / 1024 / 1024).toFixed(1)}MB`;
}

/** repos/ 是否有内容（判断该不该解压快照） */
function reposHasContent() {
  if (!fs.existsSync(REPOS_DIR)) return false;
  return fs.readdirSync(REPOS_DIR).some((n) => n !== '.DS_Store');
}

// ───────────────────────────── 模式一：解压内置快照 ─────────────────────────────

async function extractSnapshot() {
  if (!fs.existsSync(ZIP_PATH)) {
    console.log('· 未找到内置快照 assets/guides-corpus.zip，改用联网抓取');
    return false;
  }
  const size = fs.statSync(ZIP_PATH).size;
  console.log(`· 找到内置快照 ${fmtBytes(size)}，开始解压…`);

  fs.mkdirSync(REPOS_DIR, { recursive: true });
  // 优先用系统 unzip；没有就用 python3 的 zipfile
  let res = await run('unzip', ['-q', '-o', ZIP_PATH, '-d', REPOS_DIR]);
  if (res.code !== 0) {
    res = await run('python3', ['-m', 'zipfile', '-e', ZIP_PATH, REPOS_DIR]);
  }
  if (res.code !== 0) {
    console.log(`· 解压失败（${res.err.split('\n')[0] || '未知错误'}），改用联网抓取`);
    return false;
  }

  const got = REPOS.filter((r) => fs.existsSync(path.join(REPOS_DIR, r.dir)));
  if (!got.length) {
    console.log('· 快照解压后没有任何仓库目录，改用联网抓取');
    return false;
  }
  const count = countFiles(REPOS_DIR);
  console.log(`✓ 快照解压完成：${got.length}/${REPOS.length} 个仓库，${count} 个文件（${fmtBytes(dirSize(REPOS_DIR))}）`);
  return true;
}

function countFiles(dir) {
  let n = 0;
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = fs.statSync(full);
    if (st.isDirectory()) n += countFiles(full);
    else n++;
  }
  return n;
}

function dirSize(dir) {
  let n = 0;
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = fs.statSync(full);
    n += st.isDirectory() ? dirSize(full) : st.size;
  }
  return n;
}

// ───────────────────────────── 模式二：联网抓取 ─────────────────────────────

async function fetchTree(r) {
  const url = `https://api.github.com/repos/${r.repo}/git/trees/${r.branch}?recursive=1`;
  const raw = await get(url);
  return JSON.parse(raw).tree || [];
}

/** 并发下载一批文件，边下边报进度 */
async function downloadBatch(files, label, total) {
  let done = 0, ok = 0, fail = 0, bytes = 0;
  const errors = [];
  const started = Date.now();
  const t0 = Date.now();
  let lastPrint = 0;

  const print = () => {
    const secs = Math.max(0.001, (Date.now() - t0) / 1000);
    const speed = bytes / secs;
    const line = `  ${label} [${String(done).padStart(4)}/${total}] ${fmtBytes(bytes)}  ${fmtBytes(speed)}/s`;
    process.stdout.write('\r' + line.padEnd(72));
  };

  let idx = 0;
  const worker = async () => {
    while (idx < files.length) {
      const f = files[idx++];
      const out = path.join(REPOS_DIR, f.dir, f.path);
      try {
        const buf = await fetchFile(f.repo, f.branch, f.path);
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, buf);
        bytes += buf.length;
        ok++;
      } catch (e) {
        fail++;
        if (errors.length < 3) errors.push(`${f.path}: ${e.message}`);
      }
      done++;
      const now = Date.now();
      if (now - lastPrint > 80) { print(); lastPrint = now; }
    }
  };

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, files.length || 1) }, worker));
  print();
  process.stdout.write('\n');
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`  ${label} 完成：${ok} 个成功${fail ? `，${fail} 个失败` : ''}，用时 ${secs}s`);
  for (const e of errors) console.log(`    ! ${e}`);
}

async function fetchAll() {
  fs.mkdirSync(REPOS_DIR, { recursive: true });
  const t0 = Date.now();

  for (const r of REPOS) {
    console.log(`› ${r.repo}`);
    let tree;
    try {
      tree = await fetchTree(r);
    } catch (e) {
      console.log(`  拉取文件清单失败：${e.message}`);
      continue;
    }
    const files = tree
      .filter((x) => x.type === 'blob' && /\.md$/i.test(x.path) && !SKIP.some((s) => x.path.includes(s)))
      .map((x) => ({ ...x, dir: r.dir, repo: r.repo, branch: r.branch }));
    const extra = tree
      .filter((x) => x.type === 'blob' && /^data\/.*\.json$/.test(x.path) && r.dir === 'HowToLiveLonger')
      .map((x) => ({ ...x, dir: r.dir, repo: r.repo, branch: r.branch }));

    const all = [...files, ...extra];
    const todo = all.filter((f) => {
      if (FORCE) return true;
      const out = path.join(REPOS_DIR, f.dir, f.path);
      return !(fs.existsSync(out) && fs.statSync(out).size > 0);
    });

    if (!todo.length) {
      console.log(`  已是最新（${all.length} 个文件），跳过`);
      continue;
    }
    await downloadBatch(todo, r.dir, todo.length);
  }

  console.log(`\n全部完成，用时 ${((Date.now() - t0) / 1000).toFixed(1)}s。接下来运行：npm run build`);
}

// ───────────────────────────── 入口 ─────────────────────────────

async function main() {
  fs.mkdirSync(REPOS_DIR, { recursive: true });

  if (NET_ONLY) {
    console.log('· --net：跳过内置快照，联网抓取');
    await fetchAll();
    return;
  }

  if (!FORCE && !reposHasContent()) {
    if (await extractSnapshot()) {
      console.log('\n完成（使用内置快照）。接下来运行：npm run build');
      return;
    }
  } else if (!FORCE) {
    console.log('· repos/ 已有内容，走联网增量抓取（缺失的文件才会下载）');
  }

  await fetchAll();
}

main().catch((e) => { console.error(e); process.exit(1); });
