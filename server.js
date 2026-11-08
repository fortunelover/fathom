/* Fathom 核心服务 —— 内容采集墙后端
 * 零 npm 依赖：http/https/crypto/fs/path
 * 职责：静态服务 + 插件装载 + 输入分类器 + 受控 fetcher（同域排队限速）
 *      + 条目库（原子写 + 媒体代抓 + AI 加工）
 * 配置：data/config.json（照 config.example.json，gitignore）
 * 插件：plugins/*.js（base.js 除外），契约见 plugins/base.js 头注
 */
'use strict';
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const DATA = path.join(ROOT, 'data');
const PLUGINS_DIR = path.join(ROOT, 'plugins');
const CFG_PATH = path.join(DATA, 'config.json');
const ITEMS_PATH = path.join(DATA, 'items.json');
const PLUGIN_CFG_PATH = path.join(DATA, 'plugin-config.json');
const MEDIA_DIR = path.join(DATA, 'media');
const VENDOR_DIR = path.join(ROOT, 'vendor');   // 本地前端库（gsap），保「零 CDN 离线可开」

/* ---------- 小工具 ---------- */
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (tag, msg) => console.log(new Date().toISOString().slice(11, 19) + ' [' + tag + '] ' + msg);

function readJSON(p, def) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return def; }
}
/* 原子写：tmp + rename，防止半截文件 */
function writeJSON(p, obj) {
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 1), 'utf8');
  fs.renameSync(tmp, p);
}
function config() {
  const cfg = readJSON(CFG_PATH, null) || readJSON(path.join(DATA, 'config.example.json'), null) || {};
  cfg.server = cfg.server || {};
  cfg.ai = cfg.ai || {};
  cfg.fetch = cfg.fetch || {};
  return cfg;
}
function nowISO() {
  const d = new Date();
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const pad = n => String(Math.abs(n)).padStart(2, '0');
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
    'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) +
    sign + pad(Math.floor(Math.abs(off) / 60)) + ':' + pad(Math.abs(off) % 60);
}

/* ---------- 插件装载器 ---------- */
let plugins = [];
function loadPlugins() {
  const out = [];
  let files = [];
  try { files = fs.readdirSync(PLUGINS_DIR); } catch (e) { console.error('[plugins] 目录读不了：' + e.message); }
  for (const f of files.sort()) {
    if (!f.endsWith('.js') || f === 'base.js') continue;
    const full = path.join(PLUGINS_DIR, f);
    try {
      delete require.cache[require.resolve(full)];
      const mod = require(full);
      if (!mod || typeof mod.id !== 'string' || !mod.id ||
          typeof mod.name !== 'string' || !Array.isArray(mod.roles) ||
          typeof mod.canHandle !== 'function' || typeof mod.resolve !== 'function') {
        log('plugins', '形状不对，跳过 ' + f); continue;
      }
      out.push(mod);
    } catch (e) {
      log('plugins', '装载失败 ' + f + '：' + e.message);
    }
  }
  plugins = out;
  return out;
}
const pluginById = id => plugins.find(p => p.id === id);

/* 启停闸（通用，零域词）：data/plugin-config.json 各插件节 _enabled:false = 停用（缺省启用）。
 * 装载照常全量（停用的也载入、只打标不隔离），路由面只放行启用插件：
 * resolve 认领/扇出、collect 媒体代抓、probe 巡检、fieldHints 查询。
 * 启停走 POST /api/plugins/{id}/enabled 落盘即生效，不需热重载。 */
function pluginEnabled(id) { return pluginConfig(id)._enabled !== false; }

/* resolve 各源报错的最近一次记录（内存 Map：pluginId→{error,at}，重启即清；成功即清位） */
const pluginErrors = new Map();
function notePluginError(id, e) {
  pluginErrors.set(id, { error: String((e && e.message) || e).slice(0, 200), at: nowISO() });
}

/* ---------- 受控 fetcher 工厂：同域单飞 + ≥min_interval 间隔 + UA + cookie 注入 ---------- */
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const hostGates = new Map(); // host -> {chain, lastAt}

