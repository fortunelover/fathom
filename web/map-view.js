import { $, api, esc, icon, options, toast } from './ui.js';
import { unitPrice } from './model.mjs';
import { createMapMarkers } from './map-markers.mjs';
import { buildMapClusters, canonicalCommunityKey, districtName, monthlyReferences, referenceWindow } from './map-model.mjs';

const VECTOR_URL = 'https://wprd0{s}.is.autonavi.com/appmaptile?style=7&x={x}&y={y}&z={z}';
const SAT_URL = 'https://wprd0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}';
const SAT_LABEL_URL = 'https://wprd0{s}.is.autonavi.com/appmaptile?style=8&x={x}&y={y}&z={z}';

const num = n => Number(n).toLocaleString('zh-CN');
const UNMAPPED_PAGE_SIZE = 12;
const refPeriods = [['', '成交不限'], ['all', '全部成交'], ['3', '近3个月成交'], ['6', '近半年成交'], ['12', '近1年成交']];

function trendMarkup(refs, period) {
  const months = monthlyReferences(refs);
  const sample = months.reduce((n, m) => n + m.count, 0);
  const skipped = refs.length - sample;
  const range = referenceWindow(period);
  const scope = range ? `${range.start} 至 ${range.end} · 按成交日统计` : '仅统计日期、面积和成交价齐全的参考';
  if (!sample) return `<div class="md-trend-note">暂无可统计的月均单价。需要明确成交日、面积和成交价。</div>`;
  const max = months.reduce((n, m) => Math.max(n, m.avgUnitPrice), 0);
  const rows = months.map(({ month, count, avgUnitPrice }) =>
    `<div class="md-month">
      <time datetime="${month}">${month}</time>
      <i aria-hidden="true"><span style="width:${100 * avgUnitPrice / max}%"></span></i>
      <strong>${num(avgUnitPrice)}</strong><small>${count} 条</small>
    </div>`
  ).join('');
  const summary = months.length > 1 ? '月均单价走势' : '月均单价';
  return `<details class="md-trend" ${matchMedia('(min-width:761px)').matches ? 'open' : ''}>
    <summary>${summary} · 元/㎡ <span>${months.length} 个月 · ${sample} 条</span></summary>
    <div class="md-trend-note">${scope}${skipped ? '，未计入 ' + skipped + ' 条' : ''}</div>
    ${rows}
    <div class="md-trend-note">${months.length === 1 ? '仅有一个月的样本，暂无法判断走势。' : '仅展示有样本的月份，户型差异会影响均价。'}</div>
  </details>`;
}
const scopeLabels = new Map([
  ['project', '项目参考点'],
  ['poi', '区内商铺'],
  ['subarea', '组团位置'],
  ['inferred', '分期推测'],
  ['community', '小区位置'],
]);

