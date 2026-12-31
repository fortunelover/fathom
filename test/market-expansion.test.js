'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {references}=require('../lib/references');
const {canonicalKey}=require('../lib/house-coords');
const {fetchHtml}=require('../lib/house-community');

const example={
  group:'house',kind:'reported-sale',verified:true,dateBasis:'exact',
  date:'2025-10-09',price:600,area:89,city:'深圳',name:'金茂府',spec:'3室2厅',
  quote:'金茂府 2025-10-09 89平 成交 600万',source:'深圳中原地产',
  note:'龙华 · 上塘。未经网签核验。',url:'https://sz.centanet.com/chengjiao/longhua/'
};
test('批次间先去重，预检不写库，重复执行无新增，异常单价单列',async()=>{
  const {syncRows,options}=await import('../tools/market-sync.mjs');
  const {importMarket}=await import('../lib/market-import.mjs');
  const store=references('no-existing-sales-for-test.json',()=>{});
  const now=Date.parse('2026-01-01');
  const calls=[];
  const submit=async(rows,apply)=>{
    assert.ok(rows.length<=50);
    calls.push(apply);
    return importMarket({rows,apply},store,now);
  };
  const input=Array.from({length:51},(_,i)=>({...example,name:i===0?'金茂府':'花园'+i}));
  input.push({...example,url:'https://sz.centanet.com/chengjiao/shangtang/'},example,
    {...example,price:6000,quote:'金茂府 2025-10-09 89平 成交 6000万'});
  const run=apply=>syncRows(input,{existing:store.list(),submit,now,apply});
  const dry=await run(false);
  assert.equal(dry.accepted,51);
  assert.equal(store.list().length,0);
  assert.deepEqual(dry.flagged.map(r=>r.index),[51,53]);
  assert.equal(dry.skipped[0].index,52);
  calls.length=0;
  assert.equal((await run(true)).saved,51);
  assert.deepEqual(calls,[false,false,true,true]);
  const home=store.list().find(r=>r.name==='龙华金茂府');
  assert.equal(home.district,'龙华区');
  assert.equal(home.bizcircle,'上塘');
  assert.equal((await run(true)).saved,0);
  assert.equal(store.list().length,51);
  assert.throws(()=>options(['fang','--apply']));
  assert.throws(()=>options(['--input','--apply']));
  assert.throws(()=>options(['centanet','--pages','-2']));
  assert.equal(options(['fang','--community','甲园','--pages','2']).apply,false);
});
test('表格只读成交字段，校验金额单位、引号、重复列并剔除联系人',async()=>{
  const {drafts,saleTable,saleHeader}=await import('../web/deals.mjs');
  const table=saleTable('\uFEFF'+saleHeader+',联系人\n"甲花园",3室2厅,89,2025/10/09,"1,050",某联系人');
  assert.doesNotMatch(table,/联系人/);
  const [r]=drafts(table);
  assert.equal(r.price,1050);
  assert.equal(r.date,'2025-10-09');
  assert.equal(r.area,89);
  assert.equal(r.name,'甲花园');
  const [t]=drafts(saleTable('小区\t面积\t成交价(元)\n乙苑\t82\t3210000'));
  assert.equal(t.price,321);
  for(const s of ['小区,面积,成交价\n甲,45,12','小区,面积,挂牌价(万)\n甲,45,32',
    '小区,面积,成交价(万),成交价(万)\n甲,45,12,12','小区,面积,成交价(万)\n"甲,45,12']) assert.throws(()=>saleTable(s));
});
test('手工录入跨来源近似记录先提示，普通精确重复由存储层跳过',async()=>{
  const {manualWarnings}=await import('../lib/market-review.mjs');
  const store=references('no-existing-sales-for-test.json',()=>{});
  const save=(row,distinct)=>store.change({reviewed:true,rows:[row],distinct},manualWarnings);
  assert.equal(save(example).saved,1);
  assert.equal(save(example).skipped,1);
  const other={...example,source:'乐有家',url:'',area:89.1};
  const warn=save(other);
  assert.equal(warn.saved,0);
  assert.match(warn.warnings[0],/深圳中原地产/);
  assert.equal(store.list().length,1);
  assert.equal(save(other,true).saved,1);
  assert.equal(store.list().length,2);
});
test('成交、坐标与房源共用分期别名，后续更新会重新建立索引',async()=>{
  const {canonicalCommunityKey,related}=await import('../web/deals.mjs');
  for(const name of ['壹成中心花园（九区）','壹成中心花园（十区）','西城上筑花园'])
    assert.equal(canonicalKey(name),canonicalCommunityKey(name));
  const h={extra:{community_name:'鸿荣源壹成中心花园9区'}};
  const rows=[{...example,name:'壹成中心花园（九区）'}];
  assert.equal(related(h,rows).length,1);
  assert.equal(related(h,[{...rows[0],name:'壹成中心花园（七区）'}]).length,0);
  assert.equal(related(h,[{...rows[0],city:'东莞'}]).length,0);
});
test('收录挂牌缺少区域时只采用一致的小区证据，原站字段优先',async()=>{
  const plugin=require('../plugins/house');
  const raw=['甲','乙','乙','乙'].map((community_name,i)=>({id:i+1,community_name,source:'fang',
    district:['','','南山区','福田区'][i],url:'https://sz.esf.fang.com/chushou/3_'+(70000+i)+'.htm'}));
  const {items}=await plugin.catalog({query:new URLSearchParams(),config:{base:'http://test.local'},
    dataDir:'missing-data-test',fetcher:async()=>({status:200,json:()=>raw}),coords:{甲:{district:'龙华区'},乙:{district:'福田区'}}});
  const row=id=>items.find(r=>Number(r.extra.listing_id)===id).extra;
  assert.equal(row(1).district,'龙华区');
  assert.equal(row(1).district_from_community,true);
  assert.equal(row(2).district,null);
  assert.equal(row(3).district,'南山区');
  assert.equal(row(4).district,'福田区');
});
test('冲突单价保留原文但不参与挂牌均价',async()=>{
  const {summarizeCommunity,conflictingUnitPrice}=require('../lib/house-community');
  const {buildMapClusters}=await import('../web/map-model.mjs');
  const base={community_name:'示例',area_sqm:100,total_price_wan:500,unit_price:50000};
  const listings=[base,{...base,unit_price:80000}];
  assert.equal(summarizeCommunity({listings}).avgUnitPrice,50000);
  const items=listings.map(r=>({extra:{...r,unit_conflict:conflictingUnitPrice(r)}}));
  const [home]=buildMapClusters({items}).unmapped;
  assert.equal(home.avgUnitPrice,50000);
  assert.equal(home.listingUnitCount,1);
  assert.equal(home.listingCount,2);
});

test('访问限制和跳转在首个请求就停止',async()=>{
  for(const res of [{status:302},{status:200,text:()=>'<title>安全验证</title>'}]){
    await assert.rejects(fetchHtml(async(url,opts)=>{
      assert.equal(opts.redirects,0);
      return res;
    },'https://sz.esf.fang.com/chengjiao/'),/验证/);
  }
});
