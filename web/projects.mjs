// Pure house-viewing route definitions.
export const project = {
  name: '看房',
  listings: '房源库',
  map: '地图找房',
  saved: '看房清单',
  references: '二手房成交参考',
};

export const isListingRef = ref => /^(?:(?:fang-)?\d+|snap-(?:leyoujia-[A-Za-z0-9_-]{1,100}|(?:fang|beike)-\d{1,30}))$/.test(ref);

export function projectRoute(hash) {
  const match = hash.match(/^#house(?:\/(map|references|candidates))?$/);
  if (match) return { view: match[1] || 'house' };
  const listing = hash.startsWith('#house/') && hash.slice(7);
  if (listing && isListingRef(listing)) return { view: 'house', listing };
  if (hash === '#references' || hash === '#candidates') return { view: hash.slice(1) };
  if (hash === '#xiaohongshu') return { view: 'references', account: true };
  return { view: 'house' };
}

export function projectLink(view) {
  const section = view === 'map' || view === 'references' || view === 'candidates' ? '/' + view : '';
  return '#house' + section;
}

export function researchRecord(row) {
  // A bulk public list and an individually researched source both carry
  // review dates. Keep the research filter specific to individual research.
  if (row.source === '深圳中原地产' && row.url?.startsWith('https://sz.centanet.com/chengjiao/')) return false;
  if (row.source?.startsWith('房天下') && row.note?.includes('房天下公开成交列表定向采集')) return false;
  return /〔\d{4}年\d{1,2}月调研〕/.test(row.note);
}
