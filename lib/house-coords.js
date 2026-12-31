'use strict';
// Persistent community coordinate cache for Shenzhen map view.
// Merges verified coordinates: housing/data/house.db seed < community-coords.json < house-communities.json.
const fs = require('node:fs');
const {
  compact,
  cleanCommunityName,
  parseFangListings,
  parseFangDetailCoords,
  fetchHtml,
} = require('./house-community');

const SITE = 'https://sz.esf.fang.com';
const ALIASES = {
  莱蒙水榭春天一期: '水榭春天花园一期',
  莱蒙水榭春天三期: '水榭春天花园三期',
  莱蒙水榭春天五期: '水榭春天花园五期',
  鸿荣源壹成中心花园6区: '壹成中心花园六区',
  日出印象b区: '日出印象花园b区',
  双城世纪: '双城世纪大厦',
};

function canonicalKey(name) {
  const base = compact(name);
  if (base === '西城上筑花园') return '西城上筑';
  const phase = /^壹成中心花园([三五八九十])区$/.exec(base);
  if (phase) return '鸿荣源壹成中心花园' + '零一二三四五六七八九十'.indexOf(phase[1]) + '区';
  return Object.hasOwn(ALIASES, base) ? ALIASES[base] : base;
}

function validCoord(lat, lng) {
  const a = Number(lat), b = Number(lng);
  return Number.isFinite(a) && Number.isFinite(b) && a >= 21.5 && a <= 25.5 && b >= 112.5 && b <= 115.5;
}

function loadSeedFromHouseDb(houseDbPath) {
  const out = {};
  if (!houseDbPath || !fs.existsSync(houseDbPath)) return out;
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(houseDbPath, { readOnly: true });
    try {
      const rows = db.prepare('SELECT name, lat, lng, coord_sys FROM community_coords').all();
      for (const r of rows) {
        if (!r?.name || !validCoord(r.lat, r.lng)) continue;
        const key = canonicalKey(r.name);
        if (!key) continue;
        out[key] = {
          name: String(r.name).trim(),
          lat: Number(r.lat),
          lng: Number(r.lng),
          coordSys: String(r.coord_sys || 'bd09').replace(/\?$/, '') || 'bd09',
          source: 'house.db',
        };
      }
    } finally {
      db.close();
    }
  } catch { /* Optional local seed DB. */ }
  return out;
}

function readCoordsFile(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (raw && raw.coords && typeof raw.coords === 'object') return raw;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return { coords: {} };
}

function openCoords(file, writeJSON, { houseDbPath, watchedStore } = {}) {
  const seed = loadSeedFromHouseDb(houseDbPath);
  const stored = readCoordsFile(file);

  function all() {
    const merged = { ...seed };
    for (const [k, v] of Object.entries(stored.coords || {})) {
      if (v && validCoord(v.lat, v.lng)) merged[canonicalKey(k)] = v;
    }
    if (watchedStore && typeof watchedStore.summaries === 'function') {
      for (const c of watchedStore.summaries()) {
        if (c && validCoord(c.lat, c.lng)) {
          const key = canonicalKey(c.name);
          merged[key] = {
            name: c.name,
            lat: Number(c.lat),
            lng: Number(c.lng),
            coordSys: c.coordSys || 'bd09',
            source: 'watched',
          };
        }
      }
    }
    return merged;
  }

  function save({ name, lat, lng, coordSys = 'bd09', source = 'fang' }) {
    const cleaned = cleanCommunityName(name);
    if (!validCoord(lat, lng)) throw new Error('坐标超出深圳有效范围');
    const key = canonicalKey(cleaned);
    const entry = {
      name: cleaned,
      lat: Number(lat),
      lng: Number(lng),
      coordSys: String(coordSys || 'bd09').replace(/\?$/, '') || 'bd09',
      source: String(source || 'fang'),
      updatedAt: new Date().toISOString(),
    };
    stored.coords[key] = entry;
    writeJSON(file, stored);
    return entry;
  }

  async function locateCommunity(rawName, { fetcher }) {
    const cleaned = cleanCommunityName(rawName);
    const searchUrl = `${SITE}/house/kw${encodeURIComponent(cleaned)}/`;
    const listHtml = await fetchHtml(fetcher, searchUrl);
    const parsed = parseFangListings(listHtml, cleaned, new Date().toISOString());
    // A search page can contain multiple phases and sponsored recommendations.
    const exact = parsed.listings.find(item => canonicalKey(item.community_name) === canonicalKey(cleaned));
    const detailUrl = exact?.url;
    const canonicalName = exact?.community_name;
    if (!detailUrl) {
      throw new Error(`未在房天下找到「${cleaned}」的可定位房源`);
    }
    const detailHtml = await fetchHtml(fetcher, detailUrl);
    const got = parseFangDetailCoords(detailHtml);
    if (!got) {
      throw new Error(`未在「${cleaned}」房源详情页读取到坐标`);
    }
    const saved = save({
      name: canonicalName,
      lat: got.lat,
      lng: got.lng,
      coordSys: got.coordSys || 'bd09',
      source: 'fang',
    });
    return saved;
  }

  return { all, save, locateCommunity, canonicalKey };
}

module.exports = { canonicalKey, validCoord, loadSeedFromHouseDb, openCoords };
