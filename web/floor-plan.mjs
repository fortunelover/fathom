// The plan is an approximate inventory of labelled spaces, not a survey.
export function planFacts(v) {
  const rooms = v.floor_plan?.spaces;
  if (!Array.isArray(rooms) || !rooms.length) return null;
  const sums = { indoor:0, balcony:0, other:0 };
  const names = new Set();
  for (const {name,kind,area} of rooms) {
    if (!name || names.has(name) || !Object.hasOwn(sums,kind) ||
        !Number.isFinite(area) || area <= 0) return null;
    names.add(name);
    sums[kind] += Math.round(area * 100);
  }
  if (!sums.indoor) return null;
  const {indoor,balcony,other} = sums;
  const gross = Math.round(v.area_sqm * 100);
  const inner = Math.round(v.inner_area_sqm * 100);
  return { indoor:indoor/100, balcony:balcony/100, other:other/100,
    total:(indoor+balcony+other)/100, overGross:gross > 0 && indoor > gross,
    overInner:inner > 0 && indoor > inner };
}

export function selectedArea(spaces, included) {
  return spaces.reduce((n, s, i) => n + (included[i] ? Math.round(s.area * 100) : 0), 0) / 100;
}
