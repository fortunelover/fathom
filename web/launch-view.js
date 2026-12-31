import { $, api, action, esc, icon, external, toast } from './ui.js';
import { shell } from './dialogs.js';

const fmtPrice = n => Number(n) > 0 ? Math.round(Number(n)).toLocaleString('zh-CN') + ' 元/㎡' : '—';

export function launchCardBrief(m) {
  if (!m) return '';
  const names = (m.candidates || []).map(c => c.buildingName.replace(/（[^）]+）/g, ''));
  const bText = names.length === 1
    ? names[0] + (m.candidates[0].unitCols?.length ? ' · ' + m.candidates[0].unitCols.join('/') + '列' : '')
    : names.length > 1
      ? names.slice(0, 2).join(' / ') + (names.length > 2 ? ` 等${names.length}栋` : '')
      : (m.plan?.code || '开盘匹配');
  const delta = m.priceCompare ? (m.priceCompare.diffPct <= -1 ? ` · 较备案 ${m.priceCompare.diffPct}%`
    : m.priceCompare.diffPct >= 1 ? ` · 较备案 +${m.priceCompare.diffPct}%` : '') : '';
  return `<span class="launch-brief launch-conf-${esc(m.confidence)}" title="${esc(m.confidenceLabel + ' · ' + (m.plan?.code || ''))}">
    <b>${esc(m.confidenceLabel)}</b><span>${esc(bText)}${esc(delta)}</span></span>`;
}

export function launchCommunityPanel(archive, filter) {
  if (!archive) return '';
  const activeB = filter?.building || '';
  const activeP = filter?.launchPlan || '';
  const metaBits = [
    archive.filingName && archive.filingName !== archive.name ? '备案名：' + archive.filingName : '',
    archive.launchDate ? archive.launchDate + ' ' + (archive.saleType || '开盘') : '',
    archive.filingAvgPrice ? '开盘均价约 ' + Math.round(archive.filingAvgPrice).toLocaleString('zh-CN') + ' 元/㎡' : '',
    archive.filingCount ? `已导入 ${archive.filingCount} 条一房一价分户` : '公开楼栋户型库',
  ].filter(Boolean);

  const bChips = `<button type="button" class="launch-chip" data-action="launch-building" data-id="" aria-pressed="${!activeB}">
      <span>全部栋座</span><small>${archive.matchedListingCount}套</small></button>` +
    (archive.buildings || []).map(b => `<button type="button" class="launch-chip" data-action="launch-building" data-id="${esc(b.id)}" aria-pressed="${activeB === b.id}" title="${esc(b.position || b.name)}">
      <span>${esc(b.name)}</span>
      <small>${b.floors ? b.floors + '层 · ' : ''}${b.matchedCount}套</small>
    </button>`).join('');

  const pChips = (archive.plans || []).map(p => `<button type="button" class="launch-chip plan-chip" data-action="launch-plan" data-id="${esc(p.id)}" aria-pressed="${activeP === p.id}">
      <span>${esc(p.code)}</span><small>${p.matchedCount}套</small></button>`).join('');

  const selectedBuilding = activeB ? (archive.buildings || []).find(b => b.id === activeB) : null;
  const selectedPlan = activeP ? (archive.plans || []).find(p => p.id === activeP) : null;
  const focusNote = selectedBuilding
    ? `<p class="launch-focus-note"><strong>${esc(selectedBuilding.name)}</strong>：${esc([selectedBuilding.floors && selectedBuilding.floors + '层', selectedBuilding.elevator, selectedBuilding.ceilingHeight && '层高' + selectedBuilding.ceilingHeight, selectedBuilding.position].filter(Boolean).join(' · '))}</p>`
    : selectedPlan
      ? `<p class="launch-focus-note"><strong>${esc(selectedPlan.code)}</strong>（${esc(selectedPlan.layout || '')}）：${esc(selectedPlan.features)}${selectedPlan.giftNote ? ' ' + esc(selectedPlan.giftNote) : ''}</p>`
      : '';

  return `<section class="launch-panel" aria-label="${esc(archive.name)} 开盘栋座与户型反查">
    <div class="launch-head">
      <div>
        <div class="launch-title-row">
          <span class="launch-tag">开盘反查</span>
          <h3>${esc(archive.name)} · 栋座与开盘户型</h3>
        </div>
        <p class="launch-meta">${esc(metaBits.join(' · '))}</p>
      </div>
      <div class="launch-actions">
        ${action('launch-import-open', archive.filingCount ? '补充一房一价' : '导入一房一价表', 'plus', 'plain', `data-name="${esc(archive.name)}"`)}
      </div>
    </div>
    <div class="launch-group">
      <span class="launch-group-label">${archive.tierGrouped ? '按楼层梯队反选' : '按栋座反选'}</span>
      <div class="launch-chips">${bChips}</div>
    </div>
    ${pChips ? `<div class="launch-group">
      <span class="launch-group-label">按开盘户型反选</span>
      <div class="launch-chips">${pChips}</div>
    </div>` : ''}
    ${focusNote}
    ${archive.sourceNote ? `<p class="launch-note">${esc(archive.sourceNote)}</p>` : ''}
  </section>`;
}

