'use strict';
/**
 * 大模型接入（可选）
 *
 * 支持两种协议：
 *   openai    —— POST {baseUrl}/chat/completions   （OpenAI / DeepSeek / 通义 / 智谱 / 月之暗面 / Ollama / vLLM / one-api 通用）
 *   anthropic —— POST {baseUrl}/v1/messages        （Claude）
 *
 * 三个用途（可在设置里分别开关）：
 *   rewrite —— 把口语问题改写成多个检索式，提高召回
 *   judge   —— 判定候选条目里到底有没有能回答问题的（决定「有答案 / 没答案」）
 *   answer  —— 把命中的条目组织成一段中文答案，并标注出处
 */
const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, '..', 'config.json');

const DEFAULT_CONFIG = {
  llm: {
    enabled: true,
    provider: 'openai',
    baseUrl: '',
    apiKey: '',
    model: '',
    temperature: 0.2,
    maxTokens: 4096,
    useRewrite: true,
    useJudge: true,
    useAnswer: true,
    noThinking: true,
    timeoutMs: 120000,
  },
};

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    return {
      llm: Object.assign({}, DEFAULT_CONFIG.llm, raw.llm || {}),
    };
  } catch {
    return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  }
}

function saveConfig(cfg) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
  try { fs.chmodSync(CONFIG_PATH, 0o600); } catch { /* 忽略 */ }
}

class LLM {
  constructor(cfg) {
    this.cfg = cfg;
  }

  get ready() {
    const c = this.cfg || {};
    return Boolean(c.apiKey && (c.baseUrl || c.provider === 'anthropic') && c.model);
  }

  get maskedKey() {
    const k = this.cfg.apiKey || '';
    if (!k) return '';
    return k.slice(0, 6) + '***' + k.slice(-4);
  }

