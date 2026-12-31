'use strict';
// One local-only instance with its own configuration, references and candidates.
const fs=require('node:fs');
const path=require('node:path');
const net=require('node:net');
const { setTimeout: delay }=require('node:timers/promises');
const { execFile }=require('node:child_process');
const dir=path.resolve(__dirname,'../.review');
const origin='http://127.0.0.1:13023';

function parseArgs(args) {
  let engine,openBrowser=false;
  for (const arg of args) {
    if (arg==='--open') { openBrowser=true;continue; }
    if (arg==='--house') continue;
    if (arg.startsWith('-')) throw Error('未知启动参数，请使用 --open 或 --house');
    if (engine) throw Error('只能指定一个房源引擎地址');
    let base;
    try { base=new URL(arg); } catch {}
    if (!base || !['http:','https:'].includes(base.protocol) || base.username || base.password)
      throw Error('请填写房源引擎的 HTTP 地址');
    engine=base.origin;
  }
  return {url:origin+'/#house',openBrowser,engine};
}

function initialize(file,data) {
  const target=path.join(dir,file);
  if (!fs.existsSync(target)) fs.writeFileSync(target,JSON.stringify(data,null,2),{flag:'wx'});
}
function start(engine) {
  fs.mkdirSync(dir,{recursive:true});
  initialize('config.json',{server:{port:13023},ai:{enabled:false}});
  if (engine) initialize('plugin-config.json',{house:{base:engine}});
  Object.assign(process.env,{FATHOM_DATA:dir,FATHOM_UI:'listings',FATHOM_HOST:'127.0.0.1',PORT:'13023'});
  require('../server.js');
}

async function running(request=fetch) {
  try {
    const response=await request(origin+'/',{redirect:'error',signal:AbortSignal.timeout(4000)});
    if (response.ok && /<script\b[^>]*\bsrc=["']\/?web\/app\.js(?:\?[^"']*)?["']/i.test(await response.text())) return true;
  } catch (error) {
    if (error.cause?.code==='ECONNREFUSED') return false;
  }
  // A slow or unrelated service may already own the port. Never launch another writer.
  throw Error('无法确认 13023 端口的本机服务，请检查预览窗口后重试');
}

// Serialize concurrent cold starts. The OS releases the Windows pipe when its owner exits.
function acquire() {
  const windows=process.platform==='win32';
  const name='fathom-preview-start-13023';
  if (!windows) fs.mkdirSync(dir,{recursive:true});
  return new Promise((resolve,reject)=>{
    const lock=net.createServer(socket=>socket.destroy());
    lock.once('error',err=>{
      if (err.code==='EADDRINUSE' || (windows && err.code==='EACCES')) return resolve(null);
      reject(err);
    });
    lock.listen(windows?'\\\\.\\pipe\\'+name:path.join(dir,name+'.sock'),()=>resolve(()=>lock.close()));
  });
}

function open(url) {
  if (process.platform==='win32') execFile('explorer.exe',[url],{windowsHide:true},()=>{});
}

async function main(args,io={running,acquire,start,delay,open,log:console.log,now:Date.now}) {
  const {url,openBrowser,engine}=parseArgs(args);
  if (!await io.running()) {
    const release=await io.acquire();
    try {
      if (release && !await io.running()) io.start(engine);
      const deadline=io.now()+8000;
      while (!await io.running()) {
        if (io.now()>=deadline) throw Error('本地预览启动超时，请检查服务窗口');
        await io.delay(125);
      }
    } finally {
      release?.();
    }
  }
  io.log('Fathom  '+url);
  if (openBrowser) io.open(url);
}

module.exports={parseArgs,main,running};
if (require.main===module) main(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1;});
