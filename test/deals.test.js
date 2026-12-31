'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
let drafts, xhs, shareLink;
test.before(async () => { ({ drafts, xhs, shareLink } = await import('../web/deals.mjs')); });

test('分享文字优先取小红书链接，保留笔记参数，拒绝仿冒域名和非网页地址', () => {
  assert.equal(shareLink('链接 https://example.com/ 见 https://xhslink.com/a/AbC?x=1&v=2，复制打开。'), 'https://xhslink.com/a/AbC?x=1&v=2');
  assert.equal(xhs('https://www.xiaohongshu.com/explore/abc'), true);
  for (const url of ['https://fake-xhslink.com/', 'https://xhslink.com.fake.test/', 'file://xhslink.com/', 'https://a:b@xhslink.com/']) assert.equal(xhs(url), false);
});
test('真实 OCR 分行处理日期和中点，小数点丢失不补猜', () => {
  const a = '春 和 雅 苑 6635m2 2 室 2 厅 成 交 420 万 2025 一 1 2 一 04';
  const b = '深 湾 测 试 小 区 81 · 5m2 3 室 2 厅 成 交 550 万 2026 一 01 一 01';
  const rows = drafts(a + '\n' + b + '\nhttps://xhslink.com/a/abc');
  assert.deepEqual(rows.map(r => [r.name, r.area, r.spec, r.price, r.date, r.quote]), [
    ['春和雅苑', null, '2室2厅', 420, '2025-12-04', a],
    ['深湾测试小区', 81.5, '3室2厅', 550, '2026-01-01', b]]);
  assert.match(rows[0].alert, /面积异常/);
});
test('小区成交和多笔金额分开，不能按挂牌、单价、首付或冲突价格填入', () => {
  const [row] = drafts('1、春和雅苑 66.35㎡ 2室2厅 挂牌440万 成交420万 单价6.33万/㎡ 2025年12月4日');
  assert.deepEqual([row.name, row.area, row.spec, row.price, row.date], ['春和雅苑', 66.35, '2室2厅', 420, '2025-12-04']);
  assert.equal(drafts('花园 80.5平 挂牌 499万 成交 488万 单价 6.06万元/平')[0].price, 488);
  for (const example of ['挂牌价450万', '首付100万', '单价5.8万元/平', '月供9000元', '报价428万', '450万元 430万', '成交420万 成交415万', '成交450万或430万', '成交420-440万', '成交5万元/平', '成交4万元/㎡', '成交约450万左右']) {
    assert.equal(drafts('A小区 66.35㎡ ' + example)[0].price, null, example);
  }
});
test('成交日期缺失、有冲突或日历无效时留空', () => {
  for (const date of ['12/24', '昨日', '2025/02/29', '2025-10-01 2025-12-05']) {
    assert.equal(drafts('花园 66.35㎡ 成交420万 ' + date)[0].date, '', date);
  }
});
test('粘贴表格只从明确表头读取价格和单位，原文保留表头', () => {
  const head = '小区\t面积(㎡)\t户型\t挂牌价(万元)\t成交价(万元)\t成交日期';
  const r1 = '花园三期\t66.35\t2室2厅\t440\t420\t2025/12/04';
  const r2 = '花园四期\t80.5\t3室2厅\t560\t\t2025/11/01';
  const rows = drafts([head, r1, r2].join('\n'));
  assert.deepEqual(rows.map(r => [r.name, r.area, r.spec, r.price, r.date]), [['花园三期', 66.35, '2室2厅', 420, '2025-12-04'], ['花园四期', 80.5, '3室2厅', null, '2025-11-01']]);
  assert.equal(rows[0].quote, head + '\n' + r1);
});
test('房源法拍、可谈、估价及未成交通知留空，明确成交仍可读取', () => {
  for (const example of ['法拍房成交430万', '司法拍卖 成交430万', '竞拍成交价430万', '成交430万可谈', '成交430万，价格可议',
    '可成交430万', '预估成交价430万', '430万诚意可谈', '卖家报价430万', '估值430万', '挂牌430万可议', '430万元']) {
    const [r] = drafts('示例花园 82㎡ ' + example);
    assert.equal(r.price, null, example);
    assert.ok(r.alert, example);
  }
  assert.equal(drafts('示例花园 82㎡ 报价450万 最终成交430万')[0].price, 430);
});
test('表格保留备注中的交易限制，逐行隔离', () => {
  assert.equal(drafts('小区|成交价(万元)|备注\n示例花园|450|法拍房')[0].price, null);
});
test('同小区优先同室数且面积差不超 5% 的记录，保留原有筛选和次序', async () => {
  const { related, referenceDifference } = await import('../web/deals.mjs');
  const home = { source: 'house', extra: { community_name: '花园三期', area_sqm: 80, layout: '2室2厅', total_price_wan: 500 } };
  const sample = { group: 'house', name: '花园三期', city: '深圳市', area: 80, spec: '2室1厅', date: '2025-06-02', price: 460 };
  const unknown = { ...sample, spec: '' };
  const different = { ...sample, spec: '3室2厅', area: 80.2 };
  const boundary = { ...sample, spec: '2房', area: 84 };
  const outside = { ...sample, area: 84.01 };
  const close = { ...sample, area: 79 };
  const newer = { ...close, date: '2025-06-03' };
  const input = [unknown, different, outside, boundary, close, newer, { ...sample, city: '北京' }, { ...sample, name: '花园二期' }, { ...sample, group: 'car' }];
  assert.deepEqual(related(home, input), [newer, close, boundary, unknown, different, outside]);
  assert.match(referenceDifference(home, boundary), /高40万/);
  assert.doesNotMatch(referenceDifference(home, outside), /高40万/);
  const decimal = { ...home, extra: { ...home.extra, area_sqm: 72.6 } };
  const edge = { ...sample, area: 76.23 };
  assert.equal(related(decimal, [{ ...different, area: 72.6 }, edge])[0], edge);
});
