'use strict';
/*
 * Fathom 源插件：瓜子二手车（search + parseLink；kinds: card）
 * 工位 D-03，2026-11-08
 *
 * 实测通道（2026-11-08 curl 温和探测）：
 *   ✅ 可用①城市 SEO 落地页 https://www.guazi.com/{city}/（深圳=sz）
 *      ——服务端直出 40 张车卡（class="car-item"），含标题/年份/里程/城市/价格(万)/图/详情链接，
 *        无任何反爬。/sz/buy/ 老列表路由已 301 → /sz/（SPA 化），m.guazi.com 同一张 SEO 落地
 *   ✅ 可用②车源详情页 https://www.guazi.com/car-detail/c{id}.html
 *      ——SSR 直出：<h1> 车型全名；escaped-JSON 岛 priceArea.purchasePrice.priceString="6.92万"；
 *        label/value 参数表（首次上牌/表显里程/过户次数/变速箱/车源地/车身颜色/能源类型…）；
 *        image-public.guazistatic.com 图片直链。无反爬
 *   ❌ 挂账：全量关键词搜索 API GET https://mapi.guazi.com/guazi-seo/carList/list（GET，
 *      baseURL 见 chunk 0d8gilcfipd3y.js）→ {"code":-2003,"msg":"签名验证失败"}，
 *      带 gcinfo/gz_device_id cookie 亦然。签名生成器在更深一层懒加载 chunk（21 个已下 chunk 均无
 *      sign 逻辑），配套 /api/captcha/anticlimb/guard|check 验证码守卫 + turbopack WASM 加载痕迹。
 *      Node vm 补环境预估超 40 分钟止损线 → 挂账二期（2026-11-08 立项文档 §5 风险账）
 *
 * 因此 v1 口径：
 *   search    = 城市 SEO 落地 40 条样本 × 本地关键词过滤（诚实降级，命中面有限，0 命中时中文说明）
 *   parseLink = 详情页 SSR 全字段解析（完整可用）
 *
 * 铁律遵守：只用注入 fetcher；Item 顶层零域词（price/mileage 等通用词进 extra+fieldHints）。
 */

const { makeItem } = require('./base.js');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const SITE = 'https://www.guazi.com';
const HANGZHANG_NOTE = '瓜子全量搜索接口已升级为签名+验证码守卫（反爬升级中，本源挂账二期，2026-11-08 立项文档风险账）';

const plugin = {
  id: 'guazi',
  name: '瓜子二手车',
  version: '0.1.0',
  roles: ['search', 'parseLink'],
  kinds: ['card'],

  canHandle(input) {
    return !!(input && typeof input === 'string' && /guazi\.com/i.test(input));
  },

  configSchema: {
    city: {
      type: 'string',
      title: '城市缩写',
      hint: '瓜子城市缩写：sz=深圳、bj=北京、sh=上海、gz=广州…（默认 sz）',
      default: 'sz',
    },
  },

  fieldHints: [
    { key: 'price', label: '价格', type: 'string' },
    { key: 'licenseDate', label: '上牌时间', type: 'string' },
    { key: 'mileage', label: '里程', type: 'string' },
    { key: 'gearbox', label: '变速箱', type: 'string' },
  ],

  async resolve({ input, mode, config, fetcher }) {
    if (!fetcher) throw new Error('瓜子插件未拿到宿主 fetcher，无法请求（请联系开发）');
    const city = String((config && config.city) || 'sz').trim().toLowerCase() || 'sz';

    if (mode === 'search') return search(String(input || '').trim(), city, fetcher);
    if (mode === 'parseLink') return parseLink(String(input || ''), fetcher);
    throw new Error('瓜子插件收到未知模式：' + mode);
  },
};

/* ---------- search：城市 SEO 落地样本 × 关键词过滤 ---------- */

async function search(keyword, city, fetcher) {
  if (!keyword) throw new Error('请输入要搜的车系/品牌关键词，例如「卡宴」「比亚迪 海鸥」');
  let html;
  try {
    html = await httpText(fetcher, SITE + '/' + encodeURIComponent(city) + '/', {
      headers: { 'User-Agent': UA, 'Accept': 'text/html', 'Accept-Language': 'zh-CN,zh;q=0.9' },
    });
  } catch (e) {
    throw new Error('瓜子城市页（' + city + '）请求失败：' + ((e && e.message) || e));
  }

  const cards = parseLandingCards(html);
  if (!cards.length) {
    throw new Error('瓜子城市页这次没有解析到车源卡（页面结构可能变了），稍后再试；' + HANGZHANG_NOTE);
  }

  const kw = keyword.toLowerCase();
  const hit = cards.filter((c) =>
    (c.title || '').toLowerCase().includes(kw) || (c.desc || '').toLowerCase().includes(kw));

  if (!hit.length) {
    throw new Error('「' + keyword + '」不在瓜子' + cityMap(city) + '专场当前 40 条样本车源里（样本外就搜不到了：'
      + HANGZHANG_NOTE + '）。可以先贴具体车源链接（guazi.com/car-detail/c开头.html）直接解析');
  }
  return hit.slice(0, 20).map(cardToItem);
}

