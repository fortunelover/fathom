import { accountController } from './xhs-account.js';
import { referenceActions } from './references.js';
import { compact, related, communityReferences } from './deals.mjs';
import { $, api, action, esc, icon, toast } from './ui.js';
import { groupTitle, stages, historical, source, newFilters, supported, keyFor, pageOf, filterRows, pairSelection } from './model.mjs';
import { header, searchBar, filters, scope, savedHeading, card, pager, empty, loading, watchlistBar, communityCard, communityDialog } from './views.js';
import { project, projectLink, projectRoute } from './projects.mjs';
import { compare, coverage, shell } from './dialogs.js';
import { launchCommunityPanel, openLaunchImportDialog } from './launch-view.js';
import { detailActions } from './actions.js';
import { createMapView } from './map-view.js';

const narrow = matchMedia('(max-width: 760px)');
const medium = matchMedia('(max-width: 1120px)');
const modal = $('modal');
const state = {
  plugins: [], library: [], view: 'house', selected: [], pair: [], references: [], coords: {}, choices: [], stage: '',
  filter: newFilters(), data: null, pages: { list: 1, saved: 1 },
  failure: '', loading: false, visible: [], busy: new Set(), savedError: '', mapFocus: '',
};
const savedView = () => state.view === 'candidates';
const mapView = () => state.view === 'map';
const refsView = () => state.view === 'references';
const plugin = () => state.plugins.find(p => p.id === source);
const lookup = item => state.library.find(r => keyFor(r) === keyFor(item));
const savedRows = () => state.library.filter(it => it.source === source && it.starred);
const selectedItems = () => state.selected.map(id => state.library.find(it => it.id === id)).filter(Boolean);
const goTop = () => window.scrollTo({ top: 0, behavior: 'instant' });

function remember() {
  try {
    sessionStorage.setItem('fathom-house-session-v1', JSON.stringify({
      filter: state.filter, pages: state.pages,
      choices: state.choices, stage: state.stage,
    }));
  } catch { /* private mode */ }
}
function restore() {
  try {
    const data = JSON.parse(sessionStorage.getItem('fathom-house-session-v1'));
    if (!data) return;
    for (const key of Object.keys(state.filter)) {
      const v = data.filter?.[key];
      if (typeof v === 'string' && v.length <= 80) state.filter[key] = v;
    }
    if (Array.isArray(data.choices)) state.choices = data.choices.filter(id => typeof id === 'string').slice(0, 4);
    if (Object.hasOwn(stages, data.stage)) state.stage = data.stage;
    for (const key of ['list', 'saved']) if (Number.isSafeInteger(data.pages?.[key])) state.pages[key] = Math.max(1, data.pages[key]);
  } catch { /* first visit */ }
}
function overview(data, known) {
  const values = [[data.sampled, '累计挂牌'], [data.items.filter(r => !historical(r)).length, '近 7 天采集'], [known, '筛选内有参考']];
  return `<section class="summary">
    <div class="intro"><span>房源库</span><h2>深圳二手房</h2></div>
    <div class="totals">${values.map(([n, l]) => `<div><strong>${n}</strong><span>${esc(l)}</span></div>`).join('')}</div>
  </section>`;
}
function matchedCommunity(data, f) {
  const q = compact(f?.q);
  if (!q || !Array.isArray(data?.communities)) return null;
  return data.communities.find(c => {
    const name = compact(c.name), query = compact(c.query);
    return name === q || query === q || (q.length >= 2 && (name.includes(q) || q.includes(name)));
  }) || null;
}
function matchedLaunchArchive(data, f) {
  const q = compact(f?.q);
  if (!q || !Array.isArray(data?.launchArchives)) return null;
  return data.launchArchives.find(a => {
    const names = [a.name, a.filingName, ...(a.aliases || [])].filter(Boolean).map(compact);
    return names.some(n => n === q || (q.length >= 2 && (n.includes(q) || q.includes(n))));
  }) || null;
}
function candidateFilters() {
  const opts = Object.entries({ '': '全部', ...stages });
  return `<div class="stages">${opts.map(([id, title]) => `<button data-action="stage" data-stage="${id}" aria-pressed="${state.stage === id}">${esc(title)}</button>`).join('')}</div>`;
}

