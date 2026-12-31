'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readLaunchArchives, writeLaunchArchives, parseFilingInput, importFilings } = require('../lib/house-launch');
const housePlugin = require('../plugins/house');

const REVIEW_ARCHIVES = readLaunchArchives(path.resolve(__dirname, '../.review'));

test('龙华金茂府：125㎡ 唯一锁定 3栋B座，185㎡ 给出四栋候选并提示改格局', async () => {
  const { matchListingLaunch } = await import('../web/launch-match.mjs');

  const m125 = matchListingLaunch({
    community_name: '龙华金茂府',
    area_sqm: 123.98,
    layout: '3室2厅2卫',
    orientation: '南北',
    floor_desc: '中楼层(共44层)',
    total_price_wan: 1150,
    unit_price: 92757,
  }, REVIEW_ARCHIVES);
  assert.equal(m125.mode, 'blueprint');
  assert.equal(m125.confidenceLabel, '唯一栋座锁定');
  assert.equal(m125.candidates.length, 1);
  assert.equal(m125.candidates[0].buildingId, '3B');
  assert.equal(m125.plan.id, 'JM-125');
  assert.equal(m125.roomDiffNote, '');

  const m185Mod = matchListingLaunch({
    community_name: '龙华金茂府',
    area_sqm: 185,
    layout: '5室2厅',
    orientation: '南北',
    floor_desc: '高楼层(共44层)',
    total_price_wan: 1550,
    unit_price: 83784,
  }, REVIEW_ARCHIVES);
  assert.equal(m185Mod.plan.id, 'JM-185');
  assert.equal(m185Mod.candidates.length, 4);
  assert.match(m185Mod.roomDiffNote, /5室.*4室2厅3卫/);
  assert.ok(m185Mod.priceCompare.diffPct < -15);
});

test('壹成中心6区：按总楼层梯队精准收窄，125㎡+ 仅落在 50/52 层超高层', async () => {
  const { matchListingLaunch } = await import('../web/launch-match.mjs');

  const m46 = matchListingLaunch({
    community_name: '鸿荣源壹成中心花园6区',
    area_sqm: 77.71,
    layout: '3室',
    orientation: '东南',
    floor_desc: '高楼层(共46层)',
    total_price_wan: 365,
    unit_price: 46969,
  }, REVIEW_ARCHIVES);
  assert.equal(m46.plan.id, 'YC6-75');
  assert.deepEqual(m46.candidates.map(c => c.buildingId), ['T46']);

  const m130 = matchListingLaunch({
    community_name: '壹成中心花园（六区）',
    area_sqm: 130.18,
    layout: '5室',
    orientation: '南北',
    floor_desc: '中楼层(共50层)',
    total_price_wan: 680,
    unit_price: 52235,
  }, REVIEW_ARCHIVES);
  assert.equal(m130.plan.id, 'YC6-125');
  assert.deepEqual(m130.candidates.map(c => c.buildingId), ['T50']);
});

