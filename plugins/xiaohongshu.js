'use strict';
/*
 * Fathom 源插件：小红书（parseLink 位；search 位二期，见立项 §5/M1）
 * 工位 D-03，2026-11-08
 *
 * 实测通道（2026-11-08 curl 温和探测，无 cookie）：
 *   - 笔记页 https://www.xiaohongshu.com/explore/{note_id} → HTTP 200，
 *     302 落 /404?...error_code=300031（"当前笔记暂时无法浏览"），壳 HTML 里
 *     仍有 window.__INITIAL_STATE__，note.noteDetailMap 为空对象 → 即登录墙判据
 *   - https://www.xiaohongshu.com/explore（feed 首页）→ 302 → /login?...：无 cookie 全站登录墙
 *   - 短链 http://xhslink.com/{code}（已死码实测）→ 307 → 首页 www.xiaohongshu.com/：
 *     死短链落首页是稳定坑，须按"落点无 note_id"报失效
 *   - __INITIAL_STATE__ 位置：`window.__INITIAL_STATE__=` 之后、`</script>` 之前，
 *     含裸 undefined 值，须清洗成 null 再 JSON.parse（立项已知坑，实锤）
 *   - 字段路径以 note.noteDetailMap[note_id].note 为正典（顶层不再有平铺 noteDetailMap，
 *     但旧版有——两路都试，见 _pickNote）
 *
 * 铁律遵守：只用注入 fetcher（宿主限速+UA+cookie 单点）；Item 顶层零域词，
 * 笔记特有概念（话题/发布地/xsec_token）只进 extra 与 fieldHints。
 */

const { makeItem } = require('./base.js');

// 笔记 id：24 位十六进制（近年实锤），兼容旧 16~32 位形态
const NOTE_ID_RE = /(?:\/explore\/|\/discovery\/item\/|\/notes\/)([0-9a-f]{16,32})/i;
const SHORT_HOST_RE = /xhslink\.com/i;
const LONG_HOST_RE = /xiaohongshu\.com/i;

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

const NEED_COOKIE_MSG = '小红书需要 Cookie：右上角「源设置」→小红书→贴入浏览器 Cookie 后重试';

