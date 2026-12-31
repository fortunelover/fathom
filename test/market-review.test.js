'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
let reviewMarket;
test.before(async () => { ({ reviewMarket } = await import('../lib/market-review.mjs')); });
const day = '2026-12-26';
const home = {
  kind: 'reported-sale', verified: true, dateBasis: 'exact', date: '2026-08-21',
  name: '莱蒙水榭春天五期', city: '深圳', price: '730.00', area: '88.20', spec: '3室2厅',
  source: '小红书', url: 'https://www.xiaohongshu.com/explore/ABC?xsec_token=PRIVATE#share',
  quote: '2026年8月21日 五期 88.20㎡ 成交730万',
};
const review = (rows, existing = []) => reviewMarket({ group: 'house', rows, existing, today: day });
function rejected(base, overrides) {
  const result = review(overrides.map(o => ({ ...base, ...o })));
  assert.deepEqual(result.accepted, []);
  assert.deepEqual(result.skipped, []);
  assert.deepEqual(result.flagged.map(x => x.index), overrides.map((_, i) => i));
  assert.ok(result.flagged.every(x => typeof x.reason === 'string' && x.reason));
}

test('离线审核按原库格式返回，去掉小红书分享参数与内部控制字段，不修改输入', () => {
  const row = {
    ...home, extraUrls: ['https://xhslink.com/a/AbC?xsec_token=PRIVATE',
      'https://sz.example.test/ref?property=12', 'https://sz.example.test/ref?property=12'],
  };
  const before = structuredClone(row);
  const result = review([row]);
  assert.deepEqual(result.accepted, [{
    group: 'house', name: home.name, city: home.city, date: home.date,
    price: 730, area: 88.2, km: null, spec: home.spec, quote: home.quote, file: '', source: home.source,
    url: home.url.split('?')[0], note: '交叉核对 https://xhslink.com/a/AbC\n交叉核对 https://sz.example.test/ref?property=12',
  }]);
  assert.deepEqual(row, before);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|verified|dateBasis|extraUrls|kind/);
});
test('日期、价格和面积只按原文核对，允许同一行明确区分挂牌和成交', () => {
  const row = { ...home, quote: '2026/8/21 88.2平 挂牌价755万，实际成交价730万，单价8.28万/平' };
  assert.equal(review([row]).accepted.length, 1);
  rejected(home, [{ verified: 1 }, { verified: 'true' }, { kind: 'seller-sale' }, { group: 'car' }, { km: 99 }, { area: '8820' },
    { area: 88.3 }, { price: '730元' }, { price: '7300000' }, { price: 735 }, { price: -730 }, { area: [88.2] }, { spec: {} }, { note: 'a'.repeat(301) },
    { source: '' }, { quote: '' }, { date: '2026-08-22' }, { date: '2026-02-29' }, { date: '' },
    { date: '2026-12-27', quote: '2026年12月27日成交730万，88.2㎡' },
    { quote: '发帖时间 2026-08-21，成交730万，88.2㎡' }, { dateBasis: 'unknown' }, { dateBasis: 'period' },
    { dateBasis: 'none' }, { id: 'not-an-edit' }, { amount: '730' }]);
});
test('时间仅到月或未公开时不给 date 填日，保留市场口径', () => {
  const result = review([{ ...home, dateBasis: 'period', date: '', quote: '2026年8月 成交730万元，88.2平方米' }]);
  assert.equal(result.accepted[0].date, '');
  assert.match(result.accepted[0].note, /成交年月/);
  rejected(home, [{ dateBasis: 'period', date: '', quote: '2027年4月 88.2平 成交730万' },
    { dateBasis: 'period', date: '', quote: '88.2平 成交730万' }]);
});
test('剔除非公开或带凭据链接、伪装的小红书链接、异常附加链接和凭据片段', () => {
  rejected(home, [{ url: 'https://xiaohongshu.com.evil.test/ABC' }, { url: 'https://www.xiaohongshu.com' }]);
  const site = { ...home, source: '平台' };
  const unsafe = ['', 'junk', 'file:///tmp/n', 'ftp://example.test/ref', 'http://localhost:9000/u',
    'http://a:b@www.example.test/abc', 'https://[::1]/abc', 'https://127.0.0.1/abc',
    'http://0x7f000001/abc', 'http://host.local/path', 'https://abc.example.test/x?access_token=PRIVATE',
    'https://abc.example.test/x#token=PRIVATE', 'https://abc.example.test/x?%63ookie=PRIVATE'];
  rejected(site, [...unsafe.map(url => ({ url })), ...unsafe.map(url => ({ extraUrls: [url] })),
    { extraUrls: 'url' }, { extraUrls: Array(4).fill(site.url) }, { note: '密钥：PRIVATE' },
    { extraUrls: ['https://example.test/' + 'a'.repeat(290)] }, { file: 'D:\\private\\doc.png' },
    { quote: home.quote + ' cookie: PRIVATE' }, { token: 'PRIVATE' }, { note: 'https://xhslink.com/a/1?xsec_token=PRIVATE' }]);
  assert.doesNotMatch(JSON.stringify(review([{ ...home, note: 'app_secret=PRIVATE' }])), /PRIVATE/);
});
test('批内与历史库一致。明确重复跳过，跨源及近似记录转人工，已交叉核对的链接不重复录入', () => {
  const same = {
    ...home, name: '水榭春天花园（5期）', city: '深圳市',
    url: 'https://www.xiaohongshu.com/discovery/item/ABC?v=2', spec: '三房2厅',
  };
  const repost = { ...home, source: '经纪平台', url: 'https://housing.example.test/p/303' };
  const near = { ...repost, area: 88.25, price: 732, date: '2026-08-22', quote: '2026-08-22 成交732万元，88.25㎡' };
  for (const result of [review([same, repost, near], review([home]).accepted), review([same, repost, near], [{ ...home, group: 'house' }])]) {
    assert.equal(result.accepted.length, 0);
    assert.deepEqual(result.skipped.map(x => x.index), [0]);
    assert.deepEqual(result.flagged.map(x => x.index), [1, 2]);
  }
  const a = review([home, same, repost, near]);
  assert.deepEqual(a.skipped.map(x => x.index), [1]);
  assert.deepEqual(a.flagged.map(x => x.index), [2, 3]);
  assert.equal(a.accepted.length, 1);
  assert.equal(review([{ ...home, extraUrls: [repost.url] }, repost]).skipped.length, 1);
  assert.equal(review([home, { ...home, url: home.url.replace('ABC', 'abc') }]).flagged.length, 1);
});
test('不同期数、城区、楼栋和日期均可保留，拒绝非 house 批次', () => {
  const a = { ...home, name: '鸿荣源壹成中心花园6区', spec: '三室 2栋' };
  const b = { ...a, name: '壹成中心花园（八区）' };
  const result = review([a, b, { ...a, spec: '三室 1栋' }, { ...a, city: '上海' },
    { ...a, date: '2026-10-21', quote: '2026年10月21日 88.2㎡ 成交730万' },
    { ...a, name: '壹成中心花园（六区）' }]);
  assert.equal(result.accepted.length, 5);
  assert.deepEqual(result.skipped.map(x => x.index), [5]);
  assert.equal(result.flagged.length, 0);
  assert.throws(() => reviewMarket({ group: 'car', today: day, rows: [] }), TypeError);
  assert.throws(() => reviewMarket({ group: 'house', today: '2026-02-30', rows: [] }), TypeError);
});
test('同一摘录的挂牌金额与最终成交金额分别核对，保留独立交易', () => {
  const q = '2026-08-21 88.2平 挂牌750万 最终成交730万元';
  assert.equal(review([{ ...home, quote: q }]).accepted.length, 1);
  assert.equal(review([{ ...home, quote: '2026-08-21成交，88.2㎡，730万元' }]).accepted.length, 1);
  rejected(home, [{ price: 750, quote: q }]);
  const bare = { ...home, name: '壹成中心花园', spec: '6区 中楼层 三房' };
  const result = review([bare, { ...bare, spec: '六区 中层 3室' }, { ...bare, spec: '八区 中层 3室' }]);
  assert.equal(result.accepted.length, 2);
  assert.equal(result.skipped.length, 1);
});
