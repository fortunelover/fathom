import { $, action, small, esc, icon, pairs, options, shortTime, external } from './ui.js';
import { project, projectLink } from './projects.mjs';
import { platform, shortTitle, values, activeFilters, displayPrice, stages, original, unitPrice } from './model.mjs';
import { compact } from './deals.mjs';
import { planFacts } from './floor-plan.mjs';
import { launchCardBrief } from './launch-view.js';
import { shell } from './dialogs.js';

export function header(view, count) {
  $('home').href = projectLink();
  $('home').setAttribute('aria-label', 'Fathom · ' + project.name + '首页');
  $('nav').innerHTML = [['house', project.listings, 'house'], ['map', project.map, 'map'], ['references', '成交参考', 'book'], ['candidates', project.saved, 'save']]
    .map(([id, label, glyph]) => `<a href="${projectLink(id)}" ${id === view ? 'aria-current="page"' : ''}>${icon(glyph, 22)}
      <span>${label}</span>${id === 'candidates' && count ? `<b>${count}</b>` : ''}</a>`).join('');
  $('tools').innerHTML = action('ref-add', '导入成交', 'plus', 'primary') + small('menu', '更多功能', 'menu');
}

export function searchBar(f) {
  const count = activeFilters(f);
  return `<form id="search" role="search">
      ${icon('search', 21)}
      <input type="search" name="q" value="${esc(f.q)}" maxlength="80" autocomplete="off" inputmode="search"
        placeholder="搜小区、区域或地址" aria-label="小区、区域或地址">
      <button aria-label="搜索" class="submit-icon">${icon('go', 19)}</button>
    </form>
    ${action('filters', '筛选' + (count ? ' ' + count : ''), 'filter', 'mobile-only' + (count ? ' active' : ''))}
    <div class="desktop-only">${action('reload', '刷新', 'refresh', 'plain')}</div>`;
}

function select(name, label, rows, value, empty = '不限') {
  return `<label>${esc(label)}<span class="select"><select name="${name}">${options([['', empty], ...rows], value)}</select>${icon('down', 16)}</span></label>`;
}

function number(name, label, value, unit) {
  return `<label>${label}<span class="inset"><input type="number" inputmode="decimal" min="0.01" step="any"
    value="${esc(value)}" placeholder="不限" name="${name}"><span>${unit}</span></span></label>`;
}

export function filters(f, data) {
  const districts = [...new Set((data?.items || []).map(x => x.extra.district).filter(Boolean))].sort();
  const list = [
    select('platform', '平台', pairs(data?.platforms), f.platform, '全部来源'),
    select('district', '行政区', [...districts.map(s => [s, s]), ['?', '行政区待核对']], f.district, '全部区域'),
    number('max', '预算上限', f.max, '万元'),
    number('minArea', '建面下限', f.minArea, '㎡'),
    number('minInner', '套内下限', f.minInner, '㎡'),
    select('plan', '户型图', [['yes', '已逐间测算']], f.plan, '不限'),
    select('launch', '开盘反查', [['yes', '已匹配开盘栋座']], f.launch, '不限'),
    select('rooms', '卧室数量', [1, 2, 3, 4, 5, 6].map(n => [n, n + ' 室']), f.rooms),
    `<label>采集范围<span class="select"><select name="range">${options([['recent', '近 7 天'], ['all', '全部记录']], f.range)}</select>${icon('down', 16)}</span></label>`,
  ];
  return `<form data-form="filters" class="filters">
    <div class="filter-head"><strong>${icon('filter', 18)}筛选条件</strong>${action('reset', '重置', '', 'plain')}</div>
    <div class="fields">${list.join('')}</div>
    <button class="btn primary apply">应用筛选</button>
    <p class="hint">设置套内下限后，仅列出已知套内的房源。不同平台可能刊登同一套房。</p>
  </form>`;
}

function sortMenu(value) {
  const choices = [['default', '最近采集'], ['low', '价格从低到高'], ['high', '价格从高到低'], ['area', '建面最大'], ['inner', '套内最大'], ['unit', '单价最低']];
  return `<label class="sort">${icon('sort', 16)}${choices.find(r => r[0] === value)?.[1]}
    <select aria-label="排序方式" id="sort">${options(choices, value)}</select></label>`;
}

export function scope(data, f, count) {
  if (!data) return '';
  const label = (f.district === '?' ? '区域待核对' : (f.district || '深圳全市')) + ' · ' + (f.range === 'recent' ? '近 7 天' : '全部记录');
  const date = esc(shortTime(data.observedAt));
  return `<div class="scope-row">
    <button data-action="coverage" class="scope-info" aria-label="查看来源和采集范围">
      <span>${esc(label)}</span> ${icon('info', 15)}
      <b>${count} 条</b>
    </button>
    <span class="scope-date desktop-only">最近采集 ${date}</span>
    ${sortMenu(f.sort)}
  </div>`;
}

