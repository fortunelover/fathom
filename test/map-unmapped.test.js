'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const refs = Array.from({ length: 292 }, (_, index) => ({
  group: 'house', name: '示例花园' + String(index + 1).padStart(3, '0'), district: '南山',
  date: '2025-05-15', area: 100, price: index === 0 ? 400 : 600, spec: '3室2厅',
}));

test('区气泡纳入无坐标成交，按行政区可找回所有小区，无效坐标不生成标记', async () => {
  const { buildMapClusters } = await import('../web/map-model.mjs');
  const references = [...refs, { ...refs[0], name: '已定位小区', price: 800 }];
  const coords = {
    已定位小区: { lat: 22.5, lng: 113.94, coordSys: 'gcj02' },
    示例花园001: { lat: null, lng: '' },
    示例花园002: { lat: 0, lng: 0 },
  };
  const { mapped, unmapped, districts } = buildMapClusters({ references, coords, filter: { q: '南山区' } });
  assert.equal(mapped.length, 1);
  assert.equal(unmapped.length, 292);
  assert.ok(unmapped.every(c => c.coord === null && c.district === '南山区'));
  assert.equal(districts.length, 1);
  assert.equal(districts[0].refCount, 293);
  assert.equal(districts[0].communities, 293);
  assert.equal(districts[0].avgRefUnitPrice, 60000);
});

test('未定位列表按 12 条翻页，末页可查看成交，精确搜索不触发定位或移动底图', async t => {
  const { createMapView } = await import('../web/map-view.js');
  // A small DOM and Leaflet surface, so this test never requests remote tiles.
  const dock = { querySelector: () => null };
  const body = { insertAdjacentHTML(_, html) { this.html = html; } };
  const drawer = { querySelector: () => body };
  const nodes = {
    'map-dock': dock, 'map-drawer-slot': drawer, cards: { setAttribute() {} },
    'house-map': { closest: () => null }, 'map-q': {}, 'map-ref-period': {},
  };
  const map = {
    zoomControl: { getContainer: () => ({ addEventListener() {} }) },
    hasLayer: () => true, removeLayer() {}, on() {}, fitBounds() {}, getSize: () => ({ x: 320, y: 480 }),
  };
  const globals = {
    document: { getElementById: id => nodes[id] ||= {} },
    window: { L: { tileLayer: () => ({}), map: () => map } },
    requestAnimationFrame: () => 1, matchMedia: () => ({ matches: false }),
    fetch: t.mock.fn(() => { throw new Error('不能主动联网'); }),
  };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }

  let inspected;
  const view = createMapView({ state: { references: refs }, refs: { inspectRow: r => { inspected = r; } } });
  const click = dataset => view.handleClick({ target: { closest: () => ({ dataset }) } });
  const names = () => [...dock.innerHTML.matchAll(/data-map-unmapped="([^"]+)"/g)].map(m => m[1]);
  view.paint();
  assert.equal(names().length, 0);
  click({ map: 'toggle-unmapped' });
  assert.equal(names().length, 12);
  const page1 = names();
  click({ map: 'next-unmapped' });
  assert.equal(names().length, 12);
  assert.ok(names().every(n => !page1.includes(n)));
  click({ map: 'prev-unmapped' });
  assert.deepEqual(names(), page1);
  view.handleChange({ target: { id: 'map-unmapped-page', value: '25' } });
  const last = names();
  assert.equal(last.length, 4);
  assert.match(dock.innerHTML, /data-map="next-unmapped" disabled/);
  click({ mapUnmapped: last[3] });
  assert.match(drawer.innerHTML, /md-unmapped/);
  assert.match(drawer.innerHTML, /data-map-locate/);
  assert.match(body.html, /data-map-ref="0"/);
  click({ mapRef: '0' });
  assert.equal(inspected.name, last[3]);
  click({ map: 'close-drawer' });
  assert.deepEqual(names(), last);
  view.handleChange({ target: { id: 'map-budget', value: '500' } });
  assert.deepEqual(names(), ['示例花园001']);
  assert.doesNotMatch(dock.innerHTML, /map-unmapped-pager/);
  view.handleChange({ target: { id: 'map-budget', value: '' } });
  assert.deepEqual(names(), page1);
  nodes['map-q'].value = '示例花园035';
  view.handleSubmit({ id: 'map-search-form' });
  assert.match(drawer.innerHTML, /示例花园035/);
  assert.match(drawer.innerHTML, /缺少坐标，暂无法定位/);
  assert.equal(nodes['map-empty-slot'].innerHTML, '');
  click({ mapRef: '0' });
  assert.equal(inspected.name, '示例花园035');
  assert.equal(globals.fetch.mock.callCount(), 0);
});

