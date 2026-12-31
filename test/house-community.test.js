'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  cleanCommunityName,
  inferDistrict,
  parseFangListings,
  parseFangDeals,
  parseFangDetailCoords,
  openCommunities,
  fetchAndSaveCommunity,
} = require('../lib/house-community');
const { references } = require('../lib/references');
const house = require('../plugins/house');

const LIST_HTML = `
<html><body>
共找到 95 套
<script type="application/ld+json" id="seo-itemlist-schema">{
  "numberOfItems": 95,
  "itemListElement": [
    {"item": {
      "name": "龙华金茂府 5室3厅 东南低层",
      "description": "龙华金茂府 5室3厅 249.08㎡ 东南向 低层（共47层）",
      "url": "https://sz.esf.fang.com/chushou/3_513224484.htm",
      "offers": {"price": 1918, "unitPrice": 77003},
      "additionalProperty": [
        {"name": "小区", "value": "龙华金茂府"},
        {"name": "户型", "value": "5室3厅"},
        {"name": "面积", "value": "249.08㎡"},
        {"name": "朝向", "value": "东南向"},
        {"name": "楼层", "value": "低层（共47层）"},
        {"name": "建筑年代", "value": "2019年"},
        {"name": "附近地铁", "value": "距4号线(龙华线)上塘站约238米"}
      ]
    }},
    {"item": {
      "name": "附近其他小区",
      "description": "中海汇德理 3室2厅 89㎡ 南向 高层（共33层）",
      "url": "https://sz.esf.fang.com/chushou/3_999999999.htm",
      "offers": {"price": 680, "unitPrice": 76404},
      "additionalProperty": [
        {"name": "小区", "value": "中海汇德理"}
      ]
    }}
  ]
}</script>
<dl><dt></dt><dd>
  <a href="/chushou/3_513224484.htm">龙华金茂府</a>
  <p class="add_shop"><a href="/house-xm/">龙华金茂府</a><span>民治 地铁4号线上塘站A出口</span></p>
</dd></dl>
</body></html>`;

const DEAL_HTML = `
<html><body>
<dl id="D01" class="list rel"><dd class="info">
  <p class="title"><a href="/chengjiao/3442812_1_2.htm"> 龙华金茂府 5室3厅 248平米 </a></p>
  <p class="mt18"> 东南向 <span class="line">|</span> 高楼层(共42层) </p>
  <p class="mt15"><a href="/chengjiao-a013080/">龙华区</a>-<a href="/chengjiao-a013080-b014333/">民治</a></p>
  <div class="area"><p class="time">2026-03-25</p><p class="tag mt5"> 市场信息 </p></div>
  <div class="moreInfo"><p><span class="price">2050</span>万</p></div>
</dd></dl>
<dl id="D02" class="list rel"><dd class="info">
  <p class="title"><a href="/chengjiao/9999999_1_2.htm"> 其他小区 3室2厅 88平米 </a></p>
  <p class="mt18"> 南向 | 中楼层(共30层) </p>
  <p class="mt15">龙华区-民治</p>
  <div class="area"><p class="time">2026-02-10</p><p class="tag mt5">市场信息</p></div>
  <div class="moreInfo"><p><span class="price">650</span>万</p></div>
</dd></dl>
</body></html>`;

const DETAIL_HTML = `<html><body><script>var px=114.01933288574219; var py=22.645339965820312;</script></body></html>`;

test('小区名称校验与行政区推断拒绝异常输入', () => {
  assert.equal(cleanCommunityName('  龙华金茂府  '), '龙华金茂府');
  assert.equal(cleanCommunityName('水榭春天花园（五期）'), '水榭春天花园(五期)');
  for (const bad of ['', 'a', 'https://sz.esf.fang.com/', '龙华\n金茂府', 'a;rm -rf /', '../etc', 'x'.repeat(41)]) {
    assert.throws(() => cleanCommunityName(bad));
  }
  assert.equal(inferDistrict('民治', '', '某小区'), '龙华区');
  assert.equal(inferDistrict('后海', '', '某小区'), '南山区');
  assert.equal(inferDistrict('', '地铁4号线上塘站A出口', '龙华金茂府'), '龙华区');
  assert.equal(inferDistrict('', '', '无区属小区'), null);
});

