import { compact, canonicalCommunityKey } from './deals.mjs';
import { unitPrice } from './model.mjs';
export { canonicalCommunityKey };

// BD-09 (Fang/Baidu) -> GCJ-02 (Gaode/AMap tiles)
export function bd09ToGcj02(lat, lng) {
  const x = Number(lng) - 0.0065;
  const y = Number(lat) - 0.006;
  const z = Math.sqrt(x * x + y * y) - 0.00002 * Math.sin(y * Math.PI * 3000 / 180);
  const theta = Math.atan2(y, x) - 0.000003 * Math.cos(x * Math.PI * 3000 / 180);
  return { lat: z * Math.sin(theta), lng: z * Math.cos(theta) };
}

export const SHENZHEN_DISTRICTS = [
  { name: '南山区', lat: 22.5333, lng: 113.9302 },
  { name: '福田区', lat: 22.5428, lng: 114.0550 },
  { name: '罗湖区', lat: 22.5484, lng: 114.1314 },
  { name: '宝安区', lat: 22.5552, lng: 113.8831 },
  { name: '龙华区', lat: 22.6537, lng: 114.0369 },
  { name: '龙岗区', lat: 22.7192, lng: 114.2474 },
  { name: '光明区', lat: 22.7489, lng: 113.9358 },
  { name: '盐田区', lat: 22.5574, lng: 114.2354 },
  { name: '坪山区', lat: 22.6907, lng: 114.3523 },
  { name: '大鹏新区', lat: 22.5960, lng: 114.4744 },
];

const districtNames = new Map(SHENZHEN_DISTRICTS.flatMap(({ name }) => [
  [name, name], [name.replace(/新区$|区$/, ''), name],
]));

export const districtName = term => districtNames.get(compact(term)) || '';

const validUnit = n => Number.isFinite(n) && n > 0;
const unitFromRef = r => unitPrice(r.price, r.area);
const isoDay = date => date.toISOString().slice(0, 10);
const shenzhenDay = now => isoDay(new Date(+now + 8 * 3600000));
function validDay(day, today) {
  if (typeof day !== 'string' || day > today || !/^\d{4}-\d\d-\d\d$/.test(day)) return false;
  const date = new Date(day);
  return Number.isFinite(+date) && isoDay(date) === day;
}

// Inclusive rolling window in Shenzhen time. A month-end cutoff is clamped to
// the final day of the target month, including 29 February in a leap year.
export function referenceWindow(period, now = Date.now()) {
  const months = Number(period);
  if (![3, 6, 12].includes(months)) return null;
  const end = shenzhenDay(now);
  const [year, month, day] = end.split('-').map(Number);
  const start = new Date(Date.UTC(year, month - months, 0));
  start.setUTCDate(Math.min(day, start.getUTCDate()));
  return { start: isoDay(start), end };
}

// Only compute a chart for the open drawer. Keep gaps as gaps and never use
// a post date, import time or listing snapshot to infer the month of a deal.
export function monthlyReferences(refs, now = Date.now()) {
  const today = shenzhenDay(now);
  const groups = new Map();
  for (const r of refs) {
    const price = unitFromRef(r);
    if (!validDay(r.date, today) || !validUnit(price)) continue;
    const month = r.date.slice(0, 7);
    const bucket = groups.get(month) || { sum: 0, count: 0 };
    bucket.sum += price;
    bucket.count++;
    groups.set(month, bucket);
  }
  return [...groups].sort(([a], [b]) => b.localeCompare(a))
    .map(([month, { sum, count }]) => ({ month, count, avgUnitPrice: Math.round(sum / count) }));
}

function matchBudget(priceWan, maxWan) {
  if (!maxWan) return true;
  if (maxWan === '1500+') return Number(priceWan) >= 1500;
  return Number(priceWan) > 0 && Number(priceWan) <= Number(maxWan);
}

function matchRooms(layout, rooms) {
  if (!rooms) return true;
  const n = Number(String(layout || '').match(/(\d+)[室房]/)?.[1] || 0);
  if (rooms === '4+') return n >= 4;
  return n === Number(rooms);
}