export function launchDetailSection(v) {
  const m = v?.launch_match;
  if (!m) return '';
  const priceBox = m.priceCompare ? `<div class="launch-price-box ${m.priceCompare.diffPct <= -1 ? 'down' : m.priceCompare.diffPct >= 1 ? 'up' : ''}">
    <span>现挂牌 vs 当年开盘备案</span>
    <strong>${esc(m.priceCompare.label)}</strong>
    <small>当年开盘参考 ${fmtPrice(m.priceCompare.filingUnitMin)}${m.priceCompare.filingUnitMax !== m.priceCompare.filingUnitMin ? '–' + fmtPrice(m.priceCompare.filingUnitMax) : ''}${m.priceCompare.filingEstTotalWan ? '（折合总价约 ' + m.priceCompare.filingEstTotalWan + ' 万）' : ''}</small>
  </div>` : '';

  const candCards = (m.candidates || []).map(c => {
    const specs = [
      c.floors && `总高约 ${c.floors} 层`,
      c.elevator,
      c.ceilingHeight && `层高 ${c.ceilingHeight}`,
      c.unitCols?.length && `房号列：${c.unitCols.join(' / ')}`,
      c.filingInnerAvg && `备案套内约 ${c.filingInnerAvg} ㎡`,
      c.filingRangeWan && `备案总价 ${c.filingRangeWan[0]}–${c.filingRangeWan[1]} 万`,
    ].filter(Boolean).join(' · ');
    return `<div class="launch-cand">
      <div class="launch-cand-top">
        <strong>${esc(c.buildingName)}</strong>
        ${c.exactUnitsCount ? `<em>${c.exactUnitsCount} 套精确候选</em>` : ''}
      </div>
      ${specs ? `<div class="launch-cand-specs">${esc(specs)}</div>` : ''}
      ${c.sampleUnits?.length ? `<div class="launch-cand-units">参考房号：${esc(c.sampleUnits.join('、'))}${c.exactUnitsCount > c.sampleUnits.length ? ' 等' : ''}</div>` : ''}
      ${c.position ? `<div class="launch-cand-pos">${esc(c.position)}</div>` : ''}
      ${c.reasons?.length ? `<ul class="launch-reasons">${c.reasons.map(r => `<li>${esc(r)}</li>`).join('')}</ul>` : ''}
    </div>`;
  }).join('');

  const plan = m.plan;
  const compareHint = plan?.image && v.floor_plan?.image
    ? (plan.image === v.floor_plan.image
        ? '上方「户型图测算」已展示本户型同源图，可对照逐间面积核验拓展空间。'
        : '可与上方本套挂牌户型图对照，排查改造或配图差异。')
    : '';
  const planPreview = plan?.image ? `<details class="launch-plan-preview">
    <summary>查看开盘同面积段参考户型图 · ${esc(plan.code)}</summary>
    <a href="${esc(plan.image)}" target="_blank" rel="noopener noreferrer">
      <img data-launch-img="${esc(plan.image)}" referrerpolicy="no-referrer" alt="${esc(plan.code)}参考户型图">
    </a>
    <div class="row"><span class="caption">${esc(plan.imageSource || '开盘参考户型图')}</span>${external(plan.image, '查看原图')}</div>
    ${compareHint ? `<p class="caption">${esc(compareHint)}</p>` : ''}
  </details>` : '';

  return `<section class="launch-box" id="launch-match">
    <div class="row">
      <h4>开盘户型 & 栋座反查 <span class="launch-pill launch-conf-${esc(m.confidence)}">${esc(m.confidenceLabel)}</span></h4>
      ${action('launch-import-open', m.mode === 'filing' ? '更新一房一价' : '导入一房一价', 'plus', 'plain', `data-name="${esc(m.communityName)}"`)}
    </div>
    <p class="caption">${esc([m.filingName && '备案名：' + m.filingName, m.launchDate && m.launchDate + ' ' + (m.saleType || '开盘'), m.mode === 'filing' ? `已基于 ${m.filingCount} 条分户备案表反查` : '基于公开楼栋户型分布反查'].filter(Boolean).join(' · '))}</p>
    ${plan ? `<div class="launch-plan-summary">
      <div><span>匹配开盘户型</span><b>${esc(plan.code)}</b><small>${esc(plan.layout || '')}</small></div>
      ${plan.features ? `<p>${esc(plan.features)}</p>` : ''}
      ${plan.giftNote ? `<p class="launch-gift">${esc(plan.giftNote)}</p>` : ''}
    </div>` : ''}
    ${m.roomDiffNote ? `<p class="warning">${esc(m.roomDiffNote)}</p>` : ''}
    ${priceBox}
    <div class="launch-cands">${candCards}</div>
    ${planPreview}
    ${m.sourceNote ? `<p class="caption">${esc(m.sourceNote)}</p>` : ''}
  </section>`;
}

