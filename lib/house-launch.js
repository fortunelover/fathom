'use strict';
const fs = require('node:fs');
const path = require('node:path');

const FILE_NAME = 'house-launch-plans.json';

function normKey(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s·\-—_()（）【】[\]「」『』,，。./\\]/g, '')
    .replace(/一期/g, '1期').replace(/二期/g, '2期').replace(/三期/g, '3期')
    .replace(/四期/g, '4期').replace(/五期/g, '5期').replace(/六期/g, '6期')
    .replace(/一区/g, '1区').replace(/二区/g, '2区').replace(/三区/g, '3区')
    .replace(/四区/g, '4区').replace(/五区/g, '5区').replace(/六区/g, '6区')
    .replace(/七区/g, '7区').replace(/八区/g, '8区').replace(/九区/g, '9区')
    .replace(/十区/g, '10区');
}

function fileFor(dir) {
  return path.join(dir, FILE_NAME);
}

function readLaunchArchives(dir) {
  try {
    const raw = JSON.parse(fs.readFileSync(fileFor(dir), 'utf8'));
    if (raw?.version !== 1 || !Array.isArray(raw.communities)) throw new Error('开盘档案文件格式有误');
    return raw.communities;
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
}

function writeLaunchArchives(dir, communities) {
  fs.mkdirSync(dir, { recursive: true });
  const dest = fileFor(dir);
  const tmp = dest + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, communities }, null, 2), 'utf8');
  fs.renameSync(tmp, dest);
}

