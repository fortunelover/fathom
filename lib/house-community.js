'use strict';
// Targeted Shenzhen community listing/deal fetcher and persistent store.
// Reuses Fang Shenzhen public pages without touching login state or cookies.
const fs = require('node:fs');
const zlib = require('node:zlib');

const SITE = 'https://sz.esf.fang.com';
const HTML_HEADERS = {
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9',
  Referer: SITE + '/',
};
const NAME_RE = /^[\u4e00-\u9fffA-Za-z0-9 ·（）()\-]{2,40}$/;
const SHENZHEN_DISTRICTS = ['龙华', '南山', '福田', '宝安', '龙岗', '罗湖', '光明', '盐田', '坪山', '大鹏'];
const BIZCIRCLE_DISTRICT = new Map([
  // 龙华
  ['民治', '龙华区'], ['上塘', '龙华区'], ['红山', '龙华区'], ['梅林关', '龙华区'],
  ['龙华中心', '龙华区'], ['龙华新区', '龙华区'], ['观澜', '龙华区'], ['大浪', '龙华区'], ['北站', '龙华区'], ['深圳北站', '龙华区'],
  // 南山
  ['科技园', '南山区'], ['科技北', '南山区'], ['前海', '南山区'], ['后海', '南山区'], ['蛇口', '南山区'],
  ['深圳湾', '南山区'], ['华侨城', '南山区'], ['西丽', '南山区'], ['南头', '南山区'], ['大学城', '南山区'], ['粤海', '南山区'], ['白石洲', '南山区'],
  // 福田
  ['香蜜湖', '福田区'], ['景田', '福田区'], ['农科中心', '福田区'], ['莲花', '福田区'], ['梅林', '福田区'],
  ['福田中心', '福田区'], ['车公庙', '福田区'], ['华强北', '福田区'], ['八卦岭', '福田区'], ['皇岗', '福田区'], ['石厦', '福田区'], ['新洲', '福田区'], ['百花', '福田区'],
  // 宝安
  ['宝安中心', '宝安区'], ['宝中', '宝安区'], ['翻身', '宝安区'], ['西乡', '宝安区'], ['碧海', '宝安区'],
  ['沙井', '宝安区'], ['福永', '宝安区'], ['松岗', '宝安区'], ['石岩', '宝安区'], ['曦城', '宝安区'], ['新安', '宝安区'],
  // 龙岗
  ['龙岗中心', '龙岗区'], ['龙中', '龙岗区'], ['大运', '龙岗区'], ['坂田', '龙岗区'], ['布吉', '龙岗区'],
  ['横岗', '龙岗区'], ['平湖', '龙岗区'], ['坪地', '龙岗区'], ['丹竹头', '龙岗区'], ['南湾', '龙岗区'],
  // 罗湖
  ['蔡屋围', '罗湖区'], ['国贸', '罗湖区'], ['东门', '罗湖区'], ['黄贝岭', '罗湖区'], ['翠竹', '罗湖区'],
  ['莲塘', '罗湖区'], ['布心', '罗湖区'], ['洪湖', '罗湖区'], ['银湖', '罗湖区'], ['百仕达', '罗湖区'],
  // 光明 / 盐田 / 坪山 / 大鹏
  ['公明', '光明区'], ['凤凰城', '光明区'], ['光明中心', '光明区'], ['松白路', '光明区'],
  ['沙头角', '盐田区'], ['梅沙', '盐田区'], ['大小梅沙', '盐田区'], ['盐田港', '盐田区'],
  ['坪山中心', '坪山区'], ['坑梓', '坪山区'], ['大鹏中心', '大鹏新区'], ['葵涌', '大鹏新区'], ['南澳', '大鹏新区'],
]);

