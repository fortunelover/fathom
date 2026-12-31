'use strict';
// Offline replay of the Fang detail pages archived by housing/core/session.py.
// node tools/house-evidence.js <listings.json> <new-output.json> [archive-root]
const fs = require('node:fs');
const path = require('node:path');

const archive = path.resolve(__dirname, '../housing/data/raw/fang');
const listingURL = /^https?:\/\/sz\.esf\.fang\.com\/chushou\/(\d+)_(\d+)\.htm$/;
const shortRegions = new Set('南山 福田 罗湖 盐田 宝安 龙岗 龙华 坪山 光明'.split(' '));
const districts = new Set([...shortRegions].map(d=>d+'区').concat('大鹏新区','深汕特别合作区'));

function indexListings(rows) {
  if (!Array.isArray(rows)) throw new Error('挂牌文件应为 /api/listings 返回的 JSON 数组');
  const urls = new Map(), ids = new Map();
  for (const row of rows) {
    if (!row || !/^[1-9]\d*$/.test(row.id) || typeof row.url !== 'string') continue;
    const id = String(row.id);
    if (ids.has(id) && ids.get(id) !== row.url) throw new Error('同一挂牌编号对应多个链接，请检查输入文件');
    ids.set(id, row.url);
    const m = listingURL.exec(row.url);
    if (!m || (row.source && row.source !== 'fang')) continue;
    if (row.source_listing_id != null && String(row.source_listing_id) !== m[2]) continue;
    if (urls.has(row.url) && urls.get(row.url).id !== id) throw new Error('同一房天下链接对应多个编号，请检查输入文件');
    urls.set(row.url, { id, sku:m[2], fileKey:(m[1]+m[2]).slice(-12) });
  }
  return urls;
}

function product(html) {
  const tag = /<script\b[^>]*\sdata-testid=["']seo-product-schema["'][^>]*>([\s\S]*?)<\/script\s*>/i;
  const match = tag.exec(html);
  if (!match) return;
  try { return JSON.parse(match[1]); }
  catch { return; }
}

function extract(html, fileKey, indexed) {
  const p = product(html);
  if (!p || p['@type'] !== 'Product' || p.address?.addressLocality !== '深圳') return;
  const url = p.url || p.offers?.url;
  const row = indexed.get(url);
  if (!row || row.fileKey !== fileKey || (p.sku != null && String(p.sku) !== row.sku)) return;
  if (p.offers?.url && p.offers.url !== url) return;
  // Only addressRegion identifies a district. addressDistrict may name a business area.
  const {addressRegion:region, addressDistrict, streetAddress} = p.address;
  if (typeof region !== 'string' || !region) return;
  const district = shortRegions.has(region) ? region+'区' : region;
  if (!districts.has(district)) return;
  const address = [region,addressDistrict,streetAddress].filter(s=>typeof s==='string' && s).join(' ');
  return {id:row.id, url, district, address};
}

function buildEvidence(listings, root=archive) {
  const indexed = indexListings(listings);
  const rows = {}, conflicts = new Set();
  let files=0, matched=0;
  for (const day of fs.readdirSync(root,{withFileTypes:true})) {
    if (!day.isDirectory() || !/^\d{8}$/.test(day.name)) continue;
    const date = day.name.replace(/^(\d{4})(\d{2})(\d{2})$/,'$1-$2-$3');
    const stamp = new Date(date);
    if (isNaN(+stamp) || stamp.toISOString().slice(0,10)!==date) continue;
    const folder = path.join(root,day.name);
    for (const file of fs.readdirSync(folder,{withFileTypes:true})) {
      const parts = /^([01]\d|2[0-3])([0-5]\d)([0-5]\d)-detail-(\d+)\.html$/.exec(file.name);
      if (!file.isFile() || !parts) continue;
      files++;
      const hit = extract(fs.readFileSync(path.join(folder,file.name),'utf8'),parts[4],indexed);
      if (!hit) continue;
      matched++;
      const {id,...proof} = hit;
      if (conflicts.has(id)) continue;
      const observedAt = date+' '+parts.slice(1,4).join(':');
      if (rows[id] && rows[id].district !== proof.district) {
        delete rows[id];
        conflicts.add(id);
      } else if (!rows[id] || observedAt > rows[id].observedAt) {
        rows[id] = {...proof, observedAt};
      }
    }
  }
  return {rows, files, matched, conflicts:conflicts.size};
}

function run(input,output,root) {
  if (!input || !output) throw new Error('用法  node tools/house-evidence.js <listings.json> <新输出文件.json> [房天下存档根目录]');
  if (fs.existsSync(output)) throw new Error('输出文件已存在，请指定新路径');
  const listings = JSON.parse(fs.readFileSync(input,'utf8').replace(/^\uFEFF/,''));
  const stats = buildEvidence(listings,root);
  fs.writeFileSync(output,JSON.stringify({rows:stats.rows})+'\n',{flag:'wx',encoding:'utf8'});
  return stats;
}

if (require.main===module) {
  try {
    const {rows,files,matched,conflicts}=run(...process.argv.slice(2));
    console.log('读取 %d 份详情存档，匹配 %d 份，排除 %d 条行政区冲突，输出 %d 条地址证据。',
      files,matched,conflicts,Object.keys(rows).length);
  } catch (error) {
    console.error(error.message);
    process.exitCode=1;
  }
}
module.exports={run,buildEvidence};
