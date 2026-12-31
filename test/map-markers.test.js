'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const moduleReady = import('../web/map-markers.mjs');

const row = (key, x) => ({
  key, name: key, priceTag: '8万', listingCount: 3, refCount: 2,
  coord: { lat: 120, lng: x },
});

// Minimal Leaflet surface: longitude is the horizontal pixel coordinate.
async function setup(t) {
  const { createMapMarkers } = await moduleReady;
  const visible = new Set(), events = [];
  let frame, moved, left = 0;
  const before = { requestAnimationFrame: global.requestAnimationFrame, cancelAnimationFrame: global.cancelAnimationFrame };
  global.requestAnimationFrame = callback => { assert.ok(!frame); frame = callback; return 1; };
  global.cancelAnimationFrame = () => { frame = null; };
  t.after(() => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete global[key];
      else global[key] = value;
    }
  });
  const map = {
    getSize: () => ({ x: 680, y: 480 }),
    getZoom: () => 11,
    getContainer: () => ({ isConnected: true, parentElement: { querySelector: () => null } }),
    getBounds: () => ({ contains: p => p.lng >= left && p.lng < left + 680 }),
    latLngToContainerPoint: p => ({ x: p.lng - left, y: p.lat }),
    containerPointToLatLng: ([x, y]) => ({ lat: y, lng: x + left }),
    on: (_, fn) => { moved = fn; },
    off: (_, fn) => { assert.equal(moved, fn); moved = null; },
  };
  const L = {
    divIcon: opts => opts,
    marker: (pos, { icon }) => ({
      icon, pos, updates: 0,
      on(_, fn) { this.click = fn; return this; },
      addTo() { visible.add(this); },
      remove() { visible.delete(this); },
      setIcon(next) { this.icon = next; this.updates++; },
      getLatLng() { return { equals: p => p.lat === this.pos.lat && p.lng === this.pos.lng }; },
      setLatLng(p) { this.pos = p; },
      getElement() {
        return { querySelector: () => ({
          classList: { toggle: (_, active) => { this.active = active; } },
          setAttribute() {},
        }) };
      },
      setZIndexOffset() {},
    }),
  };
  const markers = createMapMarkers({ map, L, onSelect: key => events.push(key),
    onGroup: rows => events.push(rows.map(r => r.key)) });
  return {
    markers, visible, events,
    flush() { const fn = frame; frame = null; fn?.(); },
    pan(x) { left = x; moved(); },
    pending: () => !!frame,
  };
}

test('窄屏行政区随成交筛选更新单价和条数，辅助文本保留两项完整计数', async t => {
  const s = await setup(t);
  const district = { name: '南山区', lat: 100, lng: 200, listingCount: 320, refCount: 117, priceTag: '挂7.0万' };
  s.markers.update({ districts: [district] }, true, '');
  s.flush();
  const [marker] = s.visible;
  assert.match(marker.icon.html, /<small>320套挂牌<\/small>/);
  s.markers.update({ districts: [{ ...district, refCount: 106, priceTag: '参5.0万' }] }, true, '');
  s.flush();
  assert.match(marker.icon.html, /aria-label="南山区 参5.0万 320套 · 106条成交"/);
  assert.match(marker.icon.html, /<small>106条成交<\/small>/);
  assert.equal(marker.updates, 1);
});

test('平移合并到一帧，只增删进出视口的标记，卸载取消待绘制任务', async t => {
  const s = await setup(t);
  s.markers.update({ mapped: [row('甲', 130), row('乙', 450), row('丙', 760)] }, false, '');
  s.flush();
  const [a, b] = s.visible;
  assert.equal(s.visible.size, 2);
  s.pan(120);
  s.pan(200);
  s.flush();
  assert.ok(!s.visible.has(a) && s.visible.has(b));
  assert.equal(b.updates, 0);
  assert.equal(s.visible.size, 2);
  assert.match([...s.visible][1].icon.html, /丙/);
  s.pan(0);
  s.markers.destroy();
  assert.equal(s.pending(), false);
});

test('选中、切换、关闭只更新高亮，聚合按钮始终读取最新成员', async t => {
  const s = await setup(t);
  const rows = [row('甲', 130), row('乙', 130), row('丙', 450)];
  s.markers.update({ mapped: rows }, false, '');
  s.flush();
  const [a, b] = s.visible;
  assert.equal(s.visible.size, 2);
  a.click({ originalEvent: { target: { closest: () => null } } });
  s.markers.select('甲');
  assert.equal(a.active, true);
  s.markers.select('丙');
  assert.equal(a.active, false);
  assert.equal(b.active, true);
  s.markers.select('');
  assert.equal(b.active, false);
  assert.equal(s.pending(), false);
  assert.deepEqual([...s.visible], [a, b]);
  const badge = { originalEvent: { target: { closest: () => true } } };
  a.click(badge);
  s.markers.update({ mapped: [rows[0], row('丁', 132), rows[2]] }, false, '');
  s.flush();
  a.click(badge);
  assert.deepEqual(s.events, ['甲', ['甲', '乙'], ['甲', '丁']]);
  assert.equal(a.updates + b.updates, 0);
});
