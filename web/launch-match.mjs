const norm = s => String(s || '')
  .toLowerCase()
  .replace(/[\s·\-—_()（）【】[\]「」『』,，。./\\]/g, '')
  .replace(/一期/g, '1期').replace(/二期/g, '2期').replace(/三期/g, '3期')
  .replace(/四期/g, '4期').replace(/五期/g, '5期').replace(/六期/g, '6期')
  .replace(/一区/g, '1区').replace(/二区/g, '2区').replace(/三区/g, '3区')
  .replace(/四区/g, '4区').replace(/五区/g, '5区').replace(/六区/g, '6区')
  .replace(/七区/g, '7区').replace(/八区/g, '8区').replace(/九区/g, '9区')
  .replace(/十区/g, '10区');

export function normalizeCommunityKey(name) {
  return norm(name);
}

export function parseFloorInfo(floorDesc) {
  const s = String(floorDesc || '');
  const total = Number(s.match(/共\s*(\d{1,3})\s*层/)?.[1] || s.match(/\/\s*(\d{1,3})\s*层/)?.[1] || 0) || null;
  const tier = /低楼层|底层|低层/.test(s) ? 'low'
    : /中楼层|中层/.test(s) ? 'mid'
    : /高楼层|顶层|高层/.test(s) ? 'high' : '';
  const exactFloor = Number(s.match(/^\s*(\d{1,3})\s*层/)?.[1] || 0) || null;
  return { total, tier, exactFloor };
}

export function parseRoomsCount(layout) {
  const m = String(layout || '').match(/(\d{1,2})\s*[室房]/);
  return m ? Number(m[1]) : null;
}

function orientMatches(listingOrient, targetList) {
  const lo = String(listingOrient || '').replace(/向$/g, '').trim();
  if (!lo || !Array.isArray(targetList) || !targetList.length) return null;
  for (const raw of targetList) {
    const t = String(raw || '').replace(/向$/g, '').trim();
    if (!t) continue;
    if (lo === t || lo.includes(t) || t.includes(lo)) return true;
  }
  return false;
}

function floorInTier(floor, totalFloors, tier) {
  if (!tier || !Number.isFinite(floor) || !Number.isFinite(totalFloors) || totalFloors <= 0) return true;
  const ratio = floor / totalFloors;
  if (tier === 'low') return ratio <= 0.42;
  if (tier === 'mid') return ratio >= 0.25 && ratio <= 0.75;
  if (tier === 'high') return ratio >= 0.58;
  return true;
}