  endpoint() {
    const c = this.cfg;
    const base = (c.baseUrl || (c.provider === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1'))
      .replace(/\/+$/, '');
    return c.provider === 'anthropic' ? `${base}/v1/messages` : `${base}/chat/completions`;
  }

  async chat(messages, opts = {}) {
    if (!this.ready) throw new Error('未配置大模型 API');
    return this._request(messages, opts, true);
  }

  async _request(messages, opts, allowNoThinking) {
    const c = this.cfg;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs || c.timeoutMs || 120000);
    let url = this.endpoint();
    let headers = { 'Content-Type': 'application/json' };
    let body;
    if (c.provider === 'anthropic') {
      headers['x-api-key'] = c.apiKey;
      headers['anthropic-version'] = '2023-06-01';
      const sys = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
      body = {
        model: c.model,
        max_tokens: opts.maxTokens || c.maxTokens || 2048,
        temperature: opts.temperature ?? c.temperature ?? 0.2,
        messages: messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role, content: m.content })),
      };
      if (sys) body.system = sys;
    } else {
      headers.Authorization = `Bearer ${c.apiKey}`;
      body = {
        model: c.model,
        messages,
        temperature: opts.temperature ?? c.temperature ?? 0.2,
        max_tokens: opts.maxTokens || c.maxTokens || 2048,
      };
      if (opts.json) body.response_format = { type: 'json_object' };
      if (c.noThinking && allowNoThinking) {
        // 尽量关掉推理模型的思考阶段（各家字段名不同，多带几个无害字段）
        body.reasoning_effort = 'none';
        body.enable_thinking = false;
        body.thinking = { type: 'disabled' };
      }
    }

    let res;
    try {
      res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      const msg = `大模型返回 ${res.status}：${t.slice(0, 160)}`;
      // 有些网关不接受额外参数（如 reasoning_effort），去掉后重试一次
      if (res.status === 400 && allowNoThinking && c.noThinking) {
        return this._request(messages, opts, false);
      }
      throw new Error(msg);
    }
    const data = await res.json();
    if (c.provider === 'anthropic') {
      return (data.content || []).map((x) => x.text || '').join('\n');
    }
    return data.choices?.[0]?.message?.content || '';
  }

  /** 查询改写：把口语问题变成多个检索式 */
  async rewrite(question, repoNames) {
    const prompt = `你是一个中文检索改写器。用户会用口语问一个具体问题，而这些问题的答案来自以下几本生活指南：
${repoNames.join('、')}。

请把用户问题改写成 3-5 个不同的检索式，覆盖同义词、口语说法和可能的术语。每行一个，不要编号，不要解释。
只输出检索式本身。`;
    const out = await this.chat([
      { role: 'system', content: prompt },
      { role: 'user', content: question },
    ], { temperature: 0.3, maxTokens: 400 });
    return out.split('\n').map((s) => s.replace(/^[-*\d.、\s]+/, '').trim()).filter(Boolean).slice(0, 5);
  }

  /** 判定 + 重排：候选里到底有没有能回答问题的 */
  async judge(question, candidates) {
    const list = candidates.map((c, i) => {
      const parts = [`[${i}] ${c.repoShort}｜${c.chapterTitle || ''}${c.num ? ' 第' + c.num + ' 条' : ''}｜${c.title}`];
      if (c.summary) parts.push(`要点：${String(c.summary).slice(0, 150)}`);
      return parts.join('\n');
    }).join('\n\n');

    const prompt = `下面是几个中文生活指南的条目。用户问了一个问题，请判断哪些条目**确实能回答**这个问题。

判断标准：
- 条目主题与用户问题一致 → 能回答（选中）
- 只是沾边、相关但答非所问 → 不选
- 一个都不相关 → 返回空数组

用户问题：${question}

候选条目：
${list}

只输出 JSON（不要任何解释、不要思考过程），格式：{"selected":[{"i":0,"reason":"一句话理由"}],"answerable":true}
如果没有能回答的条目，selected 为 []，answerable 为 false。`;
    const raw = await this.chat([
      { role: 'system', content: prompt },
      { role: 'user', content: question },
    ], { json: true, temperature: 0, maxTokens: 3000 });
    const jsonStr = raw.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
    const m = jsonStr.match(/\{[\s\S]*\}/);
    if (!m) throw new Error('判定结果解析失败：' + raw.slice(0, 200));
    const parsed = JSON.parse(m[0]);
    return {
      answerable: Boolean(parsed.answerable) && Array.isArray(parsed.selected) && parsed.selected.length > 0,
      selected: (parsed.selected || []).filter((s) => Number.isInteger(s.i) && s.i >= 0 && s.i < candidates.length),
    };
  }

  /** 组织答案 */
  async compose(question, items, judgeReasons) {
    const body = items.map((c, i) => {
      const reason = judgeReasons && judgeReasons[i] ? `（匹配理由：${judgeReasons[i]}）` : '';
      const cite = [
        c.repoName,
        c.chapterTitle || '',
        c.num ? `第 ${c.num} 条` : '',
        c.title || '',
      ].filter(Boolean).join(' · ');
      const fields = c.fields || {};
      const parts = [];
      if (c.summary) parts.push(`要点：${c.summary}`);
      const WHITELIST = ['先做什么', '可以怎么说', '成本', '说人话', '收益', '证据等级', '结论', '醒脑总结', '怎么防', '真实案例', 'action', 'finding',
        '必备原料和工具', '计算', '操作', '附加内容'];
      let used = 0;
      for (const k of WHITELIST) {
        if (fields[k]) { parts.push(`${k}：${String(fields[k]).slice(0, 900)}`); used++; }
      }
      // 白名单没命中（如菜谱正文），直接给正文摘录，避免回答“书里没写”
      if (!used && c.body) {
        const excerpt = String(c.body).replace(/!\[[^\]]*\]\([^)]*\)/g, '').slice(0, 1600);
        if (excerpt.trim()) parts.push(`正文摘录：${excerpt}`);
      }
      return `【条目 ${i + 1}】引用标签：${cite} ${reason}\n${parts.join('\n')}`;
    }).join('\n\n');

    const prompt = `你是一个严格的中文生活指南助手。只依据下面提供的条目回答用户问题，不要补充条目之外的信息。

要求：
1. 先给一句直接的结论（"该怎么做"）。
2. 再分点列出具体做法，条目里有的数字、时限、法律依据要保留。
3. 每一组要点（而不是每一行）结尾附上该组对应的「引用标签」，用方括号包起来，例如【高性价比职场指南 · 工资少发了怎么要 · 第 2 条】。不要自己编章节号或条号，没给的编号就不要写。
4. 条目之间有冲突或口径不同时，指出冲突并说明各自依据。
5. 不要编造条目里没有的内容。条目没覆盖的部分明确说"这几本书里没有写"。

用户问题：${question}

条目：
${body}`;
    return this.chat([
      { role: 'system', content: prompt },
      { role: 'user', content: question },
    ], { temperature: 0.2, maxTokens: Math.max(2048, this.cfg.maxTokens || 4096) });
  }
}

module.exports = { LLM, loadConfig, saveConfig, DEFAULT_CONFIG, CONFIG_PATH };
