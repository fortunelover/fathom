import { esc } from './ui.js';
import { layoutMapPins } from './map-layout.mjs';

// Reserve space for a group button before collision detection, so adding a
// neighbour never makes a label overlap the next one. No per-marker DOM reads.
function sizeOf(row, district, small) {
  if (district) {
    const d = small ? 64 : 72;
    return { width: d, height: d, anchorY: d / 2 };
  }
  const name = Math.min(small ? 84 : 120, row.name.length * (small ? 12 : 13));
  const label = Math.max(96, name + 30 + row.priceTag.length * 8 + 7);
  return { width: label + 40, height: 46, anchorY: 46 };
}

const counts = row => [row.listingCount && row.listingCount + '套', row.refCount && row.refCount + '条成交'].filter(Boolean).join(' · ');

function districtButton(row, n) {
  if (n > 1) {
    return `<button type="button" class="fm-dist fm-multiple" aria-label="查看这 ${n} 个行政区"><strong>${n} 个区</strong><b>展开</b></button>`;
  }
  const price = row.priceTag;
  const label = esc(`${row.name} ${price} ${counts(row)}`);
  // Keep both counts in the accessible label even when the 64px marker only
  // has room for the metric associated with the displayed price.
  const both = row.listingCount && row.refCount && String(row.listingCount).length + String(row.refCount).length <= 4;
  const count = both ? `${row.listingCount}套·${row.refCount}条`
    : row.refCount && !price.startsWith('挂') ? row.refCount + '条成交' : row.listingCount + '套挂牌';
  return `<button type="button" class="fm-dist" aria-label="${label}" title="${label}"><strong>${esc(row.name.replace(/新区$|区$/, ''))}</strong><b>${esc(price)}</b><small>${esc(count)}</small></button>`;
}

function communityButton(row, n) {
  const cls = row.watched ? 'pin-watched' : row.refCount ? 'pin-ref' : 'pin-normal';
  const group = n > 1 ? `<button type="button" class="fm-more" title="查看附近 ${n} 个小区" aria-label="查看附近 ${n} 个小区">+${n - 1}</button>` : '';
  return `<div class="fm-tag ${cls}">
    <button type="button" class="fm-pin ${cls}" aria-label="${esc(row.name)} ${esc(row.priceTag)}" aria-pressed="false">
      <span class="fm-pin-row"><span class="fm-pin-name">${esc(row.name)}</span><span class="fm-pin-price">${esc(row.priceTag)}</span></span>
      <span class="fm-pin-meta">${esc(counts(row))}</span>
    </button>${group}</div>`;
}

export function createMapMarkers({ map, L, onSelect, onGroup, onDistrict }) {
  const visible = new Map();
  let clusters, allowDistricts, selected = '', frame = 0;

  function setActive(entry, active) {
    const button = entry?.marker.getElement()?.querySelector('.fm-pin');
    if (!button) return;
    button.classList.toggle('pin-active', active);
    button.setAttribute('aria-pressed', String(active));
    entry.marker.setZIndexOffset(active ? 1200 : 0);
  }

  function select(key) {
    if (selected === key) return;
    setActive(visible.get(selected), false);
    selected = key;
    setActive(visible.get(selected), true);
  }

  function click(entry, e) {
    const { members, district } = entry;
    if (members.length > 1 && (district || e.originalEvent.target.closest('.fm-more'))) {
      onGroup(members.map(m => m.row), district);
    } else if (district) onDistrict(members[0].row);
    else onSelect(members[0].key);
  }

  function place({ point, members, x, y }, district) {
    const { key, row, anchorY } = point;
    const width = point.width - (!district && members.length === 1 ? 40 : 0);
    const pos = x === point.x && y === point.y ? point.coord : map.containerPointToLatLng([x, y]);
    let entry = visible.get(key);
    if (entry) {
      const sameLabel = entry.members[0].row === row && entry.members.length === members.length;
      entry.members = members;
      if (!entry.marker.getLatLng().equals(pos)) entry.marker.setLatLng(pos);
      if (sameLabel && entry.width === width) return;
    }
    const html = district ? districtButton(row, members.length) : communityButton(row, members.length);
    if (entry?.html === html && entry.width === width) return;
    const icon = L.divIcon({
      className: district ? 'fm-dist-icon' : 'fm-pin-icon', html,
      iconSize: [width, point.height], iconAnchor: [width / 2, anchorY],
    });
    if (!entry) {
      const marker = L.marker(pos, { icon, keyboard: false, autoPanOnFocus: false });
      entry = { marker, members, district };
      marker.on('click', e => click(entry, e)).addTo(map);
      visible.set(key, entry);
    } else entry.marker.setIcon(icon);
    entry.html = html;
    entry.width = width;
    if (key === selected) setActive(entry, true);
  }

  function draw() {
    frame = 0;
    if (!clusters || !map.getContainer().isConnected) return;
    const { x: width, y: height } = map.getSize();
    const district = allowDistricts && map.getZoom() <= 11;
    const small = width < 710;
    const points = [];
    const bounds = map.getBounds();
    for (const row of district ? clusters.districts : clusters.mapped) {
      const coord = district ? row : row.coord;
      if (!bounds.contains(coord)) continue;
      const { x, y } = map.latLngToContainerPoint(coord);
      const key = district ? 'district:' + row.name : row.key;
      const point = { key, x, y, coord, row, ...sizeOf(row, district, small) };
      if (key === selected) points.unshift(point);
      else points.push(point);
    }
    const obstacles = [{ left: 0, top: 0, right: 46, bottom: 80 }];
    // The temporary missing-coordinates list must not push pins out of the map.
    const dock = map.getContainer().parentElement.querySelector('.map-dock');
    const legend = dock?.querySelector('.map-legend');
    const status = dock?.querySelector('.map-status-btn');
    if (legend && status) obstacles.push({
      left: 0, top: height - legend.offsetHeight - status.offsetHeight - 20,
      right: Math.max(legend.offsetWidth, status.offsetWidth) + 12, bottom: height,
    });
    const groups = layoutMapPins(points, { width, height, obstacles, gap: 6, padding: 7 });
    const keep = new Set(groups.map(g => g.point.key));
    for (const [key, entry] of visible) {
      if (keep.has(key)) continue;
      entry.marker.remove();
      visible.delete(key);
    }
    for (const group of groups) place(group, district);
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(draw);
  }
  // Leaflet moves the existing marker pane during drags and animated zooms.
  // Reconcile the new viewport once, after all move/resize events for the frame.
  map.on('moveend resize', schedule);
  return {
    select,
    update(data, districts, key) {
      clusters = data;
      allowDistricts = districts;
      select(key);
      schedule();
    },
    destroy() {
      map.off('moveend resize', schedule);
      if (frame) cancelAnimationFrame(frame);
      visible.clear();
    },
  };
}