const compact = s => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[\s()（）·]/g, '');
const stripTags = s => String(s ?? '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim();
const numOrNull = v => {
  const n = Number(String(v ?? '').replace(/[^\d.]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
};

function beijingNow(now = Date.now()) {
  const iso = new Date(now + 8 * 3600000).toISOString();
  return { today: iso.slice(0, 10), timestamp: iso.slice(0, 19).replace('T', ' ') };
}

function cleanCommunityName(raw) {
  const name = String(raw ?? '').normalize('NFKC').trim();
  if (!NAME_RE.test(name)) {
    throw new Error('请输入 2 至 40 字的有效小区名称（不含链接或特殊符号）');
  }
  return name;
}

function inferDistrict(bizcircle, address, name) {
  const biz = String(bizcircle || '').trim();
  if (biz && BIZCIRCLE_DISTRICT.has(biz)) return BIZCIRCLE_DISTRICT.get(biz);
  for (const [k, d] of BIZCIRCLE_DISTRICT) {
    if (biz && biz.includes(k)) return d;
  }
  const addr = String(address || '');
  for (const d of SHENZHEN_DISTRICTS) {
    if (addr.includes(d + '区') || (d === '大鹏' && addr.includes('大鹏新区'))) {
      return d === '大鹏' ? '大鹏新区' : d + '区';
    }
  }
  for (const [k, d] of BIZCIRCLE_DISTRICT) {
    if (addr.startsWith(k) || addr.includes(' ' + k + ' ')) return d;
  }
  const nm = String(name || '');
  for (const d of SHENZHEN_DISTRICTS) {
    if (nm.startsWith(d)) return d === '大鹏' ? '大鹏新区' : d + '区';
  }
  return null;
}

function communityMatches(found, target) {
  const a = compact(found), b = compact(target);
  return Boolean(a && b && (a.includes(b) || b.includes(a)));
}

function parseFangListings(html, targetName, observedAt) {
  const raw = String(html || '');
  const ldMatch = raw.match(/seo-itemlist-schema"[^>]*>\s*(\{[\s\S]*?\})\s*<\/script>/i);
  if (!ldMatch) {
    if (/captcha|verify|验证码/i.test(raw) && raw.length < 15000) {
      throw new Error('房天下返回验证页，请稍后重试');
    }
    return { listings: [], candidates: [], totalHint: null };
  }
  let ld;
  try { ld = JSON.parse(ldMatch[1]); } catch { return { listings: [], candidates: [], totalHint: null }; }

  const dlExtra = new Map();
  for (const chunk of raw.split(/<dl\b/i).slice(1)) {
    const um = chunk.match(/href="(\/chushou\/\d+_\d+\.htm)"/i);
    if (!um) continue;
    const shop = chunk.match(/<p[^>]*class="add_shop"[^>]*>([\s\S]*?)<\/p>/i)?.[1] || '';
    const span = stripTags(shop.match(/<span[^>]*>([\s\S]*?)<\/span>/i)?.[1] || '');
    const parts = span.split(/\s+/).filter(Boolean);
    const bizcircle = parts[0] && /^[\u4e00-\u9fff]{2,6}$/.test(parts[0]) ? parts[0] : null;
    dlExtra.set(SITE + um[1], { bizcircle, archiveAddress: span || null });
  }

  const totalMatch = raw.match(/共找到[^\d]*(\d+)/) || raw.match(/"numberOfItems"\s*:\s*(\d+)/);
  const totalHint = totalMatch ? Number(totalMatch[1]) : null;

  const seenUrls = new Set();
  const listings = [];
  const candidates = [];
  const seenCandidates = new Set();

  for (const el of Array.isArray(ld.itemListElement) ? ld.itemListElement : []) {
    const item = el?.item || {};
    const offers = item.offers || {};
    const url = String(item.url || '').trim();
    const um = url.match(/\/(\d+)_(\d+)\.htm/);
    if (!um || seenUrls.has(url)) continue;
    const sourceListingId = um[2];
    const props = Object.create(null);
    for (const p of Array.isArray(item.additionalProperty) ? item.additionalProperty : []) {
      if (p?.name && p?.value != null) props[String(p.name).trim()] = String(p.value).trim();
    }
    const desc = String(item.description || '').trim();
    const dm = desc.match(/^(.+?)\s+(\d+室\d+厅\d*卫?)\s+([\d.]+)㎡\s+(\S+?)\s+([低中高底顶]层[（(]共\d+层[)）])/);
    const community_name = props['小区'] || dm?.[1] || '';
    if (!communityMatches(community_name, targetName)) {
      if (community_name && !seenCandidates.has(community_name)) {
        seenCandidates.add(community_name);
        candidates.push(community_name);
      }
      continue;
    }
    seenUrls.add(url);
    const htmlInfo = dlExtra.get(url) || {};
    const bizcircle = htmlInfo.bizcircle || null;
    const archiveAddress = htmlInfo.archiveAddress || null;
    const layout = props['户型'] || dm?.[2] || null;
    const area_sqm = numOrNull(props['面积'] || dm?.[3]);
    const orientationRaw = props['朝向'] || dm?.[4] || '';
    const orientation = orientationRaw ? orientationRaw.replace(/向$/, '') : null;
    const floor_desc = props['楼层'] || dm?.[5] || null;
    const build_year = props['建筑年代'] ? props['建筑年代'].replace(/年$/, '').trim() : null;
    const metro = props['附近地铁'] || null;
    const total_price_wan = offers.price != null ? Number(offers.price) : null;
    const unit_price = offers.unitPrice != null ? Number(offers.unitPrice) : null;

    listings.push({
      id: 'fang-' + sourceListingId,
      source: 'fang',
      source_listing_id: sourceListingId,
      url,
      title: String(item.name || '').trim() || community_name,
      community_name: community_name.trim(),
      district: inferDistrict(bizcircle, archiveAddress, community_name),
      bizcircle,
      archiveAddress,
      metro,
      layout,
      area_sqm,
      orientation,
      floor_desc,
      build_year: build_year || null,
      total_price_wan: Number.isFinite(total_price_wan) && total_price_wan > 0 ? total_price_wan : null,
      unit_price: Number.isFinite(unit_price) && unit_price > 0 ? unit_price : null,
      first_seen: observedAt,
      last_seen: observedAt,
      watched: true,
    });
  }

  return { listings, candidates: candidates.slice(0, 8), totalHint };
}

function validDay(s, today) {
  if (!/^20\d\d-\d\d-\d\d$/.test(s)) return false;
  const d = new Date(s);
  return Number.isFinite(+d) && d.toISOString().slice(0, 10) === s && (!today || s <= today);
}

function parseFangDeals(html, targetName, today = beijingNow().today) {
  const raw = String(html || '').replace(/<!--[\s\S]*?-->|<(script|style|template)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  const deals = [];
  let foundDistrict = null, foundBizcircle = null;
  const seenUrls = new Set();

  for (const m of raw.matchAll(/<dl\b[^>]*>[\s\S]*?<\/dl>/gi)) {
    const dl = m[0];
    if (!dl.includes('万') || (!dl.includes('平米') && !dl.includes('㎡'))) continue;
    if (/未成交|没(?:有)?成交|待成交|拟成交|撤销|法拍|司法|拍卖|起拍|竞拍|挂牌|报价|估算|估值|预估|预计|参考价|指导价|意向|首付|月供|租金|出租|车位|待定|面议|登录/.test(stripTags(dl))) continue;
    const title = dl.match(/<p[^>]*class=["']title["'][^>]*>([\s\S]*?)<\/p>/i)?.[1] || '';
    const href = title.match(/<a\b[^>]*\shref=["'](\/chengjiao\/\d+_\d+_\d+\.htm)["']/i)?.[1];
    if (!href) continue;
    const fullUrl = SITE + href;
    if (seenUrls.has(fullUrl)) continue;

    const tm = stripTags(title).match(/^(.+?)\s+([1-9]\d?室\d+厅(?:\d+卫)?)\s+(\d+(?:\.\d{1,4})?)\s*(?:平米|㎡)$/);
    if (!tm) continue;
    const community_name = tm[1].trim();
    if (compact(community_name) !== compact(targetName)) continue;

    const layout = tm[2];
    const area = Number(tm[3]);
    // The unit can be separate from span.price. Require one unambiguous total, never the unit price.
    const totals = [...dl.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
      .filter(p => /<span\b[^>]*\sclass=["']price["']/i.test(p[1]));
    if (totals.length !== 1) continue;
    const price = Number(stripTags(totals[0][1]).match(/^(\d+(?:\.\d{1,4})?)\s*万元?$/)?.[1]);
    if (!(price >= 1 && price <= 100000 && area >= 1 && area <= 1000)) continue;
    const unit = stripTags(dl.match(/<p\b[^>]*class=["']danjia\b[^>]*>([\s\S]*?)<\/p>/i)?.[1]);
    const unitPrice = Number(unit.match(/^(\d+)\s*元\s*\/\s*(?:㎡|平米)$/)?.[1]);
    // The list sometimes truncates total prices to whole 万 while showing the full unit price.
    const difference = unitPrice * area - price * 10000;
    const truncated = Number.isInteger(price) && difference > area && difference < 10000;
    if (unit && !(Math.abs(difference) <= area || truncated)) continue;
    const needsReview = price / area < 1 || price / area > 30;
    const date = stripTags(dl.match(/<p[^>]*class=["']time["'][^>]*>([\s\S]*?)<\/p>/i)?.[1]);
    if (!validDay(date, today)) continue;

    const mt18 = stripTags(dl.match(/<p[^>]*class="mt18"[^>]*>([\s\S]*?)<\/p>/i)?.[1] || '');
    const specParts = mt18.split('|').map(s => s.trim()).filter(Boolean);
    const orientation = specParts[0] || '';
    const floor_desc = specParts[1] || '';

    const mt15 = stripTags(dl.match(/<p[^>]*class="mt15"[^>]*>([\s\S]*?)<\/p>/i)?.[1] || '');
    const locParts = mt15.split('-').map(s => s.trim()).filter(Boolean);
    const district = locParts[0] || '';
    const bizcircle = locParts[1] || '';
    if (!foundDistrict && district) foundDistrict = district.endsWith('区') || district.endsWith('新区') ? district : district + '区';
    if (!foundBizcircle && bizcircle) foundBizcircle = bizcircle;

    const sourceTag = stripTags(dl.match(/<p[^>]*class=["']tag\b[^>]*>([\s\S]*?)<\/p>/i)?.[1]);

    const locText = district && bizcircle ? district + '-' + bizcircle : district;
    const quote = `房天下成交页：${community_name} ${layout} ${area}平米 ${[orientation, floor_desc, locText].filter(Boolean).join(' ')} ${date ? date + ' ' : ''}成交${price}万${sourceTag ? '（' + sourceTag + '）' : ''}`.replace(/\s+/g, ' ').trim();

    seenUrls.add(fullUrl);
    deals.push({
      group: 'house',
      kind: 'reported-sale',
      verified: !needsReview,
      name: community_name,
      city: '深圳',
      spec: [layout, floor_desc, orientation].filter(Boolean).join(' · '),
      price,
      area,
      dateBasis: 'exact',
      date,
      source: sourceTag ? '房天下 · ' + sourceTag : '房天下 · 公开成交',
      url: fullUrl,
      quote,
      note: '房天下公开成交列表定向采集（未经网签核验）。' +
        (truncated ? '列表仅显示整万元，与单价折算有不足一万元的差异。' : '') +
        (needsReview ? '折算单价偏离较大，请人工复核。' : ''),
    });
  }

  return { deals, district: foundDistrict, bizcircle: foundBizcircle };
}

function parseFangDetailCoords(html) {
  let lat = null, lng = null;
  for (const m of String(html || '').matchAll(/(\d{2,3}\.\d{6,})/g)) {
    const v = Number(m[1]);
    if (lat == null && v >= 21.5 && v <= 25.5) lat = v;
    else if (lng == null && v >= 112.5 && v <= 115.5) lng = v;
    if (lat != null && lng != null) return { lat, lng, coordSys: 'bd09' };
  }
  return null;
}

function readWatchedData(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data && Array.isArray(data.communities)) return data;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return { communities: [] };
}

// Allow for a display rounded to whole 万 and small area discrepancies.
function conflictingUnitPrice(r) {
  const total = Number(r.total_price_wan) * 10000;
  const implied = Number(r.unit_price) * Number(r.area_sqm);
  return total > 0 && implied > 0 && Math.abs(implied - total) > Math.max(10000, total * 0.02);
}

function summarizeCommunity(entry) {
  const listings = Array.isArray(entry.listings) ? entry.listings : [];
  const units = listings.filter(r => !conflictingUnitPrice(r)).map(r => Number(r.unit_price)).filter(n => Number.isFinite(n) && n > 0);
  const prices = listings.map(r => Number(r.total_price_wan)).filter(n => Number.isFinite(n) && n > 0);
  const layoutCounts = new Map();
  for (const r of listings) {
    const room = String(r.layout || '').match(/(\d+)[室房]/)?.[1];
    if (!room) continue;
    const key = room + '室';
    layoutCounts.set(key, (layoutCounts.get(key) || 0) + 1);
  }
  const layouts = [...layoutCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 4)
    .map(([label, count]) => ({ label, count }));
  return {
    name: entry.name,
    query: entry.query || entry.name,
    district: entry.district || null,
    bizcircle: entry.bizcircle || null,
    address: entry.address || null,
    metro: entry.metro || null,
    lat: entry.lat ?? null,
    lng: entry.lng ?? null,
    coordSys: entry.coordSys || null,
    totalHint: entry.totalHint ?? null,
    listingCount: listings.length,
    avgUnitPrice: units.length ? Math.round(units.reduce((a, b) => a + b, 0) / units.length) : null,
    minPrice: prices.length ? Math.min(...prices) : null,
    maxPrice: prices.length ? Math.max(...prices) : null,
    layouts,
    dealsFound: entry.dealsFound ?? 0,
    lastFetchedAt: entry.lastFetchedAt || null,
    sourceUrl: entry.sourceUrl || null,
    dealUrl: entry.dealUrl || null,
  };
}

function findWatchedListing(file, ref) {
  const data = readWatchedData(file);
  for (const c of data.communities) {
    const hit = (c.listings || []).find(r => r.id === ref);
    if (hit) return hit;
  }
  return null;
}

function watchedHistory(file, ref) {
  const hit = findWatchedListing(file, ref);
  if (!hit || !Array.isArray(hit.price_history)) return [];
  return hit.price_history.slice().sort((a, b) => String(a.at).localeCompare(String(b.at))).map((row, index, rows) => ({
    at: row.at,
    label: index === 0 ? '首次记录' : rows[index - 1].total_price_wan !== row.total_price_wan ? '总价变动' : '单价变动',
    value: row.total_price_wan == null ? '价格未记录' : row.total_price_wan + ' 万' +
      (row.unit_price == null ? '' : ' · ' + row.unit_price + ' 元/㎡'),
  }));
}

function openCommunities(file, writeJSON) {
  let data = readWatchedData(file);
  function persist() {
    writeJSON(file, data);
  }
  function findIndex(name) {
    const key = compact(name);
    return data.communities.findIndex(c => compact(c.name) === key || compact(c.query) === key);
  }
  function upsert(record) {
    const idx = findIndex(record.name);
    const prev = idx >= 0 ? data.communities[idx] : null;
    const prevByUrl = new Map((prev?.listings || []).map(r => [r.url, r]));
    const mergedListings = (record.listings || []).map(item => {
      const old = prevByUrl.get(item.url);
      const history = Array.isArray(old?.price_history) ? old.price_history.slice() : [];
      const last = history.at(-1);
      if (!last || last.total_price_wan !== item.total_price_wan || last.unit_price !== item.unit_price) {
        history.push({ at: item.last_seen, total_price_wan: item.total_price_wan, unit_price: item.unit_price });
      }
      return {
        ...item,
        first_seen: old?.first_seen || item.first_seen,
        price_history: history.slice(-30),
      };
    });
    const next = {
      name: record.name,
      query: record.query || prev?.query || record.name,
      district: record.district || prev?.district || null,
      bizcircle: record.bizcircle || prev?.bizcircle || null,
      address: record.address || prev?.address || null,
      metro: record.metro || prev?.metro || null,
      lat: record.lat ?? prev?.lat ?? null,
      lng: record.lng ?? prev?.lng ?? null,
      coordSys: record.coordSys || prev?.coordSys || null,
      totalHint: record.totalHint ?? null,
      dealsFound: record.dealsFound ?? prev?.dealsFound ?? 0,
      lastFetchedAt: record.lastFetchedAt,
      sourceUrl: record.sourceUrl || null,
      dealUrl: record.dealUrl || null,
      listings: mergedListings,
    };
    if (idx >= 0) data.communities[idx] = next;
    else data.communities.unshift(next);
    persist();
    return next;
  }
  function remove(name) {
    const idx = findIndex(name);
    if (idx < 0) return false;
    data.communities.splice(idx, 1);
    persist();
    return true;
  }
  return {
    get: name => {
      const idx = findIndex(name);
      return idx >= 0 ? data.communities[idx] : null;
    },
    summaries: () => data.communities.map(summarizeCommunity),
    allListings: () => data.communities.flatMap(c => c.listings || []),
    findListing: ref => {
      for (const c of data.communities) {
        const hit = (c.listings || []).find(r => r.id === ref);
        if (hit) return hit;
      }
      return null;
    },
    historyOf: ref => watchedHistory(file, ref),
    upsert,
    remove,
  };
}

async function fetchHtml(fetcher, url) {
  const res = await fetcher(url, { headers: HTML_HEADERS, accept: HTML_HEADERS.Accept, timeout: 15000, redirects: 0 });
  if (res?.status !== 200) throw new Error('房天下请求停止（HTTP ' + (res?.status || '?') + '），请检查访问权限或验证页');
  const enc = String(res.headers?.['content-encoding'] || '').toLowerCase().trim();
  let html;
  if (Buffer.isBuffer(res.body) && enc) {
    if (enc === 'gzip' || enc === 'x-gzip') html = zlib.gunzipSync(res.body).toString('utf8');
    else if (enc === 'deflate') html = zlib.inflateSync(res.body).toString('utf8');
    else if (enc === 'br') html = zlib.brotliDecompressSync(res.body).toString('utf8');
  }
  html ??= typeof res.text === 'function' ? await res.text() : String(res);
  if (/<title[^>]*>[^<]*(?:安全验证|人机验证|访问验证|验证码|请登录|拒绝访问)|check\.3g\.fang\.com\/check\.html/i.test(html))
    throw new Error('房天下要求验证，已停止采集');
  return html;
}

async function fetchAndSaveCommunity({ name, fetcher, store, references, reviewMarket, now = Date.now() }) {
  const cleaned = cleanCommunityName(name);
  const { today, timestamp } = beijingNow(now);
  const sourceUrl = `${SITE}/house/kw${encodeURIComponent(cleaned)}/`;
  const dealUrl = `${SITE}/chengjiao/kw${encodeURIComponent(cleaned)}/`;

  const listHtml = await fetchHtml(fetcher, sourceUrl);
  const parsedListings = parseFangListings(listHtml, cleaned, timestamp);

  let dealInfo = { deals: [], district: null, bizcircle: null };
  let dealWarning = '';
  try {
    const dealHtml = await fetchHtml(fetcher, dealUrl);
    dealInfo = parseFangDeals(dealHtml, cleaned, today);
  } catch (error) {
    dealWarning = /验证|访问权限/.test(error.message) ? '成交页访问受限，已停止采集' : '成交页读取失败';
  }

  if (!parsedListings.listings.length && !dealInfo.deals.length) {
    if (dealWarning) throw new Error(dealWarning);
    const hint = parsedListings.candidates.length
      ? `（相近结果：${parsedListings.candidates.slice(0, 4).join('、')}）`
      : '';
    throw new Error(`未找到「${cleaned}」的匹配房源或成交记录${hint}`);
  }

  const nameCounts = new Map();
  for (const r of parsedListings.listings) {
    nameCounts.set(r.community_name, (nameCounts.get(r.community_name) || 0) + 1);
  }
  const canonicalName = nameCounts.size
    ? [...nameCounts.entries()].sort((a, b) => b[1] - a[1])[0][0]
    : (dealInfo.deals[0]?.name || cleaned);

  const sample = parsedListings.listings[0] || {};
  const district = dealInfo.district || sample.district || inferDistrict(sample.bizcircle, sample.archiveAddress, canonicalName);
  const bizcircle = dealInfo.bizcircle || sample.bizcircle || null;
  const listings = parsedListings.listings.map(r => ({
    ...r,
    district: r.district || district || null,
    bizcircle: r.bizcircle || bizcircle || null,
  }));

  const existing = store.get(canonicalName) || store.get(cleaned);
  let coords = existing?.lat != null && existing?.lng != null
    ? { lat: existing.lat, lng: existing.lng, coordSys: existing.coordSys || 'bd09' }
    : null;
  if (!coords && !dealWarning && listings[0]?.url) {
    try {
      const detailHtml = await fetchHtml(fetcher, listings[0].url);
      coords = parseFangDetailCoords(detailHtml);
    } catch { /* Coordinates can be retried on next refresh. */ }
  }

  let dealsSaved = 0, dealsSkipped = 0, dealsFlagged = 0;
  if (dealInfo.deals.length && references && typeof reviewMarket === 'function') {
    const review = reviewMarket({ group: 'house', rows: dealInfo.deals, existing: references.list(), today });
    dealsSkipped = review.skipped.length;
    dealsFlagged = review.flagged.length;
    if (review.accepted.length) {
      const res = references.change({ reviewed: true, rows: review.accepted });
      dealsSaved = res.saved || 0;
      dealsSkipped += res.skipped || 0;
    }
  }

  const saved = store.upsert({
    name: canonicalName,
    query: cleaned,
    district,
    bizcircle,
    address: listings.find(r => r.archiveAddress)?.archiveAddress || null,
    metro: listings.find(r => r.metro)?.metro || null,
    lat: coords?.lat ?? null,
    lng: coords?.lng ?? null,
    coordSys: coords?.coordSys || null,
    totalHint: listings.length ? parsedListings.totalHint : existing?.totalHint,
    dealsFound: dealWarning ? existing?.dealsFound : dealInfo.deals.length,
    lastFetchedAt: timestamp,
    sourceUrl,
    dealUrl,
    listings: listings.length ? listings : existing?.listings || [],
  });

  return {
    community: summarizeCommunity(saved),
    listingsCount: listings.length,
    dealsFound: dealInfo.deals.length,
    dealsSaved,
    dealsSkipped,
    dealsFlagged,
    dealWarning,
  };
}

module.exports = {
  compact,
  cleanCommunityName,
  inferDistrict,
  parseFangListings,
  parseFangDeals,
  parseFangDetailCoords,
  readWatchedData,
  summarizeCommunity,
  conflictingUnitPrice,
  findWatchedListing,
  watchedHistory,
  openCommunities,
  fetchHtml,
  fetchAndSaveCommunity,
};
