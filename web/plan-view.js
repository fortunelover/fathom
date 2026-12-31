import { esc, external } from './ui.js';
import { planFacts, selectedArea } from './floor-plan.mjs';

const metric = (label, area) => `<div><span>${label}</span><b>${area.toFixed(2)} ㎡</b></div>`;

export function planSection(v) {
  const p = planFacts(v);
  if (!p) return '';
  const {spaces, image, at} = v.floor_plan;
  const warning = p.overGross ? '图上室内合计已超过挂牌建面。请先核实配图、改造范围和测绘报告。'
    : p.overInner ? '图上室内合计超过平台套内，请核查原始户型和现状是否一致。' : '';
  const rows = spaces.map(s => `<label>
      <input type="checkbox" ${s.kind === 'indoor' ? 'checked' : ''}>
      <span>${esc(s.name)}</span><b>${s.area.toFixed(2)}</b></label>`).join('');
  return `<section class="plan-box" id="floor-plan">
    <h4>户型图测算 <small>按图上标注加总 · 约值</small></h4>
    <div class="plan-metrics">${metric('室内',p.indoor)}${metric('阳台',p.balcony)}
      ${p.other ? metric('其他空间',p.other) : ''}${metric('全部标注',p.total)}</div>
    ${warning ? '<p class="warning">' + warning + '</p>' : ''}
    <p class="caption">室内含图上标注的过道、厨卫等，阳台和入户花园单列。图上面积和套内建筑面积口径不同，差值不能认定为赠送。</p>
    <details><summary>查看户型图与逐间明细 · ${spaces.length} 处</summary>
      <a href="${esc(image)}" target="_blank" rel="noopener noreferrer"><img data-original="${esc(image)}" referrerpolicy="no-referrer" alt="原站户型图，点击查看大图"></a>
      <div class="row"><span class="caption">乐有家 · ${esc(new Date(at).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'}))}</span>${external(image,'查看原图')}</div>
      <p class="caption">勾选想纳入比较的空间（㎡）。默认只算室内，选择仅本次有效。</p>
      <div class="plan-rooms">${rows}</div>
      <output aria-live="polite"></output>
      <p class="caption">看房时请核对房产分户图、测绘报告和现场净尺寸，尤其是阳台、入户花园和改造房间。</p>
    </details></section>`;
}

export function bindPlan(v) {
  const box = document.getElementById('floor-plan');
  if (!box) return;
  const details = box.querySelector('details'), image = box.querySelector('img');
  details.ontoggle = () => {
    if (details.open && !image.hasAttribute('src')) image.src = image.dataset.original;
  };
  const checkboxes = [...box.querySelectorAll('input')];
  const refresh = () => {
    const area = selectedArea(v.floor_plan.spaces, checkboxes.map(c=>c.checked));
    box.querySelector('output').textContent = '所选空间合计约 ' + area.toFixed(2) + ' ㎡';
  };
  box.addEventListener('change',refresh);
  refresh();
}