const plugin = {
  id: 'xiaohongshu',
  name: '小红书',
  version: '0.1.0',
  roles: ['parseLink'],
  kinds: ['image', 'text', 'video'],

  canHandle(input) {
    if (!input || typeof input !== 'string') return false;
    return LONG_HOST_RE.test(input) || SHORT_HOST_RE.test(input);
  },

  /* Cookie 探活（宿主保活巡检/手动检测用，NAS 自持的关键位）：
   * 带 cookie 访问 explore 首页。真判据（2026-11-08 实锤）：会话有效=不被 302 到登录墙、
   * 页面带 __INITIAL_STATE__（feed 是客户端渲染，笔记链不作判据，抓到就顺手做全链强校验）。
   * 活着=这次访问本身就把服务端会话续了。域知识住插件侧。 */
  async probeLogin({ config, fetcher }) {
    const cookie = (config && config.cookie || '').trim();
    if (!cookie) return { ok: false, error: NEED_COOKIE_MSG };
    let html;
    try {
      html = await httpText(fetcher, 'https://www.xiaohongshu.com/explore', {
        headers: {
          'User-Agent': UA,
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9',
          'Referer': 'https://www.xiaohongshu.com/',
        },
      });
    } catch (e) {
      return { ok: false, error: '探活请求失败：' + ((e && e.message) || e) };
    }
    const loginish = /qrcode|扫码登录|login-container|\/login\?/.test(html);
    const hasState = /window\.__INITIAL_STATE__/.test(html);
    if (loginish || !hasState) {
      return { ok: false, error: loginish ? '会话已失效（被登录墙拦截）——重新扫码或更新 Cookie' : '页面无数据块，会话疑似失效' };
    }
    const m = html.match(/\/(?:explore|discovery\/item)\/([0-9a-f]{16,32})/);
    if (!m) return { ok: true, note: '会话有效（首页 feed 为客户端渲染，未做强链校验）' };
    try {
      const items = await this.resolve({ input: 'https://www.xiaohongshu.com/explore/' + m[1], mode: 'parseLink', config, fetcher });
      const first = items && items[0];
      return { ok: true, note: '会话有效，全链校验通过' + (first && first.title ? '：' + String(first.title).slice(0, 30) : '') };
    } catch (e) {
      return { ok: true, note: '会话有效，但顺手的强链校验失败（' + String((e && e.message) || e).slice(0, 60) + '）' };
    }
  },

  configSchema: {
    cookie: {
      type: 'password',
      title: 'Cookie',
      hint: '电脑浏览器登录小红书→F12→网络→任意请求→复制整条 cookie 贴这里',
    },
  },

  // 笔记通用结构化位（不塞车型域词）
  fieldHints: [
    { key: 'tags', label: '话题标签', type: 'string' },
    { key: 'location', label: '发布地', type: 'string' },
  ],

  async resolve({ input, mode, config, fetcher }) {
    if (mode !== 'parseLink') {
      throw new Error('小红书搜索位二期支持，当前请直接贴笔记链接（电脑浏览器分享链接即可）');
    }
    if (!fetcher) throw new Error('小红书插件未拿到宿主 fetcher，无法请求（请联系开发）');
    const cookie = (config && config.cookie || '').trim();
    if (!cookie) throw new Error(NEED_COOKIE_MSG);

    // 1. 抽链接
    const link = extractLink(String(input || ''));
    if (!link) {
      throw new Error('没在小红书输入里找到链接：请贴 xiaohongshu.com 笔记链接或 xhslink.com 短链');
    }

    // 2. 短链展开 / 长链直接取 note_id
    let noteUrl = link;
    let noteId = matchNoteId(noteUrl);
    if (!noteId && SHORT_HOST_RE.test(noteUrl)) {
      noteUrl = await expandShortLink(noteUrl, fetcher);
      noteId = matchNoteId(noteUrl);
      if (!noteId) {
        throw new Error('小红书短链已失效（落点是首页，非笔记页）：请重新在 App/网页里分享一条新链接');
      }
    }
    if (!noteId) {
      throw new Error('链接里没有笔记 ID：请贴形如 xiaohongshu.com/explore/xxxx 的笔记链接');
    }

    // 3. 请求笔记页 HTML（fetcher 已带限速/UA/cookie）
    const pageUrl = 'https://www.xiaohongshu.com/explore/' + noteId;
    let html;
    try {
      html = await httpText(fetcher, pageUrl, {
        headers: {
          'User-Agent': UA,
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9',
          'Referer': 'https://www.xiaohongshu.com/',
          'Cookie': cookie, // 宿主也会注入；重复头以宿主为准时此行无害
        },
      });
    } catch (e) {
      const msg = (e && e.message) || String(e);
      if (msg === '__LOGIN_WALL__') throw new Error(NEED_COOKIE_MSG + '（无有效 Cookie 时笔记页 302 跳登录）');
      throw new Error('小红书笔记页请求失败：' + msg + '（稍后再试；仍失败请检查 Cookie 是否过期）');
    }

    // 4. 解析 __INITIAL_STATE__
    const parsed = parseInitialState(html);
    if (!parsed.state) {
      const why = parsed.reason === 'no-block'
        ? '页面里没找到 __INITIAL_STATE__（多半被登录墙拦了）'
        : '页面数据块解析失败（' + parsed.reason + '）';
      throw new Error(NEED_COOKIE_MSG + '（' + why + '）');
    }
    const state = parsed.state;
    const note = pickNote(state, noteId);
    if (!note || (!note.title && !note.desc && !note.noteId)) {
      throw new Error(NEED_COOKIE_MSG + '（笔记数据为空：无 cookie 时小红书返回"当前笔记暂时无法浏览"）');
    }

    // 5. 组装 Item（顶层零域词）
    return [toItem(note, noteId)];
  },
};

/* ---------- 工具函数（域词允许住这） ---------- */