/* 每个请求整段进 host 队列：既不并发穿透，也保证相邻请求起始间隔 ≥ minMs */
function serializeHost(host, minMs, task) {
  let g = hostGates.get(host);
  if (!g) { g = { chain: Promise.resolve(), lastAt: 0 }; hostGates.set(host, g); }
  const p = g.chain.then(async () => {
    const wait = g.lastAt + minMs - Date.now();
    if (wait > 0) await sleep(wait);
    g.lastAt = Date.now();
    return task();
  });
  g.chain = p.then(() => {}, () => {}); // 队列不断链
  return p;
}

function httpGet(url, { headers = {}, timeout = 30000, redirects = 5, method = 'GET' } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { return reject(new Error('链接不合法：' + url.slice(0, 80))); }
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request({
      hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search, method, headers,
      timeout,
    }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        res.resume();
        let next;
        try { next = new URL(res.headers.location, url).toString(); }
        catch (e) { return reject(new Error('重定向地址不合法')); }
        return resolve(httpGet(next, { headers, timeout, redirects: redirects - 1, method: res.statusCode === 303 ? 'GET' : method }));
      }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks),
        json() { return JSON.parse(this.body.toString('utf8')); },
        text() { return this.body.toString('utf8'); },
      }));
    });
    req.on('timeout', () => req.destroy(new Error('请求超时（' + timeout + 'ms）：' + u.host)));
    req.on('error', reject);
    req.end();
  });
}

function pluginConfig(id) { return (readJSON(PLUGIN_CFG_PATH, {}) || {})[id] || {}; }
function savePluginConfig(id, patch) {
  const all = readJSON(PLUGIN_CFG_PATH, {}) || {};
  all[id] = Object.assign({}, all[id], patch);
  writeJSON(PLUGIN_CFG_PATH, all);
  return all[id];
}

function makeFetcher(mod) {
  const minMs = Math.max(0, Number(config().fetch.min_interval_ms ?? 3000));
  const wantCookie = !!(mod.configSchema && mod.configSchema.cookie);
  return function fetcher(url, opts = {}) {
    let host = '';
    try { host = new URL(url).host; } catch (e) { return Promise.reject(new Error('链接不合法：' + String(url).slice(0, 80))); }
    return serializeHost(host, minMs, () => {
      const headers = {
        'User-Agent': DEFAULT_UA,
        'Accept': opts.accept || 'application/json, text/plain, */*',
        'Accept-Language': 'zh-CN,zh;q=0.9',
      };
      if (wantCookie) {
        const ck = pluginConfig(mod.id).cookie;
        if (ck) headers['Cookie'] = ck;
      }
      Object.assign(headers, opts.headers || {});
      return httpGet(url, { headers, timeout: opts.timeout || Number(config().fetch.timeout_ms || 30000) });
    });
  };
}

/* Cookie 保活巡检（通用位，零域词）：插件声明了 probeLogin 且配置了 cookie 才参与。
 * 带着 cookie 的探活访问本身就把服务端会话续了（NAS 自持保活的本体）；
 * 结果写 _cookieStatus，设置页读它显示健康/失效。 */