// Parse CSV / TSV / pasted table text (from Excel or 深圳房地产信息平台) into structured filing rows.
function splitDelimitedLine(line, sep) {
  const cells = [];
  let cur = '', inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') { cur += '"'; i++; }
      else inQuotes = !inQuotes;
    } else if (!inQuotes && ch === sep) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseNumber(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  const cleaned = String(val ?? '').replace(/[,，\s￥¥元㎡平米万]/g, '').trim();
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function extractFloorAndCol(unitStr, explicitFloor, explicitCol) {
  const unit = String(unitStr || '').trim();
  let floor = parseNumber(explicitFloor);
  let col = String(explicitCol || '').trim();
  const digits = unit.match(/(\d{3,4})(?:号|房|室)?$/);
  if (digits) {
    const d = digits[1];
    if (!col) col = d.slice(-2);
    if (!floor) floor = Number(d.slice(0, -2)) || null;
  } else {
    const dash = unit.match(/(\d{1,2})\s*[-_]\s*(\d{1,2}|[A-Z])/i);
    if (dash) {
      if (!floor) floor = Number(dash[1]) || null;
      if (!col) col = dash[2].padStart(2, '0');
    }
  }
  return { floor: floor && floor > 0 && floor <= 120 ? Math.round(floor) : null, col };
}

const HEADER_RULES = [
  ['building', /^(?:楼栋|栋座|栋号|座号|楼号|楼栋名称|栋|building|tower)$/i],
  ['unit', /^(?:房号|室号|单元房号|房屋编号|房间号|unit|room)$/i],
  ['floor', /^(?:楼层|所在层|层|floor)$/i],
  ['totalFloors', /^(?:总层数|总楼层|楼高|total_?floors)$/i],
  ['col', /^(?:房号列|户型列|列号|col|column)$/i],
  ['area', /^(?:建筑面积|预售建筑面积|实测建筑面积|建面|面积|建筑面积\(㎡\)|建面\(㎡\)|area|area_?sqm)$/i],
  ['innerArea', /^(?:套内面积|套内建筑面积|套内|套内\(㎡\)|inner|inner_?area)$/i],
  ['sharedArea', /^(?:分摊面积|公摊面积|公摊|分摊|shared|shared_?area)$/i],
  ['filingUnitPrice', /^(?:备案单价|拟售单价|预售单价|单价|单价\(元\/㎡\)|unit_?price|filing_?unit_?price)$/i],
  ['filingTotalWan', /^(?:备案总价|总价|总价\(万\)|备案总价\(万\)|总价\(万元\)|总价\(元\)|total_?price|filing_?total_?wan)$/i],
  ['orientation', /^(?:朝向|orientation)$/i],
  ['layout', /^(?:户型|房型|格局|layout)$/i],
];

function mapHeaders(cells) {
  const map = {};
  cells.forEach((raw, idx) => {
    const h = String(raw || '').trim();
    for (const [key, re] of HEADER_RULES) {
      if (!Object.hasOwn(map, key) && re.test(h)) { map[key] = idx; break; }
    }
  });
  // Fuzzy fallback for longer headers like "预售建筑面积(㎡)" or "拟售总价(元)"
  const used = new Set(Object.values(map));
  cells.forEach((raw, idx) => {
    if (used.has(idx)) return;
    const h = String(raw || '').trim();
    if (!Object.hasOwn(map, 'building') && /栋|座/.test(h)) map.building = idx;
    else if (!Object.hasOwn(map, 'unit') && /房号|室号/.test(h)) map.unit = idx;
    else if (!Object.hasOwn(map, 'innerArea') && /套内/.test(h)) map.innerArea = idx;
    else if (!Object.hasOwn(map, 'sharedArea') && /公摊|分摊/.test(h)) map.sharedArea = idx;
    else if (!Object.hasOwn(map, 'area') && /建面|建筑面积|面积/.test(h)) map.area = idx;
    else if (!Object.hasOwn(map, 'filingUnitPrice') && /单价/.test(h)) map.filingUnitPrice = idx;
    else if (!Object.hasOwn(map, 'filingTotalWan') && /总价/.test(h)) map.filingTotalWan = idx;
    else if (!Object.hasOwn(map, 'totalFloors') && /总楼层|总层/.test(h)) map.totalFloors = idx;
    else if (!Object.hasOwn(map, 'floor') && /楼层|层/.test(h)) map.floor = idx;
    else if (!Object.hasOwn(map, 'orientation') && /朝向/.test(h)) map.orientation = idx;
  });
  return map;
}

function normalizeFilingRow(raw, idx, totalIsYuan = false) {
  const building = String(raw.building || '').trim().slice(0, 40);
  const unit = String(raw.unit || '').trim().slice(0, 24);
  const area = parseNumber(raw.area);
  if (!building || !(area > 10 && area <= 2000)) {
    return { error: `第 ${idx + 1} 行缺少有效栋座或建筑面积` };
  }
  const innerRaw = parseNumber(raw.innerArea);
  const innerArea = innerRaw && innerRaw > 5 && innerRaw <= area ? Math.round(innerRaw * 100) / 100 : null;
  const sharedRaw = parseNumber(raw.sharedArea);
  const sharedArea = sharedRaw != null && sharedRaw >= 0 && sharedRaw < area
    ? Math.round(sharedRaw * 100) / 100
    : (innerArea != null ? Math.round((area - innerArea) * 100) / 100 : null);

  let filingUnitPrice = parseNumber(raw.filingUnitPrice);
  if (filingUnitPrice && filingUnitPrice < 500) filingUnitPrice = Math.round(filingUnitPrice * 10000); // 万/㎡ -> 元/㎡
  else if (filingUnitPrice) filingUnitPrice = Math.round(filingUnitPrice);

  let filingTotalWan = parseNumber(raw.filingTotalWan);
  if (filingTotalWan != null) {
    if (totalIsYuan || filingTotalWan > 200000) filingTotalWan = Math.round(filingTotalWan / 100) / 100; // 元 -> 万
    else filingTotalWan = Math.round(filingTotalWan * 100) / 100;
  }
  if (!filingTotalWan && filingUnitPrice) {
    filingTotalWan = Math.round(filingUnitPrice * area / 100) / 100;
  } else if (!filingUnitPrice && filingTotalWan) {
    filingUnitPrice = Math.round(filingTotalWan * 10000 / area);
  }

  const { floor, col } = extractFloorAndCol(unit, raw.floor, raw.col);
  const totalFloors = parseNumber(raw.totalFloors);
  const orientation = String(raw.orientation || '').trim().slice(0, 16);
  const layout = String(raw.layout || '').trim().slice(0, 24);

  return {
    row: {
      building,
      unit: unit || (floor && col ? `${floor}${col}` : ''),
      floor,
      ...(totalFloors && totalFloors > 0 && totalFloors <= 120 ? { totalFloors: Math.round(totalFloors) } : {}),
      col,
      area: Math.round(area * 100) / 100,
      ...(innerArea != null ? { innerArea } : {}),
      ...(sharedArea != null ? { sharedArea } : {}),
      ...(filingUnitPrice > 0 ? { filingUnitPrice } : {}),
      ...(filingTotalWan > 0 ? { filingTotalWan } : {}),
      ...(orientation ? { orientation } : {}),
      ...(layout ? { layout } : {}),
    },
  };
}

function parseFilingInput(textOrRows) {
  if (Array.isArray(textOrRows)) {
    const rows = [], errors = [];
    textOrRows.forEach((raw, i) => {
      const r = normalizeFilingRow(raw, i, false);
      if (r.row) rows.push(r.row); else errors.push(r.error);
    });
    return { rows, errors };
  }
  const text = String(textOrRows || '').replace(/^\uFEFF/, '').trim();
  if (!text) throw new Error('请粘贴或上传一房一价数据');
  if (text.startsWith('[') || text.startsWith('{')) {
    let parsed;
    try { parsed = JSON.parse(text); } catch { throw new Error('JSON 格式无效'); }
    const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.filings) ? parsed.filings : parsed.rows);
    if (!Array.isArray(arr) || !arr.length) throw new Error('JSON 中未找到非空的分户数组');
    return parseFilingInput(arr);
  }
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.length < 2) throw new Error('至少需要包含表头和 1 行房源数据');
  const sep = lines[0].includes('\t') ? '\t' : (lines[0].includes(',') ? ',' : /\s+/);
  const split = line => typeof sep === 'string' ? splitDelimitedLine(line, sep) : line.split(sep);
  const headers = split(lines[0]);
  const hMap = mapHeaders(headers);
  if (!Object.hasOwn(hMap, 'building') || !Object.hasOwn(hMap, 'area')) {
    throw new Error('未识别出「栋座」和「建筑面积」列，请检查表头（支持：栋座、房号、建筑面积、套内面积、备案单价、备案总价）');
  }
  const totalHeader = Object.hasOwn(hMap, 'filingTotalWan') ? headers[hMap.filingTotalWan] : '';
  const totalIsYuan = /元/.test(totalHeader) && !/万/.test(totalHeader);

  const rows = [], errors = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = split(lines[i]);
    const raw = {};
    for (const [k, colIdx] of Object.entries(hMap)) raw[k] = cells[colIdx];
    const r = normalizeFilingRow(raw, i, totalIsYuan);
    if (r.row) rows.push(r.row); else errors.push(r.error);
  }
  return { rows, errors };
}

