'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const house = require('../plugins/house');

test('房源按原站独立挂牌保留最新记录，统一筛选近期、缺区、预算与历史', async () => {
  const { filterRows, newFilters, pairSelection, pageOf, supported } = await import('../web/model.mjs');
  const recent = new Date().toISOString();
  const older = new Date(Date.now() - 12 * 86400000).toISOString();
  const known = {
    source: 'fang', url: 'https://sz.fang.com/1', id: 10, district: '龙岗区',
    community_name: '花园', last_seen: recent, total_price_wan: 450, layout: '2室1厅',
  };
  const records = [
    { ...known, last_seen: older, total_price_wan: 400 }, known,
    { ...known, id: 12, url: 'https://sz.fang.com/2', district: null },
    { ...known, id: 13, url: 'https://sz.leyoujia.com/3', source: 'leyoujia', last_seen: older },
    { ...known, id: 14, url: 'https://sz.fang.com/4', total_price_wan: 600 },
  ];
  const fetcher = async () => ({ status: 200, json: () => records });
  const rows = await house.catalog({ query: new URLSearchParams(), fetcher });
  assert.equal(rows.items.length, 4);
  assert.equal(rows.observedAt, recent);
  const f = { ...newFilters(), district: '龙岗区', rooms: '2', max: '500' };
  const result = filterRows(rows.items, f);
  assert.equal(result.filtered.length, 1);
  assert.equal(result.filtered[0].extra.total_price_wan, 450);
  assert.equal(result.missing, 1);
  assert.equal(filterRows(rows.items, { ...f, range: 'all' }).filtered.length, 2);
  assert.equal(filterRows(rows.items, { ...f, platform: 'leyoujia' }).filtered.length, 0);
  await assert.rejects(house.prepareCollect({ item: { ...result.filtered[0], url: 'https://wrong.test' }, fetcher }), /未匹配/);
  await assert.rejects(house.catalog({ query: new URLSearchParams('refresh=1'), fetcher: async () => ({ status: 502 }) }), /暂时/);
  assert.equal(supported({ kind: 'card', source: 'house', url: 'https://sz.fang.com/1' }), true);
  assert.equal(supported({ kind: 'card', source: 'guazi', url: 'https://www.guazi.com/car-detail/c1.html' }), false);
  assert.deepEqual(pairSelection(['a', 'b', 'c', 'd'], ['b', 'c'], true), ['b', 'c']);
  assert.deepEqual(pairSelection(['a', 'b', 'c'], ['a', 'b'], false), ['a', 'b', 'c']);
  assert.equal(pageOf(rows.items, 9, 2).visible.length, 2);
});