async function runCookieProbe(mod, manual) {
  if (typeof mod.probeLogin !== 'function') return { ok: false, error: '该源不支持探活' };
  const st = { at: nowISO(), manual: !!manual };
  try {
    const r = await mod.probeLogin({ config: pluginConfig(mod.id), fetcher: makeFetcher(mod) });
    st.ok = !!(r && r.ok);
    st.note = (r && r.note) || '';
    st.error = (r && !r.ok && r.error) || '';
  } catch (e) {
    st.ok = false;
    st.error = String((e && e.message) || e).slice(0, 200);
  }
  const all = readJSON(PLUGIN_CFG_PATH, {}) || {};
  all[mod.id] = Object.assign({}, all[mod.id], { _cookieStatus: st });
  writeJSON(PLUGIN_CFG_PATH, all);
  log('probe', mod.id + ' Cookie ' + (st.ok ? '健康' : '失效') + (st.note || st.error ? '（' + (st.note || st.error) + '）' : ''));
  return st;
}
function scheduleCookieProbes() {
  const run = async () => {
    for (const mod of plugins) {
      if (!pluginEnabled(mod.id)) continue;                          // 停用的源不巡检
      if (typeof mod.probeLogin !== 'function') continue;
      if (!(pluginConfig(mod.id).cookie || '').trim()) continue;   // 没配 cookie 的不巡
      try { await runCookieProbe(mod, false); } catch (_) { /* 巡检不许炸服务 */ }
    }
  };
  setTimeout(run, 60 * 1000);              // 起服 1 分钟先巡一轮
  setInterval(run, 72 * 3600 * 1000);      // 之后每 72h 一巡
}

/* ---------- 条目库 ---------- */
let itemsCache = null;
function loadItems() {
  if (!itemsCache) itemsCache = readJSON(ITEMS_PATH, []);
  if (!Array.isArray(itemsCache)) itemsCache = [];
  return itemsCache;
}
function saveItems() { writeJSON(ITEMS_PATH, loadItems()); }
function itemId(source, url) {
  return crypto.createHash('sha1').update(String(source) + '\n' + String(url)).digest('hex').slice(0, 16);
}

function extFrom(url, ctype) {
  const ct = String(ctype || '').toLowerCase();
  if (ct.includes('png')) return 'png';
  if (ct.includes('webp')) return 'webp';
  if (ct.includes('gif')) return 'gif';
  if (ct.includes('avif')) return 'avif';
  if (ct.includes('mp4')) return 'mp4';
  if (ct.includes('jpeg') || ct.includes('jpg')) return 'jpg';
  const m = String(url).split('?')[0].match(/\.(jpe?g|png|webp|gif|avif|mp4)$/i);
  if (m) return m[1].toLowerCase().replace('jpeg', 'jpg');
  return 'jpg';
}