let readTicket = 0;
async function readSaved() {
  const ticket = ++readTicket;
  try {
    const data = await api('items?kind=card&starred=1');
    if (ticket !== readTicket) return;
    state.library = data.items.filter(supported);
    state.savedError = '';
    state.choices = state.choices.filter(id => savedRows().some(r => r.id === id));
    state.selected = state.choices;
  } catch {
    if (ticket === readTicket) state.savedError = '暂时无法读取候选，请刷新重试';
  }
}

function showSelection() {
  const n = state.selected.length;
  $('selection').hidden = !savedView() || n === 0;
  document.body.classList.toggle('has-selection', !$('selection').hidden);
  $('selection').innerHTML = $('selection').hidden ? '' :
    `<span>已选 ${n} / 4</span>${action('clear', '清空', '', 'plain')}${action('compare', '对比', 'compare', 'primary', n < 2 ? 'disabled' : '')}`;
}

function render() {
  const data = state.data, f = state.filter, userSaved = savedView();
  const savedCount = savedRows().length;
  state.selected = state.choices;
  remember();
  document.body.dataset.group = 'house';
  document.body.dataset.view = state.view;
  $('overview').innerHTML = '';
  $('heading').textContent = userSaved ? project.saved : mapView() ? project.map : refsView() ? project.references : groupTitle;
  document.title = $('heading').textContent + ' · Fathom';
  header(state.view, savedCount);
  if (mapView()) {
    state.visible = [];
    showSelection();
    if (state.loading && !state.data) {
      $('rail').hidden = true;
      $('searchbar').innerHTML = '';
      $('scope').innerHTML = '<div role="status" class="progress"><i class="spin"></i>正在加载地图房源…</div>';
      $('cards').innerHTML = loading();
      return;
    }
    if (!state.data && state.failure) {
      $('cards').innerHTML = empty('暂时无法加载', state.failure, action('reload', '重试', 'refresh', 'primary'));
      return;
    }
    const focus = state.loading ? '' : state.mapFocus;
    if (focus) state.mapFocus = '';
    mapController.paint(focus);
    const warning = state.failure || data?.engineWarning || state.refError;
    if (warning) $('messages').innerHTML = '<p class="warning">' + esc(warning) + '</p>';
    return;
  }
  mapController.unmount();
  if (refsView()) {
    state.visible = [];
    $('cards').setAttribute('aria-busy', 'false');
    showSelection();
    refs.paint();
    return;
  }
  $('searchbar').innerHTML = userSaved ? savedHeading(savedCount) : searchBar(f);
  $('rail').innerHTML = !userSaved && !narrow.matches ? filters(f, data) : '';
  $('rail').hidden = userSaved || narrow.matches;
  $('scope').innerHTML = $('messages').innerHTML = $('pager').innerHTML = '';
  $('cards').setAttribute('aria-busy', 'false');
  showSelection();
  if (state.savedError) $('messages').innerHTML = `<p class="warning" role="alert">${esc(state.savedError)}</p>`;
  if (!userSaved && state.loading) {
    $('cards').setAttribute('aria-busy', 'true');
    $('scope').innerHTML = '<div role="status" class="progress"><i class="spin"></i>正在读取房源记录…</div>';
    $('cards').innerHTML = loading();
    return;
  }
  if (!userSaved && (!data || state.failure)) {
    $('cards').innerHTML = empty('暂时无法加载', state.failure || '无法连接来源', action('reload', '重试', 'refresh', 'primary'));
    return;
  }
  const filterResult = userSaved ? null : filterRows(data.items, f);
  const withRef = it => communityReferences(it, state.references).length > 0;
  const missing = !userSaved && f.references ? filterRows(data.items.filter(withRef), f).missing : filterResult?.missing || 0;
  let filtered = userSaved ? savedRows().filter(it => !state.stage || (it.decision?.stage || 'watch') === state.stage) : filterResult.filtered;
  if (userSaved) $('scope').innerHTML = candidateFilters();
  if (!userSaved) {
    const known = filtered.filter(withRef).length;
    if (f.references) filtered = filtered.filter(withRef);
    const activeComm = matchedCommunity(data, f);
    const activeLaunch = matchedLaunchArchive(data, f);
    const activeName = activeComm?.name || activeLaunch?.name || '';
    const launchArchives = data.launchArchives || [];
    if (activeComm) {
      const commRefs = related({ extra: { community_name: activeComm.name } }, state.references);
      $('overview').innerHTML = watchlistBar(data.communities || [], activeName, launchArchives) + communityCard(activeComm, commRefs) + launchCommunityPanel(activeLaunch, f);
    } else if (activeLaunch) {
      $('overview').innerHTML = watchlistBar(data.communities || [], activeName, launchArchives) + launchCommunityPanel(activeLaunch, f);
    } else {
      $('overview').innerHTML = overview(data, known) + watchlistBar(data.communities || [], '', launchArchives);
    }
    $('scope').innerHTML = scope(data, f, filtered.length);
    const notes = [];
    if (data.engineWarning) notes.push(data.engineWarning);
    else if (data.stale) notes.push('刷新失败，正在显示此前采集的样本。');
    if (data.capped) notes.push('房源数达到引擎单次查询上限。');
    if (notes.length) $('messages').innerHTML += `<p role="status" class="warning">${esc(notes.join(' '))}</p>`;
    const toggle = (act, text, on) => `<button class="quick" data-action="${act}" aria-pressed="${!!on}">${on ? icon('check', 15) : ''}${esc(text)}</button>`;
    const launchCount = data.items.filter(it => !!it.extra.launch_match).length;
    const chips = (launchCount ? toggle('with-launch', '开盘反查 ' + launchCount, f.launch === 'yes') : '') +
      toggle('unknown', '区域待核对 ' + missing, f.district === '?') +
      toggle('with-ref', '有成交参考', f.references) +
      toggle('range', '含历史挂牌', f.range === 'all');
    $('messages').innerHTML += `<div class="quickbar">${chips}${f.district && f.district !== '?' && missing ? `<small>另有 ${missing} 条区域未知，未计入</small>` : ''}</div>`;
  }
  const slot = userSaved ? 'saved' : 'list';
  const { pages, index, visible } = pageOf(filtered, state.pages[slot] || 1, narrow.matches ? 6 : medium.matches ? 6 : userSaved ? 8 : 9);
  state.visible = visible;
  state.pages[slot] = index;
  remember();
  if (!visible.length) {
    const queryTerm = f.q.trim();
    const emptyActions = !userSaved && queryTerm.length >= 2
      ? `<div class="empty-actions">${action('community-fetch-now', '定向采集「' + queryTerm + '」', 'plus', 'primary')}${action('reset', '清除筛选', 'refresh')}</div>`
      : action('reset', '清除筛选', 'refresh');
    $('cards').innerHTML = userSaved && state.stage ? empty('这个阶段还没有候选', '在候选详情里编辑跟进阶段。', action('stage', '查看全部候选', '', 'primary', 'data-stage=""')) : userSaved ? empty('暂无二手房候选', '浏览时用书签按钮保存，选两项就能对比。',
      `<a class="btn primary" href="#house">浏览${groupTitle}</a>`)
      : empty('本次范围内没有匹配记录', queryTerm.length >= 2 ? '本地库暂无「' + queryTerm + '」，可直接从房天下定向采集。' : '可调整条件，或在筛选中切换到全部记录。', emptyActions);
    return;
  }
  $('cards').innerHTML = visible.map((item, k) => card(item, k, !!lookup(item)?.starred, userSaved,
    state.selected.includes(item.id), state.busy.has(keyFor(item)), communityReferences(item, state.references).length)).join('');
  $('pager').innerHTML = pager(index, pages);
}