export function savedHeading(count) {
  return `<div class="saved-top"><h2>${project.saved} <small>${count} 套</small></h2>
    <a class="btn plain" href="${projectLink()}">${icon('back', 17)}${project.listings}</a></div>`;
}

function money(item) {
  const price = String(displayPrice(item));
  const split = price.match(/^(\d+(?:\.\d+)?)\s*(万元?|元)$/);
  return `<strong class="price">${split ? esc(split[1]) + `<small>${split[2]}</small>` : esc(price)}</strong>`;
}

function houseBody(item, relatedCount) {
  const v = values(item), fields = item.decision?.fields || {}, plan = planFacts(item.extra);
  const unit = v.unit_price && !v.unit_conflict ? Number(v.unit_price).toLocaleString('zh-CN') + ' 元/㎡' : '单价待核对';
  const floor = v.floor_desc?.replace(/[(（]共?(\d+)层[)）]/, '/$1层');
  return `<span class="copy house-copy">
    <span class="place ${!v.district ? 'uncertain' : ''}">${icon('pin', 14)}${esc(v.district || '区域待核对')}${v.district_from_archive ? ' · 存档' : ''}<i></i>${esc(platform(item))}</span>
    <strong class="listing-name" title="${esc(shortTitle(item))}">${esc(shortTitle(item))}</strong>
    <span class="facts">${esc([v.layout, v.area_sqm && '建面' + v.area_sqm + '㎡', v.inner_area_sqm && '套内' + v.inner_area_sqm + '㎡', v.orientation && v.orientation.replace(/向$/, '') + '向'].filter(Boolean).join(' · ') || '户型待核对')}</span>
    <span class="floor">${esc([floor, v.build_year && v.build_year + '年建', v.bizcircle].filter(Boolean).join(' · ') || '楼层待核对')}</span>
    ${launchCardBrief(item.extra.launch_match)}
    ${plan ? `<span class="plan-brief">图上室内约 ${plan.indoor}㎡ · 阳台 ${plan.balcony}㎡${plan.other ? ' · 其他 ' + plan.other + '㎡' : ''}${plan.overGross ? ' · 配图待核' : ''}</span>` : ''}
    <span class="house-price">${money(item)}<span class="unit">${esc(unit)}</span></span>
    ${fields.total_price_wan ? `<span class="caption">手填价 · 平台 ${esc(displayPrice(original(item)))}</span>` : ''}
    <span class="origin"><span>${v.historical ? '历史 · ' : ''}${esc(shortTime(item.lastVerifiedAt))} 采集</span>${relatedCount ? `<b>${icon('book', 13)}${relatedCount} 条参考</b>` : ''}</span>
  </span>`;
}

export function card(item, index, favorite, saved, selected, waiting, relatedCount = 0) {
  const title = esc(item.title);
  return `<article class="listing${selected ? ' picked' : ''}" data-index="${index}">
    <button class="open" data-action="open" aria-label="查看 ${title}">
      ${houseBody(item, relatedCount)}
      ${saved ? `<span class="stage">${esc(stages[item.decision?.stage] || stages.watch)}</span>` : ''}
      ${saved && item.decision?.note ? `<span class="memo">${esc(item.decision.note)}</span>` : ''}
    </button>
    <button type="button" class="bookmark" data-action="favorite" aria-label="${favorite ? '移出候选' : '加入候选'} ${title}" aria-pressed="${favorite}"
      ${waiting ? 'disabled' : ''}><span>${waiting ? '<i class="spin"></i>' : icon('save', 19)}</span></button>
    ${saved ? `<button data-action="choose" class="choose" aria-pressed="${selected}">${icon(selected ? 'check' : 'plus', 17)}${selected ? '已选对比' : '加入对比'}</button>` : ''}
  </article>`;
}

export function pager(index, pages) {
  if (pages <= 1) return '';
  return `<div class="pagination">${small('prev', '上一页', 'prev', index === 1 ? 'disabled' : '')}
    <span>第 <b>${index}</b> / ${pages} 页</span>
    ${small('next', '下一页', 'next', index === pages ? 'disabled' : '')}</div>`;
}

export function empty(title, detail, button) {
  return `<div class="empty">${icon('search', 28)}<strong>${esc(title)}</strong><p>${esc(detail)}</p>${button}</div>`;
}

