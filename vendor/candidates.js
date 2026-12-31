'use strict';

const candidateState = {
  results: [], querySubmitted: false, query: new URLSearchParams(), group: '', selected: new Set(),
};

function renderCandidateTools() {
  const panel = $('candidateTools');
  const results = $('candidateResults');
  const browse = viewDef().sources && viewPlugins().find((plugin) => plugin.enabled && plugin.browseFields?.length);
  const manual = viewDef().sources && viewPlugins().find((plugin) => plugin.enabled && plugin.manualEntry);
  const visible = !S.demo && !S.adminOpen;
  panel.hidden = !visible || (!browse && !manual);
  results.hidden = !visible || !browse || !candidateState.querySubmitted;
  const mode = panel.hidden ? '' : (browse || manual).id;
  if (panel.dataset.mode === mode) return;
  panel.dataset.mode = mode;
  if (browse && !panel.hidden) {
    panel.innerHTML = '<form id="browseForm" class="candidate-form" data-source="' + esc(browse.id) + '">' +
      browse.browseFields.map((field) => '<label>' + esc(field.label) + '<input name="' + esc(field.name) +
        '" type="' + (field.type === 'number' ? 'number' : 'text') + '" ' +
        (field.type === 'number' ? 'min="0.01" step="any" ' : '') +
        'value="' + esc(candidateState.query.get(field.name)) + '" placeholder="' + esc(field.placeholder || '') + '"></label>').join('') +
      '<button class="btn primary" type="submit">筛选房源</button></form>';
  } else if (manual && !panel.hidden) {
    panel.innerHTML = '<button class="btn primary" data-manual="' + esc(manual.id) + '">手动加入候选</button>' +
      '<span>可在顶部粘贴车源链接解析，也可直接填写已核对的资料。</span>';
  } else {
    panel.replaceChildren();
  }
}

function verification(item) {
  const verified = item.decision?.verifiedAt;
  if (verified) return '手动核验 ' + verified.replace('T', ' ').slice(0, 16);
  if (item.lastVerifiedAt) return '来源最后采到 ' + item.lastVerifiedAt.replace('T', ' ').slice(0, 16);
  return '待核验';
}

function candidateSource(item) {
  return item.sourceLabel || item.author || pluginName(item.source);
}

