'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const model = import('../web/model.mjs'), deals = import('../web/deals.mjs');
const home = {
  kind: 'card', source: 'house', title: '莱蒙水榭春天三期 · 2室2厅1卫', lastVerifiedAt: '2026-07-01 16:00:00',
  extra: {
    community_name: '莱蒙水榭春天三期', layout: '2室2厅1卫', area_sqm: 66.38, total_price_wan: 440, unit_price: 66285,
    district: '龙华区', district_from_archive: true, historical: false, bizcircle: '红山',
  },
};
const sample = { group: 'house', name: '水榭春天花园（三期）', city: '深圳市', spec: '2室2厅1卫', price: 420, area: 66.35, date: '2025-12-04' };

test('改总价或面积后折算单价，保留平台的原始总价、单价和地址证据', async () => {
  const { values, original, priceWan, unitPrice } = await model;
  const it = { ...home, decision: { fields: { total_price_wan: '380', unit_price: '123', area_sqm: '70', district: '待确认' } } };
  assert.equal(priceWan(it), 380);
  assert.equal(priceWan(original(it)), 440);
  assert.equal(values(it).unit_price, 54286);
  assert.equal(values(original(it)).unit_price, 66285);
  assert.equal(values(it).district_from_archive, false);
  assert.equal(values(original(it)).district_from_archive, true);
  assert.equal(unitPrice(440, null), null);
  assert.equal(values({ ...home, extra: { ...home.extra, area_sqm: null }, decision: { fields: { total_price_wan: 380 } } }).unit_price, null);
});
test('按北京时间判断存档时效，过七天后不沿用保存时的近期标记', async () => {
  const { historical } = await model;
  assert.equal(historical(home, Date.parse('2026-07-08T08:00:00Z')), false);
  assert.equal(historical(home, Date.parse('2026-07-08T08:00:01Z')), true);
});
test('切换到待核对区保留预算、面积、商圈、户型和多词搜索条件', async () => {
  const { filterRows, newFilters } = await model;
  const f = { ...newFilters(), range: 'all', max: '440', minArea: '65', rooms: '2', q: '红山 水榭', district: '?' };
  const unknown = { ...home, extra: { ...home.extra, district: null } };
  const small = { ...home, extra: { ...unknown.extra, area_sqm: 40 } };
  const costly = { ...home, extra: { ...unknown.extra, total_price_wan: 520 } };
  const rows = filterRows([home, unknown, small, costly], f);
  assert.equal(rows.missing, 1);
  assert.deepEqual(rows.filtered, [unknown]);
});
test('关联小区保留期数和城市，只在同室数、面积接近且有日期时展示挂牌差额', async () => {
  const { related, referenceDifference } = await deals;
  const larger = { ...sample, area: 113.87, spec: '4室2厅' };
  const result = related(home, [larger, { ...sample, name: '水榭春天花园（五期）' }, sample, { ...sample, city: '上海' }]);
  assert.deepEqual(result, [sample, larger]);
  const item = { ...home, decision: { fields: { total_price_wan: 300 } } };
  assert.match(referenceDifference(item, sample), /0\.03㎡.*高20万/);
  assert.doesNotMatch(referenceDifference(home, larger), /高|低/);
  assert.doesNotMatch(referenceDifference(home, { ...sample, date: '' }), /高|低/);
  assert.doesNotMatch(referenceDifference(home, { ...sample, area: 70 }), /高|低/);
});
test('候选状态有效且不覆盖未修改的个人备注', () => {
  const { decision } = require('../lib/library');
  const old = decision(null, { stage: 'offer', note: '看噪声与采光' });
  assert.equal(old.stage, 'offer');
  assert.equal(decision(null, { stage: 'invalid' }, old).stage, 'offer');
  assert.equal(decision(null, { stage: 'hold' }, old).note, '看噪声与采光');
});