const xhs = accountController();
const refs = referenceActions({ state, render, findListings });
async function findListings(row, button) {
  button.disabled = true;
  button.textContent = '查询房源库…';
  try {
    if (!state.data) {
      const { rows } = await api('plugins/house/catalog');
      state.data = rows;
    }
    if (!button.isConnected || !modal.open) return;
    const target = [row];
    const matches = state.data.items.filter(item => communityReferences(item, target).length);
    if (!matches.length) {
      button.textContent = '暂无关联挂牌';
      return;
    }
    const content = matches.map(it => {
      const h = it.extra;
      const label = [h.layout, h.area_sqm && h.area_sqm + '㎡', h.floor_desc, h.orientation].filter(Boolean).join(' · ');
      return `<a class="ref-row matched-home" href="#house/${encodeURIComponent(h.listing_id)}">
        <span><strong>${esc(h.community_name)}</strong><small>${esc(label)}</small>
        <small>${esc(h.engine_source)} · ${esc(it.lastVerifiedAt?.slice(0, 10))} 采集</small></span>
        <span class="ref-money"><strong>${h.total_price_wan ? esc(h.total_price_wan) + '万' : '待核对'}</strong></span>${icon('next', 17)}</a>`;
    }).join('');
    shell('关联挂牌 · ' + matches.length, '<p class="caption">含历史记录，按名称或别名关联。请逐条核对小区和期数。</p>' + content);
  } finally { button.disabled = false; }
}
let controller = null;
async function load(force = false) {
  if (refsView()) { await refs.read(); render(); return; }
  if (savedView()) { await readSaved(); render(); return; }
  controller?.abort();
  const current = new AbortController();
  controller = current;
  state.loading = true;
  state.failure = '';
  render();
  try {
    if (!plugin()?.enabled || !plugin()?.hasCatalog) throw new Error('该来源未启用，可在更多功能里管理来源');
    const params = new URLSearchParams();
    if (force) params.set('refresh', '1');
    const [{ rows }] = await Promise.all([
      api('plugins/' + source + '/catalog?' + params, null, current.signal),
      ...(force ? [refs.read(), readCoords()] : []),
    ]);
    if (!current.signal.aborted) state.data = rows;
  } catch (e) {
    if (!current.signal.aborted) state.failure = e.message;
  } finally {
    if (controller === current) {
      state.loading = false;
      if (state.view === 'house' || state.view === 'map') render();
    }
  }
}

