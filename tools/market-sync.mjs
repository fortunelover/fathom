import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { importMarket } from '../lib/market-import.mjs';
import { submitMarket } from './market-import.mjs';
import { collectCentanet } from '../lib/centanet.mjs';

const usage = '用法 node tools/market-sync.mjs (centanet | fang --community 小区 | --input 候选.json) [--pages N] [--report 结果.json] [--apply]';
export function options(args) {
  const argv = [...args];
  const source = argv.shift();
  if (!['centanet','fang','--input'].includes(source)) throw Error(usage);
  const value = () => {
    const v = argv.shift();
    if (!v || v.startsWith('--')) throw Error(usage);
    return v;
  };
  const opts = { source, apply:false };
  if (source === '--input') opts.input = value();
  while (argv.length) {
    const k = argv.shift();
    if (k === '--apply' && !opts.apply) opts.apply = true;
    else if (k === '--report' && !opts.report) opts.report = value();
    else if (k === '--community' && source === 'fang' && !opts.community) opts.community = value();
    else if (k === '--pages' && !opts.pages && !opts.input) {
      opts.pages = Number(value());
      if (!Number.isInteger(opts.pages) || opts.pages < 1 || opts.pages > 500) throw Error(usage);
    } else throw Error(usage);
  }
  if (source === 'fang' && !opts.community) throw Error(usage);
  return opts;
}

// Run the same review across the entire input first, even when two matches fall
// on opposite sides of the service's 50-row batch boundary.
export async function syncRows(rows, { existing, apply=false, submit=submitMarket, now=Date.now() }) {
  if (!Array.isArray(rows) || !Array.isArray(existing)) throw Error('需要候选数组和当前参考库');
  const result = { reviewed:rows.length, accepted:0, saved:0, skipped:[], flagged:[], apply };
  const known = existing.slice();
  const pending = [];
  const record = (review, indices) => {
    for (const key of ['flagged','skipped']) {
      for (const { index, reason } of review[key]) result[key].push({ index:indices[index], reason });
    }
  };
  const store = { list:()=>known, change:({rows})=>{ known.push(...rows); return {saved:0,skipped:0}; } };
  for (let offset=0; offset<rows.length; offset+=50) {
    const batch = rows.slice(offset,offset+50);
    const review = importMarket({rows:batch,apply:true},store,now);
    const reject = new Set([...review.flagged,...review.skipped].map(i=>i.index));
    const indices = batch.map((_,i)=>offset+i);
    record(review,indices);
    const pass = indices.filter((_,i)=>!reject.has(i));
    if (pass.length) pending.push(pass);
  }
  const ready = [];
  for (const indices of pending) {
    const preview = await submit(indices.map(i=>rows[i]),false);
    record(preview,indices);
    const reject = new Set([...preview.flagged,...preview.skipped].map(i=>i.index));
    const pass = indices.filter((_,i)=>!reject.has(i));
    if (preview.apply || pass.length!==preview.accepted.length) throw Error('服务核对结果不一致，终止写入');
    result.accepted+=pass.length;
    if (pass.length) ready.push(pass);
  }
  if (apply) {
    for (const indices of ready) {
      try {
        const saved = await submit(indices.map(i=>rows[i]),true);
        record(saved,indices);
        result.saved+=saved.saved;
        result.storeDuplicates=(result.storeDuplicates||0)+saved.storeDuplicates;
      } catch (e) {
        throw Error('导入中断，已确认写入 '+result.saved+' 条。可用同一输入重试并去重。'+e.message);
      }
    }
  }
  return result;
}

export async function main(args) {
  const opts=options(args);
  if (opts.report && fs.existsSync(opts.report)) throw Error('结果文件已存在，请另选文件名');
  const response=await fetch('http://127.0.0.1:13023/api/references',{redirect:'error',signal:AbortSignal.timeout(15000)});
  if (!response.ok) throw Error('无法读取本地参考库');
  const {rows:existing}=await response.json();
  let rows;
  const pages=[];
  if (opts.input) {
    const input=JSON.parse(fs.readFileSync(opts.input,'utf8').replace(/^\uFEFF/,''));
    // Reuse the exact public snapshot reviewed in a previous run. Recheck all
    // fields and duplicates against today's store, ignoring saved decisions.
    rows=Array.isArray(input)?input:input?.rows;
    if (!Array.isArray(rows)) throw Error('请输入候选数组或包含 rows 的公开成交采集报告');
  } else {
    const {fetchPage,collectFang}=await import('../lib/public-sales.mjs');
    const collect=opts.source==='centanet'?collectCentanet:collectFang;
    rows=await collect({fetchPage,community:opts.community,maxPages:opts.pages,onProgress:p=>{
      pages.push(p);
      console.error(JSON.stringify(p));
    }});
  }
  const result=await syncRows(rows,{existing,apply:opts.apply});
  // Do not copy unvalidated input (potentially private text or URLs) to reports.
  if (opts.report) fs.writeFileSync(opts.report,JSON.stringify({...result,pages,...(!opts.input?{rows}:{})},null,2),{flag:'wx'});
  const counts = { ...result, skipped:result.skipped.length, flagged:result.flagged.length,
    stopped:pages.some(p=>p.stopped), pages:pages.length };
  console.log(JSON.stringify(counts));
  if (counts.stopped) process.exitCode=2;
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).catch(e=>{ console.error(e.cause?.code==='ECONNREFUSED'?'请先启动本机预览。':e.message); process.exitCode=1; });
