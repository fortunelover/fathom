// Offline review only. No network requests, file access, clock reads or writes to the reference store.
import { isIP } from 'node:net';
import { priceWarning } from '../web/deals.mjs';

const fields = new Set(['group','kind','dateBasis','verified','name','city','spec','date','area','km',
  'price','quote','source','url','extraUrls','note','file']);
const xhs = /(?:^|\.)(?:xiaohongshu\.com|xhslink\.com)$/i;
const sensitive = /(?:authorization|bearer|cookie|password|passwd|access[_-]?token|refresh[_-]?token|xsec[_-]?token|api[_-]?key|app[_-]?secret|client[_-]?secret|session(?:id)?|token|secret|密钥|口令|密码)\s*["']?\s*(?:[=:：]|\s+\S)|(?:xhs_[ar]t_|xhs_dc_|sk-[a-z0-9_-]{16,}|-----BEGIN .*PRIVATE KEY-----)|\beyJ[\w-]+\.[\w-]+\.[\w-]+/i;
const unsafeKey = /(?:secret|password|passwd|key$|cookie|token|session|signature|authorization|credential|^auth$|^sid$|^sign$|^sig$|^jwt$)/i;
const label = s => String(s??'').normalize('NFKC').toLowerCase().replace(/[\s()·]/g,'');
const blank = v => v==null || v==='';
class Issue extends Error {}
function check(ok,message) { if (!ok) throw new Issue(message); }

function plain(value) {
  return value && typeof value==='object' && [Object.prototype,null].includes(Object.getPrototypeOf(value));
}
function text(value,limit=120) {
  if (value==null) return '';
  check(typeof value==='string' && value.length<=limit,'文本字段格式或长度异常');
  check(!/[\0-\x08\x0b\x0c\x0e-\x1f\x7f\u200b-\u200f\u202a-\u202e\ufeff]/.test(value),'文本含隐藏字符');
  check(!sensitive.test(value.normalize('NFKC')),'疑似登录凭据或密钥，请先移除');
  check(!/https?:\/\/|(?:xhslink|xiaohongshu)\.com\//i.test(value),'请将原文和交叉来源链接单独放入 url 或 extraUrls');
  return value.trim();
}

function publicLink(raw) {
  check(typeof raw==='string' && raw.length<=2000 && /^https?:\/\/[^/]/i.test(raw) &&
    !/[\s\\<>"'\x00-\x1f]/.test(raw),'需要可追溯的 HTTP(S) 公开链接');
  let u;
  try { u=new URL(raw); } catch { throw new Issue('来源链接格式有误'); }
  const host=u.hostname.replace(/\.$/,'');
  check(!u.username && !u.password && !u.port && !isIP(host) && host.includes('.') &&
    host.split('.').every(s=>/^[a-z0-9-]+$/i.test(s)) &&
    !/(?:^|\.)(localhost|local|internal|lan|home|home\.arpa|localdomain|intranet|invalid)$/i.test(host),
    '请使用不含凭证的公开域名链接');
  u.hostname=host;
  if (xhs.test(host)) {
    u.search=''; u.hash='';
    check(u.pathname.split('/').filter(Boolean).length>0,'小红书来源缺笔记路径');
  }
  let decoded;
  try { decoded=decodeURIComponent(u.href); } catch { throw new Issue('来源链接编码无效'); }
  check(!/[\u0000-\u001f\u007f]|%[a-f\d]{2}/i.test(decoded) && !sensitive.test(decoded.normalize('NFKC')) &&
    ![...u.searchParams.keys()].some(k=>unsafeKey.test(k)) &&
    !/[?&#](?:sign|sig|key|auth|jwt|sid)=|https?:\/\/[^/]*@/i.test(decoded),'来源链接疑似携带凭据或密钥');
  check(u.href.length<=2000,'来源链接过长');
  return u.href;
}

function amount(v,title,min,max) {
  check((typeof v==='number' || typeof v==='string') && /^\d{1,8}(?:\.\d{1,4})?$/.test(String(v)) &&
    Number(v)>=min && Number(v)<=max,title+'数值或单位异常');
  return Number(v);
}
function validDay(s) {
  if (typeof s!=='string' || !/^20\d\d-\d\d-\d\d$/.test(s)) return false;
  const d=new Date(s);
  return Number.isFinite(+d) && d.toISOString().slice(0,10)===s;
}
// A comma following ㎡ (NFKC "m2") or an ISO date separates fields, not thousands.
const normalized = s => s.normalize('NFKC').replace(/(?<![\w./-])\d{1,3}(?:,\d{3})+(?!\d)/g,n=>n.replaceAll(',',''));
const periods = /(?<!\d)(20\d\d)[年./-](\d{1,2})(?!\d)月?/g;
const days = /(?<!\d)(20\d\d)[年./-](\d{1,2})[月./-](\d{1,2})(?!\d)日?/g;
const pad = s => s.padStart(2,'0');
function monthOf(s) {
  // Research batches carry a separate review month. It cannot fill or override a sale period.
  const evidence=normalized(s).replace(/[〔【[(][^〔〕【】\[\]()\n]{0,50}调研[^〔〕【】\[\]()\n]{0,20}[〕】\])]/g,'');
  const m=evidence.matchAll(periods).next().value;
  return m ? m[1]+'-'+pad(m[2]) : '';
}
function verifyDate(r,basis,today) {
  check(['exact','period','unknown'].includes(basis),'请明确成交日期依据');
  const quote=normalized(r.quote);
  const dates=[...quote.matchAll(days)].filter(m=>!/(?:发帖|发布|抓取|挂牌|采集|更新|登记|上牌|出厂|文章)(?:日[期]?|时间|于)?\s*[:为]?\s*$/.test(quote.slice(0,m.index)));
  if (basis==='exact') {
    check(validDay(r.date) && r.date<=today,'成交日期无效或晚于今天');
    check(dates.length===1 && [dates[0][1],pad(dates[0][2]),pad(dates[0][3])].join('-')===r.date,
      '原文需明确唯一且相符的成交日，不能使用发帖或采集日');
  } else {
    check(!r.date,'时段或日期未披露时需留空 date');
    check(!dates.length,'原文含完整日期，请核对是否为成交日');
    const period=monthOf(r.quote+' '+r.note);
    if (basis==='period') check(period && validDay(period+'-01') && period<=today.slice(0,7),
      '请在摘录或备注注明有效成交年月，不能推算具体日期');
  }
}

const sale = /成交|签约|售出|卖出|卖了|买入|购入|买到|入手|买下|到手价/;
const approximate = /(?:(?<!签)约(?:莫|价)?|大概|估计|近|不到|超过|低于|高于|大致|差不多|不满|上下|[~到至<>≈-])\s*(?:成交(?:总?价)?|售出|买入)?\s*(?:为|合|是)?\s*[:¥]?\s*$/;
const disallowed = /法拍|司法(?:拍卖|处置)|拍卖|起拍|竞拍|拍下|落槌|出租|租金/;
const nonSale = /未成交|没(?:有)?成交|尚未卖出|未售出|待成交|拟成交|假设|估计|预估|预计|估算|预测|预算|参考价|意向价|报价|评估价|指导价|要价|挂牌|原价|标价|首付|月供|押金|保证金|定金|订金|补贴|贷款价|贷款金额|优惠|分期|金融|特价|利息|税费|中介费|佣金|降价|单价|均价|每平/;
function verifyPrice(r) {
  const q=normalized(r.quote);
  const warning=priceWarning([q,r.spec,r.note].join('|'));
  check(!warning,warning);
  check(!disallowed.test(q+' '+r.source+' '+r.spec+' '+r.note),'法拍或租赁不能作为普通二手成交');
  const values=[];
  for (const m of q.matchAll(/(?<![\d.])(\d+(?:\.\d+)?)\s*(万元?|[wW]|元)/g)) {
    const before=q.slice(0,m.index).trimEnd();
    const after=q.slice(m.index+m[0].length).trimStart();
    if (/^(?:[/每平]|元?每|m2|左右|起|以上|以下|上下|多|余|出头|附近|[+~到至-])/i.test(after)) continue;
    if (approximate.test(before)) continue;
    const head=before.split(/[,。;|、\n]|(?:万元?|元|[wW])\s*/).at(-1);
    const tail=after.split(/[,。;|、\n]/)[0];
    const marked=sale.test(head) || /^(?:已|最终|实际)?(?:成交|签约|售出|卖出|买入|购入|入手)/.test(tail);
    if (nonSale.test(head) || /^(?:挂牌|首付|押金|定金|月供|特价|金融|未成交|报价)/.test(tail)) continue;
    if (!sale.test(head) && nonSale.test(before.split(/[。;\n]/).at(-1))) continue;
    values.push({marked,price:Number(m[1])/(m[2]==='元'?10000:1)});
  }
  const unambiguous=sale.test(q) && !nonSale.test(q) && !/取消|不实|撤销|是否|待核|拟售|[?？]/.test(q);
  check(values.length===1 && (values[0].marked || unambiguous) && values[0].price===r.price,
    '原文须有唯一且与填写值相符的成交总价及单位，请排除挂牌、首付、特价或估算');
}

function verifyMeasures(r) {
  const q=normalized(r.quote);
  const measures=[...q.matchAll(/(?<![\d.])(\d+(?:\.\d+)?)\s*(?:平方米|平米|平|m\s*2|方)/gi)];
  check(measures.length===1 && Number(measures[0][1])===r.area,'原文面积缺失、冲突或与填写值不符');
}

function prepare(input,today) {
  check(plain(input) && Object.keys(input).every(k=>fields.has(k)),'存在未知字段或记录格式有误');
  check(input.verified===true,'尚未逐条核对原文和金额');
  check((input.group===undefined || input.group==='house') && input.kind==='reported-sale',
    '仅支持二手房成交记录');
  check(blank(input.km),'房源记录不能填写里程字段');
  const r={
    group:'house',name:text(input.name),city:text(input.city,40),date:text(input.date),
    price:amount(input.price,'成交价（万元）',1,100000),
    area:amount(input.area,'面积（㎡）',1,1000),
    km:null,
    spec:text(input.spec),note:text(input.note,300),source:text(input.source),
    url:publicLink(input.url),file:text(input.file,240),quote:text(input.quote,800),
  };
  check(r.name && r.source && r.quote,'缺少名称、来源或原文摘录');
  check(!/[\\/:]/.test(r.file),'截图仅可提供文件名');
  check(!/小红书/i.test(r.source) || xhs.test(new URL(r.url).hostname),'小红书来源应使用小红书笔记链接');
  if (r.source==='深圳中原地产') {
    check(new URL(r.url).hostname==='sz.centanet.com','中原成交需提供深圳中原原文链接');
    check(r.price/r.area>=1 && r.price/r.area<=30,'中原披露单价超出 1 至 30 万元/㎡，请人工复核原文');
    const location=r.note.match(/^(宝安|福田|南山|罗湖|龙华|龙岗|盐田|光明|坪山|大鹏) · ([^。\n]{1,32})。/);
    if (location) {
      r.district=location[1]==='大鹏'?'大鹏新区':location[1]+'区';
      r.bizcircle=location[2];
      if (r.name==='金茂府' && r.district==='龙华区' && r.bizcircle==='上塘') r.name='龙华金茂府';
    }
  }
  if (r.source.startsWith('房天下') && new URL(r.url).hostname==='sz.esf.fang.com') {
    const location=r.quote.match(/(宝安区|福田区|南山区|罗湖区|龙华区|龙岗区|盐田区|光明区|坪山区|大鹏新区)-([^\s，。]{1,32})\s/);
    if (location) [,r.district,r.bizcircle]=location;
  }
  verifyDate(r,input.dateBasis,today);
  verifyMeasures(r);
  verifyPrice(r);
  const extra=input.extraUrls===undefined?[]:input.extraUrls;
  check(Array.isArray(extra) && extra.length<=3,'交叉来源最多三个');
  const links=[...new Set(Array.from(extra,publicLink))].filter(url=>url!==r.url);
  const tags=[input.dateBasis==='period'?'仅披露成交年月':input.dateBasis==='unknown'?'成交日未披露':''];
  r.note=[...tags,r.note,...links.map(u=>'交叉核对 '+u)].filter(Boolean).join('\n');
  check(r.note.length<=300,'交叉链接和备注共计超过 300 字，请精简');
  return r;
}

const digits='零一二三四五六七八九';
function numeral(n) {
  if (n==='两') return '2';
  if (!n.includes('十')) return String(digits.indexOf(n));
  const [tens,ones]=n.split('十');
  return String((tens ? digits.indexOf(tens) : 1)*10+(ones ? digits.indexOf(ones):0));
}
function canonical(s) {
  return label(s).replace(/([一二三四五六七八九]?十[一二三四五六七八九]?|[一二三四五六七八九两])(?=期|区|栋|座|室|房)/g,numeral)
    .replace(/第(?=\d+[期区])/g,'').replace(/(\d+)房/g,'$1室').replace(/([高低中])楼层/g,'$1层');
}
function houseName(name) {
  return canonical(name)
    .replace(/^(莱蒙)?水榭春天(花园)?/,'水榭春天')
    .replace(/^(鸿荣源)?壹成中心(花园)?/,'壹成中心')
    .replace(/^日出印象花园/,'日出印象')
    .replace(/^双城世纪大厦$/,'双城世纪')
    .replace(/^西城上筑花园$/,'西城上筑')
    .replace(/([a-z]区)(\d+期)$/,'$2$1');
}

function linkKey(raw) {
  if (!raw) return '';
  try {
    const u=new URL(raw);
    if (xhs.test(u.hostname)) {
      const noteId=u.pathname.match(/^\/(?:explore|discovery\/item)\/([\w-]+)\/?$/)?.[1];
      if (noteId && u.hostname.endsWith('xiaohongshu.com')) return 'xhs/'+noteId;
      u.search=''; u.hash='';
    }
    for (const k of [...u.searchParams.keys()]) if (/^utm_|^spm$/i.test(k)) u.searchParams.delete(k);
    return u.href;
  } catch { return ''; }
}

function signature(r) {
  const name=houseName(r.name);
  const note=String(r.note??'');
  const url=linkKey(r.url);
  return {
    name, base:name.replace(/(?:\d+期|[a-z\d]+区)+$/g,''),
    city:label(r.city).replace(/市$/,''), spec:canonical(r.spec),
    date:r.date||'', month:validDay(r.date)?r.date.slice(0,7):monthOf((r.quote||'')+' '+note),
    price:+r.price, size:+r.area,
    url, links:new Set([...note.matchAll(/^交叉核对 (https?:\/\/\S+)$/gm)].map(m=>linkKey(m[1]))),
  };
}
function different(a,b,pattern) {
  const l=a.match(pattern)?.[0], r=b.match(pattern)?.[0];
  return Boolean(l && r && l!==r);
}

function compare(a,b) {
  if (a.city && b.city && a.city!==b.city) return;
  if (a.name!==b.name && (different(a.name,b.name,/\d+期/) || different(a.name,b.name,/[a-z\d]+区/))) return;
  if (a.date && b.date) {
    if (Math.abs(Date.parse(a.date)-Date.parse(b.date))>7*86400000) return;
  } else if (a.month && b.month && a.month!==b.month) return;
  const sameLink=!!a.url && (a.url===b.url || b.links.has(a.url) || a.links.has(b.url));
  const sameFacts=a.price===b.price && a.size===b.size;
  if (sameLink && sameFacts && a.name===b.name && a.date===b.date && a.month===b.month &&
      a.spec===b.spec && a.city===b.city) return 'same';
  const distinctions=[/\d+期/,/[a-z\d]+区/,/\d+室/,/[a-z\d]+栋/,/[高低中]层/];
  if (distinctions.some(pattern=>different(a.spec,b.spec,pattern))) return;
  const daysKnown=a.date && b.date;
  const closePrice=Math.abs(a.price-b.price)<=Math.max(1,Math.max(a.price,b.price)*0.01);
  const closeSize=a.size!=null && b.size!=null &&
    Math.abs(a.size-b.size)<=Math.max(0.5,Math.max(a.size,b.size)*0.005);
  if (sameFacts && (a.size!=null || sameLink || daysKnown || (a.spec && a.spec===b.spec))) return 'possible';
  const matchingPeriod=(!a.date || !b.date) && a.month && a.month===b.month;
  if (closePrice && closeSize && (sameLink || daysKnown || matchingPeriod || a.price===b.price || a.size===b.size)) return 'possible';
  if (sameLink && a.date && a.date===b.date && (a.price===b.price || (closeSize && a.spec===b.spec))) return 'possible';
}

// Manual evidence may be a screenshot without a URL. Warn before counting
// the same reported sale twice, while allowing a human to distinguish units.
export function manualWarnings(rows, existing) {
  const known=new Map(), warnings=[];
  function put(row) {
    const entry=signature(row);
    if (!known.has(entry.base)) known.set(entry.base,[]);
    known.get(entry.base).push({row,entry});
    return entry;
  }
  for (const row of existing) if (row.group==='house') put(row);
  for (const [i,row] of rows.entries()) {
    const entry=put(row);
    const hit=known.get(entry.base).find(({row:other,entry:prev})=>
      other!==row && (!row.id || row.id!==other.id) && compare(entry,prev)==='possible');
    if (hit) warnings.push('第 '+(i+1)+' 条与「'+hit.row.name+'」'+(hit.row.date||'日期未披露')+
      ' '+hit.row.price+' 万（'+hit.row.source+'）可能是同一笔成交');
  }
  return warnings;
}

export function reviewMarket({group='house',rows,existing=[],today}) {
  if (group!=='house' || !Array.isArray(rows) || !Array.isArray(existing) || !validDay(today))
    throw new TypeError('需要 house 类型、调研数组、原库数组和 YYYY-MM-DD 格式的当天日期');
  const accepted=[], skipped=[], flagged=[];
  const byName=new Map();
  function remember(entry) {
    if (!byName.has(entry.base)) byName.set(entry.base,[]);
    byName.get(entry.base).push(entry);
  }
  for (const r of existing) {
    if (r?.group==='house' && r.name && r.price>0) remember(signature(r));
  }
  for (const [index,input] of rows.entries()) {
    let row;
    try { row=prepare(input,today); }
    catch (error) {
      if (!(error instanceof Issue)) throw error;
      flagged.push({index,reason:error.message});
      continue;
    }
    const entry=signature(row);
    let duplicate;
    for (const prev of byName.get(entry.base) || []) {
      const result=compare(entry,prev);
      if (result) duplicate=result;
      if (result==='same') break;
    }
    if (duplicate==='same') skipped.push({index,reason:'相同来源和成交事实已收录'});
    else if (duplicate) flagged.push({index,reason:'疑似重复成交，请核对来源、日期、规格和金额'});
    else {
      accepted.push(row);
      remember(entry);
    }
  }
  return {accepted,skipped,flagged};
}
