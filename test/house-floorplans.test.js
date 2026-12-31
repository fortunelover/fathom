'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { readMeasurements, importMeasurements, withMeasurement } = require('../lib/house-measurements');
const spaces = [
  {name:'客厅',kind:'indoor',area:20.1}, {name:'居室',kind:'indoor',area:12.51},
  {name:'阳台',kind:'balcony',area:4.2}, {name:'入户花园',kind:'other',area:3.33}
];
test('逐间面积按类别合计，额外空间只在选中后计入试算', async () => {
  const {planFacts, selectedArea} = await import('../web/floor-plan.mjs');
  const v = {area_sqm:40,inner_area_sqm:30,floor_plan:{spaces}};
  assert.deepEqual(planFacts(v),{indoor:32.61,balcony:4.2,other:3.33,total:40.14,overGross:false,overInner:true});
  assert.equal(selectedArea(spaces,[true,true,false,false]),32.61);
  assert.equal(selectedArea(spaces,[true,true,false,true]),35.94);
  assert.equal(selectedArea(spaces,[]),0);
  assert.ok(planFacts({...v,area_sqm:31}).overGross);
  assert.equal(planFacts({...v,floor_plan:{spaces:[...spaces,spaces[0]]}}),null);
  assert.equal(v.inner_area_sqm,30);
});

test('图纸按链接、面积、户型绑定，拦截外站、重复房间与异常面积，不回写平台记录', t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fathom-plan-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const base = {id:'a',url:'https://shenzhen.leyoujia.com/esf/detail/a',layout:'2室1厅1卫',
    area:40,inner:30,home:true,has:true,at:'2024-01-01T00:00:00Z'};
  importMeasurements(dir,[base],true);
  const p={...base,spaces,image:'https://fang-community.leyoujia.com//community/a/b.jpg'};
  const data=patch=>{
    fs.writeFileSync(path.join(dir,'house-floorplans.json'),JSON.stringify([{...p,...patch}]));
    return withMeasurement({url:p.url,area_sqm:p.area},readMeasurements(dir));
  };
  assert.deepEqual(data({}).floor_plan.spaces,spaces);
  importMeasurements(dir,[{...base,at:'2025-01-01T00:00:00Z'}],true);
  assert.ok(!fs.readFileSync(path.join(dir,'house-measurements.json'),'utf8').includes('floor_plan'));
  for(const patch of [{url:p.url+'2'},{area:41},{layout:'1室1厅1卫'},{image:'https://example.com/a.jpg'},
    {spaces:[spaces[0],spaces[0]]},{spaces:[{...spaces[0],area:-1}]}]) {
    assert.equal(data(patch).floor_plan,undefined);
  }
});
test('按户型图筛选和重置',async()=>{
  const {filterRows,newFilters,activeFilters}=await import('../web/model.mjs');
  const rows=[{extra:{historical:false}},{extra:{historical:false,floor_plan:{spaces}}}];
  const f={...newFilters(),plan:'yes'};
  assert.deepEqual(filterRows(rows,f).filtered,[rows[1]]);
  assert.equal(activeFilters(f),1);
  assert.deepEqual(filterRows(rows,newFilters()).filtered,rows);
});