test('房天下挂牌与成交解析仅保留目标小区，成交记录通过审核规则', async () => {
  const { reviewMarket } = await import('../lib/market-review.mjs');
  const parsed = parseFangListings(LIST_HTML, '金茂府', '2026-12-29 10:30:00');
  assert.equal(parsed.totalHint, 95);
  assert.equal(parsed.listings.length, 1);
  assert.deepEqual(parsed.candidates, ['中海汇德理']);
  assert.equal(parsed.listings[0].community_name, '龙华金茂府');
  assert.equal(parsed.listings[0].district, '龙华区');
  assert.equal(parsed.listings[0].bizcircle, '民治');
  assert.equal(parsed.listings[0].build_year, '2019');
  assert.match(parsed.listings[0].metro, /上塘站/);

  const dealInfo = parseFangDeals(DEAL_HTML, '龙华金茂府', '2026-12-29');
  assert.equal(dealInfo.district, '龙华区');
  assert.equal(dealInfo.bizcircle, '民治');
  assert.equal(dealInfo.deals.length, 1);
  const reviewed = reviewMarket({ group: 'house', rows: dealInfo.deals, existing: [], today: '2026-12-29' });
  assert.equal(reviewed.accepted.length, 1);
  assert.equal(reviewed.flagged.length, 0);

  assert.deepEqual(parseFangDetailCoords(DETAIL_HTML), {
    lat: 22.645339965820312,
    lng: 114.01933288574219,
    coordSys: 'bd09',
  });
  assert.equal(parseFangDetailCoords('lat=10.1234567 lng=120.1234567'), null);
});

test('定向采集保存挂牌、成交参考与坐标，再次抓取记录调价并跳过重复成交', async t => {
  const { reviewMarket } = await import('../lib/market-review.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fathom-comm-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (file, obj) => fs.writeFileSync(file, JSON.stringify(obj, null, 2));
  const commFile = path.join(dir, 'house-communities.json');
  const store = openCommunities(commFile, write);
  const refs = references(path.join(dir, 'references.json'), write);

  let price = 1918;
  const calls = [];
  const fetcher = async url => {
    calls.push(url);
    if (url.includes('/house/kw')) return { status: 200, text: () => LIST_HTML.replace('1918', String(price)) };
    if (url.includes('/chengjiao/kw')) return { status: 200, text: () => DEAL_HTML };
    return { status: 200, text: () => DETAIL_HTML };
  };

  const first = await fetchAndSaveCommunity({
    name: '龙华金茂府',
    fetcher,
    store,
    references: refs,
    reviewMarket,
    now: Date.parse('2026-12-29T02:30:00Z'),
  });
  assert.equal(first.listingsCount, 1);
  assert.equal(first.dealsSaved, 1);
  assert.equal(first.community.lat, 22.645339965820312);
  assert.equal(calls.length, 3);

  price = 1880;
  const second = await fetchAndSaveCommunity({
    name: '龙华金茂府',
    fetcher,
    store,
    references: refs,
    reviewMarket,
    now: Date.parse('2026-12-29T03:30:00Z'),
  });
  assert.equal(second.dealsSaved, 0);
  assert.equal(second.dealsSkipped, 1);
  assert.equal(calls.length, 5); // Coordinates reused from first fetch.

  const hist = store.historyOf('fang-513224484');
  assert.equal(hist.length, 2);
  assert.equal(hist[1].label, '总价变动');
  assert.match(hist[1].value, /1880 万/);

  // Engine offline fallback still serves watched communities cleanly.
  house.clearCache();
  const cat = await house.catalog({
    query: new URLSearchParams(),
    config: { base: 'http://127.0.0.1:1' },
    fetcher: async () => { throw new Error('ECONNREFUSED'); },
    dataDir: dir,
  });
  assert.equal(cat.stale, true);
  assert.equal(cat.items.length, 1);
  assert.equal(cat.communities.length, 1);
  assert.equal(cat.items[0].extra.metro, '距4号线(龙华线)上塘站约238米');

  const [browsed] = await house.browse({ query: new URLSearchParams({ ref: 'fang-513224484' }), dataDir: dir });
  assert.equal(browsed.extra.total_price_wan, 1880);
  const pluginHist = await house.history({ query: new URLSearchParams({ ref: 'fang-513224484' }), dataDir: dir });
  assert.equal(pluginHist.length, 2);
});
