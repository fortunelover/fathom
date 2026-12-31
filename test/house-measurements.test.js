'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { importMeasurements, readMeasurements, withMeasurement } = require('../lib/house-measurements');
const plugin = require('../plugins/house');
const proof = {
  id:'a1', url:'https://shenzhen.leyoujia.com/esf/detail/a1', area:'185.22', inner:'134.71',
  home:true, has:true, layout:'4室2厅3卫', at:'2025-09-22T01:00:00Z',
};
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'fathom-area-'));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  return dir;
}

test('详情记录预检不写入，重复运行及数值冲突均保留旧记录', t => {
  const dir = temp(t);
  assert.equal(importMeasurements(dir,[proof]).added,1);
  assert.equal(readMeasurements(dir).size,0);
  assert.equal(importMeasurements(dir,[proof],true).added,1);
  const result = importMeasurements(dir,[proof,{...proof,inner:130},{...proof,id:'wrong'},
    {...proof,blank:true},{...proof,inner:186},{...proof,removed:true},{...proof,blocked:true}],true);
  assert.deepEqual(result.held,[1,2,3,4,5,6]);
  assert.equal(result.skipped,1);
  assert.equal(readMeasurements(dir).get(proof.url).inner,134.71);
});

test('只附加同链接同建面的户型和套内，保留列表户型', t => {
  const dir = temp(t);
  importMeasurements(dir,[proof],true);
  const index = readMeasurements(dir);
  const row = {url:proof.url,area_sqm:185.22,layout:'5室2厅'};
  const enriched = withMeasurement(row,index);
  assert.equal(enriched.layout,proof.layout);
  assert.equal(enriched.layout_from_list,row.layout);
  assert.equal(enriched.inner_area_sqm,134.71);
  for (const other of [{...row,area_sqm:185.23},{...row,url:row.url+'x'}]) {
    assert.equal(withMeasurement(other,index),other);
  }
  assert.ok(plugin.fieldHints.some(h=>h.key==='inner_area_sqm'));
});

test('平台未披露时仍可以补全户型', t => {
  const dir = temp(t);
  importMeasurements(dir,[{...proof,inner:undefined,blank:true}],true);
  const row = withMeasurement({url:proof.url,area_sqm:185.22},readMeasurements(dir));
  assert.equal(row.layout,proof.layout);
  assert.equal(row.inner_area_sqm,null);
});

test('按公摊或得房率试算，结果不影响平台披露值',async () => {
  const {areaFacts} = await import('../web/model.mjs');
  const v = { area_sqm:185.22,inner_area_sqm:134.71,total_price_wan:1550 };
  const a = { inner:134.71,rate:72.73,shared:50.51,unit:Math.round(15500000/134.71) };
  assert.deepEqual(areaFacts(v),a);
  assert.deepEqual(areaFacts(v,'shared',50.51),a);
  assert.equal(areaFacts(v,'rate',80).inner,148.18);
  assert.equal(areaFacts(v,'shared',0).rate,100);
  for (const [mode,x] of [['inner',0],['inner',195],['rate',101],['rate',''],['shared',null],['shared',185.22],['shared',-1]]) {
    assert.equal(areaFacts(v,mode,x),null);
  }
  assert.deepEqual(areaFacts(v),a);
});

test('套内排序缺失值靠后，改建面后需重新核对套内',async () => {
  const {newFilters,filterRows,values} = await import('../web/model.mjs');
  const rows = [null,88,96].map(inner_area_sqm=>({extra:{area_sqm:130,inner_area_sqm,historical:false}}));
  const f = {...newFilters(),sort:'inner'};
  assert.deepEqual(filterRows(rows,f).filtered,[rows[2],rows[1],rows[0]]);
  assert.deepEqual(filterRows(rows,{...f,minInner:'90'}).filtered,[rows[2]]);
  const fields = {area_sqm:'120'};
  const saved = {...rows[2], decision:{fields}};
  assert.equal(values(saved).inner_area_sqm,null);
  fields.inner_area_sqm = '89';
  assert.equal(values(saved).inner_area_sqm,'89');
});
