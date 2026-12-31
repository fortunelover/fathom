'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { importSnapshots, readSnapshots } = require('../lib/house-snapshots');
const house = require('../plugins/house');

function setup(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fathom-listings-'));
  house.clearCache();
  t.after(() => { house.clearCache(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  return dataDir;
}

const one = {
  source: 'leyoujia', source_listing_id: '8EuXfdXcJVFYW2Z2BT63dD',
  url: 'https://shenzhen.leyoujia.com/esf/detail/8EuXfdXcJVFYW2Z2BT63dD',
  title: '红山 3室2厅', layout: '3室2厅', area_sqm: 86.99, floor_desc: '高楼层(共32层)',
  build_year: '2015', source_community_id: '38549', community_name: '华业玫瑰四季',
  orientation: '南北', decoration: '豪装', district: '龙华区', bizcircle: '红山',
  total_price_wan: 628, unit_price: 72192, tags: '满五唯一；满五年',
  source_page: 'https://shenzhen.leyoujia.com/xq/detail/esf/38549/',
  last_seen: '2025-12-29 23:35:58', first_seen: '2025-12-29 23:35:58',
};
const ref = 'snap-leyoujia-' + one.source_listing_id;
const fang = {
  ...one, source: 'fang', source_listing_id: '123',
  url: 'https://sz.esf.fang.com/chushou/3_123.htm',
  source_page: 'https://sz.esf.fang.com/house/i32-kw' + encodeURIComponent('红山') + '/',
};
const beike = {
  ...one, source: 'beike', source_listing_id: '123',
  url: 'https://sz.ke.com/ershoufang/123.html',
  source_page: 'https://sz.ke.com/ershoufang/longhua/pg2',
  elevator: '有电梯', followers: 0, follow_text: '0人关注', price_tip: '近期降价1万',
};
const query = fields => new URLSearchParams(fields);
const at = (last_seen, total_price_wan) => ({
  ...one, first_seen: last_seen, last_seen, total_price_wan,
  unit_price: Math.round(total_price_wan * 10000 / one.area_sqm),
});

test('命令默认只预检，显式保存才写入，三个来源独立编号，重复提交不重写', async t => {
  const { main } = await import('../tools/listing-import.mjs');
  const dir = setup(t), input = path.join(dir, 'list.json'), data = path.join(dir, 'review');
  fs.writeFileSync(input, '\uFEFF' + JSON.stringify([one, fang, beike, one]));
  const result = main([input], data);
  assert.equal(result.apply, false);
  assert.equal(result.added, 3);
  assert.equal(result.skipped, 1);
  assert.throws(() => main([input, '--save'], data), /用法/);
  assert.throws(() => main([input, '--apply', '--apply'], data), /用法/);
  assert.equal(fs.existsSync(data), false);
  assert.equal(main([input, '--apply'], data).total, 3);
  const before = fs.readFileSync(result.file);
  assert.equal(main([input, '--apply'], data).skipped, 4);
  assert.deepEqual(fs.readFileSync(result.file), before);
  assert.deepEqual(fs.readdirSync(data), ['house-listings.json']);
  assert.deepEqual(readSnapshots(data).map(r => r.id), [ref, 'snap-fang-123', 'snap-beike-123']);
});

test('拒绝外域、错误房源或小区编号、额外字段、异常金额与日期，校验失败整批不落盘', t => {
  const dir = setup(t);
  const invalid = [
    { source: 'unknown' }, { source_listing_id: 'other' }, { source_community_id: '111' },
    { url: one.url.replace('.com/', '.com.evil.example/') }, { url: one.url + '?id=1' },
    { source_page: 'https://sz.ke.com/ershoufang/' }, { source_page: one.source_page + '?user=1' },
    { source_page: 'https://shenzhen.leyoujia.com@invalid.example/esf/' },
    { source_page: 'https://shenzhen.leyoujia.com/esf/../login/' },
    { id: 32 }, { cookies: 'ignored' }, { watched: true }, { community_name: ' ' }, { layout: {} },
    { total_price_wan: -1 }, { unit_price: null }, { area_sqm: Infinity }, { followers: -1 },
    { last_seen: '2025-02-30 10:00:00' }, { last_seen: '2999-01-01 10:00:00' }, { first_seen: '2025-12-30 10:00:00' },
  ];
  for (const bad of invalid) {
    assert.throws(() => importSnapshots([beike, { ...one, ...bad }], dir, true), /第 2 条/);
  }
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('乱序快照保留真实变价，重复报价不制造调价，冲突报价不覆盖，本地可离线浏览、复核、调历史', async t => {
  const dataDir = setup(t);
  const mid = at('2025-12-30T12:00:00+08:00', 612);
  const last = at('2025-12-31T12:00:00+08:00', 628);
  const same = { ...last, last_seen: '2026-01-01T12:00:00+08:00' };
  importSnapshots([last, one, same], dataDir, true);
  const imported = importSnapshots([mid, mid], dataDir, true);
  assert.equal(imported.updated, 1);
  assert.equal(imported.skipped, 1);
  assert.throws(() => importSnapshots([beike, { ...mid, total_price_wan: 600 }], dataDir, true), /冲突报价/);
  assert.equal(readSnapshots(dataDir).length, 1);
  const ctx = { dataDir, query: query({ ref }), fetcher: () => assert.fail('本地详情不应访问引擎') };
  const [item] = await house.browse(ctx);
  assert.equal(item.extra.first_seen, one.first_seen);
  assert.equal(item.extra.total_price_wan, 628);
  assert.equal(item.lastVerifiedAt, same.last_seen);
  assert.equal((await house.recheck({ ...ctx, item })).extra.listing_id, ref);
  const history = await house.history(ctx);
  assert.deepEqual(history.map(r => r.label), ['首次记录', '总价变动', '总价变动']);
  assert.deepEqual(history.map(r => r.at), [one.last_seen, mid.last_seen, last.last_seen]);
  assert.deepEqual(await house.history({ ...ctx, query: query({ ref: 'snap-fang-999' }) }), []);
  const offline = { dataDir, query: query(), fetcher: async () => { throw new Error('offline'); } };
  const result = await house.catalog(offline);
  assert.equal(result.stale, true);
  assert.equal(result.sampled, 1);
  assert.equal((await house.browse(offline))[0].extra.listing_id, ref);
});

test('目录与筛选先按来源编号合并 NAS 和本地，再按最新价格筛选，保留现有引擎详情 ID', async t => {
  const dataDir = setup(t);
  const rows = [
    { ...one, id: 20, community_name: one.community_name, last_seen: '2025-12-30 13:00:00', total_price_wan: 666 },
    { ...fang, id: 21, url: fang.url.replace('https:', 'http:'), last_seen: '2025-12-28 12:00:00', total_price_wan: 500 },
  ];
  const ctx = { query: query(), dataDir, fetcher: async () => ({ status: 200, json: async () => rows }) };
  assert.equal((await house.catalog(ctx)).sampled, 2);
  importSnapshots([fang, one, beike], dataDir, true);
  const result = await house.catalog(ctx);
  assert.equal(result.sampled, 3);
  assert.deepEqual(result.items.map(r => [r.extra.listing_id, r.extra.total_price_wan]),
    [[20, 666], ['snap-beike-123', 628], ['snap-fang-123', 628]]);
  assert.deepEqual(result.items[0].extra.listing_aliases, [ref]);
  assert.deepEqual(result.items[2].extra.listing_aliases, ['21']);
  const filters = { district: '龙华', q: '红山', rooms: '3', max_wan: '630' };
  const filtered = await house.browse({ ...ctx, query: query(filters) });
  assert.deepEqual(filtered.map(item => item.extra.listing_id).sort(), ['snap-beike-123', 'snap-fang-123']);
  assert.deepEqual(await house.browse({ ...ctx, query: query({ ...filters, rooms: '2' }) }), []);
  assert.deepEqual(await house.browse({ ...ctx, query: query({ ...filters, max_wan: '620' }) }), []);
  assert.equal((await house.browse({ ...ctx, query: query({ ref: 20 }) }))[0].extra.total_price_wan, 666);
});

test('详情路由与后端限定同一批本地编号，拒绝路径和任意来源', async t => {
  const { projectRoute, isListingRef } = await import('../web/projects.mjs');
  const dir = setup(t);
  for (const id of [ref, 'snap-beike-123', 'snap-fang-123', 'fang-123', '123']) {
    assert.equal(isListingRef(id), true);
    assert.deepEqual(projectRoute('#house/' + id), { view: 'house', listing: id });
  }
  for (const id of ['snap-other-123', 'snap-fang-notanid', 'snap-leyoujia-../42', 'snap-leyoujia-', 'snap-leyoujia-1?secret=x']) {
    assert.equal(isListingRef(id), false);
    assert.deepEqual(projectRoute('#house/' + id), { view: 'house' });
    const ctx = { dataDir: dir, query: query({ ref: id }) };
    await assert.rejects(house.browse(ctx), /编号无效/);
    await assert.rejects(house.history(ctx), /编号无效/);
  }
});

