'use strict';
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');

// A reference is a claim in a source, never a listing or a verified transaction.
function clean(row) {
  if (!row || (row.group!==undefined && row.group!=='house')) throw new Error('仅支持二手房成交参考');
  const text = (key, max=120) => {
    const value=row[key] ?? '';
    if (typeof value!=='string' && !(['price','area'].includes(key) && typeof value==='number'))
      throw new Error('字段格式有误，请检查原文和金额');
    const s = String(value).trim();
    if (s.length>max) throw new Error('字段过长，请精简内容');
    return s;
  };
  const number = (key,label,optional=false) => {
    const s = text(key);
    if (!s && optional) return null;
    if (!/^\d{1,8}(\.\d{1,4})?$/.test(s) || (+s===0 && key!=='km')) throw new Error(label+'格式有误');
    return +s;
  };
  const name = text('name'), city=text('city',40), note=text('note',300), quote=text('quote',800);
  const date=text('date'), source=text('source'), file=text('file',240);
  if (!name || !source || !quote) throw new Error('请补全名称、信息来源和原文摘录');
  if (date) {
    const day = new Date(date);
    const today = new Date(Date.now()+8*3600000).toISOString().slice(0,10);
    if (!/^\d{4}-\d\d-\d\d$/.test(date) || isNaN(+day) || day.toISOString().slice(0,10)!==date || date>today)
      throw new Error('请填写有效成交日期，未披露可留空');
  }
  let url=text('url',2000);
  if (url) {
    let parsed;
    try { parsed = new URL(url); } catch { throw new Error('原文链接无效'); }
    if (!['http:','https:'].includes(parsed.protocol) || parsed.username || parsed.password)
      throw new Error('请使用不含账号密码的网页链接');
    url=parsed.href;
  }
  return { group:'house', name, city, date, price:number('price','成交价'),
    area:number('area','面积',true), km:null,
    ...(row.district ? {district:text('district',40)} : {}),
    ...(row.bizcircle ? {bizcircle:text('bizcircle',40)} : {}),
    spec:text('spec'), note, source, url, file, quote };
}

function identity(r) {
  // Normalize display labels, preserving the case of URL path and query identifiers.
  const label=s=>String(s ?? '').normalize('NFKC').replace(/\s+/g,'').toLowerCase();
  let sourceKey=r.url || label(r.source);
  if (r.url) {
    const url=new URL(r.url);
    if (/(^|\.)(xiaohongshu\.com|xhslink\.com)$/.test(url.hostname)) sourceKey=url.origin+url.pathname;
  }
  return JSON.stringify([r.group,label(r.name),label(r.city),r.date,r.price,r.area,r.km,label(r.spec),sourceKey]);
}

function references(file, write) {
  let rows=[];
  try {
    rows=JSON.parse(fs.readFileSync(file,'utf8'));
    if (!Array.isArray(rows)) throw new Error('参考库格式错误，请检查文件');
  } catch (error) { if (error.code!=='ENOENT') throw error; }
  function change(body, checkDuplicates) {
    let next=rows.slice(), skipped=0, saved=0;
    if (body?.remove) {
      next=next.filter(row=>row.id!==body.remove);
      if (next.length===rows.length) throw new Error('该记录已移除，请刷新');
    } else {
      if (body?.reviewed!==true) throw new Error('请先逐条核对来源和金额');
      if (!Array.isArray(body.rows) || !body.rows.length || body.rows.length>50)
        throw new Error('每次请核对 1 至 50 条');
      const seen=new Set(rows.map(identity));
      const candidates=[];
      const now = new Date().toISOString();
      const batch=[];
      for (const input of body.rows) {
        const fields=clean(input);
        const key=identity(fields);
        if (input.id) {
          const i=next.findIndex(row=>row.id===input.id);
          if (i<0 || body.rows.length!==1 || next[i].updatedAt!==input.updatedAt) throw new Error('资料有变化，请刷新后再编辑');
          if (seen.has(key) && key!==identity(next[i])) throw new Error('该来源已有相同记录');
          // updatedAt doubles as the optimistic version, including rapid same-tick edits.
          const updatedAt=now>next[i].updatedAt ? now : new Date(Date.parse(next[i].updatedAt)+1).toISOString();
          next[i]={...next[i],...fields,updatedAt};
          candidates.push(next[i]);
        } else {
          if (seen.has(key)) { skipped++; continue; }
          seen.add(key);
          batch.push({...fields,id:randomUUID(),createdAt:now,updatedAt:now});
          candidates.push(batch.at(-1));
        }
        saved++;
      }
      if (checkDuplicates && body.distinct!==true) {
        const warnings=checkDuplicates(candidates,rows);
        if (warnings.length) return {warnings,saved:0,skipped:0};
      }
      next=batch.concat(next);
    }
    if (saved || body.remove) { write(file,next); rows=next; }
    return {rows,saved,skipped};
  }
  return { list:()=>rows, change };
}
module.exports={references};