/** 落地页 car-item 卡解析：按卡切块再逐字段容错取 */
function parseLandingCards(html) {
  if (!html) return [];
  const blocks = html.split(/class="car-item /).slice(1);
  const cards = [];
  for (const b of blocks) {
    const href = (b.match(/href="(\/car-detail\/c\d+\.html)"/) || [])[1];
    const img = (b.match(/src="(https?:\/\/[^"]+\.(?:jpg|png|webp)[^"]*)"/) || [])[1];
    const title = stripTags((b.match(/class="car-item-info-title">([\s\S]*?)<\/div>/) || [])[1] || '');
    const desc = stripTags((b.match(/class="car-item-info-desc">([\s\S]*?)<\/div>/) || [])[1] || '');
    const priceVal = (b.match(/class="car-item-info-price-value">([\d.]+)</) || [])[1];
    if (!href || !title) continue;
    cards.push({ href, img, title, desc, price: priceVal ? Number(priceVal) : undefined, detailId: href.match(/c(\d+)\.html/)[1] });
  }
  return cards;
}

function cardToItem(c) {
  return makeItem('guazi', 'card', {
    url: SITE + c.href,
    title: c.title.trim(),
    desc: c.desc.trim(),
    media: c.img ? [{ url: c.img, type: 'image', alt: c.title }] : [],
    extra: {
      price: c.price != null && isFinite(c.price) ? c.price + '万' : undefined,
    },
    raw: null,
  });
}

/* ---------- parseLink：详情页 SSR ---------- */

async function parseLink(input, fetcher) {
  const m = input.match(/https?:\/\/[^\s"'<>()【】（）]*guazi\.com[^\s"'<>()【】（）]*/i)
    || input.match(/(?:www\.)?guazi\.com\/[^\s"'<>()【】（）]+/i);
  if (!m) throw new Error('没在输入里找到瓜子链接：请贴 guazi.com 的车源详情页链接');
  let url = m[0].startsWith('http') ? m[0] : 'https://' + m[0];

  const dm = url.match(/\/car-detail\/c(\d+)\.html/i);
  if (!dm) {
    throw new Error('请贴具体车源的详情页链接（形如 guazi.com/car-detail/c123456.html）；列表/城市页没有单台车的信息');
  }
  url = SITE + '/car-detail/c' + dm[1] + '.html';

  let html;
  try {
    html = await httpText(fetcher, url, {
      headers: { 'User-Agent': UA, 'Accept': 'text/html', 'Accept-Language': 'zh-CN,zh;q=0.9', 'Referer': SITE + '/' },
    });
  } catch (e) {
    throw new Error('瓜子详情页请求失败：' + ((e && e.message) || e));
  }

  return [detailToItem(html, url, dm[1])];
}

function detailToItem(html, url, id) {
  // 标题：<h1> 优先，<title> 兜底（"二手比亚迪 海鸥 …报价，… - 瓜子二手车"）
  let title = stripTags((html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/) || [])[1] || '').trim();
  if (!title) {
    const tt = stripTags((html.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '').trim();
    title = tt.replace(/[-–—]\s*瓜子二手车.*$/, '').replace(/^二手/, '二手 ').trim();
  }
  if (!title) {
    // 区分根因：下架/已售的 SSR 壳带标记；啥都没有=结构变更（排障口径不同）
    const sold = /已下架|已售出|车辆已售|看相似车/.test(html);
    throw new Error(sold
      ? '这车已下架/已售，换一条车源链接吧（' + url + '）'
      : '瓜子详情页解析不到车源标题，页面结构可能变了——源挂账排障（' + url + '）');
  }

  // 价格：escaped-JSON 岛多形态 + 纯 HTML 兜底
  let price;
  for (const re of [
    /purchasePrice\\?"\s*:\s*\{[^{}]*?priceString\\?"\s*:\s*\\?"([\d.]+)\s*万/,
    /priceString\\?"\s*:\s*\\?"([\d.]+)\s*万/,
    /class="car-item-info-price-value">([\d.]+)</,
  ]) {
    const pm = html.match(re);
    if (pm && isFinite(Number(pm[1]))) { price = Number(pm[1]); break; }
  }

  // 参数表：label/value 对（escaped 与纯 JSON 两形态都吃）
  const lvRe = /label\\?"\s*:\s*\\?"([^"\\]{2,10})\\?"\s*,\s*\\?"value\\?"\s*:\s*\\?"([^"\\]+)/g;
  const spec = {};
  for (const mm of html.matchAll(lvRe)) {
    const k = mm[1].trim(), v = mm[2].trim();
    if (!(k in spec)) spec[k] = v; // 首个为准，后面重复区块不覆盖
  }
  // 纯 HTML 参数兜底："首次上牌</span>2026-06" / "变速箱 自动"
  if (!spec['首次上牌']) {
    const lm = html.match(/首次上牌<\/[^>]+>\s*([\d-]{4,10})/);
    if (lm) spec['首次上牌'] = lm[1];
  }
  if (!spec['变速箱']) {
    const gm = html.match(/变速箱<\/[^>]+>\s*([^<\s][^<]{0,20})/);
    if (gm) spec['变速箱'] = stripTags(gm[1]).trim();
  }
  // skuBasicArea 岛兜底（escaped）
  const lic = spec['首次上牌'] || unesc((html.match(/licenseDate\\?"\s*:\s*\\?"([^"\\]+)/) || [])[1]);
  const haul = spec['表显里程'] || unesc((html.match(/roadHaul\\?"\s*:\s*\\?"([^"\\]+)/) || [])[1]);
  const cityDesc = spec['车源地'] || unesc((html.match(/carSourceCityDesc\\?"\s*:\s*\\?"([^"\\]+)/) || [])[1]);

  // 图片：直链去重，取前 6
  const imgs = [...new Set(html.match(/https:\/\/image-(?:public|pub)\.guazistatic\.com[^"'\\\s)]+\.(?:jpg|png|webp)/g) || [])]
    .filter((u) => !/qnbdp1066x/.test(u)); // 滤掉小图标位

  const descParts = [];
  if (lic) descParts.push(lic + '上牌');
  if (haul) descParts.push(haul);
  if (cityDesc) descParts.push(cityDesc);
  if (spec['过户次数']) descParts.push('过户' + spec['过户次数']);

  const extra = {};
  if (price != null) extra.price = price + '万';
  if (lic) extra.licenseDate = lic;
  if (haul) extra.mileage = haul;
  if (spec['变速箱']) extra.gearbox = spec['变速箱'];
  if (spec['过户次数']) extra.transferCount = spec['过户次数'];
  if (cityDesc) extra.city = cityDesc;
  if (spec['车身颜色']) extra.color = spec['车身颜色'];
  if (spec['能源类型']) extra.energy = spec['能源类型'];

  return makeItem('guazi', 'card', {
    url,
    title,
    desc: descParts.join(' | '),
    media: imgs.slice(0, 6).map((u) => ({ url: u, type: 'image', alt: title })),
    publishedAt: null, // 车源页无发布时间，不造
    extra,
    raw: safeJson({ spec, price, images: imgs.length }),
  });
}

/* ---------- 通用小件 ---------- */

function httpText(fetcher, url, opts) {
  return fetcher(url, opts || {}).then(async (res) => {
    const text = typeof res.text === 'function' ? await res.text() : String(res);
    if (typeof res.ok === 'boolean' && !res.ok) throw new Error('HTTP ' + (res.status || '?'));
    return text;
  });
}

function stripTags(s) {
  return String(s == null ? '' : s).replace(/<[^>]*>/g, '').replace(/<!-- -->/g, '').replace(/\s+/g, ' ').trim();
}

function unesc(s) { return s == null ? undefined : String(s).trim() || undefined; }

function cityMap(c) { return { sz: '深圳', bj: '北京', sh: '上海', gz: '广州', cd: '成都', wh: '武汉', nj: '南京', hz: '杭州', cq: '重庆', tj: '天津' }[c] || c; }

function safeJson(obj) {
  try {
    let s = JSON.stringify(obj);
    if (s && s.length > 65536) s = s.slice(0, 65536) + '…(截断)';
    return s;
  } catch (_) { return null; }
}

module.exports = plugin;
