import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const origin='http://127.0.0.1:13023';
export async function main(args, request=fetch) {
  let file,apply;
  if (args[0]==='house') {
    [,file,apply]=args;
    if (args.length>3) throw Error('用法：node tools/market-import.mjs [house] 调研.json [--apply]');
  } else {
    [file,apply]=args;
    if (args.length>2) throw Error('用法：node tools/market-import.mjs [house] 调研.json [--apply]');
  }
  if (!file || file==='car' || (apply!==undefined && apply!=='--apply'))
    throw Error('用法：node tools/market-import.mjs [house] 调研.json [--apply]');
  const data=fs.readFileSync(file==='-'?0:file,'utf8').replace(/^\uFEFF/,'');
  let rows;
  try {rows=JSON.parse(data);} catch {throw Error('请提供 UTF-8 编码的 JSON 数组');}
  if (!Array.isArray(rows) || !rows.length || rows.length>50) throw Error('每次提交 1 至 50 条记录');
  return submitMarket(rows,apply==='--apply',request);
}

export async function submitMarket(rows,apply=false,request=fetch) {
  const response=await request(origin+'/api/market/review',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
    headers:{'Content-Type':'application/json',Origin:origin},
    body:JSON.stringify({group:'house',rows,apply}),
  });
  const result=await response.json();
  if (!response.ok || result.ok!==true || result.group!=='house')
    throw Error(result.error || '未能核对该批次，请检查本机预览版本');
  return result;
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(result=>console.log(JSON.stringify(result,null,2))).catch(error=>{
    console.error(error.cause?.code==='ECONNREFUSED'?'请先打开看房的本机预览。':error.message);
    process.exitCode=1;
  });
}
