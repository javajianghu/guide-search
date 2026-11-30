# guide-search · 六大指南知识库问答

把六个开源生活指南项目的正文，变成一个「问一句，就告诉你书里有没有现成办法」的网页应用。

| 项目 | 条目数 | 内容 |
|---|---|---|
| [高性价比人生指南](https://github.com/eternity4719/HowToLiveBetter) | 795 | 长寿防病、省钱理财、法律红线、医保社保、创业合规 |
| [人情世故指南](https://github.com/kkk-bot/HowToGetAlong) | 77 | 校园、职场、求人、拒绝、金钱、礼节与冲突 |
| [高性价比职场指南](https://github.com/goodseafly/how-to-make-work-pay) | 576 | 工资、加班费、年假、社保、工伤、被裁与自保 |
| [人间防骗指南](https://github.com/QERSSD/HowToAvoidScams) | 458 | 刷单、杀猪盘、AI 换脸、养老诈骗等 16 类骗局拆解 |
| [程序员做饭指南](https://github.com/Anduin2017/HowToCook) | 396 | 家常菜谱、厨房技巧、食材处理 |
| [程序员延寿指南](https://github.com/geekan/HowToLiveLonger) | 64 | 饮食、运动、睡眠等循证研究综述 |
| **合计** | **2366** | 每条都带原文出处（章节 / 条号 / GitHub 链接） |

---

## 快速开始

```bash
npm install
npm run fetch     # 准备六个仓库的正文（见下）
npm run build     # 构建 SQLite 全文索引
npm start         # http://localhost:5173
```

### `npm run fetch` 做了什么

仓库里自带一份语料快照 `assets/guides-corpus.zip`（5.1MB，868 个 Markdown 正文），所以**不用等网络**：

| 情况 | 行为 | 耗时 |
|---|---|---|
| `repos/` 为空（首次 clone） | 直接解压内置快照 | **~0.3s** |
| `repos/` 已有内容 | 联网增量抓取，只补缺失的文件 | 视缺失量而定 |

```bash
node scripts/fetch-repos.js            # 自动选择上面的模式
node scripts/fetch-repos.js --net      # 跳过快照，强制联网抓取
node scripts/fetch-repos.js --force    # 忽略本地已有文件，全部重新抓
```

联网抓取时：并发 8 路下载、实时显示 `[  23/396] 4.2MB 1.1MB/s` 进度、失败自动重试 3 次；`raw.githubusercontent.com` 不通时自动改走 `api.github.com` 的 contents 接口。

页面右上角「📘 方案说明」页里有完整的技术方案，以及对上面三个设计问题的详细解答。

---

## 方案要点

### Q1：怎么分词，才能精准匹配到某个问题的答案？

**四层叠加：**

1. **jieba 分词**（`@node-rs/jieba`，HMM 模式）→ 拿到领域词：「工资 / 少发 / 社保 / 断缴 / 竞业」
2. **CJK 字符二元组** → 词典外的词（「反诈」「背调」「试岗」）靠二元组兜底，权重 0.4
3. **数字/字母单独抽词** → `96110`、`12333`、`20%` 必须精确命中，不能被切碎
4. **停用词 + 别名表** → 剔掉「的 / 怎么 / 怎么办」；口语映射成书里的说法（扣工资 → 工资/少发/克扣，被裁员 → 被裁/解除劳动合同）

**但光靠分词做不到「精准」。** 这批书的主题覆盖面很广，纯关键词检索一定会把「推荐一部电影」匹配到某篇提到「电影」的防骗文章。所以真正决定答得准不准的是第二层：

> **BM25 只负责「召回」，大模型负责「判定」。**
> 把候选条目的标题和要点交给大模型，让它逐条判断「这条到底能不能回答这个问题」；答不上来就明确说「这几个项目里没有现成的解决办法」，并给出几条相近的供参考。

### Q2：需要数据库吗？向量数据库还是关系型数据库？

**用 SQLite（关系型），不用向量数据库。**

- 总量只有 2366 条、约 12MB 正文，向量库那点优势（千万级 ANN 索引）在这里用不上；引入 Milvus / Qdrant 反而要多起一个服务、多一套 embedding 管线。
- SQLite 自带 **FTS5**，还能开 **trigram** 分词器 —— 中文子串检索不用外挂分词器。
- 全文索引 + 自建 BM25 倒排都存在一个 `.db` 文件里，备份/迁移/分享就是拷一个文件，**零依赖、零服务、离线可用**。
- 真要上向量：SQLite 有 `sqlite-vec` 扩展，或者把 2366 条 embedding 存成一条 BLOB，仍然不需要另起一个向量库。

表结构：`items`（条目正文）、`postings`（term → item_id + tf）、`items_fts`（FTS5 trigram）、`meta`。

### Q3：每次检索都要重新查，还是一次全文检索然后快速匹配？

**一次建索引，之后只查不建。**

- **建**（`npm run build`，内容变了才跑）：解析六个仓库 → 分词 → 写 `postings` 倒排表。约 25 万词条，几秒完成。
- **查**（每次提问）：`词 → postings 索引 → BM25 打分`。SQLite 走 `term` 索引，**实测 1～40 毫秒**，绝不做全表扫描。

字段权重：标题 ×4、标签 ×3、要点 ×3、章节 ×2、正文 ×1；BM25 参数 k1=1.2、b=0.75。

---

## 检索链路

```
用户问题
  → 本地 BM25 召回（~30ms）→ 前端立刻渲染
  → 大模型改写成多个检索式 → 并入召回
  → 大模型判定「有没有能回答的」+ 重排
  → 大模型组织答案（逐句标注出处）
  → 没有就明说没有，并列出相近条目
```

前端是**两步走**：本地结果秒回，大模型结果异步补上。所以大模型超时、报错、没配 Key，页面都不会卡住。

## 大模型设置

页面右上角「⚙️ 模型设置」：

| 项 | 说明 |
|---|---|
| 协议 | OpenAI 兼容（OpenAI / DeepSeek / 通义 / 智谱 / 月之暗面 / Ollama / vLLM / one-api）或 Anthropic（Claude） |
| Base URL | 留空用官方地址；自建/中转填自己的 |
| API Key | 只写在本机 `config.json`（已 gitignore），前端只显示掩码 |
| 模型名 | `deepseek-chat` / `gpt-4o-mini` / `qwen-plus` / `claude-sonnet-4-5` … |
| 三个开关 | 查询改写 / 判定与重排 / 组织答案，可单独关；关掉就退回纯本地检索 |
| 关闭思考阶段 | 推理模型会先写一大段思考，容易撞上 max_tokens，打开后快很多 |

不配置大模型也能用：纯本地关键词检索照常工作，只是「有没有答案」的判定较粗。

---

## 目录结构

```
lib/parsers.js          六个仓库 → 统一条目结构
lib/tokenize.js         分词 / 停用词 / 别名扩展
lib/search.js           BM25 倒排检索 + FTS5 兜底 + 命中判定
lib/llm.js              大模型客户端（改写 / 判定 / 作答）
scripts/fetch-repos.js  准备仓库正文（解压内置快照 / 联网增量抓取）
scripts/build-index.js  构建 SQLite 索引
assets/guides-corpus.zip 内置语料快照（868 个 Markdown，5.1MB）
server.js               HTTP 接口 + 静态资源
public/                 前端页面（index.html / about.html / app.js / style.css）
data/index.db           索引（构建产物）
repos/                  仓库正文（拉取产物）
```

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/meta` | 项目列表、条目数、索引构建时间、大模型状态 |
| GET | `/api/search?q=&repo=&limit=` | 只跑本地 BM25，毫秒级返回 |
| POST | `/api/answer` `{q, repo, limit}` | 完整大模型链路：改写 → 判定 → 重排 → 作答 |
| GET | `/api/item?id=` | 单条条目全文 |
| GET/POST | `/api/settings` | 读取/保存大模型配置（Key 掩码返回） |
| POST | `/api/test-llm` | 测试连通性 |

## 说明

- 各仓库正文版权归原作者，遵循其 LICENSE（多为 CC BY 4.0 / MIT）。本项目只做检索与引用，不改写原文。
- 每条结果都给出 GitHub 原文链接，方便核对。
- 这些书的内容可能过时，政策各地执行不同；真去办事、看病、打官司时以当地部门、医生、律师的说法为准。