export function watchlistBar(communities = [], activeName = '', launchArchives = []) {
  const seen = new Set();
  const merged = [];
  for (const c of communities) {
    const k = compact(c.name);
    seen.add(k);
    const hasLaunch = launchArchives.some(a => compact(a.name) === k);
    merged.push({ name: c.name, count: c.listingCount, hasLaunch });
  }
  for (const a of launchArchives) {
    const k = compact(a.name);
    if (seen.has(k)) continue;
    seen.add(k);
    merged.push({ name: a.name, count: a.matchedListingCount, hasLaunch: true });
  }
  const chips = merged.map(c => {
    const on = activeName && compact(c.name) === compact(activeName);
    return `<button type="button" class="watch-chip${c.hasLaunch ? ' has-launch' : ''}" data-action="community-pick" data-name="${esc(c.name)}" aria-pressed="${on}">
      ${icon('pin', 14)}<span>${esc(c.name)}</span>${c.hasLaunch ? '<em>开盘库</em>' : ''}<small>${c.count}套</small></button>`;
  }).join('');
  return `<section class="watchlist" aria-label="关注小区">
    <span class="watch-label">关注小区</span>
    <div class="watch-chips">${chips}
      <button type="button" class="watch-add" data-action="community-open">${icon('plus', 14)}采集指定小区</button>
      <a class="watch-map" href="#house/map">${icon('map', 14)}地图找房</a>
    </div>
  </section>`;
}

export function communityCard(comm, matchedRefs = []) {
  const units = matchedRefs.map(r => unitPrice(r.price, r.area)).filter(n => n > 0);
  const avgRef = units.length ? Math.round(units.reduce((a, b) => a + b, 0) / units.length) : null;
  const latestDate = matchedRefs.find(r => r.date)?.date || '';
  const loc = [comm.district, comm.bizcircle].filter(Boolean).join(' · ') || '深圳';
  const layoutText = (comm.layouts || []).slice(0, 3).map(x => `${x.label} ${x.count}`).join(' · ') || '待补充';
  const attrs = `data-name="${esc(comm.name)}"`;
  return `<section class="community-card" aria-label="${esc(comm.name)} 小区概览">
    <div class="comm-top">
      <div class="comm-head">
        <div class="comm-badges">
          <span>${icon('pin', 14)}${esc(loc)}</span>
          ${comm.lat != null && comm.lng != null ? '<span class="comm-geo">已含坐标</span>' : ''}
        </div>
        <h2>${esc(comm.name)}</h2>
        ${comm.metro || comm.address ? `<p class="comm-sub">${esc([comm.metro, comm.address].filter(Boolean).join(' · '))}</p>` : ''}
      </div>
      <div class="comm-actions">
        ${action('community-map', '地图定位', 'map', 'primary', attrs)}
        ${action('community-refresh', '刷新挂牌', 'refresh', '', attrs)}
        ${action('community-refs', '查看成交参考', 'book', '', attrs)}
        ${action('community-remove', '移出关注', 'close', 'plain', attrs)}
      </div>
    </div>
    <div class="comm-stats">
      <div><span>在售挂牌</span><strong>${comm.listingCount}<small>套</small></strong><em>${comm.totalHint ? '站内共 ' + comm.totalHint + ' 套' : (shortTime(comm.lastFetchedAt) + ' 采集')}</em></div>
      <div><span>挂牌均价</span><strong>${comm.avgUnitPrice ? Number(comm.avgUnitPrice).toLocaleString('zh-CN') : '—'}<small>${comm.avgUnitPrice ? '元/㎡' : ''}</small></strong><em>${comm.minPrice && comm.maxPrice ? '总价 ' + comm.minPrice + '–' + comm.maxPrice + ' 万' : '价格待补充'}</em></div>
      <div><span>成交参考</span><strong>${matchedRefs.length}<small>条</small></strong><em>${avgRef ? '均价 ' + avgRef.toLocaleString('zh-CN') + ' 元/㎡' + (latestDate ? ' · ' + latestDate : '') : '点击右侧调研补充'}</em></div>
      <div><span>主力户型</span><strong class="comm-layout">${esc(layoutText)}</strong><em>${comm.sourceUrl ? external(comm.sourceUrl, '原站列表') : ''}</em></div>
    </div>
  </section>`;
}

export function communityDialog(preset = '') {
  shell('采集指定小区', `<form id="community-form" class="edit-form">
    <label>深圳小区名称<input id="community-name" name="name" required minlength="2" maxlength="40" value="${esc(preset)}" placeholder="如：龙华金茂府、香蜜湖一号"></label>
    <p class="caption">将定向拉取房天下深圳站该小区的公开在售挂牌、公开成交记录（市场信息，未经网签核验）及 1 组详情坐标。请求遵守限速间隔，通常需要 6～12 秒。</p>
    <p id="community-status" class="comm-status" role="status"></p>
  </form>`, `<button form="community-form" id="community-submit" class="btn primary">开始采集</button>`, 'community-modal');
}

export function loading() {
  return Array.from({ length: 4 }, () => '<div class="loading"><span></span><i></i><i></i></div>').join('');
}
