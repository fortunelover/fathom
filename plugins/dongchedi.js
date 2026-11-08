'use strict';
/* 懂车帝源插件 —— API 直连版
 * 2026-11-08 实测：www.dongchedi.com 页面端全站 302 登录墙（含 _next/data），
 * 但 motor API 面匿名开放，以下端点全部 curl/Node 实测通过（无需 cookie）：
 *   1. 内容搜索  GET /motor/searchapi/search_content_pc/?keyword=&offset=&count=&cur_tab=1|6&city_name=&motor_source=pc&format=json
 *                cur_tab=6 → 车系卡 cell_type=100（名称/指导价/级别/封面/口碑分）
 *                cur_tab=1 → 文章/视频流 cell_type=228/200（thread_cell）
 *   2. 详情      GET /motor/pc/common/article/detail?group_id=   （文章与视频通用）
 *   3. 车系底座  GET /motor/car_page/v3/series_base_info/?series_ids=&aid=1839&app_name=auto_web
 *   4. 联想      GET /motor/searchacl/complete?keyword=（备用）
 * 注意：图片 URL 带 x-expires 签名，采集后要尽快落仓；视频直链由播放器 SDK 签名，
 *       M0 口径：视频用封面图 + 页面回链，vid 存 extra。
 * 铁律：全部走注入 fetcher（限速单点在宿主），报错 throw 中文人话。
 */
const { makeItem } = require('./base');

const SITE = 'https://www.dongchedi.com';

