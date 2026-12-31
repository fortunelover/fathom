export const compact = s => String(s || '').normalize('NFKC').toLowerCase().replace(/[\s()·]/g, '');
const aliases = {
  莱蒙水榭春天一期: '水榭春天花园一期', 莱蒙水榭春天三期: '水榭春天花园三期', 莱蒙水榭春天五期: '水榭春天花园五期',
  鸿荣源壹成中心花园6区: '壹成中心花园六区', 日出印象b区: '日出印象花园b区', 双城世纪: '双城世纪大厦',
};
export function canonicalCommunityKey(name) {
  const base = compact(name);
  if (base === '西城上筑花园') return '西城上筑';
  const phase = /^壹成中心花园([三五八九十])区$/.exec(base);
  if (phase) return '鸿荣源壹成中心花园' + ('零一二三四五六七八九十'.indexOf(phase[1])) + '区';
  return Object.hasOwn(aliases, base) ? aliases[base] : base;
}
function homeMatch(h, r) {
  const rooms = s => s?.match(/(\d+)[室房]/)?.[1];
  const a = rooms(h.layout), b = rooms(r.spec);
  const diff = +h.area_sqm > 0 && +r.area > 0 ? Math.abs(h.area_sqm - r.area) : null;
  const comparable = !!a && a === b && diff != null && diff / h.area_sqm <= .05 + Number.EPSILON;
  return { a, b, diff, comparable };
}
// Each fetch or edit replaces the reference array. Index it once per revision.
const byCommunity = new WeakMap();
export function communityReferences(item, rows) {
  const name = canonicalCommunityKey(item.extra.community_name);
  if (!name || !rows.length) return [];
  let index = byCommunity.get(rows);
  if (!index || index.length !== rows.length) {
    index = { length: rows.length, groups: new Map() };
    for (const r of rows) {
      if (r.group !== 'house') continue;
      const city = compact(r.city).replace(/市$/, '');
      if (city && city !== '深圳') continue;
      const k = canonicalCommunityKey(r.name);
      if (!index.groups.has(k)) index.groups.set(k, []);
      index.groups.get(k).push(r);
    }
    byCommunity.set(rows, index);
  }
  return index.groups.get(name) || [];
}

export function related(item, rows) {
  function compare(a, b) {
    const x = homeMatch(item.extra, a), y = homeMatch(item.extra, b);
    const rank = Number(y.comparable) - Number(x.comparable) || (x.diff ?? Infinity) - (y.diff ?? Infinity);
    if (rank) return rank;
    return (b.date || '').localeCompare(a.date || '');
  }
  return communityReferences(item, rows).slice().sort(compare);
}

// Only compare listing facts. Never derive an offer or replace a platform amount.
export function referenceDifference(item, r) {
  if (!r) return '';
  const h = item.extra;
  const { a, b, diff, comparable } = homeMatch(h, r);
  const bits = [];
  if (a && b) bits.push(a === b ? '同为' + a + '室' : '房间数不同');
  if (diff != null) bits.push(diff < .005 ? '面积相同' : '面积差 ' + Number(diff.toFixed(2)) + '㎡');
  if (comparable && r.date && r.price > 0 && h.total_price_wan > 0) {
    const seen = Date.parse(item.lastVerifiedAt?.slice(0, 10));
    const days = Math.round(Math.abs(seen - Date.parse(r.date)) / 86400000);
    if (days > 90) bits.push('日期相隔 ' + days + ' 天');
    const delta = Number((h.total_price_wan - r.price).toFixed(4));
    bits.push(delta ? '挂牌比该笔' + (delta > 0 ? '高' : '低') + Math.abs(delta) + '万' : '挂牌与该笔同价');
  }
  return bits.join(' · ');
}

const linkRe = /https?:\/\/[^\s，。；！、【】《》）"'<>]+/gi;

export function shareLink(text) {
  const urls = (text.match(linkRe) || []).map(u => u.replace(/[),.;!]+$/, ''));
  return urls.find(xhs) || urls[0] || '';
}
export function xhs(link) {
  try {
    const u = new URL(link);
    return /^https?:$/.test(u.protocol) && !u.username && !u.password && !u.port &&
      /(^|\.)(xiaohongshu\.com|xhslink\.com)$/i.test(u.hostname);
  } catch { return false; }
}

