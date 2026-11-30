'use strict';
/**
 * 拉取六个仓库的正文到 repos/
 *
 * 做法：先用 GitHub Trees API 拿到文件清单，再只下载 Markdown 正文，
 * 跳过图片/视频等大文件（HowToCook 仓库本体 500MB+，全量克隆不现实）。
 *
 *   node scripts/fetch-repos.js
 */
const fs = require('fs');
const path = require('path');
const https = require('https');

const ROOT = path.join(__dirname, '..');
const REPOS_DIR = path.join(ROOT, 'repos');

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

function get(url, binary = false) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: { 'User-Agent': 'guides-qa', 'Accept': binary ? '*/*' : 'application/vnd.github+json' },
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return get(res.headers.location, binary).then(resolve, reject);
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

async function fetchTree(r) {
  const url = `https://api.github.com/repos/${r.repo}/git/trees/${r.branch}?recursive=1`;
  const raw = await get(url);
  return JSON.parse(raw).tree || [];
}

async function main() {
  fs.mkdirSync(REPOS_DIR, { recursive: true });
  for (const r of REPOS) {
    process.stdout.write(`› ${r.repo} …`);
    const tree = await fetchTree(r);
    const files = tree.filter((x) => x.type === 'blob' && /\.md$/i.test(x.path) && !SKIP.some((s) => x.path.includes(s)));
    // 额外需要 JSON 资源
    const extra = tree.filter((x) => x.type === 'blob' && /^data\/.*\.json$/.test(x.path) && r.dir === 'HowToLiveLonger');
    let ok = 0, fail = 0;
    for (const f of [...files, ...extra]) {
      const out = path.join(REPOS_DIR, r.dir, f.path);
      if (fs.existsSync(out) && fs.statSync(out).size > 0) { ok++; continue; }
      const isJson = f.path.endsWith('.json');
      try {
        const buf = await get(`https://raw.githubusercontent.com/${r.repo}/${r.branch}/${encodeURI(f.path).replace(/%2F/g, '/')}`, true);
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, buf);
        ok++;
      } catch (e) {
        fail++;
      }
    }
    console.log(`  ${ok} 个文件${fail ? `（${fail} 个失败）` : ''}`);
  }
  console.log('\n完成。接下来运行：npm run build');
}

main().catch((e) => { console.error(e); process.exit(1); });
