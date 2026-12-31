export const $ = id => document.getElementById(id);
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
}

const paths = {
  account: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2"/>',
  scan: '<path d="M3 8V4a1 1 0 0 1 1-1h4m8 0h4a1 1 0 0 1 1 1v4m0 8v4a1 1 0 0 1-1 1h-4m-8 0H4a1 1 0 0 1-1-1v-4m1-4h16"/>',
  book: '<path d="M5 4h15v16H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm-2 13c0-1.3.8-2 2-2h15M8 8h7m-7 3h4"/>',
  car: '<path d="M3 11l2.2-5A2 2 0 0 1 7 5h10a2 2 0 0 1 1.8 1.1L21 11M5 18v2m14-2v2M6 14h2m8 0h2"/><rect x="2" y="10" width="20" height="8" rx="2.5"/>',
  house: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5.5v-7h-5v7H4a1 1 0 0 1-1-1z"/>',
  map: '<path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3zM9 3v15m6-12v15"/>',
  save: '<path d="M5 5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16l-7-4.5L5 21Z"/>',
  compare: '<rect x="3" y="4" width="7" height="16" rx="2"/><rect x="14" y="4" width="7" height="16" rx="2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  menu: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  search: '<circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/>',
  filter: '<path d="M3 7h3m5 0h10M3 17h10m5 0h3"/><circle cx="8.5" cy="7" r="2.5"/><circle cx="15.5" cy="17" r="2.5"/>',
  prev: '<path d="m14.5 6-6 6 6 6"/>',
  next: '<path d="m9.5 6 6 6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  sort: '<path d="M7 20V4m-4 4 4-4 4 4m6-4v16m-4-4 4 4 4-4"/>',
  go: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  back: '<path d="M20 12H5m6-6-6 6 6 6"/>',
  external: '<path d="M14 4h6v6m0-6L9 15m1-10H5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-5"/>',
  refresh: '<path d="M20 10a8 8 0 1 0-1.6 7M20 4v6h-6"/>',
  edit: '<path d="M4 20l5-1L21 7l-4-4L5 15zM14 6l4 4"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  link: '<path d="M10 6l2-2a5.66 5.66 0 0 1 8 8l-3 3m-3 3-2 2a5.66 5.66 0 0 1-8-8l3-3m2 6 6-6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.5"/>',
  pin: '<path d="M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0Z"/><circle cx="12" cy="10" r="2.5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
};
export function icon(name, size=20) {
  return `<svg aria-hidden="true" focusable="false" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">${paths[name]}</svg>`;
}
export function action(id, label, glyph='', style='', attrs='') {
  return `<button type="button" class="btn ${style}" data-action="${id}" ${attrs}>${glyph ? icon(glyph) : ''}${esc(label)}</button>`;
}
export function small(id, label, glyph, attrs='') {
  return action(id,'',glyph,'square',`aria-label="${esc(label)}" title="${esc(label)}" ${attrs}`);
}
export function external(url, label='查看原帖') {
  if (!/^https?:\/\//i.test(url)) return '';
  return `<a class="btn" target="_blank" rel="noopener noreferrer" href="${esc(url)}">${esc(label)}${icon('external',16)}</a>`;
}
export function options(pairs, value) {
  return pairs.map(([key,label])=>`<option value="${esc(key)}" ${String(key)===String(value)?'selected':''}>${esc(label)}</option>`).join('');
}
let timer;
export function toast(message) {
  clearTimeout(timer);
  $('toast').textContent = message;
  timer = setTimeout(()=> { $('toast').textContent = ''; }, 3100);
}
export async function api(route, body, signal) {
  let res;
  try {
    res = await fetch('api/' + route, { cache: 'no-store', signal, ...(body ? {
      method:'POST', headers:{ 'Content-Type':'application/json' }, body: JSON.stringify(body),
    } : {}) });
  } catch(err) {
    if (err.name==='AbortError') throw err;
    throw new Error('暂时连不上 Fathom，请检查网络后重试');
  }
  if (!res.ok) throw new Error('服务暂时不可用（' + res.status + '）');
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || data.results?.find(r=>r.error)?.error || '没有取得有效记录');
  return data;
}
export const shortTime = t => t ? String(t).replace('T',' ').slice(5,16).replace('-','/') : '时间未知';
export const fullTime = t => t ? String(t).replace('T',' ').slice(0,16) : '待核对';
export const pairs = rows => (rows||[]).map(({value,label}) => [value,label]);

export function shell(title, body, footer='', kind='', back=false) {
  const box = $('modal');
  box.className = kind;
  box.innerHTML = `<div class="dialog-frame"><div class="modal-head">${back?small('back','返回','back'):''}
    <h2 id="modalName" tabindex="-1">${esc(title)}</h2>${small('close','关闭','close')}</div>
    <div class="body">${body}</div><div class="form-error" role="alert"></div>
    ${footer?`<div class="modal-foot">${footer}</div>`:''}</div>`;
  if (!box.open) box.showModal();
  $('modalName').focus({preventScroll:true});
}