const moneyRe = /(?<![\d.])(\d+(?:\.\d+)?)\s*(万元?|[wW]|元)/g;
const areaRe = /(?<![\d.])(\d+(?:\.\d+)?)\s*(?:平方米|平米|平|m\s*2|方)/gi;
const dayRe = /(?<!\d)(2\s*0\s*\d\s*\d)\s*[-./年一]\s*(\d(?:\s*\d)?)\s*[-./月一]\s*(\d(?:\s*\d)?)(?!\d)日?/g;
const layoutRe = /\d[房室](?:\s*\d厅)?(?:\s*\d卫)?/;
const closed = /(?:成交|售出|卖出)(?:总?价(?:格)?|金额)?(?:为|是)?[\s:￥¥]*$/;
const soldAfter = /^\s*(?:已)?(?:成交|售出|卖出)(?!\s*[\d价])/;
const priceColumn = /^成交(?:价|总价|金额)/;
const excluded = /挂牌|首付|报价|指导价|单价|月供|降价|降了|贷款|原价|装修|税费|佣金|均价|起价|标价|要价|每平|每方|优惠|参考价|评估|估值|估价|租金|预估|预计|预算|起拍|定金|订金|押金|保证金|补贴|保险|金融|利息|返现/;
const numeric = /^\d+(\.\d+)?$/;

export function priceWarning(raw) {
  const line = raw.normalize('NFKC').replace(/\s+/g, '');
  if (/法拍|司法拍|拍卖|竞拍|拍下|拍得|流拍|起拍|债权|抵债|质押|典当/.test(line))
    return '拍卖或权属受限，请另行核实交易性质';
  const terms = line.replace(/(?:估值|估价|评估价|押金|定金|订金|保证金|保险费?|税费|首付|月供|报价|挂牌价?|要价|标价|指导价)[:￥¥]*\d+(?:\.\d+)?(?:万元?|元|w)/gi, '|');
  if (/可(?:再|小)?(?:谈|议|刀)|能谈|面议|报价|挂牌|要价|叫价|指导价|参考价|意向价|(?:未|没|尚未|可|能|预计|预估|意向|拟|模拟|假设)(?:成交|售出|卖出)|估值|估价|估算|估计|评估价|押金|定金|订金|保证金/.test(terms))
    return '报价、估值或意向金额，请确认实际成交价';
  return '';
}

function readPrice(s, warnings, context = s) {
  const issue = priceWarning(context);
  if (issue) { warnings.push(issue); return null; }
  const candidates = [];
  for (const m of s.matchAll(moneyRe)) {
    const before = s.slice(Math.max(0, m.index - 24), m.index);
    const after = s.slice(m.index + m[0].length);
    if (/^\s*(?:元|每|\/|平|方|m2|起|左右|以上|以下)/i.test(after)) continue;
    const marked = closed.test(before) || soldAfter.test(after);
    const label = before.split(/[,|;\d]/).at(-1);
    if (excluded.test(label) || /(?:大约|约|近|不到|超过)\s*$/.test(before)) continue;
    if (/^\s*(?:挂牌|报价|单价|首付)\s*(?:$|[,;|。])/.test(after)) continue;
    if (/(?<![mM])[\d.]\s+$/.test(before) || /[-~至到]\s*$/.test(before) || /^\s*[-~至到]\s*\d/.test(after)) continue;
    candidates.push({ marked, price: +m[1] / (m[2] === '元' ? 10000 : 1) });
  }
  if (candidates.length !== 1) {
    warnings.push(candidates.length ? '多笔金额，请拆分或核实成交价' : '请从原文确认成交价，排除挂牌和单价');
    return null;
  }
  const { marked, price } = candidates[0];
  if (!price || price > 100000 || !/^\d+(\.\d{1,4})?$/.test(String(price))) {
    warnings.push('金额异常，请检查单位和小数点');
    return null;
  }
  if (!marked) { warnings.push('未找到明确的成交标记，请确认价格性质'); return null; }
  return price;
}

function readDay(s, warnings) {
  const days = [...s.matchAll(dayRe)];
  if (!days.length) return '';
  if (days.length > 1) { warnings.push('日期不止一个，请确认成交日'); return ''; }
  const date = days[0].slice(1).map(v => v.replace(/\s/g, '').padStart(2, '0')).join('-');
  const d = new Date(date);
  if (isNaN(+d) || d.toISOString().slice(0, 10) !== date || date > new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)) {
    warnings.push('日期异常，请核对原文'); return '';
  }
  return date;
}

function header(quote) {
  const separator = ['\t', '|', '｜', ',', '，'].find(c => quote.includes(c)) || /\s+/;
  const cells = s => s.split(separator).map(v => v.normalize('NFKC').trim());
  const labels = cells(quote);
  const title = labels.findIndex(s => /^小区(?:名称|名)?$/.test(s));
  if (title < 0 || !labels.some(s => priceColumn.test(s))) return;
  return line => {
    const cols = cells(line);
    if (cols.length !== labels.length) return;
    const parts = cols.map((v, i) => {
      const label = labels[i];
      if (!v) return '';
      if (priceColumn.test(label)) {
        const unit = label.match(/万元?|元|[wW]/)?.[0] || '';
        return '成交价' + v + (numeric.test(v) ? unit : '');
      }
      if (/^成交(?:日|时间)/.test(label) || /^日期$/.test(label)) return v;
      if (/面积/.test(label)) return v + (numeric.test(v) ? '平' : '');
      if (/户型/.test(label)) return v;
      return '';
    });
    const context = cols.map((v, i) => (priceColumn.test(labels[i]) ? labels[i] : '') + v).join('|');
    return { name: cols[title], text: parts.join('|'), context, quote: quote + '\n' + line };
  };
}

