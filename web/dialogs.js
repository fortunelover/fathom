import { $, shell, action, esc, fullTime, options, external } from './ui.js';
import { relatedSection } from './references.js';
import { planSection, bindPlan } from './plan-view.js';
import { launchDetailSection, bindLaunchDetail } from './launch-view.js';
import { planFacts } from './floor-plan.mjs';
import { original, stages, historical, platform, shortTitle, variant, values, displayPrice, priceWan, areaFacts } from './model.mjs';

export { shell };

function fieldRows(item, comparing = false) {
  const v = values(item), a = areaFacts(v);
  const personal = item.decision?.fields?.inner_area_sqm;
  const list = v.layout_from_list;
  const conflict = !item.decision?.fields?.layout && list && /^\d+室/.test(list) &&
    list.match(/^\d+室/)[0] !== v.layout?.match(/^\d+室/)?.[0];
  return [
    ['行政区', (v.district || '待核对') + (v.district_from_archive ? '（原站存档）' : v.district_from_community ? '（按小区位置或同小区挂牌补充）' : '')],
    ['商圈', v.bizcircle], ['原站地址', v.original_address], ['附近地铁', v.metro], ['地址存档日期', v.address_seen_at?.slice(0, 10)],
    ['户型', conflict ? v.layout + '（列表写作' + list + '，待核对）' : v.layout],
    ['建筑面积', v.area_sqm && v.area_sqm + ' ㎡'],
    ['套内建筑面积', a ? a.inner + ' ㎡' + (personal ? '（手填）' : '（平台披露）') :
      v.measurement_at && !item.decision?.fields?.area_sqm ? '平台未提供' : '待核对'],
    ...(comparing && planFacts(v) ? [
      ['图上室内（约）', planFacts(v).indoor.toFixed(2) + ' ㎡'],
      ['图上阳台（约）', planFacts(v).balcony.toFixed(2) + ' ㎡']] : []),
    ...(comparing && v.launch_match ? [
      ['开盘栋座反查', v.launch_match.confidenceLabel + ' · ' + (v.launch_match.candidates || []).map(c => c.buildingName).join(' / ')],
      ['开盘原户型', v.launch_match.plan?.code],
      ['较开盘备案价', v.launch_match.priceCompare?.label]] : []),
    ['得房率', a && a.rate.toFixed(2) + '%'],
    ['分摊面积（差额）', a && a.shared.toFixed(2) + ' ㎡'],
    ['套内单价', a?.unit && a.unit.toLocaleString('zh-CN') + ' 元/㎡'],
    ['单价', v.unit_price && v.unit_price + ' 元/㎡' + (v.unit_conflict ? '（与总价和面积不符，未计入均价）' : '')],
    ['朝向', v.orientation], ['楼层', v.floor_desc], ['建成年份', v.build_year],
  ];
}

