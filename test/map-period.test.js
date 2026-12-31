'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const model = import('../web/map-model.mjs');

const now = Date.parse('2026-12-30T00:01:00+08:00');
const deal = (date, extra) => ({
  group: 'house', city: '深圳市', name: '甲苑', date, area: 100, price: 500, spec: '3室2厅', ...extra,
});
const coords = {
  甲苑: { lat: 22.65, lng: 114.04, district: '龙华区' },
  乙苑: { lat: 22.66, lng: 114.04, district: '龙华区' },
};

test('按深圳自然日计算滚动区间，跨年和大小月时取目标月最后一天', async () => {
  const { referenceWindow } = await model;
  const may31 = Date.parse('2024-05-30T16:00:00Z');
  assert.deepEqual(referenceWindow('3', may31), { start: '2024-02-29', end: '2024-05-31' });
  assert.deepEqual(referenceWindow('6', may31), { start: '2023-11-30', end: '2024-05-31' });
  assert.deepEqual(referenceWindow('12', Date.parse('2024-02-29')), { start: '2023-02-28', end: '2024-02-29' });
  assert.equal(referenceWindow('all', may31), null);
  assert.equal(referenceWindow('', may31), null);
});

test('成交筛选包含首尾两日，剔除未来与无效日期，不用披露月份、发帖日或入库日代替成交日', async () => {
  const { buildMapClusters } = await model;
  const dates = ['2026-12-30', '2026-09-30', '2026-09-29', '2026-06-30', '2026-06-29', '2025-12-30', '2025-12-29'];
  const references = [
    ...dates.map(date => deal(date)),
    deal('', { note: '仅披露成交年月 2026-12', postedAt: dates[0], createdAt: dates[0] }),
    deal('2026-12-31'), deal('2026-11-31'),
    deal(dates[0], { group: 'car' }), deal(dates[0], { city: '广州' }),
  ];
  const items = [{ extra: { community_name: '乙苑', unit_price: 97000 } }];
  for (const [refPeriod, count] of [['3', 2], ['6', 4], ['12', 6], ['all', 8]]) {
    const result = buildMapClusters({ items, references, coords, now, filter: { refPeriod } });
    assert.equal(result.mapped.length, 1);
    const [comm] = result.mapped;
    assert.deepEqual(comm.refs.map(r => r.date), [...dates, ''].slice(0, count));
    assert.equal(comm.latestRefDate, dates[0]);
    assert.equal(result.districts[0].refCount, count);
    assert.equal(result.districts[0].listingCount, 0);
  }
  const all = buildMapClusters({ items, references, coords, now });
  assert.equal(all.mapped.length, 2);
  assert.equal(all.mapped[0].refCount, 8);
});

test('月均单价只使用有完整日期和可算单价的成交，按新到旧列出有样本的月份', async () => {
  const { monthlyReferences } = await model;
  const refs = [
    deal('2026-10-11', { price: 300, area: 50 }),
    deal('2026-12-01', { price: 320, area: 80 }), deal('2026-12-30', { price: 600 }),
    deal('2026-11-28', { area: 0 }), deal('2026-11-28', { price: null }),
    deal('2026-11-31'), deal('2026-11'), deal('2026-12-31'), deal(''), deal(undefined),
  ];
  assert.deepEqual(monthlyReferences(refs, now), [
    { month: '2026-12', count: 2, avgUnitPrice: 50000 },
    { month: '2026-10', count: 1, avgUnitPrice: 60000 },
  ]);
  assert.deepEqual(monthlyReferences(refs.slice(3), now), []);
});

test('小区与行政区分别按有效样本加权，切换成交筛选后价格标签不回退到挂牌单价', async () => {
  const { buildMapClusters } = await model;
  const items = [80000, 100000, null].map(unit_price => ({ extra: { community_name: '甲苑', unit_price } }));
  const references = [
    deal('2026-12-24'), deal('2026-12-23', { price: 700 }),
    deal('2026-11-01', { name: '乙苑', price: 300 }), deal('2026-12-25', { area: null }),
  ];
  const input = { items, references, coords, now };
  assert.equal(buildMapClusters(input).mapped[0].priceTag, '挂9.0万');
  const { mapped, districts: [district] } = buildMapClusters({ ...input, filter: { refPeriod: '3' } });
  assert.equal(mapped[0].priceTag, '参6.0万');
  assert.equal(mapped[0].refCount, 3);
  assert.equal(mapped[0].refUnitCount, 2);
  assert.equal(mapped[1].priceTag, '参3.0万');
  assert.equal(district.refCount, 4);
  assert.equal(district.listingCount, 3);
  assert.equal(district.avgUnitPrice, 90000);
  assert.equal(district.avgRefUnitPrice, 50000);
  assert.equal(district.priceTag, '参5.0万');
  const missing = buildMapClusters({ ...input, references: references.slice(-1), filter: { refPeriod: '3' } });
  assert.equal(missing.mapped[0].priceTag, '暂无单价');
  assert.equal(missing.districts[0].priceTag, '暂无单价');
});

test('成交时间、户型、预算和关注可叠加，未定位小区也按同一口径筛选', async () => {
  const { buildMapClusters } = await model;
  const input = {
    now, coords, watched: [{ name: '甲苑' }, { name: '丙苑' }],
    references: [
      deal('2026-11-01'), deal('2026-07-01'), deal('2026-11-01', { price: 550 }),
      deal('2026-11-01', { spec: '4室' }), deal('2026-11-01', { name: '乙苑' }),
      deal('2026-11-01', { name: '丙苑' }), deal('', { name: '丙苑' }),
    ],
  };
  const filter = { refPeriod: '3', onlyWatched: true, maxWan: '500', rooms: '3' };
  const { mapped, unmapped } = buildMapClusters({ ...input, filter });
  assert.deepEqual(mapped.flatMap(c => c.refs), [input.references[0]]);
  assert.deepEqual(unmapped.flatMap(c => c.refs), [input.references[5]]);
});
