'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { openCoords } = require('../lib/house-coords');

test('BD09 转 GCJ02 坐标转换保持深圳有效精度', async () => {
  const { bd09ToGcj02 } = await import('../web/map-model.mjs');
  const gcj = bd09ToGcj02(22.645339965820312, 114.01933288574219);
  assert.ok(gcj.lat > 22.63 && gcj.lat < 22.65);
  assert.ok(gcj.lng > 114.00 && gcj.lng < 114.02);
  assert.ok(Math.abs(gcj.lat - 22.64534) > 0.002);
  assert.ok(Math.abs(gcj.lng - 114.01933) > 0.002);
});

test('地图聚合合并别名小区，正确筛选预算/户型/关注状态并汇总行政区', async () => {
  const { buildMapClusters } = await import('../web/map-model.mjs');
  const items = [
    { title: '龙华金茂府 · 4室2厅', extra: { community_name: '龙华金茂府', district: '龙华区', layout: '4室2厅', total_price_wan: 1400, unit_price: 80000, watched: true } },
    { title: '龙华金茂府 · 3室2厅', extra: { community_name: '龙华金茂府', district: '龙华区', layout: '3室2厅', total_price_wan: 900, unit_price: 75000, watched: true } },
    { title: '双城世纪 · 2室1厅', extra: { community_name: '双城世纪', district: '罗湖区', layout: '2室1厅', total_price_wan: 400, unit_price: 50000 } },
    { title: '未知坐标小区 · 3室2厅', extra: { community_name: '未知坐标小区', district: '南山区', layout: '3室2厅', total_price_wan: 650, unit_price: 65000 } },
  ];
  const references = [
    { group: 'house', name: '龙华金茂府', city: '深圳', date: '2026-03-25', price: 2050, area: 248, spec: '5室3厅' },
    { group: 'house', name: '双城世纪大厦', city: '深圳', date: '2025-11-10', price: 390, area: 78, spec: '2室1厅' },
  ];
  const coords = {
    龙华金茂府: { name: '龙华金茂府', lat: 22.64534, lng: 114.01933, coordSys: 'bd09' },
    双城世纪: { name: '双城世纪', lat: 22.53945, lng: 114.12741, coordSys: 'bd09' },
  };
  const watched = [{ name: '龙华金茂府', district: '龙华区', bizcircle: '民治' }];

  const all = buildMapClusters({ items, references, coords, watched });
  assert.equal(all.mapped.length, 2);
  assert.equal(all.unmapped.length, 1);
  assert.equal(all.mapped[0].name, '龙华金茂府');
  assert.equal(all.mapped[0].avgUnitPrice, 77500);
  assert.equal(all.mapped[0].refCount, 1);
  assert.equal(all.mapped[1].refCount, 1); // 双城世纪 + 双城世纪大厦 alias merged!
  assert.equal(all.districts.length, 3);

  const watchedOnly = buildMapClusters({ items, references, coords, watched, filter: { onlyWatched: true } });
  assert.equal(watchedOnly.mapped.length, 1);
  assert.equal(watchedOnly.unmapped.length, 0);

  const under500 = buildMapClusters({ items, references, coords, watched, filter: { maxWan: '500' } });
  assert.equal(under500.mapped.length, 1);
  assert.equal(under500.mapped[0].name, '双城世纪大厦'.slice(0, 4));
});

test('地图用已核对的坐标补充缺失行政区，区名搜索与气泡汇总一致', async () => {
  const { buildMapClusters } = await import('../web/map-model.mjs');
  const input = {
    items: [
      { extra: { community_name: '甲苑', unit_price: 60000 } },
      { extra: { community_name: '乙苑', district: '南山', unit_price: 80000 } },
      { extra: { community_name: '南山名苑', district: '福田区', unit_price: 50000 } },
    ],
    references: [{ group: 'house', name: '丙苑', price: 480, area: 80 }],
    coords: {
      甲苑: { lat: 22.54, lng: 113.95, district: '南山区', scope: 'project', locationHint: '跨期项目' },
      乙苑: { lat: 22.55, lng: 113.95, district: '宝安区' },
      丙苑: { lat: 22.56, lng: 113.95, district: '南山区' },
      南山名苑: { lat: 22.53, lng: 114.04, district: '南山区' },
    },
  };
  const all = buildMapClusters(input);
  assert.equal(all.districts.reduce((s, d) => s + d.communities, 0), 4);
  for (const q of ['南山', '南山区']) {
    const result = buildMapClusters({ ...input, filter: { q } });
    assert.deepEqual(result.mapped.map(c => c.name).sort(), ['甲苑', '乙苑', '丙苑'].sort());
    const [district] = result.districts;
    assert.equal(district.name, '南山区');
    assert.equal(district.listingCount, 2);
    assert.equal(district.refCount, 1);
    const home = result.mapped.find(c => c.name === '甲苑');
    assert.equal(home.coordScope, 'project');
    assert.equal(home.coordHint, '跨期项目');
  }
  assert.equal(input.items[0].extra.district, undefined);
});

test('预算或户型筛掉挂牌时，成交参考仍可按行政区和小区别名查找', async () => {
  const { buildMapClusters } = await import('../web/map-model.mjs');
  const input = {
    items: [{ extra: { community_name: '双城世纪', district: '罗湖区', total_price_wan: 880, layout: '4室' } }],
    references: [{ group: 'house', name: '双城世纪大厦', price: 400, area: 60, spec: '2室' }],
    coords: { 双城世纪: { lat: 22.54, lng: 114.12 } },
  };
  for (const filter of [{ q: '罗湖区', maxWan: '500' }, { q: '双城世纪', rooms: '2' }]) {
    const { mapped, districts } = buildMapClusters({ ...input, filter });
    assert.equal(mapped[0].district, '罗湖区');
    assert.equal(districts[0].listingCount, 0);
    assert.equal(districts[0].refCount, 1);
    assert.equal(mapped[0].avgUnitPrice, null);
  }
  assert.equal(buildMapClusters({ ...input, filter: { q: '双城世纪大厦' } }).mapped.length, 1);
});

test('坐标缓存支持 gzip 响应解析与落盘持久化，并拒绝非法输入', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fathom-coords-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'community-coords.json');
  const store = openCoords(file, (f, obj) => fs.writeFileSync(f, JSON.stringify(obj, null, 2)));

  const searchHtml = `<script id="seo-itemlist-schema">{"itemListElement":[{"item":{"name":"水榭春天五期","description":"水榭春天花园（五期） 3室2厅 88㎡ 南向 高层（共32层）","url":"https://sz.esf.fang.com/chushou/3_123456.htm","offers":{"price":660,"unitPrice":75000}}}]}</script>`;
  const detailHtml = `<script>var px=114.0321123; var py=22.6311123;</script>`;
  const fetcher = async url => {
    const html = url.includes('/house/kw') ? searchHtml : detailHtml;
    return {
      status: 200,
      headers: { 'content-encoding': 'gzip' },
      body: zlib.gzipSync(Buffer.from(html, 'utf8')),
      text: () => html,
    };
  };

  await assert.rejects(() => store.locateCommunity('https://evil.test/', { fetcher }));
  const saved = await store.locateCommunity('水榭春天花园（五期）', { fetcher });
  assert.equal(saved.lat, 22.6311123);
  assert.equal(saved.lng, 114.0321123);

  const reloaded = openCoords(file, () => {});
  const all = reloaded.all();
  assert.equal(Object.keys(all).length, 1);
  assert.equal(Object.values(all)[0].coordSys, 'bd09');
});
