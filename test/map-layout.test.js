'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const layout = import('../web/map-layout.mjs');
const viewport = { width: 480, height: 360 };
const pin = (key, x, y) => Object.freeze({ key, x, y, width: 120, height: 44, anchorY: 44 });

test('按真实锚点剔除视口外标记，边缘标签完整显示', async () => {
  const { layoutMapPins } = await layout;
  const points = [pin('a', 0, 0), pin('b', 479, 359), pin('c', -1, 120),
    pin('d', 280, 360), pin('e', 480, 240), pin('f', 190, -1), pin('g', NaN, 20)];
  const groups = layoutMapPins(points, viewport);
  assert.deepEqual(groups.map(g => [g.x, g.y]), [[66, 50], [414, 354]]);
  assert.deepEqual(groups.flatMap(g => g.members), points.slice(0, 2));
  assert.deepEqual(layoutMapPins(points, { width: 0, height: 0 }), []);
});

test('重叠时保留高优先级代表并归入最近一组，平移后分组稳定，放大可拆分', async () => {
  const { layoutMapPins } = await layout;
  const points = Object.freeze([pin('关注', 100, 100), pin('成交', 240, 100),
    pin('普通', 180, 100), pin('同坐标', 100, 100)]);
  const groups = layoutMapPins(points, viewport);
  assert.equal(groups[0].point, points[0]);
  assert.deepEqual(groups.map(g => g.members), [[points[0], points[3]], [points[1], points[2]]]);
  const moved = points.map(p => ({ ...p, x: p.x + 21, y: p.y + 13 }));
  assert.deepEqual(layoutMapPins(moved, viewport).map(g => g.members),
    [[moved[0], moved[3]], [moved[1], moved[2]]]);
  const zoomed = points.map(p => ({ ...p, x: p.x * 3 }));
  assert.equal(layoutMapPins(zoomed, { ...viewport, width: 900 }).length, 3);
});

test('行政区气泡仅轻微碰撞时就近错开，保留中心锚点', async () => {
  const { layoutMapPins } = await layout;
  const district = { width: 72, height: 72, anchorY: 36 };
  const groups = layoutMapPins([{ ...district, x: 110, y: 100 }, { ...district, x: 179, y: 136 }], viewport);
  assert.deepEqual(groups.map(g => [g.x, g.y]), [[110, 100], [188, 136]]);
});

test('遮挡锚点的控件不吞掉小区，无可用空间时不覆盖控件', async () => {
  const { layoutMapPins } = await layout;
  const controls = [{ left: 0, top: 0, right: 45, bottom: 70 }, { left: 0, top: 270, right: 270, bottom: 350 }];
  const points = [pin('缩放下方', 12, 30), pin('图例下方', 80, 305)];
  const groups = layoutMapPins(points, { ...viewport, obstacles: controls });
  assert.deepEqual(groups.map(g => [g.x, g.y]), [[111, 50], [80, 264]]);
  assert.deepEqual(groups.flatMap(g => g.members), points);
  const obstacles = [{ left: 0, top: 0, right: 480, bottom: 360 }];
  assert.deepEqual(layoutMapPins(points, { ...viewport, obstacles }), []);
});

test('密集混合尺寸标签与控件均保持间隙，202 个可见小区各出现一次', async () => {
  const { layoutMapPins } = await layout;
  const points = Array.from({ length: 202 }, (_, i) => ({
    ...pin(i, i * 83 % 480, i * 47 % 360), width: 84 + i % 64,
    height: 40 + i % 6, anchorY: 40 + i % 6,
  }));
  const obstacles = [{ left: 8, right: 44, top: 8, bottom: 80 }, { left: 6, right: 245, top: 274, bottom: 354 }];
  const gap = 8;
  const groups = layoutMapPins(points, { ...viewport, gap, obstacles });
  assert.ok(groups.length > 1 && groups.length < points.length);
  assert.deepEqual(groups.flatMap(g => g.members).sort((a, b) => a.key - b.key), points);
  const occupied = [...obstacles];
  for (const { point, x, y } of groups) {
    const left = x - point.width / 2, top = y - point.anchorY;
    const right = left + point.width, bottom = top + point.height;
    assert.ok(left >= 6 && top >= 6 && right <= 474 && bottom <= 354);
    for (const b of occupied) {
      assert.ok(left >= b.right + gap || right + gap <= b.left || top >= b.bottom + gap || bottom + gap <= b.top);
    }
    occupied.push({ left, top, right, bottom });
  }
});