const when = item => item.lastVerifiedAt ? fullTime(item.lastVerifiedAt) : '待核对';
function facts(entries) {
  return `<dl class="facts-list">${entries.filter(([, v]) => v != null && v !== '').map(([label, v]) =>
    `<dt>${esc(label)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;
}

function calculator(v) {
  if (!(+v.area_sqm > 0)) return '';
  return `<section class="area-tools">
    <p class="caption">${v.measurement_at ? '详情核对于 ' + esc(new Date(v.measurement_at).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })) + '。' : ''}套内建筑面积含使用面积、墙体及按规则计入的阳台面积，以产权资料为准。</p>
    <details id="area-calc" ${areaFacts(v) ? '' : 'open'}>
      <summary>套内试算 · 建面 ${esc(v.area_sqm)} ㎡</summary>
      <div class="area-inputs">
        <select aria-label="试算方式"><option value="rate">按得房率 (%)</option><option value="shared">按公摊 (㎡)</option></select>
        <input aria-label="试算数值" type="number" inputmode="decimal" min="0" step="any" placeholder="输入得房率">
      </div>
      <output aria-live="polite"></output>
      <p class="caption">试算仅供比较，关闭详情后清空。</p>
    </details></section>`;
}

function bindCalculator(v) {
  const box = $('area-calc');
  if (!box) return;
  const mode = box.querySelector('select'), input = box.querySelector('input'), out = box.querySelector('output');
  mode.onchange = () => {
    input.value = out.textContent = '';
    input.placeholder = mode.value === 'rate' ? '输入得房率' : '输入公摊面积';
    input.focus();
  };
  input.oninput = () => {
    const a = areaFacts(v, mode.value, input.value);
    out.textContent = input.value === '' ? '' : a ?
      '试算套内 ' + a.inner.toFixed(2) + ' ㎡ · 得房率 ' + a.rate.toFixed(2) + '% · 公摊 ' + a.shared.toFixed(2) + ' ㎡' +
        (a.unit ? ' · 套内单价 ' + a.unit.toLocaleString('zh-CN') + ' 元/㎡' : '') :
      mode.value === 'rate' ? '得房率应大于 0 且不超过 100%。' : '公摊面积应大于等于 0 且小于建面。';
  };
}

export function detail(item, saved, preview, canSave, canCheck, references) {
  const notes = item.decision?.note || '';
  const raw = item.extra;
  const priceLabel = item.decision?.fields?.total_price_wan ? '手填价' : '挂牌价';
  const warning = item.unavailable ? fullTime(item.checkedAt) + ' 原站显示已售或下架。以下是上次采集的资料。' : '';
  const check = canCheck && saved ? action('recheck', '同步房源库', 'refresh', 'plain') : '';
  const personal = Object.entries(item.decision?.fields || {}).filter(([, v]) => v);
  const body = `<div class="detail-body">
      <section><h3>${esc(shortTitle(item))}</h3>
      ${raw.source_title ? `<p class="caption">${esc(raw.source_title)}</p>` : ''}
      <div class="detail-price"><b>${esc(displayPrice(item))}</b> ${!item.unavailable ? priceLabel : ''} ${check}</div>
      ${warning ? `<p class="warning">${esc(warning)}</p>` : ''}
      <p class="caption">${esc(platform(item))} · ${item.lastVerifiedAt ? esc(when(item)) + ' 采集' : '手动录入'}</p>
      <p class="caption sync-message" role="status"></p>
      <p class="caption">房源库记录采集时的挂牌，在售状态请到原站核实。</p>
      ${personal.length ? `<p class="manual-note">平台原价 ${esc(displayPrice(original(item)))}${raw.unit_price ? ' · ' + esc(raw.unit_price) + ' 元/㎡' : ''}<br>下方优先显示个人记录${(item.decision?.fields?.area_sqm || item.decision?.fields?.total_price_wan) ? '，单价按当前总价和面积折算' : ''}。</p>` : ''}
      ${facts(fieldRows(item))}</section>
      ${launchDetailSection(raw)}
      ${planSection(raw)}
      ${calculator(values(item))}
      ${relatedSection(item, references)}
      <section><h4>报价记录</h4>
        <div id="history"><span class="caption" role="status">正在读取记录…</span></div></section>
      ${saved ? `<section><div class="row"><h4>跟进 · ${esc(stages[item.decision?.stage] || stages.watch)}</h4>${action('edit', '编辑资料', 'edit', 'plain')}</div>
        <p class="note">${esc(notes || '还没有备注')}</p>
        ${item.decision?.verifiedAt ? `<p class="caption">${esc(fullTime(item.decision.verifiedAt))} 手动核验</p>` : ''}</section>` : ''}
    </div>`;
  const save = saved ? action('unsave', '移出候选', 'save') :
    canSave && !item.unavailable ? action('keep', '加入候选', 'save', 'primary') : '';
  shell('房源详情', body, external(item.url, '原站详情') + save, 'detail');
  bindLaunchDetail(raw);
  bindPlan(raw);
  bindCalculator(values(item));
}

export function historyList(rows) {
  if (!rows.length) return '<p class="caption">暂无报价记录</p>';
  return facts(rows.slice().reverse().map(row => [fullTime(row.at), [row.value, row.label].filter(Boolean).join(' · ')]));
}

export function editor(plugin, item) {
  const personal = item?.decision || {};
  const v = item?.extra || {};
  const fields = plugin.fieldHints.filter(h => !['listingId', 'engine_source'].includes(h.key));
  const content = `<form id="edit" data-form="edit" class="edit-form">
    <label>跟进阶段<select name="stage">${options(Object.entries(stages), personal.stage || 'watch')}</select></label>
    <label>个人备注<textarea name="note" rows="3" maxlength="1500" placeholder="记录看房时要核实的细节">${esc(personal.note)}</textarea></label>
    <div class="fields">${fields.map(({ key, label, noteKey, type }) => `<label>${esc(label)}
      <input name="field:${esc(key)}" ${type === 'number' ? 'type="number" step="any" min="0.01" inputmode="decimal"' : ''} maxlength="120" value="${esc(personal.fields?.[key])}"
        placeholder="${esc(v[key] || v[noteKey] || '未提供')}">
      </label>`).join('')}</div>
    <label class="verify"><input type="checkbox" name="verified">我已核验原帖，记录当前时间</label>
    <p class="hint">留空可恢复平台值，备注只保存在自己的清单里。</p>
    </form>`;
  shell('编辑候选', content, '<button form="edit" class="btn primary">保存</button>', 'editor', true);
}

export function compare(items, pair) {
  const shown = pair.map(id => items.find(it => it.id === id));
  const fields = shown.map(row => new Map(fieldRows(original(row), true)));
  const names = [...new Set(fields.flatMap(row => [...row.keys()]))];
  const rows = [
    ['平台挂牌价', shown.map(it => displayPrice(original(it)))],
    ['我的报价', shown.map(it => it.decision?.fields?.total_price_wan ? displayPrice(it) : null)],
    ['跟进阶段', shown.map(it => stages[it.decision?.stage] || stages.watch)],
    ...names.map(name => [name, fields.map(row => row.get(name))]),
    ['原平台', shown.map(platform)], ['采集时间', shown.map(when)],
    ['手填资料', shown.map(it => {
      const f = it.decision?.fields || {}, labels = new Map(fieldRows(it));
      const changes = [...labels].filter(([label, v]) => v && v !== new Map(fieldRows(original(it))).get(label));
      return Object.keys(f).length ? changes.map(([k, v]) => k + ' ' + v).join(' · ') : '';
    })],
    ['我的备注', shown.map(it => it.decision?.note)], ['原始链接', shown.map(it => it.url)],
  ];
  const optionsFor = items.map((it, i) => [it.id, (i + 1) + ' · ' + shortTitle(it)]);
  const headers = shown.map((item, k) => {
    const label = items.length > pair.length
      ? `<select aria-label="${k ? '右' : '左'}侧候选" data-side="${k}">${options(optionsFor.filter(([id]) => id !== pair[1 - k]), item.id)}</select>`
      : `<strong>${esc(shortTitle(item))}</strong>`;
    return `<div>${label}<span>${esc(variant(item) || platform(item))}</span></div>`;
  }).join('');
  const visible = rows.filter(([, values]) => values.some(v => v != null && v !== ''));
  const amount = shown.map(item => priceWan(original(item)));
  const diff = amount.length === 2 && amount.every(a => a != null) && shown.every(it => !it.unavailable)
    ? Math.round(Math.abs(amount[0] - amount[1]) * 10000) : 0;
  const body = `<div class="matrix" style="--columns:${pair.length}">
    <div class="compare-head">${headers}</div>
    ${diff ? `<p class="difference">平台挂牌差价 <b>${diff.toLocaleString('zh-CN')} 元</b></p>` : ''}
    ${visible.map(([label, values], index) => `<div class="metric ${index === 0 ? 'cost' : ''}">
      <h3>${label}</h3><div>${values.map(v => `<span>${label === '原始链接' ? external(v, '原站') : esc(v ?? '—')}</span>`).join('')}</div></div>`).join('')}
  </div>`;
  shell('候选对比', body, '', 'comparison');
}

export function coverage(data) {
  const recent = data.items.filter(i => !historical(i));
  const byPlatform = data.platforms.map(p => [p.label,
    recent.filter(i => i.extra.platform_id === p.value).length + ' 条近期 / ' + data.items.filter(i => i.extra.platform_id === p.value).length + ' 条累计']);
  const rows = [['最近采集', fullTime(data.observedAt)], ...byPlatform, ['近期缺少行政区', recent.filter(i => !i.extra.district).length + ' 条']];
  shell('来源和范围', `<section>${facts(rows)}<p class="hint">近期指近 7 天采到的挂牌。在售情况请到原站确认，缺行政区时可用小区名查找。</p></section>`,
    action('reload', '刷新', 'refresh', 'primary'));
}
