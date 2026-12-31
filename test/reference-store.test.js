'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { references } = require('../lib/references');

const house = {
  group: 'house', name: '示例花园（一期）', city: '深圳', date: '2024-02-29',
  area: '65.50', spec: '2室1厅', price: '360.5', source: '小红书',
  url: 'https://www.xiaohongshu.com/explore/abc?utm_source=test',
  quote: '  示例花园（一期）65.50㎡ 两室 成交360.5万  ',
};
function open(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fathom-references-'));
  const file = path.join(dir, 'references.json');
  t.after(() => {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(dir);
  });
  const write = (dest, rows) => fs.writeFileSync(dest, JSON.stringify(rows), 'utf8');
  const restart = () => references(file, write);
  const store = restart();
  return { file, store, restart, save: (...rows) => store.change({ reviewed: true, rows }) };
}

test('核对确认必须是真值，拒绝 car 记录与非法字段', t => {
  const { store, save, file } = open(t);
  for (const reviewed of [undefined, 'true', 1, false]) {
    assert.throws(() => store.change({ reviewed, rows: [house] }), /核对/);
  }
  for (const changes of [{ group: 'car' }, { name: '' }, { quote: '   ' }, { source: null }, { price: null }, { quote: {} },
    { source: true }, { name: ['示例'] }, { price: ['80'] }, { url: 'javascript:alert(1)' }, { url: 'https://u:p@example.test/' }]) {
    assert.throws(() => save({ ...house, ...changes }), JSON.stringify(changes));
  }
  assert.deepEqual(store.list(), []);
  assert.equal(fs.existsSync(file), false);
});

test('仅保存已核对房源字段，保留 km:null，未披露的日期或面积保持缺失', t => {
  const { save, restart } = open(t);
  const result = save({ ...house, km: 30, ocrImage: 'unused', updatedAt: 'old' },
    { ...house, group: undefined, price: 300, area: '', date: '' });
  assert.equal(result.saved, 2);
  const [home, partial] = result.rows;
  assert.equal(home.group, 'house');
  assert.equal(home.price, 360.5);
  assert.equal(home.area, 65.5);
  assert.equal(home.km, null);
  assert.equal(home.quote, house.quote.trim());
  assert.equal(home.ocrImage, undefined);
  assert.equal(home.updatedAt, home.createdAt);
  assert.equal(partial.group, 'house');
  assert.equal(partial.area, null);
  assert.equal(partial.date, '');
  assert.deepEqual(restart().list(), result.rows);
});

test('一帖多笔独立入库，同源分享参数、全角标点和数值格式不造成重复', t => {
  const { save, restart } = open(t);
  const dupe = { ...house, name: '示例花园 (一期)', area: 65.5, price: '360.50', url: house.url.split('?')[0] + '?v=2#item' };
  const other = { ...house, price: 350, date: '2024-03-02' };
  const first = save(house, dupe, other);
  assert.equal(first.saved, 2);
  assert.equal(first.skipped, 1);
  const second = restart().change({ reviewed: true, rows: [dupe] });
  assert.equal(second.saved, 0);
  assert.equal(second.skipped, 1);
  assert.deepEqual(second.rows, first.rows);
  assert.equal(save({ ...house, url: 'https://another.example.test/record' }).saved, 1);
});

test('同一毫秒内保存也能拒绝旧版本编辑，编辑不能覆盖他人或变为重复行', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-01T08:00:00Z') });
  const { save, restart } = open(t);
  const [before, other] = save(house, { ...house, price: 320 }).rows;
  const after = save({ ...before, note: '已复核' }).rows[0];
  assert.equal(after.id, before.id);
  assert.ok(after.updatedAt > before.updatedAt);
  assert.throws(() => save({ ...before, note: '旧标签页改动' }), /变化/);
  assert.throws(() => save({ ...after, price: other.price }), /相同/);
  assert.deepEqual(restart().list(), [after, other]);
});