function extractLink(text) {
  const m = text.match(/https?:\/\/[^\s"'<>()【】（）]+/i);
  if (m && (LONG_HOST_RE.test(m[0]) || SHORT_HOST_RE.test(m[0]))) return m[0];
  // 分享文案常丢 scheme："xhslink.com/xxx，复制本条信息…"
  const m2 = text.match(/(?:www\.)?(?:xhslink\.com|xiaohongshu\.com)\/[^\s"'<>()【】（）]+/i);
  return m2 ? (m2[0].startsWith('http') ? m2[0] : 'https://' + m2[0]) : null;
}

function matchNoteId(url) {
  const m = url.match(NOTE_ID_RE);
  return m ? m[1] : null;
}

/** 短链展开：优先 redirect:manual 读 Location；宿主强制 follow 时用 res.url 兜底 */
async function expandShortLink(url, fetcher) {
  let candidate = url;
  for (let i = 0; i < 3 && SHORT_HOST_RE.test(candidate); i++) {
    let next = null;
    try {
      const res = await fetcher(candidate, { method: 'GET', redirect: 'manual', headers: { 'User-Agent': UA } });
      const loc = headerGet(res, 'location');
      const finalUrl = typeof res.url === 'string' ? res.url : null;
      const status = typeof res.status === 'number' ? res.status : 0;
      if (loc && status >= 300 && status < 400) next = absoluteUrl(loc, candidate);
      else if (finalUrl && finalUrl !== candidate) next = finalUrl;
    } catch (e) {
      // 某些宿主 fetcher 不认 redirect:manual，退回 follow 模式
      try {
        const res = await fetcher(candidate, { method: 'GET', headers: { 'User-Agent': UA } });
        const finalUrl = typeof res.url === 'string' ? res.url : null;
        if (finalUrl && finalUrl !== candidate) next = finalUrl;
      } catch (e2) {
        throw new Error('小红书短链展开失败：' + ((e2 && e2.message) || e2));
      }
    }
    if (!next) break;
    candidate = next;
  }
  return candidate;
}

function absoluteUrl(loc, base) {
  if (/^https?:\/\//i.test(loc)) return loc;
  if (loc.startsWith('//')) return 'https:' + loc;
  if (loc.startsWith('/')) {
    const u = new URL(base);
    return u.origin + loc;
  }
  return loc;
}

function headerGet(res, name) {
  try {
    if (typeof res.headers && typeof res.headers.get === 'function') return res.headers.get(name);
    if (res.headers && typeof res.headers === 'object') {
      const k = Object.keys(res.headers).find((x) => x.toLowerCase() === name);
      return k ? res.headers[k] : null;
    }
  } catch (_) { /* 忽略 */ }
  return null;
}

/** fetch-like 响应兼容取文本 */
async function httpText(fetcher, url, opts) {
  const res = await fetcher(url, opts || {});
  const text = typeof res.text === 'function' ? await res.text() : String(res);
  if (typeof res.ok === 'boolean' && !res.ok) {
    const st = res.status || 0;
    if (st >= 300 && st < 400) {
      // 实测：无/坏 cookie 时笔记页 302 → /login 或 /404?error_code=300031
      throw new Error('__LOGIN_WALL__');
    }
    throw new Error('HTTP ' + (st || '?'));
  }
  return text;
}

/** 从 HTML 截 __INITIAL_STATE__ JSON，清洗 undefined 后 parse；多路容错
 *  返回 { state } 或 { state: null, reason }，reason ∈ 'no-block' | '空输入' | parse 失败信息 */
function parseInitialState(html) {
  if (!html || typeof html !== 'string') return { state: null, reason: '空输入' };
  const m = html.match(/window\.__INITIAL_STATE__\s*=\s*([\s\S]*?)<\/script>/);
  if (!m) return { state: null, reason: 'no-block' };
  let raw = m[1].trim();
  raw = raw.replace(/;$/, ''); // 有的版本结尾带分号
  const cleaned = raw
    .replace(/(?<=[:,\[]\s*)undefined(?=\s*[,}\]])/g, 'null') // 已知坑：裸 undefined 值
    .replace(/(?<=[:,\[]\s*)NaN(?=\s*[,}\]])/g, 'null');
  try {
    return { state: JSON.parse(cleaned) };
  } catch (e1) {
    try {
      // 兜底：整段无脑替换（字符串里出现字面 undefined 的概率极低，两害相权）
      return { state: JSON.parse(raw.replace(/\bundefined\b/g, 'null').replace(/\bNaN\b/g, 'null')) };
    } catch (e2) {
      return { state: null, reason: (e2 && e2.message) || 'JSON 解析失败' };
    }
  }
}

/** noteDetailMap 两路取：新版 state.note.noteDetailMap，旧版 state.noteDetailMap */
function pickNote(state, noteId) {
  const tries = [];
  if (state.note && state.note.noteDetailMap) tries.push(state.note.noteDetailMap);
  if (state.noteDetailMap) tries.push(state.noteDetailMap);
  for (const map of tries) {
    if (!map || typeof map !== 'object') continue;
    const entry = map[noteId] || Object.values(map)[0];
    if (entry && entry.note) return entry.note;
    if (entry && entry.title) return entry; // 极旧版直接平铺
  }
  return null;
}

/** 计数容错："1.2万"/"3.4亿"/"123" → 数值 */
function parseCount(v) {
  if (v == null) return undefined;
  if (typeof v === 'number') return v;
  const s = String(v).trim();
  if (!s) return undefined;
  const m = s.match(/^([\d.]+)\s*(亿|万|w|k)?/i);
  if (!m) return undefined;
  let n = parseFloat(m[1]);
  if (!isFinite(n)) return undefined;
  const unit = (m[2] || '').toLowerCase();
  if (unit === '亿') n *= 1e8;
  else if (unit === '万' || unit === 'w') n *= 1e4;
  else if (unit === 'k') n *= 1e3;
  return Math.round(n);
}

/** 毫秒时间戳 → ISO8601 带本地时区偏移（契约铁律） */
function msToISO(ms) {
  if (!ms && ms !== 0) return null;
  const n = Number(ms);
  if (!isFinite(n) || n <= 0) return null;
  const d = new Date(n);
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const pad = (x) => String(Math.abs(x)).padStart(2, '0');
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
    'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) +
    sign + pad(Math.floor(Math.abs(off) / 60)) + ':' + pad(Math.abs(off) % 60);
}

/** 多路径取值：paths 依次尝试，返回第一个非空 */
function pick(obj, paths) {
  for (const p of paths) {
    let cur = obj;
    let ok = true;
    for (const key of p) {
      if (cur == null || typeof cur !== 'object') { ok = false; break; }
      cur = cur[key];
    }
    if (ok && cur != null && cur !== '') return cur;
  }
  return undefined;
}

/** 图集：多路径取原图 URL（新版本 urlDefault/infoList，旧版 url/urlPre） */
function pickImageUrl(img) {
  const direct = pick(img, [['urlDefault'], ['urlPre'], ['url'], ['original'], ['originalUrl']]);
  if (direct) return direct;
  const infoList = pick(img, [['infoList']]) || [];
  const sceneOrder = ['CRD_IMG_WEBP', 'CRD_WM_WEBP', 'CRD', 'WB_DFT'];
  for (const scene of sceneOrder) {
    const hit = infoList.find((x) => x && x.imageScene === scene && x.url);
    if (hit) return hit.url;
  }
  for (const x of infoList) if (x && x.url) return x.url;
  return null;
}

/** 视频：多路径取原视频流地址（h264 优先，h265/backup 兜底） */
function pickVideoUrl(note) {
  const streams = pick(note, [['video', 'media', 'stream']]) || {};
  for (const codec of ['h264', 'h265', 'h265Avatar', 'av1']) {
    const arr = streams[codec];
    if (Array.isArray(arr) && arr.length) {
      const url = pick(arr[0], [['masterUrl'], ['backupUrls', 0], ['url']]) ||
        (Array.isArray(arr[0].backupUrls) && arr[0].backupUrls[0]) || null;
      if (url) return url;
    }
  }
  return pick(note, [['video', 'consumer', 'originVideoKey'], ['video', 'url']]) || null;
}

function toItem(note, noteId) {
  const noteType = note.type || '';
  const imageList = Array.isArray(note.imageList) ? note.imageList : [];
  const videoUrl = pickVideoUrl(note);

  // 内容形态：官方视频笔记→video；有图→image；纯文字→text
  let kind = 'text';
  if (noteType === 'video' || videoUrl) kind = 'video';
  else if (imageList.length) kind = 'image';

  const media = [];
  if (kind === 'video' && videoUrl) {
    media.push({ url: videoUrl, type: 'video', alt: note.title || '' });
  }
  for (const img of imageList) {
    const u = pickImageUrl(img);
    if (u) media.push({ url: u, type: 'image', alt: pick(img, [['alt']]) || note.title || '' });
  }

  const stats = {};
  const interact = note.interactInfo || {};
  const liked = parseCount(pick(interact, [['likedCount'], ['liked']]));
  const collected = parseCount(pick(interact, [['collectedCount'], ['collected']]));
  const comments = parseCount(pick(interact, [['commentCount'], ['comments']]));
  const shares = parseCount(pick(interact, [['shareCount'], ['shared']]));
  if (liked != null) stats.likes = liked;
  if (collected != null) stats.saves = collected;
  if (comments != null) stats.comments = comments;
  if (shares != null) stats.shares = shares;

  const tagList = Array.isArray(note.tagList) ? note.tagList : [];
  const tags = tagList.map((t) => (t && (t.name || t.tagName)) || null).filter(Boolean);

  const item = makeItem('xiaohongshu', kind, {
    url: 'https://www.xiaohongshu.com/explore/' + noteId,
    title: String(pick(note, [['title'], ['displayTitle']]) || '').trim() || '(无标题笔记)',
    desc: String(note.desc || '').trim(),
    author: String(pick(note, [['user', 'nickname'], ['user', 'nickName'], ['nickname']]) || ''),
    stats,
    media,
    publishedAt: msToISO(pick(note, [['time'], ['lastUpdateTime'], ['createTime']])),
    raw: safeJson(note),
    extra: {
      noteType: noteType || undefined,
      tags: tags.length ? tags : undefined,
      ipLocation: note.ipLocation || undefined,
    },
  });
  // extra 里值为 undefined 的键整体删掉，保持干净
  for (const k of Object.keys(item.extra)) if (item.extra[k] === undefined) delete item.extra[k];
  return item;
}

function safeJson(obj) {
  try {
    let s = JSON.stringify(obj);
    if (s && s.length > 65536) s = s.slice(0, 65536) + '…(截断)';
    return s;
  } catch (_) { return null; }
}

module.exports = plugin;
