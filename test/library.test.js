'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openLibrary, itemId } = require('../lib/library');
const { itemActions } = require('../lib/items-api');

const url = 'https://example.test/used/123';
const entry = { source:'listed', kind:'card', url };
const id = itemId(entry.source, url);
function snapshot(price, time = '2026-03-05T04:30:00Z') {
  return { ...entry, lastVerifiedAt:time, extra:{ price }, media:[{url:'https://example.test/photo'}] };
}
function setup(t, overrides={}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fathom-test-'));
  const file = path.join(dir,'items.json');
  t.after(() => {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(dir);
  });
  const write = (target, rows) => fs.writeFileSync(target,JSON.stringify(rows));
  const plugin = { id:entry.source, observationKey:'price', fieldHints:[{ key:'price' }],
    prepareCollect:async ()=>snapshot('5万'), ...overrides };
  const library = openLibrary(file,write);
  const api = itemActions({ library, pluginById:name=>name===plugin.id ? plugin : null, pluginEnabled:()=>true,
    pluginConfig:()=>({}), makeFetcher:()=>null, afterSave:()=>{} });
  return { api, file, plugin, library, persisted:()=>openLibrary(file,write).find(id) };
}

test('同一挂牌重复收藏只占一行，更新平台价时保留备注、手填值、照片与首次收藏时间', async t=>{
  const { api, library, persisted, plugin } = setup(t);
  const result = await api.collect({items:[entry,entry],starred:true});
  assert.deepEqual(result.added,[id]);
  assert.deepEqual(result.skipped,[id]);
  const first = persisted();
  await api.change(id,'decision',{note:'核对保养',fields:{price:'4万',fake:'x'},verified:true});
  const media = first.media.map(m=>({...m,local:'media/1.jpg'}));
  library.update(id,{media});
  plugin.recheck = async()=>snapshot('4.8万','2026-03-07T04:30:00Z');
  for (let i=0;i<2;i++) await api.change(id,'recheck',{});
  const row = persisted();
  assert.equal(row.starred,true);
  assert.equal(row.collectedAt,first.collectedAt);
  assert.deepEqual(row.decision.fields,{price:'4万'});
  assert.equal(row.decision.note,'核对保养');
  assert.ok(row.decision.verifiedAt);
  assert.deepEqual(row.media,media);
  assert.equal(row.extra.price,'4.8万');
  assert.deepEqual(row.observations.map(r=>r.value),['5万','4.8万']);
  await api.collect({items:[entry]}); // earlier response arrives late
  assert.equal(persisted().extra.price,'4.8万');
  await api.change(id,'star',{starred:false});
  assert.deepEqual(api.list(new URLSearchParams('starred=1')),[]);
  assert.equal(api.list(new URLSearchParams()).length,1);
  assert.equal(persisted().decision.note,'核对保养');
});

test('在核对请求等待时编辑或移出候选，响应到达后保留最新决定', async t=>{
  let done;
  const { api, persisted } = setup(t,{recheck:()=>new Promise(resolve=>{done=resolve;})});
  await api.collect({items:[entry],starred:true});
  const pending = api.change(id,'recheck',{});
  await api.change(id,'decision',{note:'已看过'});
  await api.change(id,'star',{starred:false});
  done(snapshot('4.7万'));
  await pending;
  const row=persisted();
  assert.equal(row.extra.price,'4.7万');
  assert.equal(row.starred,false);
  assert.equal(row.decision.note,'已看过');
});

test('超时、编号变化均保留原记录，只有原站明确下架才写入状态，再次出现恢复展示', async t=>{
  const {api, plugin, persisted}=setup(t);
  await api.collect({items:[entry]});
  const first=persisted();
  plugin.recheck=async()=>{throw new Error('暂时超时');};
  await assert.rejects(api.change(id,'recheck',{}),/暂时超时/);
  plugin.recheck=async()=>({...snapshot('3万'),url:url+'9'});
  await assert.rejects(api.change(id,'recheck',{}),/无法匹配/);
  assert.deepEqual(persisted(),first);
  plugin.recheck=async()=>{throw Object.assign(new Error('已售'),{code:'LISTING_UNAVAILABLE'});};
  await api.change(id,'recheck',{});
  await api.change(id,'recheck',{});
  assert.equal(persisted().unavailable,true);
  assert.equal(persisted().lastVerifiedAt,first.lastVerifiedAt);
  const at=new Date(Date.now()+1000).toISOString();
  plugin.recheck=async()=>snapshot('5万',at);
  await api.change(id,'recheck',{});
  const next=persisted();
  assert.equal(!!next.unavailable,false);
  assert.deepEqual(next.observations.map(r=>r.unavailable),[false,true,false]);
});

test('批量收录全部通过校验再写库，写入失败或库损坏时不会以空库覆盖', async t=>{
  const {api,library,file,plugin} = setup(t);
  await assert.rejects(api.collect({items:[entry,{...entry,source:'disabled'}]}),/已停用/);
  assert.equal(library.all().length,0);
  assert.ok(!fs.existsSync(file));
  const failing=openLibrary(file,()=>{throw new Error('磁盘满');});
  assert.throws(()=>failing.merge([{plugin,input:snapshot('5万')}],true),/磁盘满/);
  assert.equal(failing.all().length,0);
  fs.writeFileSync(file,'[{"id":');
  assert.throws(()=>openLibrary(file,()=>{}),SyntaxError);
  assert.equal(fs.readFileSync(file,'utf8'),'[{"id":');
});

test('其他平台手动收录须主动确认，保留原帖，不能伪造自动核对时间', async t=>{
  const mockManual = {
    id: entry.source,
    name: '测试手动来源',
    manualEntry: true,
    canHandle: () => false,
    normalizeManualURL(u, verified) {
      if (!verified) throw new Error('该平台暂不支持自动核对，请勾选已核验');
      return u.href;
    },
  };
  const {api,library}=setup(t,mockManual);
  const body={source:entry.source,url,title:'手动房源',fields:{price:'3万'}};
  await assert.rejects(api.candidate(body),/已核验/);
  await assert.rejects(api.candidate({...body,url:'javascript:void(0)',verified:true}),/HTTP/);
  await api.candidate({...body,verified:true});
  const manual=library.find(id);
  assert.equal(manual.lastVerifiedAt,null);
  assert.ok(manual.decision.verifiedAt);
  assert.equal(manual.decision.fields.price,'3万');
  assert.equal(manual.url,url);
  assert.equal(manual.starred,true);
});