async function route() {
  const hash = location.hash;
  const { view, listing, account } = projectRoute(hash);
  state.view = view;
  if (hash === '#candidates' || hash === '#references') history.replaceState(null, '', projectLink(view));
  if (modal.open) modal.close();
  state.pair = [];
  goTop();
  if (refsView()) { render(); if (account) xhs.open(); return; }
  if (!savedView() && !state.data) await load();
  else render();
  if (listing && location.hash === hash && !modal.open) {
    const item = state.data?.items.find(r => String(r.extra.listing_id) === listing || r.extra.listing_aliases?.includes(listing));
    if (item) details.handle('open', item);
    else toast('房源库没有找到这条记录');
  }
}
modal.addEventListener('close', () => {
  if (!modal.open && projectRoute(location.hash).listing) history.replaceState(null, '', '#house');
});

function showCompare() {
  const items = selectedItems();
  state.pair = pairSelection(state.selected, state.pair, narrow.matches);
  compare(items, state.pair);
}
function choose(item) {
  const ids = state.selected;
  if (ids.includes(item.id)) ids.splice(ids.indexOf(item.id), 1);
  else if (ids.length < 4) ids.push(item.id);
  else return toast('最多对比 4 条，请先取消一项');
  state.pair = [];
  render();
  $('cards').querySelector(`[data-index="${state.visible.findIndex(it => it.id === item.id)}"] .choose`)?.focus({ preventScroll: true });
}

function close() { if (modal.open) modal.close(); }
function reset() {
  state.filter = newFilters();
  state.pages.list = 1;
  close();
  goTop();
  if (state.failure) load(); else render();
}

