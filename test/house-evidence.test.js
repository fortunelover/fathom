'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {run,buildEvidence}=require('../tools/house-evidence');

const url='https://sz.esf.fang.com/chushou/3_512284372.htm';
const row={id:51,url};
const address={addressLocality:'深圳',addressRegion:'南山',addressDistrict:'蛇口',streetAddress:'示例路'};
function page(overrides={}) {
  const p={'@type':'Product',url,sku:'512284372',address,...overrides};
  return '<script type="application/ld+json" data-testid="seo-product-schema">'+JSON.stringify(p)+'</script>';
}
function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fathom-address-'));
  const dirs=new Set(), files=new Set();
  const input=path.join(root,'listings.json'), output=path.join(root,'house-evidence.json');
  fs.writeFileSync(input,'\uFEFF'+JSON.stringify([row]));
  files.add(input); files.add(output);
  t.after(()=>{
    for (const f of files) if (fs.existsSync(f)) fs.unlinkSync(f);
    for (const dir of dirs) fs.rmdirSync(dir);
    fs.rmdirSync(root);
  });
  function put(html,time='205603',day='20261108',key='3512284372') {
    const dir=path.join(root,day);
    if (!dirs.has(dir)) { fs.mkdirSync(dir); dirs.add(dir); }
    const file=path.join(dir,time+'-detail-'+key+'.html');
    files.add(file); fs.writeFileSync(file,html);
  }
  return {root,input,output,put};
}
test('按存档时间保留最新同区证据，兼容 UTF-8 BOM，拒绝覆盖已有文件',t=>{
  const {root,input,output,put}=fixture(t);
  put(page({address:{...address,streetAddress:'示例路2号'}}),'080205','20261201');
  put(page());
  const {files,matched}=run(input,output,root);
  assert.equal(files,2); assert.equal(matched,2);
  const contents=fs.readFileSync(output,'utf8');
  assert.deepEqual(JSON.parse(contents),{rows:{51:{url,district:'南山区',address:'南山 蛇口 示例路2号',observedAt:'2026-12-01 08:02:05'}}});
  assert.throws(()=>run(input,output,root),/已存在/);
  assert.equal(fs.readFileSync(output,'utf8'),contents);
});
test('跳过损坏存档、错误编号、异地页面、原链接不符及缺失行政区，不从街道推断',t=>{
  const {root,put}=fixture(t);
  put('<script data-testid="seo-product-schema">{</script>');
  put(page(),'010101','20261108','3512284371');
  put(page({url:url+'?other=1'}),'010102');
  put(page({sku:'123'}),'010103');
  put(page({offers:{url:url+'1'}}),'010104');
  put(page({address:{...address,addressLocality:'广州'}}),'010105');
  put(page({address:{...address,addressRegion:'',addressDistrict:'南山'}}),'010106');
  put(page({address:{...address,addressRegion:'蛇口'}}),'010107');
  put(page(),'010108','20260230');
  const stats=buildEvidence([row],root);
  assert.deepEqual(stats.rows,{});
  assert.equal(stats.matched,0);
});
test('出现多个行政区时整条保留待核对，不使用更晚记录自动覆盖',t=>{
  const {root,put}=fixture(t);
  put(page());
  put(page({address:{...address,addressRegion:'罗湖区'}}),'210100');
  put(page(),'210200');
  assert.deepEqual(buildEvidence([row],root),{files:3,matched:3,conflicts:1,rows:{}});
  assert.deepEqual(buildEvidence([{...row,source_listing_id:'777'}],root).rows,{});
  assert.throws(()=>buildEvidence([row,{...row,id:52}],root),/多个编号/);
  assert.throws(()=>buildEvidence([row,{...row,url:url+'x'}],root),/多个链接/);
});
