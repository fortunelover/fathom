'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseFangDeals } = require('../lib/house-community');
const ready = import('../lib/public-sales.mjs');
const community = '测试花园';
const today = '2026-10-10';
const list = 'https://sz.esf.fang.com/chengjiao/';
const title = '<title>深圳|成交房源信息查询-房天下</title>';
const card = [
  '<dl class="list rel"><dd class="info">',
  '<p class="title"><a href="/chengjiao/123456_1_2.htm">测试花园 3室2厅 97.94平米</a></p>',
  '<p class="mt18">东南向 <span class="line">|</span> 中楼层(共7层)</p>',
  '<p class="mt15">宝安区-西乡</p><p class="time">2026-10-05</p>',
  '<p class="tag mt5">市场信息</p>',
  '<div class="moreInfo"><p class="mt5 alignR"><span class="price">335</span><span>万</span></p>',
  '<p class="danjia alignR mt5"><b>34205元</b><span>/</span>㎡</p></div>',
  '</dd></dl>',
].join('');
const parse = html => parseFangDeals(html, community, today).deals;
const pause = async ms => assert.ok(ms >= 3000);
const next = '<a href="/chengjiao/i32-kw测试花园/">下一页</a>';

test('房天下分别核对万元总价、单价和日期，排除法拍、非成交、错期和混淆分期', async () => {
  const { reviewMarket } = await import('../lib/market-review.mjs');
  const rows = parse(card + card);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, list + '123456_1_2.htm');
  assert.equal(reviewMarket({ rows, today }).accepted.length, 1);
  for (const [from, to] of [
    ['市场信息', '挂牌'], ['市场信息', '司法拍卖'], ['市场信息', '未成交'],
    ['市场信息', '估值'], ['东南向', '法拍'], ['测试花园', '测试花园二期'],
    ['2026-10-05', '2026-10-11'], ['2026-10-05', '2026-09-31'], ['2026-10-05', ''],
    ['335', '3**'], ['335', '-335'], ['335', '约335'], ['335', '100001'], ['335', '0'],
    ['万', '元'], ['万', '万起'], ['34205元', '120000元'], ['97.94平米', '97.9.4平米'],
    ['/chengjiao/', '//example.com/'], ['/chengjiao/', '/chushou/'],
  ]) assert.deepEqual(parse(card.replace(from, to)), [], from + ' -> ' + to);
  assert.deepEqual(parse('<!--' + card + '-->'), []);
  const [rounded] = parse(card.replace('34205元', '34250元'));
  assert.equal(rounded.price, 335);
  assert.match(rounded.note, /整万元/);
  assert.equal(parse(card.replace('335', '45').replace('34205元', '4595元'))[0].verified, false);
});

test('定向分页仅跟随原文的同一小区下一页，重复页与页数上限均停止', async () => {
  const { collectFang } = await ready;
  const calls = [], events = [];
  const options = {
    community, today, pause, maxPages: 4, onProgress: event => events.push(event),
    fetchPage: async url => { calls.push(url); return title + card + next; },
  };
  assert.equal((await collectFang(options)).length, 1);
  assert.deepEqual(calls.map(decodeURIComponent), [list + 'kw测试花园/', list + 'i32-kw测试花园/']);
  assert.deepEqual(events.map(e => e.count), [1, 0]);
  await collectFang({ ...options, maxPages: 1 });
  assert.equal(calls.length, 3);
  for (const value of [undefined, '', 'a', 'https://example.org', {}]) {
    await assert.rejects(collectFang({ ...options, community: value }), /小区名称/);
  }
  assert.equal(calls.length, 3);
  for (const link of ['', next.replace('测试花园', '别的小区'), next.replace('i32', 'i34'),
    next.replace('-kw测试花园', ''), next.replace('/chengjiao', 'https://example.org/chengjiao')]) {
    let count = 0;
    await collectFang({ ...options, fetchPage: async () => { count++; return title + card + link; } });
    assert.equal(count, 1);
  }
});

test('房天下首次遇验证即报错，中途受阻则保留已核对的记录并发出停止事件', async () => {
  const { collectFang } = await ready;
  const gate = '<title>访问验证</title>';
  await assert.rejects(collectFang({ community, fetchPage: async () => gate }), /停止采集/);
  const events = [];
  const rows = await collectFang({ community, today, pause, onProgress: e => events.push(e),
    fetchPage: async url => url.includes('i32') ? gate : title + card + next });
  assert.equal(rows.length, 1);
  assert.equal(events.at(-1).stopped, true);
  assert.equal(events.at(-1).page, 2);
  assert.match(events.at(-1).error, /验证/);
});

test('公开读取器限制 HTTPS 来源，不传登录状态，不跟随跳转或读取非 HTML 响应', async t => {
  const { fetchPage } = await ready;
  const headers = { 'content-type': 'text/html;charset=utf-8' };
  const mock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.redirect, 'manual');
    assert.equal(options.credentials, 'omit');
    return new Response(title, { headers });
  });
  for (const value of [list + '?secret=123', list + '#login', 'https://sz.esf.fang.com/house/',
    'https://sz.centanet.com.example.org/chengjiao/', 'https://sz.centanet.com:80/chengjiao/',
    'https://user@sz.esf.fang.com/chengjiao/', 'http://sz.centanet.com/chengjiao/']) {
    await assert.rejects(fetchPage(value), /仅允许/);
  }
  assert.equal(mock.mock.callCount(), 0);
  assert.equal(await fetchPage(list), title);
  assert.equal(await fetchPage('https://sz.centanet.com/chengjiao/'), title);
  for (const response of [new Response('', { status: 302, headers: { location: list } }),
    new Response('', { status: 429 }), new Response('not HTML')]) {
    mock.mock.mockImplementationOnce(async () => response);
    await assert.rejects(fetchPage(list), /停止采集/);
  }
  assert.equal(mock.mock.callCount(), 5);
});