function search(form) {
  const q = String(new FormData(form).get('q') || '').trim();
  if (/https?:\/\//i.test(q) && /(?:xiaohongshu\.com|xhslink\.com)\//i.test(q)) {
    refs.startFromText(q);
    return;
  }
  state.filter.q = q;
  state.filter.building = '';
  state.filter.launchPlan = '';
  state.pages.list = 1;
  goTop();
  if (state.failure) load(); else render();
}
function applyFilters(form) {
  const changes = Object.fromEntries(new FormData(form));
  Object.assign(state.filter, changes);
  state.pages.list = 1;
  close(); goTop();
  if (state.failure) load(); else render();
}
function menu() {
  shell('更多功能', `<div class="menu-list">
    ${action('reload', '刷新当前列表', 'refresh')}
    ${action('launch-import-open', '导入开盘「一房一价」备案表', 'plus')}
    ${action('xhs-open', '小红书账号与授权', 'account')}
    <a class="btn" href="library.html#admin">${icon('filter')}管理来源</a>
    <a class="btn" href="library.html#all">${icon('external')}全部内容与 AI 工具</a>
    </div>`);
}

function quick(key, v) {
  state.filter[key] = v;
  state.pages.list = 1;
  render();
}
async function readCoords() {
  try {
    const data = await api('house/map-coords');
    state.coords = data.coords || {};
  } catch { /* Map gracefully shows unmapped list if unavailable. */ }
}

let fetchingCommunity = false;
async function runCommunityFetch(rawName, btn) {
  const name = String(rawName || '').trim();
  if (!name) { toast('请输入小区名称'); return; }
  if (fetchingCommunity) return;
  fetchingCommunity = true;
  const statusEl = $('community-status');
  const submitBtn = btn || $('community-submit');
  const oldLabel = submitBtn?.textContent;
  if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = '采集中…'; }
  if (statusEl) statusEl.textContent = `正在定向采集「${name}」挂牌、公开成交与坐标…`;
  try {
    const res = await api('house/communities', { name });
    if (mapView()) {
      state.mapFocus = res.community.name;
    } else {
      state.filter.q = res.community.name;
      state.filter.range = 'recent';
      state.pages.list = 1;
    }
    if (modal.open && modal.classList.contains('community-modal')) modal.close();
    await load(true);
    const dealNote = res.dealsSaved ? `，新增 ${res.dealsSaved} 条成交参考` : res.dealsSkipped ? `，${res.dealsSkipped} 条成交参考已存在` : '';
    toast(`已采集「${res.community.name}」${res.listingsCount} 套挂牌${dealNote}${res.dealWarning ? "，" + res.dealWarning : ""}`);
  } catch (e) {
    if (statusEl?.isConnected) statusEl.textContent = e.message;
    else toast(e.message);
  } finally {
    fetchingCommunity = false;
    if (submitBtn?.isConnected) { submitBtn.disabled = false; submitBtn.textContent = oldLabel || '开始采集'; }
  }
}

async function removeCommunity(name) {
  if (!name) return;
  try {
    await api('house/communities/remove', { name });
    if (compact(state.filter.q) === compact(name)) state.filter.q = '';
    state.pages.list = 1;
    await load(true);
    toast(`已将「${name}」移出关注`);
  } catch (e) {
    toast(e.message);
  }
}