export function createMapView({ state, details, refs, fetchCommunity, onJumpList }) {
  let map = null;
  let vectorLayer = null;
  let satLayer = null;
  let satLabelLayer = null;
  let markers = null;
  let savedView = null;
  let sizeObserver = null;
  let group = null;
  let mountedEl = null;
  let clusters = { mapped: [], unmapped: [], districts: [] };

  const ui = {
    q: '',
    onlyWatched: false,
    refPeriod: '',
    maxWan: '',
    rooms: '',
    mode: 'smart',      // 'smart' | 'all'
    basemap: 'vector',  // 'vector' | 'sat'
    selectedKey: '',
    drawerTab: 'listings',
    showUnmapped: false,
    unmappedPage: 1,
    locating: new Set(),
    notFoundName: '',
  };

  function recompute() {
    clusters = buildMapClusters({
      items: state.data?.items || [],
      references: state.references || [],
      coords: state.coords || {},
      watched: state.data?.communities || [],
      filter: {
        q: ui.q,
        onlyWatched: ui.onlyWatched,
        refPeriod: ui.refPeriod,
        maxWan: ui.maxWan,
        rooms: ui.rooms,
      },
    });
  }

  function findCommunity(keyOrName) {
    const k = canonicalCommunityKey(keyOrName);
    return clusters.mapped.find(c => c.key === keyOrName || c.key === k)
      || clusters.unmapped.find(c => c.key === keyOrName || c.key === k)
      || null;
  }

  function layoutMarkup() {
    return `<div class="map-shell">
      <div class="map-bar">
        <form class="map-search" id="map-search-form" role="search">
          ${icon('search', 17)}
          <input type="search" id="map-q" value="${esc(ui.q)}" maxlength="40" placeholder="搜小区、行政区或商圈" aria-label="地图搜小区、行政区或商圈">
          <button type="submit" aria-label="定位">${icon('go', 17)}</button>
        </form>
        <button type="button" class="map-pill" data-map="watched" aria-pressed="${ui.onlyWatched}">关注小区</button>
        <select class="map-select" id="map-ref-period" aria-label="成交时间筛选">
          ${options(refPeriods, ui.refPeriod)}
        </select>
        <select class="map-select" id="map-budget" aria-label="预算筛选">
          <option value="" ${ui.maxWan === '' ? 'selected' : ''}>预算不限</option>
          <option value="500" ${ui.maxWan === '500' ? 'selected' : ''}>≤500万</option>
          <option value="800" ${ui.maxWan === '800' ? 'selected' : ''}>≤800万</option>
          <option value="1200" ${ui.maxWan === '1200' ? 'selected' : ''}>≤1200万</option>
          <option value="1500+" ${ui.maxWan === '1500+' ? 'selected' : ''}>1500万+</option>
        </select>
        <select class="map-select" id="map-rooms" aria-label="户型筛选">
          <option value="" ${ui.rooms === '' ? 'selected' : ''}>户型不限</option>
          <option value="2" ${ui.rooms === '2' ? 'selected' : ''}>2室</option>
          <option value="3" ${ui.rooms === '3' ? 'selected' : ''}>3室</option>
          <option value="4+" ${ui.rooms === '4+' ? 'selected' : ''}>4室+</option>
        </select>
        <div class="map-seg" role="group" aria-label="缩放模式">
          <button type="button" data-map-mode="smart" aria-pressed="${ui.mode === 'smart'}">智能缩放</button>
          <button type="button" data-map-mode="all" aria-pressed="${ui.mode === 'all'}">全部小区</button>
        </div>
        <div class="map-seg" role="group" aria-label="底图切换">
          <button type="button" data-map-base="vector" aria-pressed="${ui.basemap === 'vector'}">标准</button>
          <button type="button" data-map-base="sat" aria-pressed="${ui.basemap === 'sat'}">卫星</button>
        </div>
      </div>
      <div class="map-stage" id="map-stage">
        <div id="house-map"></div>
        <div id="map-empty-slot"></div>
        <div class="map-dock" id="map-dock"></div>
        <div id="map-drawer-slot"></div>
      </div>
      <small class="map-credit">底图 © 高德地图 · 部分小区坐标 © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a></small>
    </div>`;
  }

  function applyBasemap() {
    if (!map || !vectorLayer) return;
    if (ui.basemap === 'sat') {
      if (map.hasLayer(vectorLayer)) map.removeLayer(vectorLayer);
      if (!map.hasLayer(satLayer)) map.addLayer(satLayer);
      if (!map.hasLayer(satLabelLayer)) map.addLayer(satLabelLayer);
    } else {
      if (map.hasLayer(satLayer)) map.removeLayer(satLayer);
      if (map.hasLayer(satLabelLayer)) map.removeLayer(satLabelLayer);
      if (!map.hasLayer(vectorLayer)) map.addLayer(vectorLayer);
    }
  }

  function ensureMap() {
    const el = $('house-map');
    if (!el || !window.L) return false;
    if (map && mountedEl === el) {
      map.invalidateSize();
      return true;
    }
    unmount();
    mountedEl = el;
    map = window.L.map(el, {
      center: savedView?.center || [22.585, 114.025],
      zoom: savedView?.zoom ?? 11,
      minZoom: 9,
      maxZoom: 18,
      attributionControl: false,
      zoomControl: true,
    });
    vectorLayer = window.L.tileLayer(VECTOR_URL, { subdomains: '1234', maxZoom: 18 });
    satLayer = window.L.tileLayer(SAT_URL, { subdomains: '1234', maxZoom: 18 });
    satLabelLayer = window.L.tileLayer(SAT_LABEL_URL, { subdomains: '1234', maxZoom: 18 });
    markers = createMapMarkers({
      map, L: window.L, onSelect: key => selectCommunity(key, false),
      onGroup: openGroup, onDistrict: zoomDistrict,
    });
    map.zoomControl.getContainer().addEventListener('click', zoomAtSelection, true);
    map.on('resize', () => {
      const coord = ui.selectedKey && findCommunity(ui.selectedKey)?.coord;
      if (coord) reveal(coord, false, true);
    });
    applyBasemap();
    if (window.ResizeObserver) {
      sizeObserver = new ResizeObserver(() => {
        if (mountedEl === el && el.isConnected) map.invalidateSize({ pan: false });
      });
      sizeObserver.observe(el);
    }
    return true;
  }

  function unmount() {
    if (!map) return;
    savedView = { center: map.getCenter(), zoom: map.getZoom() };
    sizeObserver?.disconnect();
    map.zoomControl.getContainer().removeEventListener('click', zoomAtSelection, true);
    markers.destroy();
    map.remove();
    map = mountedEl = markers = sizeObserver = null;
    vectorLayer = satLayer = satLabelLayer = null;
    group = null;
  }

  function updateMarkers() {
    const districts = ui.mode === 'smart' && !ui.q && !ui.onlyWatched;
    markers?.update(clusters, districts, ui.selectedKey);
  }

  function fitResults() {
    // Fit the anchors actually drawn. Layout keeps edge labels inside the map.
    const showDistricts = ui.mode === 'smart' && !ui.q && !ui.onlyWatched && clusters.districts.length;
    const points = showDistricts ? clusters.districts : clusters.mapped.map(c => c.coord);
    if (!points.length) return;
    map.fitBounds(points, {
      padding: [showDistricts ? 6 : Math.min(110, map.getSize().x / 10), 60],
      maxZoom: ui.q || ui.onlyWatched ? 16 : 11,
      animate: false,
    });
  }

  function zoomDistrict(row) {
    handleSearch(row.name);
  }

  // The map centre can be behind the mobile drawer. Keep an on-screen
  // selection fixed for +/- while leaving wheel, pinch and panning alone.
  function zoomAtSelection(event) {
    const button = event.target.closest('.leaflet-control-zoom-in, .leaflet-control-zoom-out');
    if (!button || !ui.selectedKey || button.classList.contains('leaflet-disabled')) return;
    const coord = findCommunity(ui.selectedKey)?.coord;
    if (!coord || !map.getBounds().contains(coord)) return;
    event.preventDefault();
    event.stopPropagation();
    const delta = button.classList.contains('leaflet-control-zoom-in') ? 1 : -1;
    const zoom = map.getZoom() + delta * (event.shiftKey ? 3 : 1);
    map.setZoomAround(coord, Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), zoom)));
  }

  function openGroup(rows, district) {
    group = { rows, district };
    ui.selectedKey = '';
    markers.select('');
    renderDrawer();
  }

  function renderGroup(slot) {
    const { rows, district } = group;
    const title = district ? '个行政区' : '个小区';
    const renderRow = (row, i) => {
      const price = row.priceTag;
      const unit = price.endsWith('万') ? '/㎡' : '';
      const meta = [row.bizcircle || row.district, row.listingCount && row.listingCount + ' 套挂牌', row.refCount && row.refCount + ' 条成交'].filter(Boolean).join(' · ');
      return `<button type="button" class="md-item" data-map-member="${i}">
        <span class="md-item-main"><strong>${esc(row.name)}</strong><small>${esc(meta)}</small></span>
        <span class="md-item-price"><b>${esc(price)}${unit}</b></span>${icon('next', 16)}
      </button>`;
    };
    slot.innerHTML = `<aside class="map-drawer md-group" aria-label="地图分组">
      <div class="md-head"><h3>附近 ${rows.length} ${title}</h3>
        <button type="button" class="md-close" data-map="close-drawer" aria-label="关闭分组">${icon('close', 18)}</button></div>
      <div class="md-body"></div>
      <div class="md-foot"><button type="button" class="btn primary" data-map="zoom-group">${icon('map', 16)}查看全部位置</button></div>
    </aside>`;
    fillRows(slot, rows, renderRow);
  }

  // Build only the first screen on open. Scrolling keeps the original indices
  // for the detail actions, including listings beyond the former 40-row limit.
  function fillRows(slot, rows, renderRow) {
    const body = slot.querySelector('.md-body');
    const batch = Math.max(8, Math.ceil((map.getSize().y - 64) / 60));
    let end = 0;
    const append = () => {
      const start = end;
      end = Math.min(rows.length, start + batch);
      body.insertAdjacentHTML('beforeend', rows.slice(start, end).map((row, i) => renderRow(row, start + i)).join(''));
      if (end === rows.length) body.onscroll = null;
    };
    body.onscroll = () => {
      if (body.scrollTop + body.clientHeight >= body.scrollHeight - 160) append();
    };
    append();
  }

  function zoomGroup() {
    const bounds = window.L.latLngBounds(group.rows.map(row => row.coord || row));
    closeDrawer();
    // Returning from a single member can require zooming back out.
    map.flyToBounds(bounds, {
      padding: [Math.min(110, map.getSize().x / 4), 58],
      duration: 0.4, animate: !matchMedia('(prefers-reduced-motion: reduce)').matches,
    });
  }

  function renderDock() {
    const slot = $('map-dock');
    if (!slot) return;
    const count = clusters.unmapped.length;
    const pages = Math.ceil(count / UNMAPPED_PAGE_SIZE);
    if (!count) ui.showUnmapped = false;
    ui.unmappedPage = Math.max(1, Math.min(ui.unmappedPage, pages));
    const start = (ui.unmappedPage - 1) * UNMAPPED_PAGE_SIZE;
    const unmappedRows = (ui.showUnmapped ? clusters.unmapped.slice(start, start + UNMAPPED_PAGE_SIZE) : []).map(c => {
      const busy = ui.locating.has(c.key);
      const sub = [c.district, c.refCount ? c.refCount + '条成交' : '', c.listingCount ? c.listingCount + '套挂牌' : ''].filter(Boolean).join(' · ');
      return `<div class="map-unmapped-row">
        <button type="button" class="map-unmapped-info" data-map-unmapped="${esc(c.key)}" aria-label="查看${esc(c.name)}详情，${esc(sub)}">
          <strong>${esc(c.name)}</strong><small>${esc(sub)}</small>${icon('next', 15)}
        </button>
        <button type="button" class="btn" data-map-locate="${esc(c.name)}" ${busy ? 'disabled' : ''}>${busy ? '定位中…' : '补坐标'}</button>
      </div>`;
    }).join('');

    const popover = ui.showUnmapped ? `<div class="map-unmapped">
      <div class="map-unmapped-head"><span>待补坐标 · ${count} 个小区</span><button type="button" class="btn plain" data-map="close-unmapped">收起</button></div>
      <div class="map-unmapped-list">${unmappedRows}</div>
      ${pages > 1 ? `<div class="map-unmapped-pager">
        <button type="button" class="btn" data-map="prev-unmapped" ${ui.unmappedPage === 1 ? 'disabled' : ''}>上一页</button>
        <select id="map-unmapped-page" aria-label="待补坐标页码">${options(Array.from({ length: pages }, (_, i) => [i + 1, (i + 1) + ' / ' + pages]), ui.unmappedPage)}</select>
        <button type="button" class="btn" data-map="next-unmapped" ${ui.unmappedPage === pages ? 'disabled' : ''}>下一页</button>
      </div>` : ''}
    </div>` : '';

    const sample = ui.refPeriod && [...clusters.mapped, ...clusters.unmapped].reduce((sum, c) => sum + c.refCount, 0);
    const legend = ui.refPeriod
      ? `<span>共 ${num(sample)} 条成交参考</span><span>参 · 成交均价（万元/㎡）</span>`
      : '<span><i class="dot-r"></i>有成交参考</span><span>含历史挂牌 · 万元/㎡</span>';
    slot.innerHTML = `${popover}
      <div class="map-legend" aria-live="polite"><span><i class="dot-w"></i>关注</span>${legend}</div>
      <button type="button" class="map-status-btn" data-map="toggle-unmapped" aria-expanded="${ui.showUnmapped}" ${count ? '' : 'disabled'}>
        已落图 <b>${clusters.mapped.length}</b> 个小区 · 待补坐标 <b>${clusters.unmapped.length}</b> 个
      </button>`;
  }

  function showUnmappedPage(page, focus) {
    ui.unmappedPage = page;
    renderDock();
    $('map-dock')?.querySelector(focus)?.focus({ preventScroll: true });
  }

  function renderEmptyHint() {
    const slot = $('map-empty-slot');
    if (!slot) return;
    const q = ui.q.trim();
    if (ui.selectedKey || ui.showUnmapped) {
      slot.innerHTML = '';
    } else if (ui.refPeriod && !clusters.mapped.length && !clusters.unmapped.length) {
      slot.innerHTML = '<div class="map-empty"><span>当前条件下没有匹配的成交参考。</span><button type="button" class="btn" data-map="clear-period">取消成交筛选</button></div>';
    } else if (!clusters.mapped.length && clusters.unmapped.length) {
      slot.innerHTML = `<div class="map-empty"><span>${clusters.unmapped.length} 个小区缺少坐标，暂无法定位。</span><button type="button" class="btn" data-map="toggle-unmapped">查看小区</button></div>`;
    } else if (districtName(q) && !clusters.mapped.length) {
      slot.innerHTML = '<div class="map-empty">当前筛选下，该区没有已定位的小区。</div>';
    } else if (ui.notFoundName) {
      slot.innerHTML = `<div class="map-empty"><span>地图库暂无「${esc(ui.notFoundName)}」</span><button type="button" class="btn primary" data-map-fetch="${esc(ui.notFoundName)}">定向采集并上地图</button><button type="button" class="btn" data-map-locate="${esc(ui.notFoundName)}">仅补坐标</button></div>`;
    } else {
      slot.innerHTML = '';
    }
  }

  function renderDrawer() {
    const slot = $('map-drawer-slot');
    if (!slot) return;
    if (group && !ui.selectedKey) return renderGroup(slot);
    const comm = ui.selectedKey ? findCommunity(ui.selectedKey) : null;
    if (!comm) { slot.innerHTML = ''; return; }
    const loc = [comm.district, comm.bizcircle].filter(Boolean).join(' · ') || '深圳';
    const accuracy = scopeLabels.get(comm.coordScope) || '已落图';
    const subtitle = [comm.coordHint, comm.metro, comm.address].filter(Boolean).join(' · ');
    const tab = ui.drawerTab === 'refs' || (!comm.listings.length && comm.refs.length) ? 'refs' : 'listings';
    const refLabel = ui.refPeriod && ui.refPeriod !== 'all'
      ? refPeriods.find(([value]) => value === ui.refPeriod)[1] + '参考均价' : '成交参考均价';
    const rows = tab === 'listings' ? comm.listings : comm.refs;
    const renderRow = tab === 'listings'
      ? (it, idx) => {
        const e = it.extra || {};
        const spec = [e.historical && '历史', e.layout, e.area_sqm && '建面' + e.area_sqm + '㎡', e.inner_area_sqm && '套内' + e.inner_area_sqm + '㎡', e.orientation && e.orientation.replace(/向$/, '') + '向', e.floor_desc].filter(Boolean).join(' · ');
        return `<button type="button" class="md-item" data-map-listing="${idx}">
          <span class="md-item-main"><strong>${esc(e.source_title || it.title)}</strong><small>${esc(spec || '规格待核对')}</small></span>
          <span class="md-item-price"><b>${e.total_price_wan ? esc(e.total_price_wan) + '万' : '待核对'}</b><small>${e.unit_conflict ? '单价待核对' : e.unit_price ? num(e.unit_price) + '元/㎡' : esc(e.engine_source || '')}</small></span>
        </button>`;
      } : (r, idx) => {
        const u = unitPrice(r.price, r.area);
        return `<button type="button" class="md-item" data-map-ref="${idx}">
          <span class="md-item-main"><strong>${esc(r.spec || r.name)}</strong><small>${esc([r.date || '日期未披露', r.area && r.area + '㎡', r.source].filter(Boolean).join(' · '))}</small></span>
          <span class="md-item-price"><b>${r.price > 0 ? esc(r.price) + '万' : '待核对'}</b><small>${u ? num(u) + '元/㎡' : ''}</small></span>
        </button>`;
      };
    const empty = tab === 'listings' ? '当前筛选下暂无挂牌记录。' : '暂无成交参考。';

    slot.innerHTML = `<aside class="map-drawer" aria-label="${esc(comm.name)} 小区详情">
      <div class="md-head">
        ${group ? `<button type="button" class="md-close" data-map="back-group" aria-label="返回附近小区">${icon('back', 18)}</button>` : ''}
        <div class="md-head-info">
          <div class="md-badges"><span>${esc(loc)}</span>${comm.watched ? '<span class="md-badge">已关注</span>' : ''}${comm.coord ? `<span class="md-badge">${accuracy}</span>` : '<span class="md-badge md-unmapped">缺少坐标，暂无法定位</span>'}</div>
          <h3>${esc(comm.name)}</h3>
          ${subtitle ? `<p class="md-sub">${esc(subtitle)}</p>` : ''}
        </div>
        <button type="button" class="md-close" data-map="close-drawer" aria-label="关闭小区详情">${icon('close', 18)}</button>
      </div>
      <div class="md-kpis">
        <div class="md-kpi"><span>挂牌均价${comm.listingUnitCount < comm.listingCount ? ' · ' + comm.listingUnitCount + ' 套计入' : ''}</span><strong>${comm.avgUnitPrice ? num(comm.avgUnitPrice) + ' 元/㎡' : comm.listingCount ? '暂无单价' : '暂无挂牌'}</strong><small>${comm.listingCount} 套${comm.minPrice && comm.maxPrice ? ' · ' + comm.minPrice + '–' + comm.maxPrice + '万' : ''}</small></div>
        <div class="md-kpi"><span>${refLabel}</span><strong class="ref">${comm.avgRefUnitPrice ? num(comm.avgRefUnitPrice) + ' 元/㎡' : '暂无单价'}</strong><small>${comm.refUnitCount} 条${comm.latestRefDate ? ' · ' + comm.latestRefDate : ''}</small></div>
      </div>
      <div class="md-tabs" role="tablist">
        <button type="button" role="tab" data-map-tab="listings" aria-selected="${tab === 'listings'}">挂牌记录 (${comm.listingCount})</button>
        <button type="button" role="tab" data-map-tab="refs" aria-selected="${tab === 'refs'}">成交参考 (${comm.refCount})</button>
      </div>
      <div class="md-body">${rows.length ? (tab === 'refs' ? trendMarkup(rows, ui.refPeriod) : '') : `<div class="md-empty">${empty}</div>`}</div>
      <div class="md-foot">
        ${comm.coord ? `<button type="button" class="btn" data-map-list="${esc(comm.name)}">在列表看全部</button>`
          : `<button type="button" class="btn" data-map-locate="${esc(comm.name)}" ${ui.locating.has(comm.key) ? 'disabled' : ''}>${ui.locating.has(comm.key) ? '定位中…' : '补坐标'}</button>`}
        <button type="button" class="btn primary" data-map-fetch="${esc(comm.name)}">${comm.watched ? '刷新挂牌' : '采集该小区'}</button>
      </div>
    </aside>`;
    if (rows.length) fillRows(slot, rows, renderRow);
  }

  function closeDrawer() {
    group = null;
    ui.selectedKey = '';
    markers.select('');
    renderDrawer();
    renderEmptyHint();
  }

  // Place a searched or obscured pin in the part of the map the drawer leaves visible.
  function reveal(coord, fly, instant = false) {
    const mobile = matchMedia('(max-width: 760px)').matches;
    const size = map.getSize();
    const freeWidth = mobile ? size.x : size.x - 388;
    const freeHeight = mobile ? size.y - Math.min(Math.max(size.y * 0.72, 340), 480) - 8 : size.y;
    const point = map.latLngToContainerPoint(coord);
    if (!fly && point.x >= 0 && point.y >= 0 && point.y <= freeHeight - 12 &&
        point.x <= freeWidth - (mobile ? 0 : 124)) return;
    const zoom = fly ? Math.max(map.getZoom(), 14) : map.getZoom();
    const center = map.unproject(map.project(coord, zoom).add([(size.x - freeWidth) / 2, (size.y - freeHeight) / 2 - 20]), zoom);
    if (instant || matchMedia('(prefers-reduced-motion: reduce)').matches) map.setView(center, zoom, { animate: false });
    else if (fly) map.flyTo(center, zoom, { duration: 0.4 });
    else map.panTo(center, { duration: 0.22 });
  }

  function selectCommunity(keyOrName, fly = true, fromGroup = false) {
    const comm = findCommunity(keyOrName);
    if (!comm || !map) return false;
    if (!fromGroup) group = null;
    ui.selectedKey = comm.key;
    ui.drawerTab = ui.refPeriod || !comm.listings.length || (!comm.coord && comm.refCount) ? 'refs' : 'listings';
    markers.select(comm.key);
    renderDrawer();
    if (comm.coord) reveal(comm.coord, fly);
    return true;
  }

  async function locate(name) {
    const cleaned = String(name || '').trim();
    if (!cleaned) return;
    const key = canonicalCommunityKey(cleaned);
    if (ui.locating.has(key)) return;
    ui.locating.add(key);
    renderDock();
    if (ui.selectedKey === key) renderDrawer();
    try {
      const res = await api('house/coords/locate', { name: cleaned });
      state.coords = res.coords || state.coords;
      if (!mountedEl?.isConnected) return;
      ui.notFoundName = '';
      ui.showUnmapped = false;
      recompute();
      renderDock();
      renderEmptyHint();
      if (!selectCommunity(res.coord.name, true)) selectCommunity(cleaned, true);
      updateMarkers();
      toast(`已定位「${res.coord.name}」并标注到地图`);
    } catch (e) {
      toast(e.message);
    } finally {
      ui.locating.delete(key);
      renderDock();
      if (ui.selectedKey === key && !findCommunity(key)?.coord) renderDrawer();
    }
  }

  function syncToolbar() {
    $('map-ref-period').value = ui.refPeriod;
    mountedEl?.closest('.map-shell')?.querySelectorAll('[data-map]').forEach(btn => {
      if (btn.dataset.map === 'watched') btn.setAttribute('aria-pressed', String(ui.onlyWatched));
    });
    mountedEl?.closest('.map-shell')?.querySelectorAll('[data-map-mode]').forEach(btn => {
      btn.setAttribute('aria-pressed', String(btn.dataset.mapMode === ui.mode));
    });
    mountedEl?.closest('.map-shell')?.querySelectorAll('[data-map-base]').forEach(btn => {
      btn.setAttribute('aria-pressed', String(btn.dataset.mapBase === ui.basemap));
    });
  }

  function refresh() {
    group = null;
    ui.unmappedPage = 1;
    recompute();
    if (ui.selectedKey && !findCommunity(ui.selectedKey)) ui.selectedKey = '';
    syncToolbar();
    updateMarkers();
    renderDock();
    renderEmptyHint();
    renderDrawer();
  }

  function setRefPeriod(value) {
    ui.refPeriod = value;
    ui.notFoundName = '';
    ui.drawerTab = value ? 'refs' : 'listings';
    refresh();
    if (!ui.selectedKey) fitResults();
  }

  function paint(focusName = '') {
    $('rail').hidden = true;
    $('rail').innerHTML = '';
    $('overview').innerHTML = '';
    $('searchbar').innerHTML = '';
    $('scope').innerHTML = '';
    $('messages').innerHTML = '';
    $('pager').innerHTML = '';
    $('cards').setAttribute('aria-busy', 'false');
    if (!$('house-map')) {
      $('cards').innerHTML = layoutMarkup();
      $('map-q').addEventListener('input', e => {
        if (ui.q && !e.target.value) handleSearch('');
      });
    }

    const freshMap = !map || mountedEl !== $('house-map');
    if (!ensureMap()) {
      $('cards').innerHTML = '<div class="empty"><strong>地图组件加载失败</strong><p>请刷新页面后重试。</p></div>';
      return;
    }

    group = null;
    recompute();
    if (focusName) {
      ui.selectedKey = ui.notFoundName = '';
      ui.showUnmapped = false;
      ui.unmappedPage = 1;
      let target = findCommunity(focusName);
      if (!target) {
        // A link from the catalogue must still work after an unrelated map search.
        ui.onlyWatched = false;
        ui.refPeriod = '';
        ui.q = ui.maxWan = ui.rooms = '';
        $('map-q').value = $('map-budget').value = $('map-rooms').value = '';
        recompute();
        target = findCommunity(focusName);
      }
      if (target?.coord) {
        ui.selectedKey = target.key;
        ui.drawerTab = ui.refPeriod || !target.listings.length ? 'refs' : 'listings';
        reveal(target.coord, true, true);
      } else {
        handleSearch(target?.name || focusName);
        syncToolbar();
        return;
      }
    } else if (!savedView && !ui.selectedKey && !ui.q && freshMap) {
      if (clusters.mapped.length === 1) map.setView(clusters.mapped[0].coord, 13);
      else fitResults();
    }
    syncToolbar();
    updateMarkers();
    renderDock();
    renderEmptyHint();
    renderDrawer();
  }

  function handleSearch(raw) {
    const q = String(raw || '').trim();
    ui.q = q;
    ui.notFoundName = '';
    ui.unmappedPage = 1;
    ui.showUnmapped = false;
    $('map-q').value = q;
    recompute();
    const key = canonicalCommunityKey(q);
    const only = clusters.mapped.length + clusters.unmapped.length === 1;
    const target = q && !districtName(q) && (findCommunity(key)
      || (only && (clusters.mapped[0] || clusters.unmapped[0])));
    if (target) selectCommunity(target.key);
    else {
      if (q && !clusters.mapped.length && clusters.unmapped.length) ui.showUnmapped = true;
      closeDrawer();
      if (clusters.mapped.length) fitResults();
      else if (q && !clusters.unmapped.length && !districtName(q)) ui.notFoundName = q;
    }
    updateMarkers();
    renderDock();
    renderEmptyHint();
  }

  function handleClick(e) {
    const mapShell = e.target.closest('.map-shell');
    if (!mapShell) return false;

    const btn = e.target.closest('button');
    if (!btn) return false;

    if (btn.dataset.map === 'watched') { ui.onlyWatched = !ui.onlyWatched; refresh(); return true; }
    if (btn.dataset.map === 'clear-period') { setRefPeriod(''); return true; }
    if (btn.dataset.map === 'toggle-unmapped' || btn.dataset.map === 'close-unmapped') {
      ui.showUnmapped = btn.dataset.map === 'toggle-unmapped' && !ui.showUnmapped;
      renderDock();
      renderEmptyHint();
      return true;
    }
    if (btn.dataset.map === 'prev-unmapped' || btn.dataset.map === 'next-unmapped') {
      const step = btn.dataset.map === 'prev-unmapped' ? -1 : 1;
      showUnmappedPage(ui.unmappedPage + step, `[data-map="${btn.dataset.map}"]`);
      return true;
    }
    if (btn.dataset.mapUnmapped) { selectCommunity(btn.dataset.mapUnmapped, false); return true; }
    if (btn.dataset.map === 'close-drawer') { closeDrawer(); return true; }
    if (group && btn.dataset.map === 'zoom-group') { zoomGroup(); return true; }
    if (group && btn.dataset.map === 'back-group') { openGroup(group.rows, group.district); return true; }
    if (group && btn.dataset.mapMember != null) {
      const row = group.rows[Number(btn.dataset.mapMember)];
      if (group.district) zoomDistrict(row);
      else selectCommunity(row.key, true, true);
      return true;
    }
    if (btn.dataset.mapMode) {
      ui.mode = btn.dataset.mapMode;
      syncToolbar();
      if (group) closeDrawer();
      updateMarkers();
      if (!ui.q && !ui.selectedKey && map?.getZoom() <= 11) fitResults();
      return true;
    }
    if (btn.dataset.mapBase) { ui.basemap = btn.dataset.mapBase; syncToolbar(); applyBasemap(); return true; }
    if (btn.dataset.mapLocate) { locate(btn.dataset.mapLocate); return true; }
    if (btn.dataset.mapFetch) { fetchCommunity(btn.dataset.mapFetch, btn); return true; }
    if (btn.dataset.mapList) { onJumpList(btn.dataset.mapList); return true; }
    if (btn.dataset.mapTab) { ui.drawerTab = btn.dataset.mapTab; renderDrawer(); return true; }
    if (btn.dataset.mapListing != null) {
      const comm = findCommunity(ui.selectedKey);
      const item = comm?.listings[Number(btn.dataset.mapListing)];
      if (item) details.handle('open', item);
      return true;
    }
    if (btn.dataset.mapRef != null) {
      const comm = findCommunity(ui.selectedKey);
      const row = comm?.refs[Number(btn.dataset.mapRef)];
      if (row) refs.inspectRow(row);
      return true;
    }
    return false;
  }

  function handleChange(e) {
    if (e.target.id === 'map-unmapped-page') { showUnmappedPage(Number(e.target.value), '#map-unmapped-page'); return true; }
    if (e.target.id === 'map-ref-period') { setRefPeriod(e.target.value); return true; }
    if (e.target.id === 'map-budget') { ui.maxWan = e.target.value; refresh(); return true; }
    if (e.target.id === 'map-rooms') { ui.rooms = e.target.value; refresh(); return true; }
    return false;
  }

  function handleSubmit(form) {
    if (form.id !== 'map-search-form') return false;
    handleSearch($('map-q')?.value || '');
    return true;
  }

  return { paint, refresh, unmount, handleClick, handleChange, handleSubmit, selectCommunity };
}