export function formatWanPerSqm(unit) {
  if (!(unit > 0)) return '';
  return (unit / 10000).toFixed(1) + '万';
}

function priceLabel(listPrice, refPrice, referencesOnly) {
  if (!referencesOnly && listPrice) return '挂' + formatWanPerSqm(listPrice);
  return refPrice ? '参' + formatWanPerSqm(refPrice) : '暂无单价';
}

export function buildMapClusters({ items = [], references = [], coords = {}, watched = [], filter = {}, now = Date.now() }) {
  const range = referenceWindow(filter.refPeriod, now);
  const today = range?.end || shenzhenDay(now);
  const referencesOnly = Boolean(filter.onlyWithRef || filter.refPeriod === 'all' || range);
  const watchedSet = new Set(watched.map(w => canonicalCommunityKey(w.name)));
  const watchedMeta = new Map(watched.map(w => [canonicalCommunityKey(w.name), w]));
  const coordMap = new Map();
  for (const [k, v] of Object.entries(coords || {})) {
    // Mirror the server's bounds. An empty string or null must never turn a
    // reference-only community into a marker near (0,0).
    const lat = Number(v?.lat), lng = Number(v?.lng);
    if (lat >= 21.5 && lat <= 25.5 && lng >= 112.5 && lng <= 115.5) {
      coordMap.set(canonicalCommunityKey(v.name || k), v);
    }
  }

  const buckets = new Map();
  // A listing outside the selected budget may be the only district source
  // for an in-budget reference. Never include its price in the filtered totals.
  const listedDistricts = new Map();
  function ensure(name) {
    const key = canonicalCommunityKey(name);
    if (!key) return null;
    if (!buckets.has(key)) {
      const wm = watchedMeta.get(key);
      buckets.set(key, {
        key,
        name: wm?.name || String(name).trim(),
        district: wm?.district || null,
        bizcircle: wm?.bizcircle || null,
        metro: wm?.metro || null,
        address: wm?.address || null,
        watched: watchedSet.has(key),
        totalHint: wm?.totalHint ?? null,
        listings: [],
        refs: [],
      });
    }
    return buckets.get(key);
  }

  for (const it of items) {
    const e = it?.extra || {};
    const name = e.community_name || it?.title?.split(' · ')[0];
    if (!name) continue;
    if (!matchBudget(e.total_price_wan, filter.maxWan) || !matchRooms(e.layout, filter.rooms)) {
      if (e.district) listedDistricts.set(canonicalCommunityKey(name), e.district);
      continue;
    }
    const b = ensure(name);
    if (!b) continue;
    if (!b.district && e.district) b.district = e.district;
    if (!b.bizcircle && e.bizcircle) b.bizcircle = e.bizcircle;
    if (!b.metro && e.metro) b.metro = e.metro;
    if (!b.address && e.original_address) b.address = e.original_address;
    if (e.watched) b.watched = true;
    b.listings.push(it);
  }

  for (const r of references) {
    if (r?.group !== 'house' || !r.name) continue;
    // Keep undated references accessible outside rolling windows. Reject
    // malformed or future dates even in the unfiltered district totals.
    if (r.date && !validDay(r.date, today)) continue;
    if (range && (!r.date || r.date < range.start)) continue;
    const city = compact(r.city).replace(/市$/, '');
    if (city && city !== '深圳') continue;
    if (filter.maxWan && !matchBudget(r.price, filter.maxWan)) continue;
    if (filter.rooms && !matchRooms(r.spec, filter.rooms)) continue;
    const b = ensure(r.name);
    if (!b) continue;
    if (!b.district && r.district) b.district = districtName(r.district);
    if (!b.bizcircle && r.bizcircle) b.bizcircle = r.bizcircle;
    b.refs.push(r);
  }

  const term = compact(filter.q);
  const area = districtName(term);
  const searchKey = canonicalCommunityKey(term);
  const all = [];
  const distAgg = new Map(SHENZHEN_DISTRICTS.map(d => [d.name, {
    ...d, listingCount: 0, refCount: 0, communities: 0,
    unitSum: 0, unitCount: 0, refSum: 0, refUnitCount: 0,
  }]));
  for (const b of buckets.values()) {
    if (!b.listings.length && !b.refs.length) continue;
    if (filter.onlyWatched && !b.watched) continue;
    if (referencesOnly && !b.refs.length) continue;
    const rawCoord = coordMap.get(b.key);
    b.district ||= listedDistricts.get(b.key) || rawCoord?.district || null;
    b.district = districtName(b.district) || b.district;
    if (area) {
      if (b.district !== area) continue;
    } else if (term) {
      const hay = compact([b.name, b.district, b.bizcircle, b.metro, b.address].filter(Boolean).join(' '));
      if (!hay.includes(term) && b.key !== searchKey) continue;
    }
    const listingUnits = b.listings.filter(it => !it.extra?.unit_conflict).map(it => Number(it.extra?.unit_price)).filter(validUnit);
    const listingPrices = b.listings.map(it => Number(it.extra?.total_price_wan)).filter(n => Number.isFinite(n) && n > 0);
    const refUnits = b.refs.map(unitFromRef).filter(validUnit);
    b.refs.sort((x, y) => String(y.date || '').localeCompare(String(x.date || '')));
    b.listings.sort((x, y) => (Number(x.extra?.total_price_wan) || 9e9) - (Number(y.extra?.total_price_wan) || 9e9));

    const listSum = listingUnits.reduce((a, c) => a + c, 0);
    const refSum = refUnits.reduce((a, c) => a + c, 0);
    const avgUnitPrice = listingUnits.length ? Math.round(listSum / listingUnits.length) : null;
    const avgRefUnitPrice = refUnits.length ? Math.round(refSum / refUnits.length) : null;
    const coord = rawCoord
      ? (String(rawCoord.coordSys || 'bd09').toLowerCase().startsWith('bd')
        ? bd09ToGcj02(rawCoord.lat, rawCoord.lng)
        : { lat: Number(rawCoord.lat), lng: Number(rawCoord.lng) })
      : null;

    const d = distAgg.get(b.district);
    if (d) {
      d.communities++;
      d.listingCount += b.listings.length;
      d.refCount += b.refs.length;
      d.unitSum += listSum;
      d.unitCount += listingUnits.length;
      d.refSum += refSum;
      d.refUnitCount += refUnits.length;
    }

    all.push({
      ...b,
      listingCount: b.listings.length,
      listingUnitCount: listingUnits.length,
      avgUnitPrice,
      minPrice: listingPrices.length ? Math.min(...listingPrices) : null,
      maxPrice: listingPrices.length ? Math.max(...listingPrices) : null,
      refCount: b.refs.length,
      refUnitCount: refUnits.length,
      avgRefUnitPrice,
      latestRefDate: b.refs.find(r => r.date)?.date || '',
      priceTag: priceLabel(avgUnitPrice, avgRefUnitPrice, referencesOnly),
      coord,
      coordScope: rawCoord?.scope || null,
      coordHint: rawCoord?.locationHint || '',
    });
  }

  const byPriority = (a, b) =>
    Number(b.watched) - Number(a.watched) ||
    b.refCount - a.refCount ||
    b.listingCount - a.listingCount ||
    a.name.localeCompare(b.name, 'zh-CN');

  const mapped = all.filter(c => c.coord).sort(byPriority);
  const unmapped = all.filter(c => !c.coord).sort(byPriority);

  const districts = [...distAgg.values()]
    .filter(d => d.communities)
    .map(({ unitSum, unitCount, refSum, refUnitCount, ...d }) => {
      const avgUnitPrice = unitCount ? Math.round(unitSum / unitCount) : null;
      const avgRefUnitPrice = refUnitCount ? Math.round(refSum / refUnitCount) : null;
      return { ...d, avgUnitPrice, avgRefUnitPrice, priceTag: priceLabel(avgUnitPrice, avgRefUnitPrice, referencesOnly) };
    });

  return { mapped, unmapped, districts };
}