const details = detailActions({ state, render, readSaved, lookup });
const mapController = createMapView({
  state,
  details,
  refs,
  fetchCommunity: (name, btn) => runCommunityFetch(name, btn),
  onJumpList: name => {
    state.filter.q = name;
    state.filter.range = 'all';
    state.pages.list = 1;
    location.hash = '#house';
  },
});
const actions = {
  menu, reset, choose, compare: showCompare, close,
  clear: () => { state.choices = []; state.pair = []; render(); },
  unknown: () => quick('district', state.filter.district === '?' ? '' : '?'),
  'with-launch': () => quick('launch', state.filter.launch === 'yes' ? '' : 'yes'),
  'with-ref': () => quick('references', state.filter.references ? '' : 'yes'),
  range: () => quick('range', state.filter.range === 'recent' ? 'all' : 'recent'),
  'launch-building': (_, button) => {
    const id = button.dataset.id || '';
    state.filter.building = state.filter.building === id ? '' : id;
    state.pages.list = 1;
    render();
  },
  'launch-plan': (_, button) => {
    const id = button.dataset.id || '';
    state.filter.launchPlan = state.filter.launchPlan === id ? '' : id;
    state.pages.list = 1;
    render();
  },
  'launch-import-open': (_, button) => {
    const preset = button.dataset.name || matchedLaunchArchive(state.data, state.filter)?.name || state.filter.q.trim();
    openLaunchImportDialog(preset, state.data?.launchArchives || [], async (savedComm) => {
      state.filter.q = savedComm;
      state.filter.building = '';
      state.filter.launchPlan = '';
      state.pages.list = 1;
      await load(true);
    });
  },
  stage: (_, button) => { state.stage = button.dataset.stage; state.pages.saved = 1; render(); },
  reload: () => { close(); load(true); },
  coverage: () => coverage(state.data),
  filters: () => shell('筛选', filters(state.filter, state.data), '', 'filter-panel'),
  'community-open': () => communityDialog(state.filter.q.trim()),
  'community-pick': (_, button) => {
    const name = button.dataset.name || '';
    state.filter.q = compact(state.filter.q) === compact(name) ? '' : name;
    state.filter.building = '';
    state.filter.launchPlan = '';
    state.pages.list = 1;
    render();
  },
  'community-fetch-now': (_, button) => runCommunityFetch(state.filter.q.trim(), button),
  'community-refresh': (_, button) => runCommunityFetch(button.dataset.name || matchedCommunity(state.data, state.filter)?.name, button),
  'community-map': (_, button) => {
    state.mapFocus = button.dataset.name || matchedCommunity(state.data, state.filter)?.name || state.filter.q.trim();
    location.hash = '#house/map';
  },
  'community-refs': (_, button) => {
    const target = button.dataset.name || matchedCommunity(state.data, state.filter)?.name || state.filter.q.trim();
    refs.filterTo(target);
    location.hash = '#house/references';
  },
  'community-remove': (_, button) => removeCommunity(button.dataset.name || matchedCommunity(state.data, state.filter)?.name),
};
function page(delta) {
  state.pages[savedView() ? 'saved' : 'list'] += delta;
  render(); goTop();
  $('results').focus({ preventScroll: true });
}

document.addEventListener('click', e => {
  if (e.target === modal) { close(); return; }
  if (mapView() && mapController.handleClick(e)) return;
  const button = e.target.closest('button[data-action]');
  if (!button || button.disabled) return;
  const act = button.dataset.action;
  if (act.startsWith('xhs-')) return xhs.handle(act);
  if (act.startsWith('ref-') || (refsView() && ['next', 'prev'].includes(act))) return refs.handle(act, button);
  const row = state.visible[Number(button.closest('[data-index]')?.dataset.index)];
  if (act === 'prev' || act === 'next') page(act === 'prev' ? -1 : 1);
  else if (Object.hasOwn(actions, act)) actions[act](row, button);
  else details.handle(act, row, button);
});
document.addEventListener('submit', e => {
  e.preventDefault();
  const form = e.target;
  if (form.hasAttribute('data-reference')) return refs.submit(form);
  if (mapController.handleSubmit(form)) return;
  if (form.id === 'community-form') return runCommunityFetch(new FormData(form).get('name'));
  if (form.id === 'search') search(form);
  else if (form.dataset.form === 'filters') applyFilters(form);
  else details.submit(form);
});
document.addEventListener('change', e => {
  const field = e.target;
  if (mapController.handleChange(e)) return;
  if (field.id === 'sort') {
    state.filter.sort = field.value; state.pages.list = 1; render();
    $('sort')?.focus({ preventScroll: true });
  }
  if (field.dataset.side != null) {
    state.pair[Number(field.dataset.side)] = field.value;
    showCompare();
    modal.querySelector('[data-side="' + field.dataset.side + '"]')?.focus();
  }
});
function resize() {
  if (modal.open && modal.classList.contains('comparison')) showCompare();
  if (modal.open && modal.classList.contains('filter-panel')) close();
  render();
}
narrow.addEventListener('change', resize);
medium.addEventListener('change', resize);
window.addEventListener('hashchange', route);
async function start() {
  try {
    restore();
    const [data] = await Promise.all([api('plugins'), readSaved(), refs.read(), readCoords()]);
    state.plugins = data.plugins;
    route();
  } catch {
    $('cards').innerHTML = empty('无法连接 Fathom', '请检查网络后重新加载。', '<a class="btn" href="./">重新加载</a>');
  }
}
start();