function importFilings({ dir, communityName, filingName = '', text, rows: inputRows, replace = false, apply = false }) {
  const name = String(communityName || '').trim();
  if (!name || name.length > 60) throw new Error('请填写有效的小区名称');
  const parsed = parseFilingInput(inputRows || text);
  if (!parsed.rows.length) {
    throw new Error(parsed.errors[0] || '未解析出有效分户记录');
  }

  const archives = readLaunchArchives(dir);
  const key = normKey(name);
  let comm = archives.find(c => [c.name, c.filingName, ...(c.aliases || [])].some(n => normKey(n) === key));
  const isNewCommunity = !comm;
  if (!comm) {
    comm = {
      name,
      filingName: String(filingName || '').trim(),
      aliases: [name, ...(filingName ? [String(filingName).trim()] : [])],
      launchDate: '',
      saleType: '预售/现售',
      sourceNote: '由用户导入的一房一价备案表自动生成',
      buildings: [],
      plans: [],
      filings: [],
    };
  } else {
    comm = JSON.parse(JSON.stringify(comm));
  }

  // Link imported rows to existing buildings/plans where possible
  const bMap = new Map((comm.buildings || []).map(b => [normKey(b.name), b]));
  const plans = comm.plans || [];
  const enriched = parsed.rows.map(row => {
    const r = { ...row };
    const bHit = bMap.get(normKey(r.building)) ||
      (comm.buildings || []).find(b => normKey(b.name).startsWith(normKey(r.building)) || normKey(r.building).startsWith(normKey(b.id)));
    if (bHit) r.buildingId = bHit.id;
    const pHit = plans.find(p => Array.isArray(p.areaRange) && r.area >= p.areaRange[0] && r.area <= p.areaRange[1]);
    if (pHit) r.planId = pHit.id;
    return r;
  });

  const existing = replace ? [] : (Array.isArray(comm.filings) ? comm.filings : []);
  const byKey = new Map(existing.map(r => [`${normKey(r.building)}|${r.unit}|${r.area}`, r]));
  let added = 0, updated = 0, skipped = 0;
  for (const r of enriched) {
    const k = `${normKey(r.building)}|${r.unit}|${r.area}`;
    const prev = byKey.get(k);
    if (!prev) { byKey.set(k, r); added++; }
    else if (JSON.stringify(prev) !== JSON.stringify(r)) { byKey.set(k, r); updated++; }
    else skipped++;
  }
  comm.filings = [...byKey.values()];

  // Ensure every imported building appears in comm.buildings if community is new or tierGrouped
  const knownBuildings = new Set((comm.buildings || []).map(b => normKey(b.name)));
  const maxFloorByB = new Map();
  for (const f of comm.filings) {
    const k = normKey(f.building);
    const prevMax = maxFloorByB.get(k) || 0;
    const candidateMax = f.totalFloors || f.floor || 0;
    if (candidateMax > prevMax) maxFloorByB.set(k, candidateMax);
  }
  if (comm.tierGrouped && comm.filings.length) {
    // Keep tier-grouped flag false once real building-level filings are imported
    comm.tierGrouped = false;
  }
  for (const f of comm.filings) {
    const k = normKey(f.building);
    if (!knownBuildings.has(k) && !f.buildingId) {
      knownBuildings.add(k);
      const id = f.building.replace(/\s+/g, '');
      comm.buildings.push({
        id,
        name: f.building,
        floors: maxFloorByB.get(k) || null,
        elevator: '',
        position: '来自导入的一房一价备案表',
        planIds: [...new Set(comm.filings.filter(x => normKey(x.building) === k && x.planId).map(x => x.planId))],
      });
    }
  }

  const unitPrices = comm.filings.map(f => f.filingUnitPrice).filter(n => n > 0);
  if (unitPrices.length) {
    comm.filingAvgPrice = Math.round(unitPrices.reduce((a, b) => a + b, 0) / unitPrices.length);
    comm.filingPriceRange = [Math.min(...unitPrices), Math.max(...unitPrices)];
  }

  if (apply) {
    const next = isNewCommunity
      ? [...archives, comm]
      : archives.map(c => normKey(c.name) === normKey(comm.name) ? comm : c);
    writeLaunchArchives(dir, next);
  }

  const buildings = [...new Set(enriched.map(r => r.building))];
  const areas = enriched.map(r => r.area);
  return {
    apply: Boolean(apply),
    community: comm.name,
    isNewCommunity,
    parsed: enriched.length,
    errors: parsed.errors.slice(0, 10),
    errorCount: parsed.errors.length,
    added,
    updated,
    skipped,
    totalFilings: comm.filings.length,
    buildings,
    areaRange: [Math.min(...areas), Math.max(...areas)],
    filingAvgPrice: comm.filingAvgPrice || null,
    sample: enriched.slice(0, 5),
  };
}

let matcherPromise = null;
async function getMatcher() {
  if (!matcherPromise) matcherPromise = import('../web/launch-match.mjs');
  return matcherPromise;
}

module.exports = {
  FILE_NAME,
  readLaunchArchives,
  writeLaunchArchives,
  parseFilingInput,
  importFilings,
  getMatcher,
};
