import { $, api, shell, action, esc, icon, external, options, toast } from './ui.js';
import { empty, pager } from './views.js';
import { shortTitle, pageOf, unitPrice } from './model.mjs';
import { project, researchRecord } from './projects.mjs';
import { compact, related, referenceDifference, drafts, shareLink, xhs, saleHeader, saleTable } from './deals.mjs';

const number = n => Number(n).toLocaleString('zh-CN');
function summary(r) {
  const details = [r.district || r.city, r.bizcircle, r.spec, r.area && r.area + '㎡'];
  return details.filter(Boolean).join(' · ') || '规格未披露';
}
function record(r, mini = false, item) {
  const diff = item ? referenceDifference(item, r) : '';
  const unit = unitPrice(r.price, r.area);
  const sub = unit ? number(unit) + ' 元/㎡' : '面积未知';
  return `<button class="ref-row${mini ? ' mini' : ''}" type="button" data-action="ref-view" data-id="${esc(r.id)}">
    <span class="ref-info"><strong>${esc(r.name)}</strong><small>${esc(summary(r))}</small></span>
    <span class="ref-from"><span>${esc(r.date || '日期未披露')}</span><small>${esc(r.source)}</small></span>
    <span class="ref-money"><strong>${esc(r.price)}<small> 万</small></strong><small>${sub}</small></span>
    ${icon('next', 17)}${diff ? `<span class="ref-diff">${esc(diff)}</span>` : ''}</button>`;
}

export function relatedSection(item, rows) {
  const found = related(item, rows);
  return `<section class="nearby"><div class="row"><h4>成交参考 · ${found.length}</h4>
    ${action('ref-from', '补一条', 'plus', 'plain')}</div>
    <p class="caption">${found.length ? '按小区名称或别名关联，请核对期数、楼栋和户型。来源披露价仅供参考。' : '尚无匹配记录，可从原帖、截图或文字补充。'}</p>
    ${found.slice(0, 4).map(r => record(r, true, item)).join('')}
    ${found.length > 4 ? action('ref-more', '查看全部 ' + found.length + ' 条', '', 'plain') : ''}</section>`;
}

const input = (name, label, value = '', attrs = '') => `<label>${label}<input name="${name}" value="${esc(value)}" ${attrs}></label>`;
const submit = (form, label) => `<button form="${form}" class="btn primary">${label}</button>`;
const field = (form, k) => form.elements.namedItem(k);
function sourceFields(v, required = true) {
  return `<div class="fields">
    ${input('source', '信息来源', v.source, (required ? 'required ' : '') + 'maxlength="120" placeholder="如小红书、深圳中原"')}
    ${input('city', '城市', v.city, 'maxlength="40" placeholder="未披露可留空"')}</div>
    ${input('url', '原文链接', v.url, 'type="url" maxlength="2000" placeholder="https://…"')}`;
}
function rowEditor(v, i) {
  return `<fieldset class="draft" data-row="${i}">
    <div class="row"><strong>第 ${i + 1} 条</strong>${!v.id ? action('ref-skip', '移除此行', 'close', 'plain') : ''}</div>
    <label>原文摘录<textarea name="quote" rows="2" maxlength="800" required>${esc(v.quote)}</textarea></label>
    ${v.alert ? `<p class="warning">${esc(v.alert)}</p>` : ''}
    <div class="fields">
      ${input('name', '小区名（含期数）', v.name, 'required maxlength="120"')}
      ${input('spec', '户型及楼层', v.spec, 'maxlength="120"')}
      ${input('price', '成交价（万元）', v.price, 'type="number" min="0.0001" step="0.0001" required')}
      ${input('area', '面积（㎡）', v.area, 'type="number" min="0.01" step="any"')}
      ${input('date', '成交日（可空）', v.date, 'type="date"')}
      ${input('note', '备注', v.note, 'maxlength="300" placeholder="如楼栋、朝向"')}
    </div></fieldset>`;
}

async function asPng(file) {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 16 * 1024 * 1024) throw new Error('请选择 16 MB 内的 PNG、JPEG 或 WebP 截图');
  const img = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 3000 / Math.max(img.width, img.height));
    const canvas = document.createElement('canvas');
    canvas.width = img.width * scale; canvas.height = img.height * scale;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  } finally { img.close(); }
}

