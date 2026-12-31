'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { references } = require('../lib/references');
const home = {
  name: '甲小区一期', city: '深圳', area: 68, price: 420, source: '测试来源', spec: '两室', verified: true,
  kind: 'reported-sale', dateBasis: 'exact', date: '2025-11-20',
  quote: '2025-11-20 68㎡ 成交420万元', url: 'https://example.org/deal/1',
};

test('看房路由只保留房源、地图找房、成交参考、候选清单、房源详情与账号授权', async () => {
  const { projectLink, projectRoute, researchRecord } = await import('../web/projects.mjs');
  for (const view of ['map', 'references', 'candidates']) {
    assert.deepEqual(projectRoute(projectLink(view)), { view });
  }
  for (const view of ['references', 'candidates']) {
    assert.deepEqual(projectRoute('#' + view), { view });
  }
  assert.equal(projectLink('house'), '#house');
  assert.deepEqual(projectRoute('#house/35'), { view: 'house', listing: '35' });
  assert.deepEqual(projectRoute('#house/fang-513224484'), { view: 'house', listing: 'fang-513224484' });
  assert.deepEqual(projectRoute('#car'), { view: 'house' });
  assert.deepEqual(projectRoute('#xiaohongshu'), { view: 'references', account: true });
  assert.equal(researchRecord({ note: '留空日期 〔2026年12月调研〕' }), true);
  assert.equal(researchRecord({ note: '自行调研' }), false);
});

test('查重和保存共用运行中的资料库，预检只读，拒绝 car 批次', async t => {
  const { importMarket } = await import('../lib/market-import.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fathom-batch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'test.json');
  const store = references(file, (f, rows) => fs.writeFileSync(f, JSON.stringify(rows)));
  const submit = apply => importMarket({ apply, group: 'house', rows: [home, home, { ...home, price: 10 }, { ...home, group: 'car' }] },
    store, Date.parse('2025-11-30T17:00:00Z'));
  assert.equal(submit(false).accepted.length, 1);
  assert.equal(fs.existsSync(file), false);
  const result = submit(true);
  assert.equal(result.saved, 1);
  assert.equal(result.skipped.length, 1);
  assert.deepEqual(result.flagged.map(v => v.index), [2, 3]);
  assert.match(store.list()[0].note, /〔2025年12月调研〕/);
  assert.throws(() => importMarket({ apply: true, group: 'car', rows: [home] }, store));
  assert.throws(() => importMarket({ apply: 'yes', group: 'house', rows: [home] }, store));
});

test('命令支持省略或显式 house 参数，默认不保存，拒绝 car 与混淆参数', async t => {
  const { main } = await import('../tools/market-import.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fathom-input-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filename = path.join(dir, 'batch.json');
  fs.writeFileSync(filename, '\ufeff' + JSON.stringify([home]));
  const mock = async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:13023/api/market/review');
    assert.equal(options.redirect, 'error');
    const body = JSON.parse(options.body);
    return { ok: true, json: () => ({ ok: true, ...body }) };
  };
  assert.equal((await main([filename], mock)).apply, false);
  assert.equal((await main(['house', filename], mock)).apply, false);
  assert.equal((await main(['house', filename, '--apply'], mock)).apply, true);
  await assert.rejects(main(['car', filename], mock));
  await assert.rejects(main(['house', filename, '--save'], mock));
});