function floorFitsBuilding(totalFloors, building) {
  if (!totalFloors) return { state: 'unknown', reason: '' };
  const range = Array.isArray(building.floorRange) && building.floorRange.length === 2
    ? building.floorRange : (building.floors ? [building.floors, building.floors] : null);
  if (!range) return { state: 'unknown', reason: '' };
  const [lo, hi] = range;
  if (totalFloors >= lo && totalFloors <= hi) {
    return {
      state: 'exact',
      reason: building.floors && totalFloors === building.floors
        ? `总楼层 ${totalFloors} 层吻合`
        : `总楼层 ${totalFloors} 层落在口径区间（${lo}–${hi}层）`,
    };
  }
  if (building.strictFloors) {
    return { state: 'mismatch', reason: `该梯队总楼层为 ${lo === hi ? lo : lo + '–' + hi} 层` };
  }
  if (totalFloors >= lo - 4 && totalFloors <= hi + 4) {
    return { state: 'near', reason: `总楼层 ${totalFloors} 层与公开层数 ${building.floors || lo} 层存在口径差` };
  }
  return { state: 'mismatch', reason: `总楼层 ${totalFloors} 层与公开 ${building.floors || lo} 层差异较大` };
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function buildPriceCompare(listing, filingUnitMin, filingUnitMax, exactTotalWan = null) {
  const area = Number(listing.area_sqm);
  const priceWan = Number(listing.total_price_wan);
  const unitPrice = Number(listing.unit_price) || (priceWan > 0 && area > 0 ? Math.round(priceWan * 10000 / area) : null);
  if (!(unitPrice > 0 && area > 0)) return null;
  let filingUnitAvg = null;
  let filingEstTotalWan = null;
  if (exactTotalWan > 0) {
    filingEstTotalWan = Math.round(exactTotalWan);
    filingUnitAvg = Math.round(exactTotalWan * 10000 / area);
  } else if (filingUnitMin > 0 && filingUnitMax > 0) {
    filingUnitAvg = Math.round((filingUnitMin + filingUnitMax) / 2);
    filingEstTotalWan = Math.round(filingUnitAvg * area / 10000);
  } else if (filingUnitMin > 0) {
    filingUnitAvg = Math.round(filingUnitMin);
    filingEstTotalWan = Math.round(filingUnitAvg * area / 10000);
  }
  if (!(filingUnitAvg > 0)) return null;
  const diffPct = round1((unitPrice - filingUnitAvg) / filingUnitAvg * 100);
  const absPct = Math.abs(diffPct).toFixed(1);
  const label = diffPct <= -1 ? `较开盘备案约低 ${absPct}%`
    : diffPct >= 1 ? `较开盘备案约高 ${absPct}%`
    : '接近当年开盘备案价';
  return {
    filingUnitMin: filingUnitMin || filingUnitAvg,
    filingUnitMax: filingUnitMax || filingUnitAvg,
    filingUnitAvg,
    filingEstTotalWan,
    currentUnitPrice: unitPrice,
    diffPct,
    label,
  };
}

export function findCommunityArchive(archives, communityName) {
  const key = normalizeCommunityKey(communityName);
  if (!key || !Array.isArray(archives)) return null;
  for (const comm of archives) {
    const names = [comm.name, comm.filingName, ...(comm.aliases || [])].filter(Boolean);
    if (names.some(n => normalizeCommunityKey(n) === key)) return comm;
  }
  return null;
}

function matchByFilings(listing, comm, floorInfo, listingRooms) {
  const area = Number(listing.area_sqm);
  if (!(area > 0) || !Array.isArray(comm.filings) || !comm.filings.length) return null;

  let exactRows = comm.filings.filter(f => Number.isFinite(f.area) && Math.abs(f.area - area) <= 0.05);
  let toleranceMode = 'exact';
  if (!exactRows.length) {
    exactRows = comm.filings.filter(f => Number.isFinite(f.area) && Math.abs(f.area - area) <= 0.5);
    toleranceMode = 'near';
  }
  if (!exactRows.length) return null;

  const buildingsById = new Map((comm.buildings || []).map(b => [b.id, b]));
  const buildingsByName = new Map((comm.buildings || []).map(b => [normalizeCommunityKey(b.name), b]));
  const plansById = new Map((comm.plans || []).map(p => [p.id, p]));

  // Narrow by floor tier / total floors when available without discarding all matches
  let rows = exactRows;
  if (floorInfo.total) {
    const tf = rows.filter(r => !r.totalFloors || Math.abs(r.totalFloors - floorInfo.total) <= 3);
    if (tf.length) rows = tf;
  }
  if (floorInfo.tier) {
    const ti = rows.filter(r => floorInTier(r.floor, r.totalFloors || floorInfo.total, floorInfo.tier));
    if (ti.length) rows = ti;
  }
  if (listing.orientation) {
    const oi = rows.filter(r => !r.orientation || orientMatches(listing.orientation, [r.orientation]) !== false);
    if (oi.length) rows = oi;
  }

  // Group by building + unit column
  const groups = new Map();
  for (const r of rows) {
    const bMeta = (r.buildingId && buildingsById.get(r.buildingId)) ||
      buildingsByName.get(normalizeCommunityKey(r.building)) || null;
    const bKey = bMeta?.id || r.building || '未标栋座';
    if (!groups.has(bKey)) {
      groups.set(bKey, {
        buildingId: bMeta?.id || bKey,
        buildingName: bMeta?.name || r.building || '未标栋座',
        floors: bMeta?.floors || r.totalFloors || null,
        elevator: bMeta?.elevator || '',
        ceilingHeight: bMeta?.ceilingHeight || '',
        position: bMeta?.position || '',
        cols: new Set(),
        units: [],
        planIds: new Set(),
        innerAreas: [],
        filingTotals: [],
        filingUnits: [],
      });
    }
    const g = groups.get(bKey);
    if (r.col) g.cols.add(String(r.col));
    g.units.push(r);
    if (r.planId) g.planIds.add(r.planId);
    if (r.innerArea > 0) g.innerAreas.push(r.innerArea);
    if (r.filingTotalWan > 0) g.filingTotals.push(r.filingTotalWan);
    if (r.filingUnitPrice > 0) g.filingUnits.push(r.filingUnitPrice);
  }

  const candidates = [...groups.values()].map(g => {
    const cols = [...g.cols].sort();
    const minTotal = g.filingTotals.length ? Math.round(Math.min(...g.filingTotals)) : null;
    const maxTotal = g.filingTotals.length ? Math.round(Math.max(...g.filingTotals)) : null;
    const minUnit = g.filingUnits.length ? Math.round(Math.min(...g.filingUnits)) : null;
    const maxUnit = g.filingUnits.length ? Math.round(Math.max(...g.filingUnits)) : null;
    const sampleUnits = g.units.slice(0, 4).map(u => u.unit).filter(Boolean);
    const reasons = [
      toleranceMode === 'exact'
        ? `分户备案表精确命中建面 ${area}㎡（${g.units.length} 套候选）`
        : `分户备案表 ±0.5㎡ 容差命中（${g.units.length} 套候选）`,
    ];
    if (cols.length) reasons.push(`命中房号列：${cols.map(c => c + '户型').join(' / ')}`);
    if (floorInfo.tier) {
      const label = { low: '低楼层', mid: '中楼层', high: '高楼层' }[floorInfo.tier];
      reasons.push(`已按${label}收窄楼层段`);
    }
    return {
      buildingId: g.buildingId,
      buildingName: g.buildingName,
      floors: g.floors,
      elevator: g.elevator,
      ceilingHeight: g.ceilingHeight,
      position: g.position,
      unitCols: cols,
      exactUnitsCount: g.units.length,
      sampleUnits,
      filingInnerAvg: g.innerAreas.length ? round1(g.innerAreas.reduce((a, b) => a + b, 0) / g.innerAreas.length) : null,
      filingRangeWan: minTotal && maxTotal ? [minTotal, maxTotal] : null,
      filingUnitRange: minUnit && maxUnit ? [minUnit, maxUnit] : null,
      reasons,
    };
  }).sort((a, b) => b.exactUnitsCount - a.exactUnitsCount || a.buildingName.localeCompare(b.buildingName, 'zh-CN'));

  // Pick matched plan if any
  const planId = [...groups.values()].flatMap(g => [...g.planIds])[0];
  let plan = planId ? plansById.get(planId) : null;
  if (!plan && Array.isArray(comm.plans)) {
    plan = comm.plans.find(p => Array.isArray(p.areaRange) && area >= p.areaRange[0] && area <= p.areaRange[1]) || null;
  }

  const allTotals = rows.map(r => r.filingTotalWan).filter(n => n > 0);
  const allUnits = rows.map(r => r.filingUnitPrice).filter(n => n > 0);
  const avgTotal = allTotals.length ? allTotals.reduce((a, b) => a + b, 0) / allTotals.length : null;
  const minUnit = allUnits.length ? Math.min(...allUnits) : plan?.filingUnitPrice?.[0] || comm.filingPriceRange?.[0] || null;
  const maxUnit = allUnits.length ? Math.max(...allUnits) : plan?.filingUnitPrice?.[1] || comm.filingPriceRange?.[1] || null;
  const priceCompare = buildPriceCompare(listing, minUnit, maxUnit, avgTotal);

  const uniqueLock = toleranceMode === 'exact' && candidates.length === 1 && candidates[0].unitCols.length <= 1;
  const confidence = uniqueLock ? 'exact' : toleranceMode === 'exact' ? 'high' : 'medium';
  const confidenceLabel = uniqueLock ? '分户精确锁定'
    : toleranceMode === 'exact' ? '分户精准候选' : '分户容差候选';

  const roomDiffNote = plan?.rooms && listingRooms && listingRooms !== plan.rooms
    ? `挂牌标注 ${listingRooms}室，开盘原户型为 ${plan.layout || plan.rooms + '室'}（可能含拓展或业主改格局）` : '';

  return {
    mode: 'filing',
    confidence,
    confidenceLabel,
    communityName: comm.name,
    filingName: comm.filingName || '',
    launchDate: comm.launchDate || '',
    saleType: comm.saleType || '',
    filingAvgPrice: comm.filingAvgPrice || null,
    filingCount: comm.filings.length,
    sourceNote: comm.sourceNote || '',
    plan: plan ? {
      id: plan.id, code: plan.code, nominalArea: plan.nominalArea, layout: plan.layout,
      rooms: plan.rooms, features: plan.features || '', giftNote: plan.giftNote || '',
      filingUnitPrice: plan.filingUnitPrice || null, image: plan.image || '', imageSource: plan.imageSource || '',
    } : null,
    candidates,
    roomDiffNote,
    priceCompare,
  };
}

export function matchListingLaunch(listing, archives) {
  if (!listing || !Array.isArray(archives) || !archives.length) return null;
  const comm = findCommunityArchive(archives, listing.community_name);
  if (!comm) return null;

  const area = Number(listing.area_sqm);
  if (!(area > 0)) return null;
  const floorInfo = parseFloorInfo(listing.floor_desc);
  const listingRooms = parseRoomsCount(listing.layout);

  // Mode A: exact/near unit-level filing table match takes priority when imported
  const filingHit = matchByFilings(listing, comm, floorInfo, listingRooms);
  if (filingHit) return filingHit;

  // Mode B: blueprint + building distribution matching
  const plans = Array.isArray(comm.plans) ? comm.plans : [];
  let plan = plans.find(p => Array.isArray(p.areaRange) && area >= p.areaRange[0] && area <= p.areaRange[1]);
  let areaMode = 'range';
  if (!plan) {
    let best = null, bestDist = Infinity;
    for (const p of plans) {
      const [lo, hi] = Array.isArray(p.areaRange) ? p.areaRange : [p.nominalArea, p.nominalArea];
      const d = area < lo ? lo - area : area > hi ? area - hi : 0;
      if (d <= 2.5 && d < bestDist) { bestDist = d; best = p; }
    }
    plan = best;
    areaMode = 'near';
  }
  if (!plan) return null;

  const buildingMap = new Map((comm.buildings || []).map(b => [b.id, b]));
  const rawBuildings = (plan.buildingIds || []).map(id => buildingMap.get(id)).filter(Boolean);

  const scored = rawBuildings.map(b => {
    const fCheck = floorFitsBuilding(floorInfo.total, b);
    const cols = (b.unitColumns || []).filter(c => !c.planId || c.planId === plan.id);
    const colOrients = cols.map(c => c.orientation).filter(Boolean);
    const orientHit = orientMatches(listing.orientation, colOrients.length ? colOrients : plan.orientations);
    const matchingCols = listing.orientation && cols.length
      ? cols.filter(c => orientMatches(listing.orientation, [c.orientation]) !== false)
      : cols;
    const reasons = [
      areaMode === 'range'
        ? `建面 ${area}㎡ 命中「${plan.code}」（${plan.areaRange[0]}–${plan.areaRange[1]}㎡）`
        : `建面 ${area}㎡ 接近「${plan.code}」（标称约 ${plan.nominalArea}㎡）`,
    ];
    if (rawBuildings.length === 1) reasons.push(`全小区仅 ${b.name} 规划有该面积段`);
    if (fCheck.reason) reasons.push(fCheck.reason);
    if (orientHit === true && listing.orientation) reasons.push(`朝向（${listing.orientation}）吻合`);
    if (matchingCols.length) {
      reasons.push(`对应房号列：${matchingCols.map(c => c.col + (c.orientation ? '(' + c.orientation + ')' : '')).join(' / ')}`);
    }
    let score = 0;
    if (fCheck.state === 'exact') score += 3;
    else if (fCheck.state === 'near') score += 1;
    else if (fCheck.state === 'mismatch') score -= 4;
    if (orientHit === true) score += 2;
    else if (orientHit === false) score -= 1;
    return {
      building: b,
      fCheck,
      orientHit,
      score,
      candidate: {
        buildingId: b.id,
        buildingName: b.name,
        floors: b.floors || null,
        elevator: b.elevator || '',
        ceilingHeight: b.ceilingHeight || '',
        position: b.position || '',
        unitCols: matchingCols.map(c => c.col),
        reasons,
      },
    };
  });

  // Drop hard floor mismatches if other candidates survive
  let kept = scored.filter(s => s.fCheck.state !== 'mismatch');
  if (!kept.length) kept = scored;
  // Prefer exact floor matches when present and others are only near/unknown
  if (kept.some(s => s.fCheck.state === 'exact') && kept.some(s => s.fCheck.state !== 'exact')) {
    const strict = kept.filter(s => s.fCheck.state === 'exact');
    if (strict.length) kept = strict;
  }
  kept.sort((a, b) => b.score - a.score || a.candidate.buildingName.localeCompare(b.candidate.buildingName, 'zh-CN'));
  const candidates = kept.map(s => s.candidate);

  const uniqueTower = areaMode === 'range' && candidates.length === 1 && !comm.tierGrouped;
  const confidence = uniqueTower ? 'high'
    : areaMode === 'range' && candidates.length <= 2 ? 'medium' : 'low';
  const confidenceLabel = uniqueTower ? '唯一栋座锁定'
    : comm.tierGrouped && candidates.length === 1 ? '楼层梯队锁定'
    : candidates.length <= 2 ? '高置信候选' : '多栋同户型候选';

  const priceRange = Array.isArray(plan.filingUnitPrice) && plan.filingUnitPrice.length === 2
    ? plan.filingUnitPrice
    : (Array.isArray(comm.filingPriceRange) ? comm.filingPriceRange : null);
  const priceCompare = priceRange ? buildPriceCompare(listing, priceRange[0], priceRange[1]) : null;

  const roomDiffNote = plan.rooms && listingRooms && listingRooms !== plan.rooms
    ? `挂牌写作 ${listingRooms}室，开盘原户型为 ${plan.layout || plan.rooms + '室'}（可能存在拓展空间或业主改格局）` : '';

  return {
    mode: 'blueprint',
    confidence,
    confidenceLabel,
    communityName: comm.name,
    filingName: comm.filingName || '',
    launchDate: comm.launchDate || '',
    saleType: comm.saleType || '',
    filingAvgPrice: comm.filingAvgPrice || null,
    filingCount: Array.isArray(comm.filings) ? comm.filings.length : 0,
    sourceNote: comm.sourceNote || '',
    plan: {
      id: plan.id, code: plan.code, nominalArea: plan.nominalArea, layout: plan.layout,
      rooms: plan.rooms, features: plan.features || '', giftNote: plan.giftNote || '',
      filingUnitPrice: plan.filingUnitPrice || null, image: plan.image || '', imageSource: plan.imageSource || '',
    },
    candidates,
    roomDiffNote,
    priceCompare,
  };
}

export function summarizeLaunchArchive(comm, items = []) {
  const matchedItems = items.filter(it => it.extra?.launch_match?.communityName === comm.name);
  const buildingCounts = new Map();
  const planCounts = new Map();
  for (const it of matchedItems) {
    const m = it.extra.launch_match;
    if (m.plan?.id) planCounts.set(m.plan.id, (planCounts.get(m.plan.id) || 0) + 1);
    for (const c of m.candidates || []) {
      buildingCounts.set(c.buildingId, (buildingCounts.get(c.buildingId) || 0) + 1);
    }
  }
  return {
    name: comm.name,
    filingName: comm.filingName || '',
    aliases: comm.aliases || [],
    launchDate: comm.launchDate || '',
    saleType: comm.saleType || '',
    totalUnits: comm.totalUnits || null,
    filingAvgPrice: comm.filingAvgPrice || null,
    filingPriceRange: comm.filingPriceRange || null,
    tierGrouped: !!comm.tierGrouped,
    sourceNote: comm.sourceNote || '',
    filingCount: Array.isArray(comm.filings) ? comm.filings.length : 0,
    matchedListingCount: matchedItems.length,
    buildings: (comm.buildings || []).map(b => ({
      id: b.id,
      name: b.name,
      floors: b.floors || null,
      floorRange: b.floorRange || null,
      elevator: b.elevator || '',
      ceilingHeight: b.ceilingHeight || '',
      position: b.position || '',
      planIds: b.planIds || [],
      matchedCount: buildingCounts.get(b.id) || 0,
    })),
    plans: (comm.plans || []).map(p => ({
      id: p.id,
      code: p.code,
      nominalArea: p.nominalArea,
      areaRange: p.areaRange || null,
      layout: p.layout || '',
      rooms: p.rooms || null,
      buildingIds: p.buildingIds || [],
      filingUnitPrice: p.filingUnitPrice || null,
      features: p.features || '',
      giftNote: p.giftNote || '',
      image: p.image || '',
      imageSource: p.imageSource || '',
      matchedCount: planCounts.get(p.id) || 0,
    })),
  };
}