function extract(quote, table) {
  const warnings = [];
  const s = (table?.text || quote).normalize('NFKC')
    .replace(/(?<=\d),(?=\d{3}(?:,|\b))/g, '')
    .replace(/(?<=\d)\s*[·.]\s*(?=\d)/g, '.')
    .replace(/(?<=[\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g, '')
    .replace(/(?<=\d)\s+(?=[室厅卫房年月日])/g, '');
  const date = readDay(s, warnings);
  const clean = s.replace(dayRe, ' ').trim();
  const measures = [...clean.matchAll(areaRe)];
  const m = measures[0];
  let area = m ? Number(m[1]) : null;
  if (measures.length > 1 || (area != null && (!area || area > 1000))) {
    area = null;
    warnings.push('面积异常，请对照原文填写');
  }
  const price = readPrice(clean, warnings, table?.context);
  const prefix = clean.replace(/^(?:\d+[、.)]\s*|[-•*|,\s]+)/, '');
  const name = table?.name ?? prefix.split(/[,|、\t]|(?:建筑)?面积|户型|成交|售出|卖出|挂牌|单价|总价|首付|报价|指导价|\d+(?:\.\d+)?\s*(?:室|房|万|w|平|方|m2|元)/i)[0]
    .replace(/^小区[: ]+/, '').replace(/[-: ]+$/, '').trim();
  const spec = clean.match(layoutRe)?.[0].replace(/\s/g, '') || '';
  return { group: 'house', quote: table?.quote || quote, name: name.trim().slice(0, 120), spec: spec.slice(0, 120), date, km: null, area, price, alert: warnings.join('。') };
}

export const saleHeader = '小区名称,户型,面积(㎡),成交日期,成交总价(万)';

// Limit file imports to the columns shown on the form. Drop unrelated columns
// before the text is displayed or saved, including owner / agent details.
export function saleTable(text) {
  const lines = text.replace(/^\uFEFF/, '').trim().split(/\r?\n/).filter(line => line.trim());
  if (lines.length < 2 || lines.length > 51) throw Error('请提供表头和 1 至 50 条成交记录');
  const sep = lines[0].includes('\t') ? '\t' : ',';
  function cells(line) {
    const fields = [];
    let value = '', quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (quoted && line[i+1] === '"') { i++; value += '"'; }
        else quoted = !quoted;
      } else if (ch === sep && !quoted) {
        fields.push(value.trim()); value = '';
      } else value += ch;
    }
    if (quoted) throw Error('请检查表格引号和换行，一行只填一笔');
    fields.push(value.trim());
    return fields;
  }
  const cols = cells(lines[0]).map(v => v.normalize('NFKC').replace(/\s/g, ''));
  const patterns = [/^小区(?:名|名称)?$/, /^户型$/, /^(?:建筑)?面积(?:\(?m2\)?|\(?平(?:方米|米)?\)?)?$/i,
    /^成交(?:日期|日|时间)$/, /^成交(?:总价|价格?|金额)\(?(?:万元?|元)\)?$/];
  const indices = patterns.map(p => {
    if (cols.filter(s => p.test(s)).length > 1) throw Error('表格中有重名或重复的成交字段');
    return cols.findIndex(s => p.test(s));
  });
  if (indices[0] < 0 || indices[2] < 0 || indices[4] < 0) throw Error('缺少小区、面积或带单位的成交总价列，请参考模板');
  const keep = indices.filter(i => i >= 0);
  return lines.map(line => {
    const fields = cells(line);
    if (fields.length !== cols.length) throw Error('表格行数值与表头列数不一致');
    return keep.map(i => {
      const v = fields[i];
      if (/[\t\n\r；;]/.test(v)) throw Error('请去掉单元格里的制表符、分号和换行');
      return i === indices[4] && /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(v) ? v.replaceAll(',', '') : v;
    }).join('\t');
  }).join('\n');
}

export function drafts(text) {
  const lines = text.replace(linkRe, '').split(/[\r\n；;]+/).map(s => s.trim()).filter(Boolean);
  const entries = [];
  let columns;
  for (const line of lines) {
    const head = header(line);
    if (head) { columns = head; continue; }
    const table = columns?.(line);
    if (!/\d/.test(line)) continue;
    const row = extract(line, table);
    if (row.area || row.price || /异常|多笔/.test(row.alert) || line.match(moneyRe) || /成\s*交.{0,6}\d/.test(line) || table) entries.push(row);
  }
  return entries.length ? entries : [{ ...extract(''), quote: lines.join('\n'), alert: '请按原文手动填写，未读到明确记录' }];
}
