export const source = 'house';
export const groupTitle = '二手房';
export function supported(item) {
  return item.kind === 'card' && /^https?:\/\//i.test(item.url) && item.source === source;
}
export const keyFor = item => item.source + '|' + item.url;
export const newFilters = () => ({
  q: '', max: '', district: '', rooms: '',
  references: '', minArea: '', minInner: '', plan: '', launch: '', building: '', launchPlan: '', platform: '', range: 'recent', sort: 'default',
});

export const stages = { watch: '关注中', contact: '已联系', visit: '已实看', offer: '议价中', hold: '暂缓' };
export function historical(item, now = Date.now()) {
  const t = item.lastVerifiedAt;
  if (!t) return item.extra?.historical ?? true;
  const date = t.replace(' ', 'T');
  return !((Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(date) ? date : date + '+08:00')) >= now - 7 * 86400000);
}
export const original = item => ({ ...item, decision: undefined });
export const unitPrice = (wan, area) => +wan > 0 && +area > 0 ? Math.round(wan * 10000 / area) : null;

// A scenario is local to the calculator. No default ratio or community average.
export function areaFacts(v, mode = 'inner', input = v.inner_area_sqm) {
  const area = Number(v.area_sqm), x = Number(input);
  if (!(area > 0 && Number.isFinite(area) && Number.isFinite(x)) || !String(input ?? '').trim()) return null;
  const round = n => Math.round((n + Number.EPSILON) * 100) / 100;
  const inner = mode === 'rate' && x > 0 && x <= 100 ? round(area * x / 100)
    : mode === 'shared' && x >= 0 && x < area ? round(area - x)
    : mode === 'inner' ? x : null;
  if (!(inner > 0 && inner <= area)) return null;
  return { inner, rate: round(inner / area * 100), shared: round(area - inner),
    unit: Number.isFinite(+v.total_price_wan) ? unitPrice(v.total_price_wan, inner) : null };
}

export function values(item) {
  const e = item.extra || {};
  const v = { ...e, ...item.decision?.fields };
  const f = item.decision?.fields || {};
  if (f.area_sqm && +f.area_sqm !== +e.area_sqm && !f.inner_area_sqm) v.inner_area_sqm = null;
  if (v.inner_area_sqm && !areaFacts(v)) v.inner_area_sqm = null;
  if (f.total_price_wan || f.area_sqm) {
    v.unit_price = unitPrice(v.total_price_wan, v.area_sqm);
    v.unit_conflict = false;
  }
  if (f.district) { v.district_from_archive = false; v.district_from_community = false; }
  v.historical = historical(item);
  return v;
}

export function priceWan(item) {
  const v = values(item);
  return Number(v.total_price_wan) > 0 ? Number(v.total_price_wan) : null;
}

export function shortTitle(item) {
  return item.extra?.community_name || String(item.title || '').split(' · ')[0];
}

export function variant(item) {
  return String(item.title || '').split(' · ').slice(1).join(' · ');
}

export function platform(item) {
  return item.sourceLabel || item.extra?.engine_source || item.author || '来源待核对';
}

export function pageOf(rows, page, size) {
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const index = Math.min(pages, Math.max(1, page));
  return { pages, index, visible: rows.slice((index - 1) * size, index * size) };
}

function orderNumber(getter, direction = 1) {
  return (a, b) => {
    const x = getter(a), y = getter(b);
    if (x == null || y == null) return Number(x == null) - Number(y == null);
    return direction * (x - y);
  };
}

export function filterRows(rows, filter) {
  const recent = filter.range === 'recent';
  const term = filter.q.trim().toLowerCase();
  const terms = term.split(/\s+/).filter(Boolean);
  const valid = rows.filter(item => {
    const e = item.extra;
    if (filter.max && (priceWan(item) == null || priceWan(item) > +filter.max)) return false;
    if ((recent && historical(item)) || (filter.platform && filter.platform !== e.platform_id)) return false;
    return terms.every(t => [item.title, e.source_title, e.original_address, e.bizcircle, e.district, e.orientation, e.floor_desc].some(s => s?.toLowerCase().includes(t))) &&
      (!filter.plan || !!e.floor_plan) &&
      (!filter.launch || !!e.launch_match) &&
      (!filter.building || e.launch_match?.candidates?.some(c => c.buildingId === filter.building)) &&
      (!filter.launchPlan || e.launch_match?.plan?.id === filter.launchPlan) &&
      (!filter.minArea || +e.area_sqm >= +filter.minArea) &&
      (!filter.minInner || +values(item).inner_area_sqm >= +filter.minInner) &&
      (!filter.rooms || e.layout?.startsWith(filter.rooms + '室'));
  });
  const missing = valid.filter(it => !it.extra.district).length;
  const filtered = filter.district ? valid.filter(it => (it.extra.district || '?') === filter.district) : valid;
  if (filter.sort === 'low') filtered.sort(orderNumber(priceWan));
  if (filter.sort === 'high') filtered.sort(orderNumber(priceWan, -1));
  if (filter.sort === 'unit') filtered.sort(orderNumber(item => +item.extra.unit_price || null));
  if (filter.sort === 'area') filtered.sort(orderNumber(item => item.extra.area_sqm, -1));
  if (filter.sort === 'inner') filtered.sort(orderNumber(item => +values(item).inner_area_sqm || null, -1));
  return { filtered, missing };
}

export function mergedPersonal(saved, snapshot) {
  return {
    ...snapshot, id: saved.id, decision: saved.decision, starred: saved.starred,
    observations: saved.observations, collectedAt: saved.collectedAt,
  };
}

export function displayPrice(item) {
  if (item.unavailable) return '已下架';
  const v = values(item);
  return v.total_price_wan ? v.total_price_wan + '万' : '价格待核对';
}

export function activeFilters(f) {
  return ['max', 'rooms', 'district', 'minArea', 'minInner', 'plan', 'launch', 'building', 'launchPlan', 'references', 'platform'].filter(k => !!f[k]).length +
    Number(f.range === 'all');
}

export function pairSelection(ids, selected, narrow) {
  if (!narrow || ids.length <= 2) return ids;
  return selected.length === 2 && selected.every(id => ids.includes(id)) ? selected : ids.slice(0, 2);
}