/* ---------- 工具 ---------- */
function isoCN(sec) {
  const n = Number(sec);
  if (!n || n < 0) return null;
  const d = new Date(n * 1000 + 8 * 3600 * 1000); // 懂车帝时间都是北京时间语境
  const p = x => String(x).padStart(2, '0');
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) +
    'T' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds()) + '+08:00';
}
function fmtDur(sec) {
  const n = Math.round(Number(sec) || 0);
  const p = x => String(x).padStart(2, '0');
  return p(Math.floor(n / 3600)) + ':' + p(Math.floor((n % 3600) / 60)) + ':' + p(n % 60);
}
function stripHtml(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\{!--[\s\S]*?--\}/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
function imgUrls(html) {
  const out = [];
  for (const m of String(html || '').matchAll(/<img[^>]*\ssrc="([^"]+)"/g)) out.push(m[1]);
  return [...new Set(out)];
}
async function getJSON(fetcher, url, what) {
  const r = await fetcher(url);
  if (r.status !== 200) throw new Error('懂车帝' + (what || '接口') + '返回 HTTP ' + r.status + '，稍后再试');
  let j;
  try { j = r.json(); } catch (e) { throw new Error('懂车帝' + (what || '接口') + '返回的不是 JSON（可能被风控，稍后再试）'); }
  return j;
}
function searchURL(kw, tab, city) {
  return SITE + '/motor/searchapi/search_content_pc/?keyword=' + encodeURIComponent(kw) +
    '&offset=0&count=10&cur_tab=' + tab + '&city_name=' + encodeURIComponent(city || '北京') +
    '&motor_source=pc&format=json';
}

/* ---------- 形状映射 ---------- */
function seriesCard(d) {
  const name = d.series_name || ('车系' + d.series_id);
  const score = (d.dcd_score && Number(d.dcd_score.score)) || 0;
  const scoreCount = (d.dcd_score && Number(d.dcd_score.count)) || 0;
  const cover = d.pc_cover_url || d.cover_url || d.white_pic_url || '';
  return makeItem('dongchedi', 'card', {
    url: SITE + '/auto/series/' + d.series_id,
    title: (d.brand_name ? d.brand_name + ' ' : '') + name,
    desc: [
      d.level || '',
      d.official_price && d.official_price !== '暂无报价' ? '指导价 ' + d.official_price : '',
      d.agent_price && d.agent_price !== '暂无报价' ? '参考价 ' + d.agent_price : '',
      d.is_salestop ? '已停售' : '',
    ].filter(Boolean).join(' · '),
    media: cover ? [{ url: cover, type: 'image', alt: name }] : [],
    stats: { score, score_count: scoreCount },
    extra: {
      series_id: d.series_id,
      brand: d.brand_name || '',
      sub_brand: d.sub_brand_name || '',
      guide_price: (d.official_price && d.official_price !== '暂无报价') ? d.official_price : '',
      dealer_price: (d.agent_price && d.agent_price !== '暂无报价') ? d.agent_price : '',
      level: d.level || '',
      is_salestop: d.is_salestop ? 1 : 0,
    },
    raw: { series_id: d.series_id, official_price: d.official_price, level: d.level },
  });
}
function threadItem(d) {
  const tc = d.thread_cell || d.group_cell || null;
  if (!tc || !d.group_id) return null;
  const isVideo = /PGC_VIDEO/.test(tc.content || '');
  const kind = isVideo ? 'video' : 'text';
  const imgs = (tc.large_image_list && tc.large_image_list.length ? tc.large_image_list : tc.image_list) || [];
  return makeItem('dongchedi', kind, {
    url: SITE + (isVideo ? '/video/' : '/article/') + d.group_id,
    title: tc.title || '',
    desc: stripHtml(tc.abstract_content || tc.content).slice(0, 500),
    author: (tc.user_info && tc.user_info.name) || '',
    stats: {
      read: Number(tc.read_count) || 0,
      digg: Number(tc.digg_count) || 0,
      comment: Number(tc.comment_count) || 0,
    },
    media: imgs.map(im => ({ url: im.url || '', type: 'image', alt: tc.title || '' }))
      .filter(m => m.url).slice(0, 9),
    publishedAt: isoCN(tc.behot_time),
    extra: { group_id: d.group_id },
    raw: null,
  });
}

/* ---------- 三个解析路径 ---------- */
async function searchItems({ input, config, fetcher }) {
  const kw = String(input || '').trim();
  if (!kw) throw new Error('搜索词是空的');
  const city = (config && config.city) || '北京';
  const j = await getJSON(fetcher, searchURL(kw, 6, city), '搜索');
  const cards = (j.data || []).filter(d => d && d.cell_type === 100 && d.series_id);
  if (cards.length) return cards.map(seriesCard);
  /* 没搜到车系卡 → 用内容流兜底，别让墙空着 */
  const j2 = await getJSON(fetcher, searchURL(kw, 1, city), '搜索');
  const items = (j2.data || []).map(threadItem).filter(Boolean);
  if (!items.length) throw new Error('懂车帝没搜到「' + kw + '」相关内容');
  return items;
}

async function byArticle(gid, fetcher) {
  const j = await getJSON(fetcher, SITE + '/motor/pc/common/article/detail?group_id=' + gid, '详情');
  const d = (j && j.data) || null;
  if (!d || !d.title) throw new Error('懂车帝没返回这条内容（可能已删除、仅 App 可见，或链接编号不对）');
  const content = d.content || '';
  const author = (d.media_user && d.media_user.screen_name) || '';
  const cover = d.cover_image_info && d.cover_image_info.image_list && d.cover_image_info.image_list[0];
  const stats = {
    digg: Number(d.digg_count) || 0,
    comment: Number(d.comment_count) || 0,
    watch: Number(d.watch_count) || 0,
  };
  const vid = (d.video_info && d.video_info.vid) || '';

  if (vid) { /* 视频：封面进 media，直链拿不到（播放器签名），页面回链为准 */
    let duration = Number(d.video_info.duration) || 0;
    if (!duration) {
      const pg = content.match(/PGC_VIDEO:\s*(\{[\s\S]*?\})\s*-->/);
      if (pg) { try { duration = Math.round(Number(JSON.parse(pg[1]).duration) || 0); } catch (e) {} }
    }
    const poster = (cover && cover.image_url) || '';
    return makeItem('dongchedi', 'video', {
      url: SITE + '/video/' + gid,
      title: d.title,
      desc: stripHtml(d.abstract || content).slice(0, 800),
      author,
      stats,
      media: poster ? [{ url: poster, type: 'image', alt: d.title }] : [],
      publishedAt: isoCN(d.publish_time),
      extra: { group_id: gid, vid, duration: duration ? fmtDur(duration) : '' },
      raw: { group_id: gid, title: d.title, publish_time: d.publish_time },
    });
  }

  /* 文章：正文图全进 media（签名 URL，宿主采集后尽快落仓） */
  const imgs = imgUrls(content).slice(0, 12);
  return makeItem('dongchedi', 'text', {
    url: SITE + '/article/' + gid,
    title: d.title,
    desc: stripHtml(content).slice(0, 2000),
    author,
    stats,
    media: imgs.map(src => ({ url: src, type: 'image', alt: d.title })),
    publishedAt: isoCN(d.publish_time),
    extra: {
      group_id: gid,
      series: (d.relation_series_map && Object.keys(d.relation_series_map)) || [],
    },
    raw: { group_id: gid, title: d.title, publish_time: d.publish_time },
  });
}

async function bySeries(sid, fetcher) {
  const j = await getJSON(fetcher, SITE + '/motor/car_page/v3/series_base_info/?series_ids=' + sid + '&aid=1839&app_name=auto_web', '车系');
  const d = (j && j.data && (j.data[String(sid)] || j.data[sid])) || null;
  if (!d || !d.series_name) throw new Error('懂车帝没查到编号 ' + sid + ' 的车系');
  /* 用同名精确搜索富化（级别/指导价/口碑分），失败不致命 */
  let level = '', guide = '', dealer = d.series_price || '', score = 0, scoreCount = 0, brand = '';
  try {
    const s = await getJSON(fetcher, searchURL(d.series_name, 6), '车系富化');
    const hit = (s.data || []).find(x => x && x.cell_type === 100 && String(x.series_id) === String(sid));
    if (hit) {
      level = hit.level || '';
      guide = (hit.official_price && hit.official_price !== '暂无报价') ? hit.official_price : '';
      brand = hit.brand_name || '';
      score = (hit.dcd_score && Number(hit.dcd_score.score)) || 0;
      scoreCount = (hit.dcd_score && Number(hit.dcd_score.count)) || 0;
      if (!dealer && hit.agent_price && hit.agent_price !== '暂无报价') dealer = hit.agent_price;
    }
  } catch (e) { /* 富化失败就用底座数据 */ }
  const cover = String(d.cover_url || '').replace(/^http:\/\//, 'https://');
  return makeItem('dongchedi', 'card', {
    url: SITE + '/auto/series/' + sid,
    title: (brand ? brand + ' ' : '') + d.series_name,
    desc: [level, guide ? '指导价 ' + guide : '', dealer ? '参考价 ' + dealer : ''].filter(Boolean).join(' · '),
    media: cover ? [{ url: cover, type: 'image', alt: d.series_name }] : [],
    stats: { score, score_count: scoreCount },
    extra: { series_id: Number(sid), brand, level, guide_price: guide, dealer_price: dealer },
    raw: { series_id: sid, series_name: d.series_name },
  });
}

function parseLinkUrl(input) {
  const u = String(input || '').trim();
  let m;
  if ((m = u.match(/dcd\.zjbyte\.cn\/i(\d{6,})/))) return { type: 'article', id: m[1] };            // 分享短链
  if ((m = u.match(/dongchedi\.com\/(?:ugc\/)?article\/(\d{6,})/))) return { type: 'article', id: m[1] };
  if ((m = u.match(/dongchedi\.com\/video\/(?:detail\/?)?(\d{6,})/))) return { type: 'article', id: m[1] };
  if (/dongchedi\.com\/video/.test(u) && (m = u.match(/group_id=(\d{6,})/))) return { type: 'article', id: m[1] };
  if ((m = u.match(/dongchedi\.com\/auto\/series\/(\d{2,8})/))) return { type: 'series', id: m[1] };
  return null;
}

/* ---------- 插件导出（契约见 base.js） ---------- */
module.exports = {
  id: 'dongchedi',
  name: '懂车帝',
  version: '0.1.0',
  roles: ['search', 'parseLink'],
  kinds: ['card', 'text', 'video'],

  canHandle(input) {
    return /dongchedi\.com|dcd\.zjbyte\.cn/i.test(String(input || ''));
  },

  async resolve({ input, mode, config, fetcher }) {
    if (mode === 'search') return searchItems({ input, config, fetcher });
    if (mode === 'parseLink') {
      const p = parseLinkUrl(input);
      if (!p) throw new Error('这个懂车帝链接我还不认识（支持：车系页 / 文章 / 视频 / 分享短链）');
      return p.type === 'series' ? [await bySeries(p.id, fetcher)] : [await byArticle(p.id, fetcher)];
    }
    throw new Error('不认识的调用模式：' + mode);
  },

  fieldHints: [
    { key: 'guide_price', label: '指导价', type: 'string' },
    { key: 'level', label: '级别', type: 'string' },
    { key: 'score', label: '评分', type: 'number' },
  ],

  configSchema: {
    cookie: { type: 'password', title: 'Cookie', hint: '目前接口不用 cookie；被风控时再 F12→网络→任意请求→复制 cookie 填这' },
    city: { type: 'string', title: '参考城市', hint: '报价参考城市（默认北京）' },
  },
};