export function referenceActions({ state, render, findListings }) {
  const box = $('modal');
  const initial = () => ({ q: '', source: '', page: 1, research: false });
  let filter = initial();
  let draft = {}, previous, ticket = 0;
  const list = () => state.references;
  const message = text => { const el = box.querySelector('.form-error'); if (el) el.textContent = text; };
  const find = id => list().find(r => r.id === id);
  async function read() {
    const request = ++ticket;
    try {
      const data = await api('references');
      if (request !== ticket) return;
      state.references = data.rows;
      state.ocr = data.ocr;
      state.refError = '';
    } catch { if (request === ticket) state.refError = '无法读取参考库，请刷新重试'; }
  }
  function paint() {
    const { q, research: onlyResearch } = filter;
    const rows = list().filter(r => r.group === 'house');
    const researched = rows.filter(researchRecord);
    const counts = new Map();
    for (const r of rows) counts.set(r.source, (counts.get(r.source) || 0) + 1);
    const src = [...counts.keys()].sort((a,b) => counts.get(b) - counts.get(a));
    const breakdown = ['深圳中原', '房天下', '小红书', '乐有家'].map(label => {
      const total = src.reduce((n,s) => n + (s.startsWith(label) ? counts.get(s) : 0), 0);
      return `<span>${label} <b>${total}</b></span>`;
    }).join('');
    if (!src.includes(filter.source)) filter.source = '';
    const source = filter.source;
    const matches = (onlyResearch ? researched : rows).filter(r => (!source || source === r.source) &&
      q.split(/\s+/).every(t => compact([r.name, r.city, r.district, r.bizcircle, r.spec, r.note, r.date, r.source].join(' ')).includes(compact(t))))
      .sort((a, b) => b.date.localeCompare(a.date));
    const slot = pageOf(matches, filter.page, 12);
    filter.page = slot.index;
    $('rail').hidden = true;
    $('rail').innerHTML = '';
    $('searchbar').innerHTML = `<div class="saved-top"><h2>${project.references} <small>${rows.length} 条</small></h2>
      ${action('reload', '刷新', 'refresh', 'plain')}</div>`;
    $('scope').innerHTML = `<div class="ref-toolbar"><div class="ref-counts" aria-label="各平台已收录的成交参考">${breakdown}</div>
      <button type="button" class="xhs-tile" data-action="ref-leyoujia">
        ${icon('plus', 20)}<span>乐有家成交<small>截图或表格导入</small></span>${icon('next', 16)}
      </button>
      <button type="button" class="xhs-tile" data-action="ref-researched" aria-pressed="${onlyResearch}">
        ${icon('book', 20)}<span>调研记录<small>${onlyResearch ? '返回全部' : '已收录 ' + researched.length + ' 条'}</small></span>${icon(onlyResearch ? 'check' : 'next', 16)}
      </button></div><div class="ref-search"><form id="search" data-reference role="search">
      ${icon('search')}<input type="search" aria-label="搜索成交参考" placeholder="搜小区、户型或日期" name="q" value="${esc(q)}">
      <button class="submit-icon" aria-label="搜索">${icon('go', 18)}</button></form>
      <select id="ref-source" aria-label="筛选来源">${options([['', '全部来源'], ...src.map(s => [s, s + ' · ' + counts.get(s)])], source)}</select></div>
      <p class="reference-hint">${icon('info', 16)}<span>${matches.length} 条${onlyResearch ? '调研' : '来源'}记录 · 请核对楼层和朝向，平台披露价未经网签核验。不同来源可能记录同一笔交易。</span></p>`;
    $('messages').innerHTML = state.refError ? `<p class="warning">${esc(state.refError)}</p>` : '';
    $('cards').innerHTML = slot.visible.length ? `<div class="ref-table">
      <div class="ref-row ref-head"><span>小区与户型</span><span>成交日 / 来源</span><span>披露价格</span></div>
      ${slot.visible.map(r => record(r)).join('')}</div>` :
      empty(rows.length ? '没有匹配的参考记录' : '收集第一条成交参考', rows.length ? '可尝试其他名称或来源。' : '支持小红书分享文字、截图和手动填写。核对后单独保存。', rows.length ? action('ref-reset', '清除条件') : action('ref-add', '导入成交参考', 'plus', 'primary'));
    $('pager').innerHTML = pager(slot.index, slot.pages);
  }
  function inspect(row, back) {
    const attrs = `data-id="${esc(row.id)}"`;
    shell('成交参考', `<article class="evidence"><h3>${esc(row.name)}</h3>
      <p class="caption">${esc(summary(row))}</p>
      <div class="detail-price"><b>${esc(row.price)} 万</b> 来源披露价</div>
      <dl class="facts-list"><dt>成交日</dt><dd>${esc(row.date || '未披露')}</dd><dt>信息来源</dt><dd>${esc(row.source)}</dd>
        ${row.file ? `<dt>截图文件名</dt><dd>${esc(row.file)}</dd>` : ''}
        ${row.area ? `<dt>折算单价</dt><dd>${number(unitPrice(row.price, row.area))} 元/㎡</dd>` : ''}
        <dt>收录日</dt><dd>${esc(new Date(row.createdAt).toLocaleDateString('zh-CN'))}</dd></dl>
      <h4>原文摘录</h4><p class="note">${esc(row.quote)}</p>
      ${row.note ? `<h4>我的备注</h4><p class="note">${esc(row.note)}</p>` : ''}
      <div class="row">${external(row.url)}${action('ref-delete', '删除记录', '', 'plain danger', attrs)}</div></article>`,
      (back ? action('ref-return', '返回挂牌', 'back') : action('ref-houses', '找关联挂牌', 'house', '', attrs)) + action('ref-edit', '编辑记录', 'edit', 'primary', attrs), 'ref-detail');
  }
  function start(item, leyoujia = false) {
    draft = { group: 'house', source: '', suggested: item ? shortTitle(item) : '' };
    if (leyoujia) Object.assign(draft, { source:'乐有家', city:'深圳', leyoujia:true });
    previous = item;
    prompt();
  }
  function prompt() {
    shell(draft.leyoujia ? '导入乐有家成交' : '导入成交参考', `<form id="ref-input" data-reference class="edit-form">
      ${draft.leyoujia ? '<p class="caption">只导入你有权查看的成交明细。截图请遮住姓名、手机号和二维码，保留小区、面积、成交日与总价。隐藏价格和挂牌价请跳过。</p>' : ''}
      <label>${draft.leyoujia ? '乐有家成交明细' : '二手房原文或分享文字'}<textarea name="text" rows="5" maxlength="30000" placeholder="一行一笔，保留小区、日期、面积和成交总价。${draft.leyoujia ? '可直接粘贴复制的表格。' : '也可粘贴小红书分享链接。'}">${esc(draft.text)}</textarea></label>
      <div class="input-actions">
        <label class="file-btn btn">${icon('plus', 17)}选截图<input type="file" id="ref-file" accept="image/png,image/jpeg,image/webp" class="sr"></label>
        <label class="file-btn btn">${icon('plus', 17)}选表格<input type="file" id="ref-table" accept=".csv,.tsv" class="sr"></label>
        ${draft.leyoujia ? '' : action('ref-link', '读取小红书链接', 'link', 'plain')}</div>
      <p class="caption">UTF-8 CSV 或 TSV，每次最多 50 条。<a download="成交参考模板.csv" href="data:text/csv;charset=utf-8,%EF%BB%BF${encodeURIComponent(saleHeader)}%0D%0A">下载空白模板</a></p>
      <p id="ocr-status" role="status" class="caption">${state.ocr ? '也可直接粘贴截图。本机识别，图片不落盘。' : '可附截图对照，本机不支持自动识别。'}${draft.leyoujia ? '' : ' 读取链接使用单独的网页来源，账号授权不包含读帖权限。'}</p>
      <img id="ref-picture" ${draft.img ? 'src="' + draft.img + '"' : 'hidden'} alt="待核对的原图">
      ${sourceFields(draft, false)}
      </form>`, action('ref-blank', '手动填写') + submit('ref-input', '提取并核对'), 'editor refs');
  }
  function review(rows) {
    if (rows.length > 50) throw new Error('每次最多 50 条，请分批导入');
    draft.rows = rows;
    shell(draft.id ? '编辑记录' : '核对成交参考', `<form data-reference id="ref-review" class="edit-form">
      ${sourceFields(draft)}
      ${draft.img ? `<details open><summary>查看原图</summary><img src="${draft.img}" alt="待核对的原图"></details>` : ''}
      ${draft.text ? `<details><summary>查看全部原文</summary><p class="note">${esc(draft.text)}</p></details>` : ''}
      <p class="caption">请核对单位、小数点与日期。挂牌、首付和议价不能当成交价。只保存保留行的摘录和填写资料。</p>
      ${rows.map((r, i) => rowEditor(r, i)).join('')}
      <label class="verify"><input type="checkbox" required name="reviewed">我已逐条核对来源、金额和单位</label>
      </form>`, (draft.id ? '' : action('ref-prompt', '返回原文')) + submit('ref-review', '确认保存'), 'editor refs');
  }
  function extract(blank = false) {
    const form = $('ref-input'), values = Object.fromEntries(new FormData(form));
    const original = values.url || shareLink(values.text);
    if (!values.source && xhs(original)) values.source = field(form, 'source').value = '小红书';
    if (!values.source && original) {
      try { values.source = field(form, 'source').value = new URL(original).hostname; } catch {}
    }
    if (!form.reportValidity()) return;
    draft = { ...draft, ...values, url: values.url || shareLink(values.text) };
    const rows = blank ? [{ group: 'house', quote: values.text.slice(0, 800) }] : drafts(values.text);
    if (!blank && !values.text.replace(shareLink(values.text), '').trim()) throw new Error('请读取链接或贴入原文，也可以手动填写');
    if (rows.length === 1 && !rows[0].name) rows[0].name = draft.suggested || '';
    review(rows);
  }
  async function tableFile(file) {
    const form = $('ref-input');
    if (!file || !form) return;
    const area = field(form, 'text');
    if (draft.img || area.value.trim()) throw Error('请先核对已填内容，或清空后再导入表格');
    if (file.size > 256 * 1024) throw Error('请分批导入，每份表格不超过 256 KB');
    const text = saleTable(await file.text());
    if (!form.isConnected || area.value.trim() || draft.img) return;
    if (text.length > area.maxLength) throw Error('表格文字过长，请拆分导入');
    area.value = text;
    $('ocr-status').textContent = '已读入表格。请提取并逐行核对，确认后才会保存。';
    message('');
  }
  async function capture(file) {
    const form = $('ref-input');
    if (!file || !form) return;
    const status = $('ocr-status'), picture = $('ref-picture');
    if (draft.img) return message('一次只核对一张截图，请先完成这批记录。');
    const button = box.querySelector('[form="ref-input"]');
    if (button.disabled) return;
    button.disabled = true;
    status.textContent = '正在处理截图…';
    message('');
    try {
      const img = await asPng(file);
      if (!form.isConnected) return;
      picture.src = img; picture.hidden = false;
      draft.img = img; draft.file = file.name;
      status.textContent = '请对照截图补充文字。';
      if (!state.ocr) return;
      const { text } = await api('references/ocr', { png: img.split(',')[1] });
      const area = field(form, 'text');
      area.value = [area.value, text].filter(Boolean).join('\n');
      status.textContent = '已追加识别结果，请特别检查小数点和分行。';
    } catch (e) { if (form.isConnected) message(e.message); }
    finally { button.disabled = false; }
  }
  async function link(btn) {
    const form = $('ref-input');
    const area = field(form, 'text'), url = field(form, 'url');
    const input = url.value || shareLink(area.value);
    if (!xhs(input)) throw new Error('请粘贴小红书原帖或分享链接');
    url.value = input;
    field(form, 'source').value = '小红书';
    btn.disabled = true; btn.textContent = '正在读取…';
    message('');
    try {
      const data = await api('resolve', { input, sources: ['xiaohongshu'] });
      const post = data.results?.find(r => r.pluginId === 'xiaohongshu')?.items?.[0];
      if (!post?.desc) throw new Error();
      area.value = [area.value.replace(input, ''), post.desc].filter(Boolean).join('\n');
    } catch { if (form.isConnected) message('未能读取笔记正文。账号绑定只确认身份，可直接贴入原文或截图。'); }
    finally { btn.disabled = false; btn.textContent = '读取小红书链接'; }
  }
  async function commit(body, button) {
    button.disabled = true;
    try {
      const data = await api('references', body);
      if (data.warnings?.length) {
        const form = $('ref-review');
        if (!form || !button.isConnected) return;
        form.querySelector('.dupe-check')?.remove();
        const warn = document.createElement('div');
        warn.className = 'dupe-check';
        warn.innerHTML = `<p class="warning">${data.warnings.map(esc).join('<br>')}</p>
          <label class="verify"><input type="checkbox" name="distinct">我已确认疑似重复的记录属于不同交易</label>`;
        form.append(warn);
        warn.scrollIntoView({block:'nearest'});
        return message('疑似重复，尚未写入。请移除重复行，或核实后勾选确认。');
      }
      ++ticket;
      state.references = data.rows;
      state.refError = '';
      if (body.rows) filter = initial();
      if (button.isConnected) box.close();
      render();
      toast(body.remove ? '已删除参考记录' : '已保存 ' + data.saved + ' 条' + (data.skipped ? '，跳过 ' + data.skipped + ' 条重复记录' : ''));
    } finally { button.disabled = false; }
  }
  async function handle(act, btn) {
    message('');
    const row = find(btn.dataset.id);
    if (act === 'ref-reset' || act === 'ref-researched') {
      const only = act === 'ref-researched' && !filter.research;
      filter = { ...initial(), research: only };
      paint();
    } else if (act === 'prev' || act === 'next') {
      filter.page += act === 'prev' ? -1 : 1; paint(); window.scrollTo(0, 0);
    } else if (act === 'ref-add') start();
    else if (act === 'ref-leyoujia') start(null, true);
    else if (act === 'ref-from') start(state.detail);
    else if (act === 'ref-more') {
      previous = state.detail;
      shell('关联记录', related(state.detail, list()).map(r => record(r, true, state.detail)).join(''), action('ref-return', '返回挂牌'));
    }
    else if (act === 'ref-return') state.returnToDetail(previous);
    else if (act === 'ref-view') {
      previous = box.open ? state.detail : null;
      inspect(row, !!previous);
    } else if (act === 'ref-houses') await findListings(row, btn);
    else if (act === 'ref-edit') { draft = { ...row }; review([row]); }
    else if (act === 'ref-delete') shell('删除参考记录', `<p>确定删除「${esc(row.name)}」的这条参考记录？</p>`,
      action('close', '取消') + action('ref-remove', '确认删除', '', 'primary', `data-id="${esc(row.id)}"`));
    else if (act === 'ref-remove') await commit({ remove: row.id }, btn);
    else if (act === 'ref-link') await link(btn);
    else if (act === 'ref-prompt') {
      const form = $('ref-review');
      for (const k of ['source', 'city', 'url']) draft[k] = field(form, k).value;
      prompt();
    }
    else if (act === 'ref-blank') extract(true);
    else if (act === 'ref-skip') {
      if (box.querySelectorAll('fieldset').length === 1) throw new Error('请至少保留一条，或返回原文');
      btn.closest('fieldset').remove();
    }
  }
  async function submitForm(form) {
    if (form.id === 'search') { filter.q = field(form, 'q').value.trim(); filter.page = 1; paint(); return; }
    if (form.id === 'ref-input') return extract();
    const rows = [...form.querySelectorAll('fieldset')].map(set => ({
      group: 'house', id: draft.id, updatedAt: draft.updatedAt, file: draft.file,
      source: field(form, 'source').value, city: field(form, 'city').value, url: field(form, 'url').value,
      ...Object.fromEntries([...set.querySelectorAll('input,textarea')].map(el => [el.name, el.value])),
    }));
    const distinct = field(form, 'distinct')?.checked === true;
    await commit({ rows, distinct, reviewed: field(form, 'reviewed').checked }, box.querySelector('[form="ref-review"]'));
  }
  box.addEventListener('close', () => { if (!box.open) { draft = {}; previous = null; } });
  box.addEventListener('paste', e => {
    if ($('ref-input') && e.clipboardData.files[0]) { e.preventDefault(); capture(e.clipboardData.files[0]); }
  });
  document.addEventListener('change', e => {
    if (e.target.id === 'ref-source') { filter.source = e.target.value; filter.page = 1; paint(); }
    if (e.target.id === 'ref-file') capture(e.target.files[0]);
    if (e.target.id === 'ref-table') {
      tableFile(e.target.files[0]).catch(e => message(e.message));
      e.target.value = '';
    }
  });
  return { read, paint, inspectRow: row => inspect(row, false), filterTo: q => { filter = { ...initial(), q: String(q || '').trim() }; }, startFromText: text => { start(); field($('ref-input'), 'text').value = text; }, handle: (act, btn) => handle(act, btn).catch(e => message(e.message)), submit: f => submitForm(f).catch(e => message(e.message)) };
}
