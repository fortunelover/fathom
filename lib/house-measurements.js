'use strict';
const fs = require('node:fs');
const path = require('node:path');

const filename = dir => path.join(dir, 'house-measurements.json');
const urlPattern = /^https:\/\/shenzhen\.leyoujia\.com\/esf\/detail\/([A-Za-z0-9_-]{1,100})$/;
const validLayout = s => typeof s === 'string' && /^[1-9]\d?室\d{1,2}厅\d{1,2}卫$/.test(s);
const validSize = s => Number.isFinite(s) && s > 0 && s <= 10000;

// Room annotations belong to a particular listing, never to all units
// of the same size. Keep the drawing separate from the reported measurements.
function readPlans(dir) {
  let plans;
  try { plans = JSON.parse(fs.readFileSync(path.join(dir,'house-floorplans.json'),'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') throw e; return new Map(); }
  if (!Array.isArray(plans)) throw Error('户型图资料文件格式有误');
  const index = new Map();
  for (const p of plans) {
    if (!urlPattern.test(p?.url) || !validSize(p.area) || !validLayout(p.layout) ||
        !/^https:\/\/fang-community\.leyoujia\.com\/+community\/[a-z0-9_/-]+\.(?:jpe?g|png)$/i.test(p.image) ||
        !Array.isArray(p.spaces) || !p.spaces.length || p.spaces.length > 80 ||
        !p.spaces.every(s => s && ['indoor','balcony','other'].includes(s.kind) &&
          validSize(s.area) && typeof s.name === 'string' && s.name.trim() && s.name.length <= 32) ||
        new Set(p.spaces.map(s=>s.name)).size !== p.spaces.length) continue;
    index.set(p.url,p);
  }
  return index;
}

function readMeasurements(dir, includePlans = true) {
  try {
    const rows = JSON.parse(fs.readFileSync(filename(dir), 'utf8'));
    if (!Array.isArray(rows)) throw Error('户型资料文件格式有误');
    const index = new Map(rows.map(r => [r.url, r]));
    if (includePlans) for (const [url, plan] of readPlans(dir)) {
      const row = index.get(url);
      if (row && plan.area === row.area && plan.layout === row.layout) {
        row.floor_plan = { image:plan.image, spaces:plan.spaces, at:plan.at };
      }
    }
    return index;
  } catch (e) { if (e.code !== 'ENOENT') throw e; return new Map(); }
}

// Attach only to the original listing with identical gross area. Never infer
// that two ads represent the same unit from estate name or floor area.
function withMeasurement(row, index) {
  const proof = index.get(row.url);
  if (!proof || !urlPattern.test(row.url) || proof.area !== Number(row.area_sqm) ||
      !validSize(proof.area) || !validLayout(proof.layout)) return row;
  const inner = validSize(proof.inner) && proof.inner <= proof.area ? proof.inner : null;
  return { ...row, layout_from_list: row.layout || '', layout: proof.layout,
    inner_area_sqm: inner, measurement_at: proof.at, floor_plan:proof.floor_plan };
}

function importMeasurements(dir, entries, apply = false) {
  if (!Array.isArray(entries) || !entries.length) throw Error('请提供逐套核对的详情页记录');
  const index = readMeasurements(dir, false);
  const result = { added:0, updated:0, skipped:0, held:[], apply };
  for (const [i, entry] of entries.entries()) {
    const id = urlPattern.exec(entry?.url)?.[1];
    const area = Number(entry?.area);
    const inner = entry?.inner == null ? null : Number(entry.inner);
    if (!id || entry.id !== id || entry.home !== true || entry.has !== true ||
        entry.blocked || entry.removed || !validSize(area) || !validLayout(entry.layout) ||
        !(Date.parse(entry.at) <= Date.now()) ||
        (inner === null ? entry.blank !== true : !validSize(inner) || inner > area || entry.blank)) {
      result.held.push(i);
      continue;
    }
    const old = index.get(entry.url);
    if (old && (area !== old.area || old.inner && inner && inner !== old.inner)) {
      result.held.push(i);
      continue;
    }
    if (old && (Date.parse(old.at) >= Date.parse(entry.at) || old.inner && !inner)) {
      result.skipped++;
      continue;
    }
    index.set(entry.url, {url:entry.url, area, inner, layout:entry.layout, at:entry.at});
    result[old ? 'updated' : 'added']++;
  }
  if (apply && (result.added || result.updated)) {
    const dest = filename(dir);
    const tmp = dest + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify([...index.values()], null, 2), {flag:'wx'});
    fs.renameSync(tmp, dest);
  }
  return result;
}
module.exports = { readMeasurements, withMeasurement, importMeasurements };
