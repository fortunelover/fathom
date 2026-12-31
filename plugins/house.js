'use strict';
/* Fathom 源插件：房源（看房雷达引擎代理位）
 * 爹 2026-11-08 拍板：看房看车合成一个产品——HouseRadar 当房源引擎（采集+聚合纵向：
 * 调价流/小区归一），「看的」当呈现墙（横向一面看）。关系复刻 VaultAI↔Gleaner。
 *
 * 本插件是薄代理：search 位关键词（支持自然语言，如「龙岗 300万内 两房」）→
 * HouseRadar GET /api/nl（引擎侧 AI 解析筛选+查库）→ 归一成通用 Item 卡。
 * 引擎地址可配（本机默认 8900；NAS 部署时填 http://houseradar:8900）。
 * 域词（户型/总价/朝向）全住本插件与 fieldHints，宿主零域词。
 */
const { makeItem } = require('./base');
const { readMeasurements, withMeasurement } = require('../lib/house-measurements');
const { readLaunchArchives, getMatcher } = require('../lib/house-launch');
const { canonicalKey } = require('../lib/house-coords');
const { readWatchedData, summarizeCommunity, findWatchedListing, watchedHistory, conflictingUnitPrice } = require('../lib/house-community');
const { readSnapshots, snapshotRef, observedTime, SNAP_REF, samePrice } = require('../lib/house-snapshots');
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_BASE = 'http://127.0.0.1:8900';
const SOURCE_LABEL = { beike: '贝壳', leyoujia: '乐有家', fang: '房天下' };
const CATALOG_LIMIT = 5000;
const RECENT_DAYS = 7;
const listingsCache = new Map();
const dataPath = dataDir => dataDir || process.env.FATHOM_DATA || path.join(__dirname, '..', 'data');
const watchedFile = dataDir => path.join(dataPath(dataDir), 'house-communities.json');
let addressEvidence = {};
try {
  addressEvidence = JSON.parse(fs.readFileSync(path.join(process.env.FATHOM_DATA || path.join(__dirname, '..', 'data'), 'house-evidence.json'), 'utf8')).rows || {};
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

async function engineRequest(config, fetcher, path, failure) {
  const base = String(config?.base || DEFAULT_BASE).replace(/\/+$/, '');
  let response;
  try { response = await fetcher(base + path, { accept: 'application/json', timeout: 8000 }); }
  catch { throw new Error(failure); }
  if (response.status !== 200) throw new Error(failure);
  try { return await response.json(); }
  catch { throw new Error('房源引擎返回了无效数据，请稍后重试'); }
}

function listingSource(record) {
  const officialHosts = { beike: 'ke.com', leyoujia: 'leyoujia.com', fang: 'fang.com' };
  let host = '';
  try { host = new URL(record.url).hostname; } catch { /* Older listings can lack a URL. */ }
  const byHost = Object.keys(officialHosts).find((code) => host === officialHosts[code] || host.endsWith('.' + officialHosts[code]));
  if (byHost && record.source && byHost !== record.source) return 'unknown';
  return byHost || (Object.hasOwn(SOURCE_LABEL, record.source) ? record.source : 'unknown');
}

function enrichListing(record, source = listingSource(record)) {
  if (source !== 'fang' || record.archiveAddress) return record;
  const proof = addressEvidence[record.id];
  if (!proof || !record.url || proof.url !== record.url) return record;
  return {
    ...record,
    district: record.district || proof.district || null,
    districtFromArchive: !record.district && Boolean(proof.district),
    archiveAddress: proof.address,
    addressSeenAt: proof.observedAt,
  };
}

function readCatalog(config, fetcher, force) {
  const key = config?.base || DEFAULT_BASE;
  const cached = listingsCache.get(key);
  if (cached && !force && Date.now() - cached.startedAt < 60000) return cached.pending;
  const pending = engineRequest(config, fetcher, '/api/listings?limit=' + CATALOG_LIMIT, '房源记录暂时查不到，请稍后重试')
    .then((rows) => {
      if (!Array.isArray(rows)) throw new Error('房源引擎未返回记录列表');
      return rows;
    }).catch((error) => {
      if (listingsCache.get(key)?.pending === pending) listingsCache.delete(key);
      throw error;
    });
  listingsCache.set(key, { startedAt: Date.now(), pending });
  return pending;
}

function mergeListings(rows) {
  const listings = new Map();
  for (const record of rows) {
    const source = listingSource(record);
    const key = snapshotRef(source, record.url) || source + ':' + (record.url || record.id);
    const observed = observedTime(record.last_seen);
    const next = { ...enrichListing(record, source), source, observed };
    const prev = listings.get(key);
    if (!prev) {
      listings.set(key, next);
      continue;
    }
    const newer = next.observed >= prev.observed ? next : prev;
    const older = newer === next ? prev : next;
    listings.set(key, {
      ...older,
      ...newer,
      // Old deep links still identify the same home if a fresher observation
      // moved it between the local, engine and watched-community records.
      listingAliases: [...new Set([...(prev.listingAliases || []), String(older.id)])]
        .filter(id => id !== String(newer.id)),
      first_seen: !older.first_seen || (newer.first_seen && observedTime(newer.first_seen) < observedTime(older.first_seen))
        ? newer.first_seen : older.first_seen,
      district: newer.district || older.district || null,
      bizcircle: newer.bizcircle || older.bizcircle || null,
      archiveAddress: newer.archiveAddress || older.archiveAddress || null,
      metro: newer.metro || older.metro || null,
      watched: Boolean(newer.watched || older.watched),
    });
  }
  return [...listings.values()];
}

// Fill missing districts only when all available evidence agrees for the
// exact community (including phase). Never overwrite the listing's own field.
function enrichDistricts(records, coords) {
  const districts = new Map();
  function add(key, district) {
    if (!key || !district) return;
    if (!districts.has(key)) districts.set(key, district);
    else if (districts.get(key) !== district) districts.set(key, null);
  }
  for (const r of records) {
    const key = canonicalKey(r.community_name);
    // A name alone can be shared by unrelated estates across Shenzhen.
    if (!key || !coords || !Object.hasOwn(coords, key)) continue;
    add(key, r.district);
    add(key, coords?.[key]?.district);
  }
  for (const r of records) {
    if (r.district) continue;
    const district = districts.get(canonicalKey(r.community_name));
    if (district) {
      r.district = district;
      r.districtFromCommunity = true;
    }
  }
}

async function catalog({ query, config, fetcher, dataDir, coords }) {
  const watched = readWatchedData(watchedFile(dataDir));
  const watchedListings = watched.communities.flatMap(c => c.listings || []);
  const local = readSnapshots(dataPath(dataDir));
  let raw = [], stale = false, engineWarning = '';
  try {
    raw = await readCatalog(config, fetcher, query.get('refresh') === '1');
  } catch (error) {
    if (!watchedListings.length && !local.length) throw error;
    stale = true;
    engineWarning = '房源引擎暂未连通，当前仅显示本地保存的挂牌记录';
  }
  const records = mergeListings([...local, ...raw, ...watchedListings]).sort((a, b) => b.observed - a.observed ||
    Number(Boolean(b.district)) - Number(Boolean(a.district)) || String(a.id).localeCompare(String(b.id)));
  enrichDistricts(records, coords);
  const measurements = readMeasurements(dataPath(dataDir));
  const launchArchives = readLaunchArchives(dataPath(dataDir));
  const { matchListingLaunch, summarizeLaunchArchive } = await getMatcher();
  const items = records.map(r => {
    const measured = withMeasurement(r, measurements);
    const launchMatch = matchListingLaunch(measured, launchArchives);
    return toItem(launchMatch ? { ...measured, launch_match: launchMatch } : measured);
  });
  const out = { items, recentDays: RECENT_DAYS, sampled: records.length,
    observedAt: records[0]?.last_seen, capped: raw.length >= CATALOG_LIMIT,
    communities: watched.communities.map(summarizeCommunity),
    launchArchives: launchArchives.map(c => summarizeLaunchArchive(c, items)),
    platforms: Object.entries(SOURCE_LABEL).map(([value,label]) => ({ value, label })) };
  if (stale) { out.stale = true; out.engineWarning = engineWarning; }
  return out;
}

const plugin = {
  id: 'house',
  name: '房源',
  version: '0.2.0',
  catalog,
  clearCache() { listingsCache.clear(); },
  observationKey: 'total_price_wan',
  async prepareCollect(context) {
    const updated = await this.recheck(context);
    if (!updated || updated.url !== context.item.url) throw new Error('未匹配到原始挂牌，未收录');
    return updated;
  },
  async recheck({ item, config, fetcher, dataDir }) {
    const ref = item.extra?.listing_id;
    if (!ref) throw new Error('缺少原始挂牌编号');
    const [updated] = await this.browse({ query: new URLSearchParams({ ref }), config, fetcher, dataDir });
    return updated;
  },
  roles: ['search'],
  kinds: ['card'],
  browseFields: [
    { name: 'district', label: '行政区', placeholder: '如南山' },
    { name: 'max_wan', label: '预算上限（万）', type: 'number' },
    { name: 'rooms', label: '房间数', type: 'number' },
    { name: 'q', label: '小区或关键词' },
  ],

  canHandle() { return false; },   // 纯 search 位：不认领任何链接

  configSchema: {
    base: {
      type: 'string', title: '服务地址',
      hint: '看房雷达引擎地址；本机默认 http://127.0.0.1:8900，NAS 部署填 http://houseradar:8900',
      default: DEFAULT_BASE,
    },
  },

  fieldHints: [
    { key: 'total_price_wan', label: '总价（万）', type: 'number' },
    { key: 'unit_price', label: '单价(元/㎡)', type: 'number' },
    { key: 'area_sqm', label: '建筑面积(㎡)', type: 'number' },
    { key: 'inner_area_sqm', label: '套内建筑面积(㎡)', type: 'number' },
    { key: 'layout', label: '户型', type: 'string' },
    { key: 'orientation', label: '朝向', type: 'string' },
    { key: 'floor_desc', label: '楼层', type: 'string' },
    { key: 'build_year', label: '建成年份', type: 'string' },
    { key: 'engine_source', label: '数据源', type: 'string' },
    { key: 'district', label: '行政区', type: 'string' },
  ],

  async browse({ query, config, fetcher, dataDir }) {
    const ref = query.get('ref');
    const measurements = readMeasurements(dataPath(dataDir));
    const launchArchives = readLaunchArchives(dataPath(dataDir));
    const { matchListingLaunch } = await getMatcher();
    const attach = r => {
      const m = withMeasurement(r, measurements);
      const lm = matchListingLaunch(m, launchArchives);
      return toItem(lm ? { ...m, launch_match: lm } : m);
    };
    if (ref && SNAP_REF.test(ref)) {
      const row = readSnapshots(dataPath(dataDir)).find(r => r.id === ref);
      return row ? [attach(row)] : [];
    }
    if (ref !== null && !/^(?:\d+|fang-\d+)$/.test(ref)) throw new Error('房源记录编号无效');
    if (ref && ref.startsWith('fang-')) {
      const found = findWatchedListing(watchedFile(dataDir), ref);
      return found ? [attach(found)] : [];
    }
    const params = new URLSearchParams({ limit: ref === null ? '60' : '5000' });
    if (ref !== null) params.set('ref', ref);
    for (const field of this.browseFields) {
      const value = query.get(field.name)?.trim();
      if (!value) continue;
      if (field.type === 'number' && !(Number(value) > 0)) throw new Error(field.label + '应大于零');
      if (field.name === 'rooms' && !/^\d+$/.test(value)) throw new Error('房间数应为整数');
      params.set(field.name, value.slice(0, 80));
    }
    if (ref === null) {
      const local = readSnapshots(dataPath(dataDir));
      if (local.length) {
        // Merge before filtering: an earlier in-budget price must not survive
        // when the newest capture of the same listing exceeds the budget.
        let raw = [];
        try { raw = await readCatalog(config, fetcher, query.get('refresh') === '1'); }
        catch { /* Offline browsing still has the local snapshots. */ }
        const districts = params.get('district')?.split(',').map(s => s.trim().replace(/区?$/, '区'));
        const rooms = Number(params.get('rooms')), max = Number(params.get('max_wan'));
        const q = params.get('q')?.toLowerCase();
        return mergeListings([...local, ...raw]).map(r => withMeasurement(r, measurements)).filter(r =>
          (!districts || districts.includes(r.district)) &&
          (!rooms || Number(r.layout?.match(/(\d+)室/)?.[1]) === rooms) &&
          (!max || (r.total_price_wan > 0 && r.total_price_wan <= max)) &&
          (!q || [r.title, r.community_name].some(value => value?.toLowerCase().includes(q)))
        ).sort((a, b) => a.total_price_wan - b.total_price_wan).slice(0, 60).map(attach);
      }
    }
    const result = await engineRequest(config, fetcher, '/api/listings?' + params, '房源筛选暂时不可用，请稍后重试');
    if (!Array.isArray(result)) throw new Error('房源引擎未返回房源列表');
    const rows = ref === null ? result : result.filter((row) => String(row.id) === ref);
    return rows.map(attach);
  },

  async history({ query, config, fetcher, dataDir }) {
    const ref = query.get('ref');
    if (!ref || !(SNAP_REF.test(ref) || /^(?:\d+|fang-\d+)$/.test(ref))) throw new Error('房源记录编号无效');
    if (ref.startsWith('fang-')) return watchedHistory(watchedFile(dataDir), ref);
    const result = SNAP_REF.test(ref)
      ? readSnapshots(dataPath(dataDir)).find(r => r.id === ref)?.observations.filter((row, i, rows) => !i || !samePrice(row, rows[i - 1])) || []
      : await engineRequest(config, fetcher, '/api/price_log?id=' + ref, '调价记录暂时不可用，请稍后重试');
    if (!Array.isArray(result)) throw new Error('房源引擎未返回调价记录');
    return result.slice().sort((a, b) => observedTime(a.ts) - observedTime(b.ts)).map((row, index, rows) => ({
      at: row.ts,
      label: index === 0 ? '首次记录' : rows[index - 1].total_price_wan !== row.total_price_wan ? '总价变动' : '单价变动',
      value: row.total_price_wan == null ? '价格未记录' : row.total_price_wan + ' 万' +
        (row.unit_price == null ? '' : ' · ' + row.unit_price + ' 元/㎡'),
    }));
  },

  async resolve({ input, mode, config, fetcher }) {
    if (mode !== 'search') throw new Error('房源源只支持关键词/自然语言找房（如「龙岗 300万内 两房」）');
    const q = String(input || '').trim();
    if (!q) throw new Error('找房关键词是空的');
    const result = await engineRequest(config, fetcher, '/api/nl?q=' + encodeURIComponent(q),
      '自然语言找房暂时不可用，可在「房子」页面按行政区、预算和房间数筛选');
    if (!Array.isArray(result?.rows)) throw new Error('自然语言找房未返回房源列表');
    return result.rows.slice(0, 30).map(toItem);
  },
};

function toItem(r) {
  const eng = listingSource(r);
  r = enrichListing(r, eng);
  const price = r.total_price_wan != null ? Number(r.total_price_wan) : null;
  const unit = r.unit_price != null ? Number(r.unit_price) : null;
  const bits = [];
  if (price != null) bits.push(price + '万');
  if (unit) bits.push(Math.round(unit) + '元/㎡');
  if (r.district) bits.push(r.district);
  else if (r.bizcircle) bits.push(r.bizcircle);
  if (r.floor_desc) bits.push(r.floor_desc);
  if (r.orientation) bits.push(r.orientation + '向');
  return makeItem('house', 'card', {
    url: /^https?:\/\//i.test(r.url || '') ? r.url : '',
    title: (r.community_name || r.title || '房源') + (r.layout ? ' · ' + r.layout : '') + (r.area_sqm ? ' · ' + r.area_sqm + '㎡' : ''),
    desc: (r.title && r.community_name ? r.title.slice(0, 40) + '｜' : '') + bits.join(' · '),
    author: SOURCE_LABEL[eng] || '来源待核对',
    stats: (r.followers != null ? { followers: Number(r.followers) } : {}),
    media: [],
    raw: null,
    lastVerifiedAt: r.last_seen || null,
    extra: {
      listing_id: r.id,
      ...(r.listingAliases?.length ? { listing_aliases: r.listingAliases } : {}),
      community_name: r.community_name || null,
      source_title: r.title || null,
      original_address: r.archiveAddress || null,
      metro: r.metro || null,
      watched: !!r.watched,
      address_seen_at: r.addressSeenAt || null,
      district_from_archive: !!r.districtFromArchive,
      ...(r.districtFromCommunity ? {district_from_community:true} : {}),
      platform_id: eng,
      historical: observedTime(r.last_seen) < Date.now() - RECENT_DAYS * 86400000,
      district: r.district || null,
      bizcircle: r.bizcircle || null,
      first_seen: r.first_seen || null,
      total_price_wan: price,
      unit_price: unit,
      ...(conflictingUnitPrice(r) ? { unit_conflict: true } : {}),
      area_sqm: r.area_sqm != null ? Number(r.area_sqm) : null,
      layout: r.layout || null,
      ...(r.measurement_at ? { inner_area_sqm:r.inner_area_sqm,
        layout_from_list:r.layout_from_list, measurement_at:r.measurement_at, floor_plan:r.floor_plan } : {}),
      ...(r.launch_match ? { launch_match: r.launch_match } : {}),
      orientation: r.orientation || null,
      floor_desc: r.floor_desc || null,
      build_year: r.build_year != null ? String(r.build_year) : null,
      engine_source: SOURCE_LABEL[eng] || '来源待核对',
    },
  });
}

module.exports = plugin;
