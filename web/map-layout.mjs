const overlaps = (a, b, gap) =>
  a.left < b.right + gap && b.left < a.right + gap &&
  a.top < b.bottom + gap && b.top < a.bottom + gap;

// The nearest free spot is either at the desired position or flush with one
// or more control edges. Only try edge combinations when a control is in the way.
function avoidControls(box, controls, fits, gap) {
  if (!controls.some(b => overlaps(box, b, gap))) return box;
  const xs = [0], ys = [0];
  for (const b of controls) {
    xs.push(b.left - gap - box.right, b.right + gap - box.left);
    ys.push(b.top - gap - box.bottom, b.bottom + gap - box.top);
  }
  let best = null, distance = Infinity;
  for (const dx of xs) for (const dy of ys) {
    const d = dx * dx + dy * dy;
    if (d >= distance) continue;
    const candidate = shift(box, dx, dy);
    if (fits(candidate)) { best = candidate; distance = d; }
  }
  return best;
}

function shift(box, dx, dy) {
  return { left: box.left + dx, right: box.right + dx, top: box.top + dy, bottom: box.bottom + dy };
}

// Points arrive in priority order. Keep the representative fixed as later
// points join its group, so dense areas don't pull a label away from its pin.
export function layoutMapPins(points, { width, height, padding = 6, gap = 6, obstacles = [] }) {
  const placed = [];
  const fits = box => box.left >= padding && box.top >= padding &&
    box.right <= width - padding && box.bottom <= height - padding &&
    !obstacles.some(b => overlaps(box, b, gap));

  for (const point of points) {
    const { x, y, width: w, height: h, anchorY = h } = point;
    if (!(x >= 0 && x < width && y >= 0 && y < height &&
      w > 0 && h > 0 && w <= width - 2 * padding && h <= height - 2 * padding)) continue;

    const left = Math.max(padding, Math.min(x - w / 2, width - padding - w));
    const top = Math.max(padding, Math.min(y - anchorY, height - padding - h));
    let box = avoidControls({ left, top, right: left + w, bottom: top + h }, obstacles, fits, gap);
    if (!box) continue;

    let nearest = null, distance = Infinity;
    for (const entry of placed) {
      if (!overlaps(box, entry.box, gap)) continue;
      const d = (entry.pin.x - x) ** 2 + (entry.pin.y - y) ** 2;
      if (d < distance) { nearest = entry; distance = d; }
    }
    if (nearest) {
      // A small nudge can preserve two distinct labels at a zoom boundary.
      const b = nearest.box;
      const moves = [
        [b.left - gap - box.right, 0], [b.right + gap - box.left, 0],
        [0, b.top - gap - box.bottom], [0, b.bottom + gap - box.top],
      ];
      let best = null, limit = Math.min(14, w / 3, h / 3);
      for (const [dx, dy] of moves) {
        const delta = Math.abs(dx) + Math.abs(dy);
        if (delta > limit) continue;
        const candidate = shift(box, dx, dy);
        if (!fits(candidate) || placed.some(entry => overlaps(candidate, entry.box, gap))) continue;
        best = candidate;
        limit = delta;
      }
      if (!best) { nearest.pin.members.push(point); continue; }
      box = best;
    }
    const pin = { point, members: [point], x: box.left + w / 2, y: box.top + anchorY };
    placed.push({ pin, box });
  }
  return placed.map(entry => entry.pin);
}
