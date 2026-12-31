'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DETAILS = {
  leyoujia: /^https:\/\/shenzhen\.leyoujia\.com\/esf\/detail\/([A-Za-z0-9_-]{1,100})$/,
  beike: /^https?:\/\/sz\.ke\.com\/ershoufang\/(\d{1,30})\.html$/,
  fang: /^https?:\/\/sz\.esf\.fang\.com\/chushou\/\d+_(\d{1,30})\.htm$/,
};
const PAGES = {
  leyoujia: /^https:\/\/shenzhen\.leyoujia\.com\/(?:esf\/(?:a\d+(?:q\d+)?\/)?|xq\/detail\/esf\/(\d+)\/)(?:n\d+\/)?$/,
  beike: /^https:\/\/sz\.ke\.com\/ershoufang\/(?:[a-z0-9]+\/)?(?:pg\d+\/?)?$/,
  fang: /^https:\/\/sz\.esf\.fang\.com\/(?:house(?:-a\d+(?:-b\d+)?)?\/(?:i3\d+\/|(?:i3\d+-)?kw[\u4e00-\u9fffA-Za-z0-9 ·（）()\-]{2,40}\/)?)?$/,
};
const SNAP_REF = /^snap-(?:leyoujia-[A-Za-z0-9_-]{1,100}|(?:fang|beike)-\d{1,30})$/;
const TEXT = {
  title: 300, community_name: 100, district: 20, bizcircle: 80, layout: 40,
  floor_desc: 80, orientation: 20, decoration: 40, build_year: 20,
  tags: 500, source_community_id: 30, elevator: 30, price_tip: 80, follow_text: 300,
};
const FIELDS = new Set([...Object.keys(TEXT), 'source', 'source_listing_id', 'url', 'source_page',
  'area_sqm', 'total_price_wan', 'unit_price', 'followers', 'first_seen', 'last_seen']);

function observedTime(value) {
  if (!value) return 0;
  const date = String(value).replace(' ', 'T');
  return Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(date) ? date : date + '+08:00') || 0;
}

function snapshotRef(source, url) {
  const id = Object.hasOwn(DETAILS, source) && DETAILS[source].exec(url)?.[1];
  return id ? 'snap-' + source + '-' + id : '';
}

function check(ok, reason) {
  if (!ok) throw new Error(reason);
}

function checkTime(value, now) {
  check(typeof value === 'string' && /^\d{4}-\d\d-\d\d[ T](?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)?$/.test(value), '采集时间格式无效');
  const ts = observedTime(value);
  check(ts > 0 && ts <= now && new Date(value.slice(0, 10)).toISOString().slice(0, 10) === value.slice(0, 10), '采集时间无效或晚于当前时间');
  return ts;
}

const priceOk = price => Number.isFinite(price) && price > 0;
function validate(row, now) {
  check(row && typeof row === 'object' && !Array.isArray(row), '需要挂牌对象');
  check(Object.keys(row).every(k => FIELDS.has(k)), '有非挂牌字段');
  check(typeof row.source === 'string' && Object.hasOwn(DETAILS, row.source), '不支持的挂牌来源');
  check(typeof row.url === 'string' && typeof row.source_listing_id === 'string' &&
    snapshotRef(row.source, row.url) === 'snap-' + row.source + '-' + row.source_listing_id, '详情链接与挂牌编号不符');
  check(typeof row.source_page === 'string' && row.source_page.length <= 600, '缺少采集列表原址');
  let page = row.source_page;
  if (row.source === 'fang') {
    try { page = page.replace(/kw([^/]+)\/$/, (_, term) => 'kw' + decodeURIComponent(term) + '/'); }
    catch { throw new Error('采集列表原址编码无效'); }
  }
  const match = PAGES[row.source].exec(page);
  check(match && (!match[1] || match[1] === row.source_community_id), '采集列表原址或小区编号不符');
  for (const [field, limit] of Object.entries(TEXT)) {
    const s = row[field];
    check(s == null || (typeof s === 'string' && s.length <= limit && !/[<>\x00-\x1f\x7f]/.test(s)), field + ' 字段无效');
  }
  check(row.community_name?.trim(), '小区名不能为空');
  check(row.source_community_id == null || /^\d+$/.test(row.source_community_id), '小区编号无效');
  check(row.followers == null || (Number.isSafeInteger(row.followers) && row.followers >= 0), '关注人数无效');
  check(row.area_sqm == null || priceOk(row.area_sqm), '面积无效');
  check(priceOk(row.total_price_wan) && priceOk(row.unit_price), '总价和单价必须为正数');
  check(checkTime(row.first_seen, now) <= checkTime(row.last_seen, now), '首次采集时间晚于末次采集');
}