function originalLink(item) {
  if (!/^https?:\/\//i.test(item.url || '')) return '';
  return '<a class="btn sm" href="' + esc(item.url) + '" target="_blank" rel="noopener noreferrer">原链接 ↗</a>';
}

function historyButton(item, location) {
  const plugin = S.plugins.find((source) => source.id === item.source);
  const ref = item.extra?.listing_id;
  return plugin?.hasHistory && ref != null ? '<button class="btn sm" data-history="' + esc(ref) +
    '" data-source="' + esc(item.source) + '" data-location="' + location + '">调价记录</button>' : '';
}

async function browseCandidates(form) {
  const results = $('candidateResults');
  const submit = form.querySelector('button[type="submit"]');
  const query = new URLSearchParams(new FormData(form));
  candidateState.query = query;
  candidateState.querySubmitted = true;
  candidateState.results = [];
  results.hidden = false;
  results.innerHTML = '<p role="status">正在查询房源…</p>';
  submit.disabled = true;
  try {
    const { rows } = await api('/api/plugins/' + encodeURIComponent(form.dataset.source) + '/browse?' + query);
    candidateState.results = rows;
    results.innerHTML = '<div class="candidate-heading"><b>筛选结果</b><span>' +
      (rows.length === 60 ? '显示前 60 条' : '共 ' + rows.length + ' 条') + '</span><button class="btn sm" data-goto="candidates">候选清单</button></div>' +
      (query.get('district') ? '<p class="candidate-message">缺少行政区的记录仍可用小区名称或关键词查找。</p>' : '') +
      (rows.length ? rows.map((item, index) => {
        return '<article class="candidate-row"><div><strong>' + esc(item.title) + '</strong><p>' +
          esc([item.desc, candidateSource(item), verification(item)].filter(Boolean).join(' · ')) + '</p></div>' +
          '<div class="candidate-actions">' + originalLink(item) + historyButton(item, 'results') +
          (item.url ? '<button class="btn sm primary" data-add-candidate="' + index + '">加入候选</button>' : '') + '</div></article>';
      }).join('') : '<p>暂无符合这些条件的房源。</p>');
  } catch (error) {
    results.innerHTML = '<p role="alert">' + esc(error.message) + '</p>';
  } finally {
    submit.disabled = false;
  }
}

function candidateGroup(item) {
  return NAV_DEFS.find((view) => view.sources?.includes(item.source))?.id || '';
}

function renderCandidates() {
  const items = S.demo ? [] : S.items.filter((item) => item.starred && candidateGroup(item));
  const visible = items.filter((item) => !candidateState.group || candidateGroup(item) === candidateState.group);
  const ids = new Set(visible.map((item) => item.id));
  candidateState.selected.forEach((id) => { if (!ids.has(id)) candidateState.selected.delete(id); });
  const count = candidateState.selected.size;
  $('wall').innerHTML = '<section class="candidate-board"><div class="candidate-heading"><b>候选清单</b><span>' +
    visible.length + ' 条</span><span class="fgrow"></span><button class="btn primary" data-candidate-compare' +
    (count < 2 ? ' disabled' : '') + '>基础对比（' + count + '）</button></div>' +
    '<div class="candidate-groups">' + [{ id: '', label: '全部' }, ...NAV_DEFS.filter((view) => view.sources)]
      .map((view) => '<button class="chip' + (view.id === candidateState.group ? ' on' : '') +
        '" data-candidate-group="' + esc(view.id) + '">' + esc(view.label) + '</button>').join('') + '</div>' +
    (visible.length ? visible.map((item) => {
      const canSelect = !count || count < 4 || candidateState.selected.has(item.id);
      return '<article class="candidate-row"><label class="candidate-choice"><input aria-label="选择 ' + esc(item.title) +
        '" type="checkbox" data-candidate-select="' + esc(item.id) + '"' +
        (candidateState.selected.has(item.id) ? ' checked' : '') + (canSelect ? '' : ' disabled') + '>' +
        '<span><strong>' + esc(item.title) + '</strong><small>' + esc(candidateSource(item) + ' · ' + verification(item)) + '</small>' +
        (item.decision?.note ? '<small class="candidate-note">' + esc(item.decision.note) + '</small>' : '') + '</span></label>' +
        '<div class="candidate-actions">' + originalLink(item) + historyButton(item, 'saved') +
        '<button class="btn sm" data-candidate-edit="' + esc(item.id) + '">编辑资料</button>' +
        '<button class="btn sm ghost" data-candidate-remove="' + esc(item.id) + '">取消收藏</button></div></article>';
    }).join('') : '<p class="candidate-empty">从房源筛选结果加入候选，或在内容卡片上点收藏。</p>') + '</section>';
}

function openCandidateDialog(title, body) {
  const dialog = $('candidateDialog');
  dialog.innerHTML = '<div class="candidate-heading"><h2 id="candidateDialogTitle">' + esc(title) +
    '</h2><button type="button" class="icon-btn" data-candidate-close aria-label="关闭">✕</button></div>' + body;
  if (!dialog.open) dialog.showModal();
  return dialog;
}

function sourceValues(item) {
  const hints = S.plugins.find((plugin) => plugin.id === item?.source)?.fieldHints || [];
  const values = { ...item?.ai?.fields, ...item?.extra };
  for (const { key, noteKey } of hints) {
    if (noteKey && item?.extra?.[noteKey]) values[key] = item.extra[noteKey];
  }
  return values;
}

function candidateEditor(plugin, item) {
  const fields = plugin?.fieldHints || [];
  const values = item?.decision?.fields || {};
  const original = sourceValues(item);
  const note = item?.decision?.note || '';
  const dialog = openCandidateDialog(item ? '编辑候选资料' : '手动加入候选',
    '<form id="candidateEditor" class="candidate-editor" data-id="' + esc(item?.id || '') +
    '" data-source="' + esc(plugin?.id || '') + '">' +
    (item ? '<strong>' + esc(item.title) + '</strong>' :
      '<label>原链接<input name="url" type="url" required maxlength="1500"></label>' +
      '<label>候选名称<input name="title" required maxlength="160"></label>') +
    '<div class="candidate-form">' + fields.map(({ key, label }) => '<label>' + esc(label) +
      '<input name="field:' + esc(key) + '" maxlength="120" value="' + esc(values[key] ?? '') +
      '" placeholder="' + esc(original[key] ?? '') + '"></label>').join('') + '</div>' +
    '<label>我的备注<textarea name="note" maxlength="1500" rows="3">' + esc(note) + '</textarea></label>' +
    '<label class="candidate-verify"><input type="checkbox" name="verified">我已核验原始资料，记录当前时间</label>' +
    '<p class="candidate-message" role="status"></p>' +
    '<button type="submit" class="btn primary">保存' + (item ? '资料' : '并加入候选') + '</button></form>');
  dialog.querySelector('input:not([type="checkbox"]), textarea')?.focus();
}

async function saveCandidateEditor(form) {
  const data = new FormData(form);
  const fields = Object.fromEntries([...data].filter(([key]) => key.startsWith('field:'))
    .map(([key, value]) => [key.slice(6), value]));
  const body = { source: form.dataset.source, title: data.get('title'), url: data.get('url'),
    note: data.get('note'), verified: data.has('verified'), fields };
  const submit = form.querySelector('button[type="submit"]');
  const message = form.querySelector('.candidate-message');
  const id = form.dataset.id;
  submit.disabled = true;
  try {
    const result = await api(id ? '/api/items/' + encodeURIComponent(id) + '/decision' : '/api/items/candidate', {
      method: 'POST', body: JSON.stringify(body),
    });
    await refreshItems(false);
    $('candidateDialog').close();
    if (!id) switchView('candidates');
    toast(result.existing ? '这条来源已在候选清单中，可在那里编辑资料' : '已保存');
  } catch (error) {
    message.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
}

function compareCandidates() {
  const items = S.items.filter((item) => candidateState.selected.has(item.id));
  if (items.length < 2) return;
  const values = items.map((item) => ({ ...sourceValues(item), ...item.decision?.fields }));
  const fieldLabels = new Map();
  items.forEach((item, index) => {
    const plugin = S.plugins.find((source) => source.id === item.source);
    (plugin?.fieldHints || []).forEach(({ key, label }) => {
      if (values[index][key] != null && values[index][key] !== '') fieldLabels.set(key, label);
    });
  });
  const tableRow = (label, cells) => '<tr><th scope="row">' + esc(label) + '</th>' +
    cells.map((value) => '<td>' + (value || '—') + '</td>').join('') + '</tr>';
  openCandidateDialog('候选对比', '<div class="candidate-table" tabindex="0"><table><thead><tr><th scope="col">项目</th>' +
    items.map((item) => '<th scope="col">' + esc(item.title) + '</th>').join('') + '</tr></thead><tbody>' +
    tableRow('来源', items.map((item) => esc(candidateSource(item)))) +
    [...fieldLabels].map(([key, label]) => tableRow(label, values.map((row) => row[key] == null ? '' : esc(row[key])))).join('') +
    tableRow('最近核验', items.map((item) => esc(verification(item)))) +
    tableRow('我的备注', items.map((item) => esc(item.decision?.note || ''))) +
    tableRow('原链接', items.map(originalLink)) + '</tbody></table></div>');
}

async function showCandidateHistory(button) {
  const { history: ref, source, location } = button.dataset;
  const items = location === 'results' ? candidateState.results : S.items;
  const item = items.find((row) => row.source === source && String(row.extra?.listing_id) === ref);
  const dialog = openCandidateDialog('调价记录', '<p class="candidate-message" role="status">正在查询…</p>');
  const message = dialog.querySelector('.candidate-message');
  try {
    const { rows } = await api('/api/plugins/' + encodeURIComponent(source) + '/history?ref=' + encodeURIComponent(ref));
    message.innerHTML = '<strong>' + esc(item?.title || '') + '</strong>' +
      (rows.length ? '<ol class="candidate-history">' + rows.map((row) => '<li>' + esc(row.at) + ' · ' + esc(row.value) + '</li>').join('') + '</ol>' : '<p>没有可用的调价记录。</p>');
  } catch (error) {
    message.textContent = error.message;
  }
}

function wireCandidates() {
  $('candidateTools').addEventListener('submit', (event) => {
    if (event.target.id !== 'browseForm') return;
    event.preventDefault();
    browseCandidates(event.target);
  });
  $('candidateDialog').addEventListener('submit', (event) => {
    if (event.target.id !== 'candidateEditor') return;
    event.preventDefault();
    saveCandidateEditor(event.target);
  });
  document.addEventListener('change', (event) => {
    const id = event.target.dataset.candidateSelect;
    if (!id) return;
    if (event.target.checked) candidateState.selected.add(id);
    else candidateState.selected.delete(id);
    renderCandidates();
    $('wall').querySelector('[data-candidate-select="' + CSS.escape(id) + '"]')?.focus({ preventScroll: true });
  });
  document.addEventListener('click', async (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    const { manual, addCandidate, history, candidateGroup: group, candidateEdit, candidateRemove } = button.dataset;
    if (button.hasAttribute('data-candidate-close')) $('candidateDialog').close();
    else if (button.hasAttribute('data-candidate-compare')) compareCandidates();
    else if (button.closest('#candidateResults') && button.dataset.goto) switchView(button.dataset.goto);
    else if (manual) candidateEditor(S.plugins.find((plugin) => plugin.id === manual));
    else if (history) showCandidateHistory(button);
    else if (group !== undefined) { candidateState.group = group; renderCandidates(); }
    else if (candidateEdit) {
      const item = S.items.find((row) => row.id === candidateEdit);
      if (item) candidateEditor(S.plugins.find((plugin) => plugin.id === item.source), item);
    } else if (candidateRemove) {
      button.disabled = true;
      await toggleStar(candidateRemove, null);
      renderCandidates();
    } else if (addCandidate !== undefined) {
      const item = candidateState.results[Number(addCandidate)];
      if (!item) return;
      button.disabled = true;
      try {
        await api('/api/items/candidate', { method: 'POST', body: JSON.stringify({ source: item.source, ref: item.extra.listing_id }) });
        button.textContent = '已加入';
        await refreshItems(false);
        toast('已加入候选清单');
      } catch (error) {
        button.disabled = false;
        toast(error.message, 'error');
      }
    }
  });
}
