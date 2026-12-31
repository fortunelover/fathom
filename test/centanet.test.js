'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const moduleReady=import('../lib/centanet.mjs');
const base='https://sz.centanet.com/chengjiao/hongshan/';
const page=(price='500万',day='2026/01/02',meta='')=>`
  <title>【深圳红山二手房成交记录_价格走势】中原地产</title>
  <div class="estate-item clearfix">
    <div class="item-info fl">
      <h4 class="house-title"><a href="/xiaoqu/xq-testa/" ${meta}>测试花园（一期）</a></h4>
      <p class='house-name fl'><span>3室2厅1卫</span><span class="line">|</span><span>88.5平</span></p>
      <p class="house-txt fl  house-center">
        <span>低层(32层)</span><span>南</span><span class="house-txt-time">${day}</span>
      </p>
      <p class="house-txt house-txtB"><a>龙华</a>-<a>红山</a></p>
    </div>
    <div class="item-pricearea fl"><p class="price-nub cRed "><span>${price}</span></p></div>
  </div>
  <div class="pager-inner">
    <a href="/chengjiao/hongshan/g2/" class="">2</a>
    <a href="/chengjiao/hongshan/g3/" class="">3</a>
    <a href="https://example.com/">下一页</a>
  </div>`;
const meta=amount=>'data-compare="'+JSON.stringify({
  EstateName:'测试花园（一期）',GArea:'88.5m²',SalePrice:amount
}).replaceAll('"','&quot;')+'"';
const pause=async ms=>assert.ok(ms>=3000);

test('中原按成交卡片提取可见总价、面积、楼层、日期及小区凭据，复跑跳过',async()=>{
  const {parseCentanet}=await moduleReady;
  const {reviewMarket}=await import('../lib/market-review.mjs');
  const rows=parseCentanet(page('500万','2026/01/02',meta(5000000)),base);
  assert.equal(rows.length,1);
  const row=rows[0];
  assert.deepEqual([row.name,row.price,row.area,row.date,row.spec,row.url],
    ['测试花园（一期）',500,88.5,'2026-01-02','3室2厅1卫 · 低层(32层) · 南',base]);
  assert.deepEqual(row.extraUrls,['https://sz.centanet.com/xiaoqu/xq-testa/']);
  const input={rows,today:'2026-01-03'};
  const {accepted}=reviewMarket(input);
  assert.equal(accepted.length,1);
  assert.equal(reviewMarket({...input,existing:accepted}).skipped.length,1);
  const [rounded]=parseCentanet(page('500万','2026/01/02',meta(4998000)),base);
  assert.equal(rounded.price,500);
  assert.match(rounded.note,/整万元/);
});

test('中原不读脱敏价、不跨卡片拼字段，排除无效日期、异地、非成交和冲突金额',async()=>{
  const {parseCentanet}=await moduleReady;
  for(const bad of [
    page('5**万','2026/01/02',meta(5000000)),page('500万','2026/02/30'),
    page('500万','2026/01/02',meta(2000000)),page().replace('龙华','东莞'),
    page('挂牌500万'),page('500元/㎡'),page('500万起'),page().replace('88.5平','0平'),
    page().replace('88.5平','法拍88.5平'),
    page('').concat(page().replace('88.5平','0平')),
  ]) assert.deepEqual(parseCentanet(bad,base),[]);
  assert.equal(parseCentanet(page('5500万'),base)[0].verified,false);
  assert.equal(parseCentanet(page('25万'),base)[0].verified,false);
});

test('分页只跟进当前商圈的实际下一页，重复页、超过预算和验证页均停止',async()=>{
  const {collectCentanet}=await moduleReady;
  const calls=[],updates=[];
  const options={urls:[base],maxPages:8,pause,onProgress:v=>updates.push(v),
    fetchPage:async url=>{calls.push(url);return page();}};
  assert.equal((await collectCentanet(options)).length,1);
  assert.deepEqual(calls,[base,base+'g2/']);
  assert.deepEqual(updates.map(v=>v.count),[1,0]);
  assert.equal((await collectCentanet({...options,maxPages:1})).length,1);
  assert.equal(calls.length,3);
  const partial=await collectCentanet({...options,fetchPage:async url=>url===base?page():'<title>登录验证</title>'});
  assert.equal(partial.length,1);
  assert.equal(updates.at(-1).stopped,true);
  for (const url of ['https://example.org/chengjiao/','https://sz.centanet.com/xiaoqu/',base+'?q=1',
    'http://sz.centanet.com/chengjiao/','https://user@sz.centanet.com/chengjiao/'])
    await assert.rejects(collectCentanet({...options,urls:[url]}),/仅允许/);
  assert.equal(calls.length,3);
  await assert.rejects(collectCentanet({...options,fetchPage:async()=>'<title>验证</title>'}),/停止采集/);
});