const fileFor = dir => path.join(dir, 'house-listings.json');
const samePrice = (a, b) => a.total_price_wan === b.total_price_wan && a.unit_price === b.unit_price;
function readSnapshots(dir) {
  let data;
  try { data = JSON.parse(fs.readFileSync(fileFor(dir), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  check(data?.version === 1 && Array.isArray(data.listings), '本地挂牌库格式无效');
  const ids = new Set(), now = Date.now();
  for (const { id, observations, ...row } of data.listings) {
    validate(row, now);
    check(id === snapshotRef(row.source, row.url) && !ids.has(id), '本地挂牌编号无效或重复');
    ids.add(id);
    check(Array.isArray(observations) && observations.length, '缺少价格记录');
    let prev = observedTime(row.first_seen) - 1;
    for (const o of observations) {
      const ts = checkTime(o.ts, now);
      check(ts > prev && priceOk(o.total_price_wan) && priceOk(o.unit_price), '价格记录无效');
      prev = ts;
    }
    check(prev === observedTime(row.last_seen) && samePrice(observations.at(-1), row), '末次采集和价格记录不一致');
  }
  return data.listings;
}

// Retain one observation per capture instant. An older import may reveal an
// intervening price change even when two existing observations were identical.
function mergeRows(previous, rows) {
  const listings = new Map(previous.map(r => [r.id, r]));
  const touched = new Set();
  let added = 0, skipped = 0;
  for (const row of rows) {
    const id = snapshotRef(row.source, row.url);
    const prior = listings.get(id);
    const observations = prior?.observations || [];
    const ts = observedTime(row.last_seen);
    const duplicate = observations.find(o => observedTime(o.ts) === ts);
    if (duplicate) {
      check(samePrice(duplicate, row), id + ' 同时刻存在冲突报价，请核对');
      if (observedTime(row.first_seen) >= observedTime(prior.first_seen)) { skipped++; continue; }
    } else {
      observations.push({ ts: row.last_seen, total_price_wan: row.total_price_wan, unit_price: row.unit_price });
      observations.sort((a, b) => observedTime(a.ts) - observedTime(b.ts));
    }
    if (!prior) added++;
    const latest = !prior || ts > observedTime(prior.last_seen) ? row : prior;
    const first_seen = !prior || observedTime(row.first_seen) < observedTime(prior.first_seen) ? row.first_seen : prior.first_seen;
    listings.set(id, { ...latest, id, first_seen, observations });
    touched.add(id);
  }
  return { listings: [...listings.values()], added, updated: touched.size - added, skipped };
}

function importSnapshots(rows, dir, apply = false) {
  check(typeof apply === 'boolean' && Array.isArray(rows) && rows.length, '请提供非空挂牌数组');
  const now = Date.now();
  rows.forEach((row, i) => {
    try { validate(row, now); }
    catch (error) { throw new Error('第 ' + (i + 1) + ' 条挂牌：' + error.message); }
  });
  const file = fileFor(dir), lock = file + '.lock', tmp = file + '.' + process.pid + '.tmp';
  let wroteTemp = false;
  if (apply) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
  }
  try {
    const { listings, ...summary } = mergeRows(readSnapshots(dir), rows);
    const changed = summary.added + summary.updated;
    if (apply && changed) {
      const fd = fs.openSync(tmp, 'wx');
      wroteTemp = true;
      try { fs.writeFileSync(fd, JSON.stringify({ version: 1, listings }, null, 2)); }
      finally { fs.closeSync(fd); }
      fs.renameSync(tmp, file);
      wroteTemp = false;
    }
    return { apply, file, rows: rows.length, ...summary, total: listings.length };
  } finally {
    if (apply) fs.unlinkSync(lock);
    if (wroteTemp) fs.unlinkSync(tmp);
  }
}

module.exports = { importSnapshots, readSnapshots, snapshotRef, observedTime, SNAP_REF, samePrice };

