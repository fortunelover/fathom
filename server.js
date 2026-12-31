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
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const DATA = path.resolve(process.env.FATHOM_DATA || path.join(ROOT, 'data'));
fs.mkdirSync(DATA, { recursive: true });
const WEB = path.join(ROOT, 'web');
const review = process.env.FATHOM_UI === 'listings';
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
const { nowISO } = require('./plugins/base');
const { openLibrary } = require('./lib/library');
const { itemActions } = require('./lib/items-api');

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
  const minMs = Math.max(3000, Number(config().fetch.min_interval_ms) || 3000);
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
      return httpGet(url, { headers, redirects: opts.redirects, timeout: opts.timeout || Number(config().fetch.timeout_ms || 30000) });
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
const references = require('./lib/references').references(path.join(DATA,'references.json'), writeJSON);
const { openCommunities, fetchAndSaveCommunity, cleanCommunityName, compact: compactCommunity } = require('./lib/house-community');
const houseCommunities = openCommunities(path.join(DATA, 'house-communities.json'), writeJSON);
const { openCoords } = require('./lib/house-coords');
const { readLaunchArchives, importFilings } = require('./lib/house-launch');
const houseCoords = openCoords(path.join(DATA, 'community-coords.json'), writeJSON, {
  houseDbPath: path.join(ROOT, 'housing', 'data', 'house.db'),
  watchedStore: houseCommunities,
});
const communityFetches = new Map();
const coordFetches = new Map();
const {createAccount,permittedHere}=require('./lib/xhs-account');
const xhsAccount=createAccount({vault:require('./lib/xhs-vault').openVault(DATA)});
const library = openLibrary(ITEMS_PATH, writeJSON);
const loadItems = library.all;
const saveItems = library.persist;
const items = itemActions({
  library, pluginById, pluginEnabled, pluginConfig, makeFetcher, dataDir: DATA,
  afterSave({ added, refreshed, downloads }) {
    if (added.length || refreshed.length) log('collect', '新增 ' + added.length + ' 条，更新 ' + refreshed.length + ' 条');
    for (const item of downloads) fetchMediaFor(item).catch(e => log('media', e.message));
    for (const item of added) {
      // Structured sources are usable offline. AI remains available on request.
      if (pluginById(item.source)?.observationKey || config().ai.enabled === false) continue;
      aiProcessItem(item).catch(e => log('ai', e.message));
    }
  },
});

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
  if (aiCfg.enabled === false) throw new Error('当前实例未启用 AI');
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
    '\n来源：' + (item.sourceLabel || item.source) + '｜作者：' + (item.author || '-') +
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
async function handleResolve(input, sources) {
  const link = extractLink(input);
  const inScope = p => pluginEnabled(p.id) && (!Array.isArray(sources) || sources.includes(p.id));
  if (link) {
    const claimers = plugins.filter(p => inScope(p) && p.roles.includes('parseLink') && (() => { try { return p.canHandle(link); } catch { return false; } })());
    if (!claimers.length) {
      const names = plugins.filter(p => inScope(p) && p.roles.includes('parseLink')).map(p => p.name);
      return { ok: false, error: names.length ? '当前支持解析的来源为' + names.join('、') : '当前分区没有可用的链接解析来源', results: [] };
    }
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
  const searchers = plugins.filter(p => inScope(p) && p.roles.includes('search'));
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
  '.mjs': 'text/javascript; charset=utf-8',
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.avif': 'image/avif', '.svg': 'image/svg+xml', '.mp4': 'video/mp4',
  '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8',
};
function serveFile(res, full, root) {
  const rel = path.resolve(full);
  if (!rel.startsWith(path.resolve(root) + path.sep)) { res.writeHead(403); res.end('不许越界'); return; }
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
  try {
    const u = new URL(req.url, 'http://x');
    const p = decodeURIComponent(u.pathname);
    /* 静态：/ → index.html；/media/* → data/media/ */
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
      if (review && process.env.FATHOM_HOST === '127.0.0.1') res.setHeader('X-Frame-Options','DENY');
      const base = review ? WEB : ROOT;
      return serveFile(res, path.join(base, 'index.html'), base);
    }
    if (req.method === 'GET' && p === '/library.html') {
      return serveFile(res, path.join(ROOT, 'index.html'), ROOT);
    }
    if (req.method === 'GET' && p.startsWith('/web/')) {
      return serveFile(res, path.join(WEB, p.slice(5)), WEB);
    }
    if (req.method === 'GET' && p.startsWith('/media/')) {
      return serveFile(res, path.join(MEDIA_DIR, '.' + p.slice('/media'.length)), MEDIA_DIR);
    }
    if (req.method === 'GET' && p.startsWith('/vendor/')) {
      return serveFile(res, path.join(VENDOR_DIR, '.' + p.slice('/vendor'.length)), VENDOR_DIR);
    }

    if (p.startsWith('/api/xhs-account/')) {
      if (!permittedHere(req) || process.env.FATHOM_HOST !== '127.0.0.1')
        return sendJSON(res,{ok:false,error:'绑定仅在本机预览中可用'},403);
      const action=p.slice('/api/xhs-account/'.length);
      if (!['status','start','poll','cancel','check','revoke','forget'].includes(action))
        return sendJSON(res,{ok:false,error:'账号操作不存在'},404);
      let body;
      try { body=JSON.parse(await readBody(req,2048)); }
      catch { return sendJSON(res,{ok:false,error:'账号请求格式错误'},400); }
      const state=await xhsAccount.run(action,body);
      return sendJSON(res,{ok:true,state});
    }
    if (p === '/api/market/review') {
      if (!review || process.env.FATHOM_HOST!=='127.0.0.1' || DATA!==path.join(ROOT,'.review') || !permittedHere(req))
        return sendJSON(res,{ok:false,error:'调研导入仅限本机预览'},403);
      const {importMarket}=await import('./lib/market-import.mjs');
      let input;
      try { input=JSON.parse(await readBody(req,1024*1024)); }
      catch { return sendJSON(res,{ok:false,error:'调研数据格式错误'},400); }
      return sendJSON(res,{ok:true,...importMarket(input,references)});
    }
    if (p === '/api/references' && req.method === 'GET') {
      return sendJSON(res,{ok:true,rows:references.list(),ocr:process.platform==='win32'});
    }
    if (req.method === 'POST' && (p === '/api/references' || p === '/api/references/ocr')) {
      if (!/^application\/json\b/i.test(req.headers['content-type'] || '') ||
          (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host))
        return sendJSON(res,{ok:false,error:'仅接受本站 JSON 请求'},403);
      const body = await readBodyJSON(req);
      if (p.endsWith('/ocr')) {
        return sendJSON(res,{ok:true,text:await require('./lib/ocr').recognize(body.png)});
      }
      const { manualWarnings } = await import('./lib/market-review.mjs');
      return sendJSON(res,{ok:true,...references.change(body,manualWarnings)});
    }
    if (p === '/api/house/communities' && req.method === 'GET') {
      return sendJSON(res, { ok: true, communities: houseCommunities.summaries() });
    }
    if (req.method === 'POST' && (p === '/api/house/communities' || p === '/api/house/communities/remove')) {
      if (!/^application\/json\b/i.test(req.headers['content-type'] || '') ||
          (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host))
        return sendJSON(res, { ok: false, error: '仅接受本站 JSON 请求' }, 403);
      const body = await readBodyJSON(req);
      if (p.endsWith('/remove')) {
        const name = cleanCommunityName(body?.name);
        houseCommunities.remove(name);
        pluginById('house')?.clearCache?.();
        return sendJSON(res, { ok: true, communities: houseCommunities.summaries() });
      }
      const name = cleanCommunityName(body?.name);
      const houseMod = pluginById('house');
      if (!houseMod || !pluginEnabled('house')) return sendJSON(res, { ok: false, error: '房源插件未启用' });
      const key = compactCommunity(name);
      let pending = communityFetches.get(key);
      if (!pending) {
        pending = (async () => {
          const { reviewMarket } = await import('./lib/market-review.mjs');
          const result = await fetchAndSaveCommunity({
            name,
            fetcher: makeFetcher(houseMod),
            store: houseCommunities,
            references,
            reviewMarket,
          });
          if (result.community?.lat != null && result.community?.lng != null) {
            houseCoords.save({
              name: result.community.name,
              lat: result.community.lat,
              lng: result.community.lng,
              coordSys: result.community.coordSys || 'bd09',
              source: 'fang',
            });
          }
          houseMod.clearCache?.();
          return result;
        })().finally(() => {
          if (communityFetches.get(key) === pending) communityFetches.delete(key);
        });
        communityFetches.set(key, pending);
      }
      const result = await pending;
      return sendJSON(res, { ok: true, ...result, communities: houseCommunities.summaries() });
    }
    if (p === '/api/house/map-coords' && req.method === 'GET') {
      return sendJSON(res, { ok: true, coords: houseCoords.all() });
    }
    if (p === '/api/house/coords/locate' && req.method === 'POST') {
      if (!/^application\/json\b/i.test(req.headers['content-type'] || '') ||
          (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host))
        return sendJSON(res, { ok: false, error: '仅接受本站 JSON 请求' }, 403);
      const body = await readBodyJSON(req);
      const name = cleanCommunityName(body?.name);
      const houseMod = pluginById('house');
      if (!houseMod || !pluginEnabled('house')) return sendJSON(res, { ok: false, error: '房源插件未启用' });
      const key = compactCommunity(name);
      let pending = coordFetches.get(key);
      if (!pending) {
        pending = houseCoords.locateCommunity(name, { fetcher: makeFetcher(houseMod) })
          .finally(() => {
            if (coordFetches.get(key) === pending) coordFetches.delete(key);
          });
        coordFetches.set(key, pending);
      }
      const coord = await pending;
      return sendJSON(res, { ok: true, coord, coords: houseCoords.all() });
    }
    if (p === '/api/house/launch' && req.method === 'GET') {
      const archives = readLaunchArchives(DATA);
      return sendJSON(res, {
        ok: true,
        communities: archives.map(c => ({
          name: c.name, filingName: c.filingName || '', launchDate: c.launchDate || '',
          saleType: c.saleType || '', filingAvgPrice: c.filingAvgPrice || null,
          buildingsCount: (c.buildings || []).length, plansCount: (c.plans || []).length,
          filingCount: (c.filings || []).length,
        })),
      });
    }
    if (p === '/api/house/launch/import' && req.method === 'POST') {
      if (!/^application\/json\b/i.test(req.headers['content-type'] || '') ||
          (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host))
        return sendJSON(res, { ok: false, error: '仅接受本站 JSON 请求' }, 403);
      const body = await readBodyJSON(req);
      const result = importFilings({
        dir: DATA,
        communityName: body?.communityName,
        filingName: body?.filingName,
        text: body?.text,
        rows: body?.rows,
        replace: body?.replace === true,
        apply: body?.apply === true,
      });
      if (result.apply) pluginById('house')?.clearCache?.();
      return sendJSON(res, { ok: true, ...result });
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
        browseFields: m.browseFields || [],
        hasHistory: typeof m.history === 'function',
        manualEntry: !!m.manualEntry,
        hasCatalog: typeof m.catalog === 'function', canRecheck: typeof m.recheck === 'function',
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
    if (req.method === 'GET' && (m = p.match(/^\/api\/plugins\/([^/]+)\/(browse|history|catalog)$/))) {
      const mod = pluginById(m[1]);
      const action = m[2];
      if (!mod || typeof mod[action] !== 'function') return sendJSON(res, { ok: false, error: '该源未提供此功能' });
      if (!pluginEnabled(mod.id)) return sendJSON(res, { ok: false, error: '该源已停用' });
      const rows = await mod[action]({ query: u.searchParams, config: pluginConfig(mod.id), fetcher: makeFetcher(mod), dataDir: DATA,
        ...(mod.id==='house' && action==='catalog' ? {coords:houseCoords.all()} : {}) });
      return sendJSON(res, { ok: true, rows });
    }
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
      const out = await handleResolve(body.input, body.sources);
      log('resolve', (out.results || []).map(r => r.pluginId + (r.ok ? '(' + ((r.items || []).length) + ')' : '(错)')).join(' ') + ' · ' + (Date.now() - t0) + 'ms');
      return sendJSON(res, out);
    }

    /* 条目库 */
    if (req.method === 'GET' && p === '/api/items') {
      const rows = items.list(u.searchParams);
      if (u.searchParams.get('starred') !== '1') return sendJSON(res, { ok: true, items: rows });
      const cards = rows.map(({ raw, ai, ...row }) => row);
      return sendJSON(res, { ok: true, items: cards });
    }
    if (req.method === 'POST' && (p === '/api/items/candidate' || p === '/api/collect' ||
        (m = p.match(/^\/api\/items\/([0-9a-zA-Z_-]+)\/(decision|star|recheck)$/)))) {
      const body = await readBodyJSON(req);
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('缺少条目资料');
      const result = p === '/api/collect' ? await items.collect(body)
        : p === '/api/items/candidate' ? await items.candidate(body)
        : await items.change(m[1], m[2], body);
      return sendJSON(res, { ok: true, ...result });
    }

    /* AI 面板 */
    if (req.method === 'POST' && p === '/api/ai') {
      const body = await readBodyJSON(req);
      const action = body && body.action;
      const ids = Array.isArray(body && body.ids) ? body.ids : [];
      const picked = ids.map(id => loadItems().find(x => x.id === id)).filter(Boolean);
      if (!picked.length) return sendJSON(res, { ok: false, error: '没选中任何条目（或都已被删）' });
      const numbered = picked.map((row, i) => ({ ...row, n: i + 1 }));
      if (action === 'summarize') {
        if (picked.length !== 1) return sendJSON(res, { ok: false, error: '摘要一次只处理一条' });
        const ai = await aiSummarizeItem(picked[0]); // 出错自然抛给外层
        return sendJSON(res, { ok: true, ai });
      }
      if (action === 'compare') {
        if (picked.length < 2) return sendJSON(res, { ok: false, error: '对比至少要选两条' });
        const md = await callLLM(
          '你是内容对比助手。输出 markdown：一个对比表格（每行一条内容，列自选关键维度；表格不超过 5 列，放不下的关键信息写进结论文段），表格后给一段简短结论（≤80字）。直接输出 markdown 正文，不要代码块包裹。',
          numbered.map(sourceText).join('\n\n'));
        return sendJSON(res, { ok: true, markdown: md });
      }
      if (action === 'ask') {
        const question = String(body.question || '').trim();
        if (!question) return sendJSON(res, { ok: false, error: '问题不能为空' });
        const answer = await callLLM(
          '你是资料问答助手。只根据给定资料回答，引用处标注 [n]（n 为资料序号），资料里没有的信息直说没有，不要编造。',
          numbered.map(sourceText).join('\n\n') + '\n\n问题：' + question);
        return sendJSON(res, { ok: true, answer });
      }
      return sendJSON(res, { ok: false, error: '不认识的 action：' + action });
    }

    sendJSON(res, { ok: false, error: '没有这个接口：' + p }, 404);
  } catch (e) {
    log('http', (req.url || '').split('?')[0] + ' 出错：' + String(e && e.message || e).slice(0, 200));
    sendJSON(res, { ok: false, error: String(e && e.message || e) });
  }
});

loadPlugins();
scheduleCookieProbes();
const PORT = Number(process.env.PORT || config().server.port || 3010);
server.listen(PORT, process.env.FATHOM_HOST, () => log('boot', 'Fathom listening on ' + PORT + ' · 插件：' + plugins.map(m => m.id).join(', ')));