/* 落库后的媒体代抓：用该源插件的 fetcher，存 data/media/{source}/{itemId}/，回写 local 相对路径 */
async function fetchMediaFor(item) {
  const mod = pluginById(item.source);
  if (!mod) { log('media', item.id + ' 源插件不在，跳过代抓'); return; }
  if (!pluginEnabled(item.source)) { log('media', item.id + ' 源已停用，跳过代抓'); return; }
  if (!Array.isArray(item.media) || !item.media.length) return;
  const fetcher = makeFetcher(mod);
  const dir = path.join(MEDIA_DIR, item.source, item.id);
  fs.mkdirSync(dir, { recursive: true });
  let n = 0;
  for (const m of item.media.slice(0, 12)) {
    if (!m || typeof m.url !== 'string' || !/^https?:\/\//.test(m.url)) continue;
    try {
      const r = await fetcher(m.url, { accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8' });
      if (r.status !== 200 || !r.body || !r.body.length) throw new Error('HTTP ' + r.status);
      const name = String(++n).padStart(2, '0') + '.' + extFrom(m.url, r.headers['content-type']);
      fs.writeFileSync(path.join(dir, name), r.body);
      m.local = 'media/' + item.source + '/' + item.id + '/' + name;
      saveItems();
    } catch (e) {
      log('media', item.id + ' 一张没抓下来：' + String(e.message || e).slice(0, 120));
    }
  }
  log('media', item.id + ' 代抓完成 ' + n + ' 张');
}

/* ---------- AI 客户端（照 calendar：双协议 + 3 次重试隔 3s） ---------- */
function callLLMOnce(aiCfg, system, user) {
  return new Promise((resolve, reject) => {
    const anthropic = (aiCfg.protocol || '') === 'anthropic';
    const payload = anthropic
      ? { model: aiCfg.model, system, max_tokens: 4000, temperature: 0.1, messages: [{ role: 'user', content: user }] }
      : {
          model: aiCfg.model || 'deepseek-v4.1-flash',
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
          temperature: 0.1, max_tokens: 4000,
        };
    const body = JSON.stringify(payload);
    const base = String(aiCfg.base_url || '').replace(/\/+$/, '');
    if (!base) return reject(new Error('未配置 AI 网关（data/config.json 里 ai.base_url）'));
    const u = new URL(anthropic ? (base.endsWith('/v1') ? base + '/messages' : base + '/v1/messages') : base + '/chat/completions');
    const mod = u.protocol === 'https:' ? https : http;
    const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) };
    if (aiCfg.api_key) {
      if (anthropic) { headers['x-api-key'] = aiCfg.api_key; headers['anthropic-version'] = '2023-06-01'; }
      else headers['Authorization'] = 'Bearer ' + aiCfg.api_key;
    }
    const req = mod.request({
      hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search, method: 'POST', headers,
      timeout: aiCfg.timeout_ms || 60000,
    }, res => {
      let buf = '';
      res.on('data', c => { buf += c; if (buf.length > 4000000) req.destroy(); });
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error('LLM 网关 ' + res.statusCode + '：' + buf.slice(0, 300)));
        try {
          const j = JSON.parse(buf);
          resolve(anthropic
            ? (Array.isArray(j.content) ? j.content.map(b => b.text || '').join('') : '')
            : (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content || ''));
        } catch (e) { reject(new Error('LLM 返回非 JSON：' + buf.slice(0, 300))); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('LLM 超时')));
    req.on('error', reject);
    req.end(body);
  });
}
async function callLLM(system, user) {
  const aiCfg = config().ai || {};
  let lastErr = null;
  for (let i = 1; i <= 3; i++) {
    try { return await callLLMOnce(aiCfg, system, user); }
    catch (e) {
      lastErr = e;
      log('ai', '第' + i + '次失败：' + String(e.message || e).slice(0, 160));
      if (i < 3) await sleep(3000);
    }
  }
  throw lastErr;
}
/* 剥 ```json 壳 + 截取第一个完整 JSON 对象（照 calendar） */
function extractJSON(s) {
  s = String(s).trim().replace(/^```(json)?/i, '').replace(/```$/, '').trim();
  const i = s.indexOf('{');
  if (i < 0) throw new Error('AI 返回里没有 JSON');
  for (let depth = 0, j = i; j < s.length; j++) {
    if (s[j] === '{') depth++;
    else if (s[j] === '}') { depth--; if (depth === 0) return JSON.parse(s.slice(i, j + 1)); }
  }
  throw new Error('AI 返回的 JSON 不完整');
}

/* 入库加工：通用壳 + 插件 fieldHints（域知识唯一入口） */
async function aiSummarizeItem(item) {
  const mod = pluginById(item.source);
  const hints = (mod && pluginEnabled(item.source) && Array.isArray(mod.fieldHints)) ? mod.fieldHints : [];
  const hintTxt = hints.length
    ? '\n可抽取的结构化字段（fields 里的 key 用下面括号前的英文，值用中文；没有把握就别编造）：' +
      hints.map(h => h.key + '（' + h.label + '）').join('、')
    : '';
  const system = '你是内容整理助手。对给定内容做中文摘要（不超过100字），给3~6个中文标签' +
    (hints.length ? '，并按字段提示抽取结构化字段' : '') + '。\n' +
    '输出纯 JSON：{"summary":"...","tags":["..."],"fields":{}}，不要 markdown 代码块，不要解释文字。' + hintTxt;
  const user = ('标题：' + (item.title || '') + '\n' + (item.desc || '')).slice(0, 8000);
  const raw = await callLLM(system, user);
  const j = extractJSON(raw);
  item.ai = {
    status: 'done',
    summary: String(j.summary || '').slice(0, 300),
    tags: Array.isArray(j.tags) ? j.tags.map(String).slice(0, 8) : [],
    fields: (j.fields && typeof j.fields === 'object') ? j.fields : {},
    at: nowISO(),
  };
  saveItems();
  return item.ai;
}
async function aiProcessItem(item) {
  item.ai = { status: 'pending', at: nowISO() };
  saveItems();
  try { await aiSummarizeItem(item); log('ai', item.id + ' 摘要完成'); }
  catch (e) {
    item.ai = { status: 'error', error: String(e.message || e).slice(0, 200), at: nowISO() };
    saveItems();
    log('ai', item.id + ' 摘要失败：' + item.ai.error);
  }
}

/* LLM 文本面也用中文键——别把 score=394 这类英文键漏进答案/表格
 * stats 走通用映射（与前端 STAT_LABELS 同款），extra 走插件 fieldHints 的 label */
const STATS_CN = {
  like: '赞', likes: '赞', digg: '赞', upvote: '赞',
  favorite: '藏', favorites: '藏', collect: '藏', fav: '藏', star: '星',
  share: '分享', shares: '分享', forward: '转',
  comment: '评', comments: '评', reply: '回',
  view: '看', views: '看', read: '读', play: '播', plays: '播',
  score: '评分', score_count: '评分数', watch: '播放'
};
function hintLabel(source, key) {
  const mod = pluginById(source);
  const h = mod && pluginEnabled(source) && Array.isArray(mod.fieldHints) && mod.fieldHints.find(x => x && x.key === key);
  return (h && h.label) || key;
}

function sourceText(item) {
  const extra = (item.extra && typeof item.extra === 'object')
    ? Object.entries(item.extra).filter(([, v]) => v !== '' && v != null).map(([k, v]) => hintLabel(item.source, k) + ': ' + (Array.isArray(v) ? v.join('/') : String(v))).join('，')
    : '';
  const stats = (item.stats && typeof item.stats === 'object' && Object.keys(item.stats).length)
    ? Object.entries(item.stats).filter(([, v]) => Number(v) > 0).map(([k, v]) => (STATS_CN[k] || k) + '=' + v).join('，')
    : '';
  const aiTxt = (item.ai && item.ai.summary) ? '摘要：' + item.ai.summary : '';
  return '[' + item.n + '] ' + (item.title || '（无标题）') +
    '\n来源：' + item.source + '｜作者：' + (item.author || '-') +
    (extra ? '\n结构化：' + extra : '') +
    (stats ? '\n数据：' + stats : '') +
    '\n正文：' + String(item.desc || '').slice(0, 1500) +
    (aiTxt ? '\n' + aiTxt : '');
}

/* ---------- 输入分类器（单口径总闸） ---------- */
const URL_RE = /https?:\/\/[^\s"'<>]+/i;
function extractLink(text) {
  const m = String(text || '').match(URL_RE);
  if (!m) return null;
  return m[0].replace(/[)\]}>.,;:!?"」』）】》、，。！？；：]+$/, '');
}
async function handleResolve(input) {
  const link = extractLink(input);
  if (link) {
    const claimers = plugins.filter(p => pluginEnabled(p.id) && p.roles.includes('parseLink') && (() => { try { return p.canHandle(link); } catch { return false; } })());
    if (!claimers.length) return { ok: false, error: '没有源插件认领这个链接', results: [] };
    const results = [];
    for (const p of claimers) {
      try {
        const items = await p.resolve({ input: link, mode: 'parseLink', config: pluginConfig(p.id), fetcher: makeFetcher(p) }) || [];
        pluginErrors.delete(p.id);
        results.push({ pluginId: p.id, ok: true, items });
      } catch (e) {
        notePluginError(p.id, e);
        results.push({ pluginId: p.id, ok: false, error: String(e && e.message || e) });
      }
    }
    return { ok: results.some(r => r.ok), results };
  }
  /* 非链接 → 关键词，扇出所有启用的 search 位插件；各自的错各自成条目，不连坐 */
  const searchers = plugins.filter(p => pluginEnabled(p.id) && p.roles.includes('search'));
  if (!searchers.length) return { ok: false, error: '没有可用的搜索源插件', results: [] };
  const settled = await Promise.allSettled(searchers.map(p =>
    p.resolve({ input: String(input).trim(), mode: 'search', config: pluginConfig(p.id), fetcher: makeFetcher(p) })));
  const results = settled.map((r, i) => {
    const pid = searchers[i].id;
    if (r.status === 'fulfilled') {
      pluginErrors.delete(pid);
      return { pluginId: pid, ok: true, items: Array.isArray(r.value) ? r.value : [] };
    }
    notePluginError(pid, r.reason);
    return { pluginId: pid, ok: false, error: String(r.reason && r.reason.message || r.reason) };
  });
  return { ok: true, results };
}

/* ---------- HTTP 服务 ---------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.avif': 'image/avif', '.svg': 'image/svg+xml', '.mp4': 'video/mp4',
  '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8',
};
function serveFile(res, full, root) {
  const rel = path.resolve(full);
  if (!rel.startsWith(path.resolve(root))) { res.writeHead(403); res.end('不许越界'); return; }
  if (!fs.existsSync(rel) || !fs.statSync(rel).isFile()) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(rel).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(rel).pipe(res);
}
function sendJSON(res, obj, code = 200) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function readBody(req, limit = 20 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => { size += c.length; if (size > limit) { req.destroy(); return reject(new Error('请求体太大')); } chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
async function readBodyJSON(req) {
  const t = await readBody(req);
  if (!t.trim()) throw new Error('请求体是空的');
  try { return JSON.parse(t); } catch (e) { throw new Error('请求体不是合法 JSON'); }
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = decodeURIComponent(u.pathname);
  try {
    /* 静态：/ → index.html；/media/* → data/media/ */
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
      return serveFile(res, path.join(ROOT, 'index.html'), ROOT);
    }
    if (req.method === 'GET' && p.startsWith('/media/')) {
      return serveFile(res, path.join(MEDIA_DIR, '.' + p.slice('/media'.length)), MEDIA_DIR);
    }
    if (req.method === 'GET' && p.startsWith('/vendor/')) {
      return serveFile(res, path.join(VENDOR_DIR, '.' + p.slice('/vendor'.length)), VENDOR_DIR);
    }

    /* 插件面 */
    if (req.method === 'GET' && p === '/api/plugins') {
      const counts = {};   // 条目库按 source 计数
      for (const it of loadItems()) if (it && it.source) counts[it.source] = (counts[it.source] || 0) + 1;
      return sendJSON(res, { ok: true, plugins: plugins.map(m => ({
        id: m.id, name: m.name, version: m.version || '',
        roles: m.roles, kinds: m.kinds || [],
        hasConfig: !!(m.configSchema && Object.keys(m.configSchema).length),
        configSchema: m.configSchema || null,
        fieldHints: Array.isArray(m.fieldHints) ? m.fieldHints : [],   // 前端 fields 键显中文用
        hasProbe: typeof m.probeLogin === 'function',                  // 声明了探活的源才出「检测登录态」
        enabled: pluginEnabled(m.id),                                  // 启停闸（缺省 true）
        itemCount: counts[m.id] || 0,                                  // 本源已落库条目数
        lastError: pluginErrors.get(m.id) || null,                     // 最近一次 resolve 报错（内存，无则 null）
      })) });
    }
    if (req.method === 'POST' && p === '/api/plugins/reload') {
      const list = loadPlugins();
      log('plugins', '热重载：' + list.map(m => m.id).join(', '));
      return sendJSON(res, { ok: true, plugins: list.map(m => m.id) });
    }
    let m;
    if ((m = p.match(/^\/api\/plugins\/([^/]+)\/config$/))) {
      const mod = pluginById(m[1]);
      if (!mod) return sendJSON(res, { ok: false, error: '没有这个源插件：' + m[1] });
      if (req.method === 'GET') {
        return sendJSON(res, { ok: true, id: m[1], config: pluginConfig(m[1]), configSchema: mod.configSchema || null });
      }
      if (req.method === 'POST') {
        const body = await readBodyJSON(req);
        if (!body || typeof body !== 'object') return sendJSON(res, { ok: false, error: '请求体要是对象' });
        const schema = mod.configSchema || {};
        const patch = {};
        for (const k of Object.keys(schema)) if (k in body) patch[k] = String(body[k] == null ? '' : body[k]);
        if (!Object.keys(patch).length) return sendJSON(res, { ok: false, error: '这个源没有可设置的项' });
        const saved = savePluginConfig(m[1], patch);
        log('plugins', m[1] + ' 配置已更新（' + Object.keys(patch).join(',') + '）');
        return sendJSON(res, { ok: true, id: m[1], config: saved });
      }
    }
    if ((m = p.match(/^\/api\/plugins\/([^/]+)\/enabled$/)) && req.method === 'POST') {
      const mod = pluginById(m[1]);
      if (!mod) return sendJSON(res, { ok: false, error: '没有这个源插件：' + m[1] });
      const body = await readBodyJSON(req);
      const enabled = !!(body && body.enabled);
      savePluginConfig(m[1], { _enabled: enabled });   // 落盘即生效（路由面每次现读），不需 reload
      log('plugins', m[1] + (enabled ? ' 已启用' : ' 已停用'));
      return sendJSON(res, { ok: true, id: m[1], enabled: pluginEnabled(m[1]) });
    }
    if ((m = p.match(/^\/api\/plugins\/([^/]+)\/probe$/)) && req.method === 'POST') {
      const mod = pluginById(m[1]);
      if (!mod) return sendJSON(res, { ok: false, error: '没有这个源插件：' + m[1] });
      if (!pluginEnabled(m[1])) return sendJSON(res, { ok: false, error: '该源已停用，先启用再检测登录态' });
      const st = await runCookieProbe(mod, true);
      return sendJSON(res, { ok: st.ok, id: m[1], status: st });
    }

    /* 输入分类器 */
    if (req.method === 'POST' && p === '/api/resolve') {
      const body = await readBodyJSON(req);
      if (!body || typeof body.input !== 'string' || !body.input.trim()) return sendJSON(res, { ok: false, error: 'input 是空的' });
      const t0 = Date.now();
      const out = await handleResolve(body.input);
      log('resolve', (out.results || []).map(r => r.pluginId + (r.ok ? '(' + ((r.items || []).length) + ')' : '(错)')).join(' ') + ' · ' + (Date.now() - t0) + 'ms');
      return sendJSON(res, out);
    }

    /* 条目库 */
    if (req.method === 'POST' && p === '/api/collect') {
      const body = await readBodyJSON(req);
      const list = Array.isArray(body && body.items) ? body.items : [];
      if (!list.length) return sendJSON(res, { ok: false, error: 'items 是空的' });
      const added = [], skipped = [];
      for (const it of list) {
        if (!it || typeof it.url !== 'string' || !it.url || typeof it.source !== 'string' || !it.source) continue;
        const id = itemId(it.source, it.url);
        if (loadItems().find(x => x.id === id)) { skipped.push(id); continue; }
        const item = Object.assign({}, it, {
          id,
          kind: it.kind || 'text',
          title: String(it.title || ''),
          desc: String(it.desc || ''),
          author: String(it.author || ''),
          stats: (it.stats && typeof it.stats === 'object') ? it.stats : {},
          media: Array.isArray(it.media) ? it.media.filter(x => x && typeof x.url === 'string') : [],
          publishedAt: it.publishedAt || null,
          raw: it.raw ? JSON.stringify(it.raw).slice(0, 4000) : null,
          extra: (it.extra && typeof it.extra === 'object') ? it.extra : {},
          starred: false,
          collectedAt: nowISO(),
        });
        loadItems().unshift(item);
        added.push(item);
      }
      if (added.length) {
        saveItems();
        log('collect', '落库 ' + added.length + ' 条' + (skipped.length ? '，跳过重复 ' + skipped.length + ' 条' : ''));
        /* 异步：媒体代抓 + AI 加工（不阻塞响应） */
        for (const item of added) {
          Promise.allSettled([fetchMediaFor(item), aiProcessItem(item)])
            .catch(e => log('collect', item.id + ' 后台加工异常：' + String(e && e.message || e).slice(0, 120)));
        }
      }
      return sendJSON(res, { ok: true, added: added.map(x => x.id), skipped });
    }
    if (req.method === 'GET' && p === '/api/items') {
      const q = u.searchParams;
      let items = loadItems();
      const source = q.get('source'); if (source) items = items.filter(x => x.source === source);
      const kind = q.get('kind'); if (kind) items = items.filter(x => x.kind === kind);
      const tag = q.get('tag'); if (tag) items = items.filter(x => (x.ai && Array.isArray(x.ai.tags) && x.ai.tags.some(t => String(t).toLowerCase() === tag.toLowerCase())));
      const kw = q.get('q'); if (kw) items = items.filter(x => ((x.title || '') + (x.desc || '')).toLowerCase().includes(kw.toLowerCase()));
      return sendJSON(res, { ok: true, items });
    }
    if (req.method === 'POST' && (m = p.match(/^\/api\/items\/([0-9a-zA-Z_-]+)\/star$/))) {
      const item = loadItems().find(x => x.id === m[1]);
      if (!item) return sendJSON(res, { ok: false, error: '没有这条内容：' + m[1] });
      const body = await readBodyJSON(req);
      item.starred = !!(body && body.starred);
      saveItems();
      return sendJSON(res, { ok: true, id: item.id, starred: item.starred });
    }

    /* AI 面板 */
    if (req.method === 'POST' && p === '/api/ai') {
      const body = await readBodyJSON(req);
      const action = body && body.action;
      const ids = Array.isArray(body && body.ids) ? body.ids : [];
      const picked = ids.map(id => loadItems().find(x => x.id === id)).filter(Boolean);
      if (!picked.length) return sendJSON(res, { ok: false, error: '没选中任何条目（或都已被删）' });
      picked.forEach((x, i) => { x.n = i + 1; });
      if (action === 'summarize') {
        if (picked.length !== 1) return sendJSON(res, { ok: false, error: '摘要一次只处理一条' });
        const ai = await aiSummarizeItem(picked[0]); // 出错自然抛给外层
        return sendJSON(res, { ok: true, ai });
      }
      if (action === 'compare') {
        if (picked.length < 2) return sendJSON(res, { ok: false, error: '对比至少要选两条' });
        const md = await callLLM(
          '你是内容对比助手。输出 markdown：一个对比表格（每行一条内容，列自选关键维度；表格不超过 5 列，放不下的关键信息写进结论文段），表格后给一段简短结论（≤80字）。直接输出 markdown 正文，不要代码块包裹。',
          picked.map(sourceText).join('\n\n'));
        return sendJSON(res, { ok: true, markdown: md });
      }
      if (action === 'ask') {
        const question = String(body.question || '').trim();
        if (!question) return sendJSON(res, { ok: false, error: '问题不能为空' });
        const answer = await callLLM(
          '你是资料问答助手。只根据给定资料回答，引用处标注 [n]（n 为资料序号），资料里没有的信息直说没有，不要编造。',
          picked.map(sourceText).join('\n\n') + '\n\n问题：' + question);
        return sendJSON(res, { ok: true, answer });
      }
      return sendJSON(res, { ok: false, error: '不认识的 action：' + action });
    }

    sendJSON(res, { ok: false, error: '没有这个接口：' + p }, 404);
  } catch (e) {
    log('http', p + ' 出错：' + String(e && e.message || e).slice(0, 200));
    sendJSON(res, { ok: false, error: String(e && e.message || e) });
  }
});

loadPlugins();
scheduleCookieProbes();
const PORT = Number(process.env.PORT || config().server.port || 3010);
server.listen(PORT, () => log('boot', 'Fathom listening on ' + PORT + ' · 插件：' + plugins.map(m => m.id).join(', ')));