test('一房一价导入器：支持 TSV/CSV/JSON 预检不落盘，确认入库后升级为分户级精准反查', async () => {
  const { matchListingLaunch } = await import('../web/launch-match.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fathom-launch-'));
  try {
    writeLaunchArchives(tmp, REVIEW_ARCHIVES);
    const tsv = [
      '栋座\t房号\t总层数\t建筑面积\t套内面积\t备案单价\t备案总价(元)\t朝向',
      '1栋C座（祥府）\t2801\t45\t185.22\t134.71\t103800\t19225836\t南北',
      '1栋C座（祥府）\t3201\t45\t185.22\t134.71\t105200\t19485144\t南北',
      '2栋A座（瑞府）\t1202\t45\t184.49\t134.10\t101000\t18633490\t南北',
    ].join('\n');

    // Dry-run does not modify disk
    const dry = importFilings({ dir: tmp, communityName: '龙华金茂府', text: tsv, apply: false });
    assert.equal(dry.apply, false);
    assert.equal(dry.parsed, 3);
    assert.equal(dry.added, 3);
    assert.equal(readLaunchArchives(tmp)[0].filings.length, 0);

    // Apply persists and converts yuan -> wan automatically
    const saved = importFilings({ dir: tmp, communityName: '龙华金茂府', text: tsv, apply: true });
    assert.equal(saved.apply, true);
    assert.equal(saved.totalFilings, 3);
    const upgraded = readLaunchArchives(tmp);
    const jm = upgraded.find(c => c.name === '龙华金茂府');
    assert.equal(jm.filings.length, 3);
    assert.equal(jm.filings[0].filingTotalWan, 1922.58);
    assert.equal(jm.filings[0].col, '01');
    assert.equal(jm.filings[0].floor, 28);

    // Duplicate import skips unchanged rows
    const dup = importFilings({ dir: tmp, communityName: '龙华金茂府', text: tsv, apply: true });
    assert.equal(dup.added, 0);
    assert.equal(dup.skipped, 3);

    // Listing matching now upgrades to exact filing lock!
    const hit = matchListingLaunch({
      community_name: '龙华金茂府',
      area_sqm: 185.22,
      layout: '4室2厅3卫',
      orientation: '南北',
      floor_desc: '高楼层(共44层)',
      total_price_wan: 1550,
      unit_price: 83684,
    }, upgraded);
    assert.equal(hit.mode, 'filing');
    assert.equal(hit.confidence, 'exact');
    assert.equal(hit.confidenceLabel, '分户精确锁定');
    assert.equal(hit.candidates.length, 1);
    assert.equal(hit.candidates[0].buildingId, '1C');
    assert.deepEqual(hit.candidates[0].unitCols, ['01']);
    assert.ok(hit.candidates[0].sampleUnits.includes('2801'));
    assert.ok(hit.priceCompare.diffPct < -18);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('前端筛选支持开盘反查、栋座反选与开盘户型反选', async () => {
  const { newFilters, filterRows, activeFilters } = await import('../web/model.mjs');
  const now = new Date().toISOString();
  const makeRow = (id, lm) => ({
    id, title: '龙华金茂府', lastVerifiedAt: now,
    extra: {
      community_name: '龙华金茂府', area_sqm: 123.98, total_price_wan: 1150,
      unit_price: 92757, platform_id: 'leyoujia', district: '龙华区',
      ...(lm ? { launch_match: lm } : {}),
    },
  });
  const rows = [
    makeRow('1', { plan: { id: 'JM-125' }, candidates: [{ buildingId: '3B' }] }),
    makeRow('2', { plan: { id: 'JM-185' }, candidates: [{ buildingId: '1C' }, { buildingId: '2A' }] }),
    makeRow('3', null),
  ];

  const f1 = { ...newFilters(), launch: 'yes' };
  assert.equal(filterRows(rows, f1).filtered.length, 2);
  assert.equal(activeFilters(f1), 1);

  const f2 = { ...newFilters(), building: '3B' };
  assert.deepEqual(filterRows(rows, f2).filtered.map(r => r.id), ['1']);

  const f3 = { ...newFilters(), launchPlan: 'JM-185' };
  assert.deepEqual(filterRows(rows, f3).filtered.map(r => r.id), ['2']);
});

test('catalog 接口自动附加 launch_match 和 launchArchives 汇总', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fathom-cat-'));
  try {
    writeLaunchArchives(tmp, REVIEW_ARCHIVES);
    const ts = new Date(Date.now() - 3600000).toISOString().slice(0, 19).replace('T', ' ');
    fs.writeFileSync(path.join(tmp, 'house-listings.json'), JSON.stringify({
      version: 1,
      listings: [{
        id: 'snap-leyoujia-TestUnit125',
        source: 'leyoujia',
        source_listing_id: 'TestUnit125',
        url: 'https://shenzhen.leyoujia.com/esf/detail/TestUnit125',
        source_page: 'https://shenzhen.leyoujia.com/xq/detail/esf/842686/',
        community_name: '龙华金茂府',
        source_community_id: '842686',
        title: '龙华金茂府124平三房',
        area_sqm: 123.98,
        total_price_wan: 1150,
        unit_price: 92757,
        layout: '3室2厅2卫',
        orientation: '南北',
        floor_desc: '中楼层(共44层)',
        district: '龙华区',
        first_seen: ts,
        last_seen: ts,
        observations: [{ ts, total_price_wan: 1150, unit_price: 92757 }],
      }],
    }));
    const res = await housePlugin.catalog({
      query: new URLSearchParams(),
      config: { base: 'http://127.0.0.1:1' },
      fetcher: async () => { throw new Error('offline'); },
      dataDir: tmp,
      coords: {},
    });
    assert.equal(res.items.length, 1);
    assert.equal(res.items[0].extra.launch_match.candidates[0].buildingId, '3B');
    const jm = res.launchArchives.find(a => a.name === '龙华金茂府');
    assert.equal(jm.matchedListingCount, 1);
    assert.equal(jm.buildings.find(b => b.id === '3B').matchedCount, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