export function bindLaunchDetail(v) {
  const box = document.getElementById('launch-match');
  if (!box) return;
  const details = box.querySelector('details.launch-plan-preview');
  const img = box.querySelector('img[data-launch-img]');
  if (details && img) {
    details.ontoggle = () => {
      if (details.open && !img.hasAttribute('src')) img.src = img.dataset.launchImg;
    };
  }
}

const SAMPLE_FILING_TSV = [
  '栋座\t房号\t总层数\t建筑面积\t套内面积\t备案单价\t备案总价(万)\t朝向',
  '1栋C座（祥府）\t2801\t45\t185.22\t134.71\t103800\t1922.58\t南北',
  '1栋C座（祥府）\t2802\t45\t184.83\t134.42\t102900\t1901.90\t南北',
  '3栋B座（吉府）\t2203\t42\t123.98\t90.91\t94500\t1171.61\t西南',
  '3栋A座（逸府）\t1801\t39\t156.67\t114.52\t99200\t1554.17\t南北',
  '1栋A座（尊府）\t3201\t43\t248.47\t181.20\t118500\t2944.37\t南北',
].join('\n');

export function openLaunchImportDialog(presetName = '', archives = [], onSaved = null) {
  const names = [...new Set([presetName, ...(archives || []).map(a => a.name)].filter(Boolean))];
  const datalist = names.length ? `<datalist id="launch-comm-list">${names.map(n => `<option value="${esc(n)}"></option>`).join('')}</datalist>` : '';
  const body = `<form id="launch-import-form" class="edit-form launch-import-form">
    <label>小区名称
      <input name="communityName" list="launch-comm-list" required maxlength="60" value="${esc(presetName || names[0] || '')}" placeholder="如：龙华金茂府、鸿荣源壹成中心花园6区">
      ${datalist}
    </label>
    <p class="caption">支持直接从 Excel、WPS 或深圳市房地产信息平台（<code>fdc.zjj.sz.gov.cn</code>）复制粘贴「一房一价」表格（CSV / 制表符 / JSON），自动识别栋座、房号、建面、套内、备案单价/总价。</p>
    <div class="launch-import-tools">
      <label class="btn plain file-pick">${icon('plus', 15)}选择 CSV/TSV/JSON 文件<input type="file" id="launch-file-input" accept=".csv,.tsv,.txt,.json" hidden></label>
      <button type="button" class="btn plain" id="launch-fill-sample">填入示例格式</button>
    </div>
    <label>一房一价分户数据
      <textarea name="text" id="launch-import-text" rows="8" placeholder="栋座,房号,总层数,建筑面积,套内面积,备案单价,备案总价(万),朝向&#10;1栋C座,2801,45,185.22,134.71,103800,1922.58,南北"></textarea>
    </label>
    <label class="verify"><input type="checkbox" name="replace">覆盖该小区已导入的旧分户表（不勾选则按栋座+房号合并去重）</label>
    <div id="launch-import-preview" class="launch-preview-box" hidden></div>
  </form>`;
  shell('导入一房一价备案表', body,
    `<button type="button" class="btn" id="launch-btn-preview">预检解析</button>
     <button type="button" class="btn primary" id="launch-btn-apply" disabled>确认入库</button>`,
    'launch-import-modal');

  const form = $('launch-import-form');
  const textarea = $('launch-import-text');
  const previewEl = $('launch-import-preview');
  const btnPreview = $('launch-btn-preview');
  const btnApply = $('launch-btn-apply');
  const fileInput = $('launch-file-input');

  $('launch-fill-sample')?.addEventListener('click', () => {
    if (!form.communityName.value.trim()) form.communityName.value = '龙华金茂府';
    textarea.value = SAMPLE_FILING_TSV;
    btnApply.disabled = true;
    previewEl.hidden = true;
  });

  fileInput?.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    textarea.value = await file.text();
    btnApply.disabled = true;
    previewEl.hidden = true;
    toast(`已载入 ${file.name}，请点击「预检解析」`);
  });

  textarea?.addEventListener('input', () => { btnApply.disabled = true; });

  async function run(apply) {
    const communityName = form.communityName.value.trim();
    const text = textarea.value.trim();
    const replace = form.replace.checked;
    if (!communityName) { toast('请先填写小区名称'); return; }
    if (!text) { toast('请先粘贴或选择一房一价数据'); return; }
    btnPreview.disabled = true;
    btnApply.disabled = true;
    try {
      const res = await api('house/launch/import', { communityName, text, replace, apply });
      const sampleRows = (res.sample || []).map(r =>
        `<tr><td>${esc(r.building)}</td><td>${esc(r.unit || '—')}</td><td>${r.area}㎡</td><td>${r.innerArea ? r.innerArea + '㎡' : '—'}</td><td>${r.filingUnitPrice ? r.filingUnitPrice.toLocaleString('zh-CN') : '—'}</td><td>${r.filingTotalWan ? r.filingTotalWan + '万' : '—'}</td></tr>`
      ).join('');
      previewEl.hidden = false;
      previewEl.innerHTML = `<p class="launch-preview-stat">
        <strong>${apply ? '已成功入库' : '预检通过'}</strong>：共解析 <b>${res.parsed}</b> 套（新增 ${res.added} / 更新 ${res.updated} / 跳过 ${res.skipped}），覆盖 <b>${res.buildings.length}</b> 个栋座（${esc(res.buildings.slice(0, 6).join('、'))}${res.buildings.length > 6 ? ' 等' : ''}），建面 ${res.areaRange[0]}–${res.areaRange[1]}㎡${res.filingAvgPrice ? '，均价约 ' + res.filingAvgPrice.toLocaleString('zh-CN') + ' 元/㎡' : ''}。
      </p>
      ${res.errorCount ? `<p class="warning">有 ${res.errorCount} 行格式异常已跳过：${esc(res.errors.slice(0, 2).join('；'))}</p>` : ''}
      ${sampleRows ? `<div class="launch-table-wrap"><table><thead><tr><th>栋座</th><th>房号</th><th>建面</th><th>套内</th><th>备案单价</th><th>备案总价</th></tr></thead><tbody>${sampleRows}</tbody></table></div>` : ''}`;
      if (apply) {
        toast(`已为「${res.community}」入库 ${res.totalFilings} 条一房一价分户记录`);
        if (typeof onSaved === 'function') await onSaved(res.community);
        $('modal')?.close();
      } else {
        btnApply.disabled = false;
      }
    } catch (e) {
      previewEl.hidden = false;
      previewEl.innerHTML = `<p class="warning">${esc(e.message)}</p>`;
      btnApply.disabled = true;
    } finally {
      btnPreview.disabled = false;
    }
  }

  btnPreview?.addEventListener('click', () => run(false));
  btnApply?.addEventListener('click', () => run(true));
}
