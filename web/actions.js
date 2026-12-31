import { $, api, toast } from './ui.js';
import { keyFor, mergedPersonal } from './model.mjs';
import { detail, editor, historyList } from './dialogs.js';

export function detailActions({ state, render, readSaved, lookup }) {
  const box = $('modal');
  state.returnToDetail = show;
  let current, preview, ticket = 0;
  box.addEventListener('close', () => { if (!box.open) { ticket++; current = null; } });
  const pluginFor = item => state.plugins.find(p => p.id === item?.source);
  const allow = item => pluginFor(item)?.enabled && !!item.extra?.listing_id;

  async function show(item) {
    current = item;
    const saved = lookup(item);
    const plugin = pluginFor(item);
    const checkable = plugin?.canRecheck && plugin.enabled;
    const id = ++ticket;
    state.detail = item;
    detail(item, saved?.starred, preview, allow(item), checkable, state.references);
    if ($('history')) {
      const area = $('history');
      if (!plugin?.hasHistory || !item.extra?.listing_id) { area.textContent = '暂无记录'; return; }
      try {
        const { rows } = await api('plugins/house/history?ref=' + encodeURIComponent(item.extra.listing_id));
        if (ticket === id) area.innerHTML = historyList(rows);
      } catch (e) { area.textContent = e.message; }
    }
  }

  function open(item) {
    preview = item;
    const saved = lookup(item);
    return show(state.view !== 'candidates' && saved ? mergedPersonal(saved, item) : item);
  }

  async function save(item) {
    await api('items/candidate', { source: item.source, ref: item.extra.listing_id });
  }
  async function star(item, desired, inDialog) {
    const key = keyFor(item);
    if (state.busy.has(key)) return;
    state.busy.add(key);
    const id = ticket;
    try {
      const stored = lookup(item);
      if (inDialog) {
        box.querySelectorAll('.modal-foot button').forEach(button => { button.disabled = true; });
        const btn = box.querySelector('.modal-foot button');
        if (btn) btn.textContent = desired ? '正在保存…' : '正在移出…';
      } else render();
      if (desired) await save(item);
      else if (stored) await api('items/' + stored.id + '/star', { starred: false });
      await readSaved();
      if (inDialog && box.open && id === ticket) box.close();
      toast(desired ? '已加入候选' : '已移出候选');
    } catch (e) {
      if (inDialog && box.open && id === ticket) {
        show(item);
        box.querySelector('.form-error').textContent = e.message;
      } else toast(e.message);
    } finally { state.busy.delete(key); render(); }
  }

  async function recheck(button) {
    const id = ++ticket;
    button.disabled = true;
    const before = current.lastVerifiedAt, label = button.textContent;
    button.textContent = '同步中…';
    try {
      const { item } = await api('items/' + current.id + '/recheck', {});
      await readSaved();
      render();
      if (!box.open || ticket !== id) return;
      preview = null;
      show(item);
      const result = item.lastVerifiedAt === before ? '房源库没有更新的记录' : '已同步房源库最新记录';
      const message = box.querySelector('.sync-message');
      if (message) message.textContent = result;
    } catch (e) {
      if (ticket === id) box.querySelector('.form-error').textContent = e.message;
      button.disabled = false; button.textContent = label;
    }
  }

  function handle(act, row, button) {
    if (act === 'open') return open(row);
    if (act === 'favorite') return star(row, !lookup(row)?.starred, false);
    if (act === 'keep' || act === 'unsave') return star(current, act === 'keep', true);
    if (act === 'retry') return open(preview);
    if (act === 'saved') return show(lookup(preview));
    if (act === 'recheck') return recheck(button);
    if (act === 'edit') editor(pluginFor(current), current);
    if (act === 'back' && current) show(current);
  }

  async function submit(form) {
    const data = new FormData(form);
    const btn = box.querySelector('button[form="edit"]') || form.querySelector('button');
    if (!btn || btn.disabled || !current?.id) return;
    const id = ++ticket;
    btn.disabled = true;
    const label = btn.textContent;
    btn.textContent = '处理中…';
    box.querySelector('.form-error').textContent = '';
    try {
      const fields = Object.fromEntries([...data].filter(([key]) => key.startsWith('field:')).map(([key, v]) => [key.slice(6), v]));
      if (fields.inner_area_sqm && !(+fields.inner_area_sqm > 0 &&
          +fields.inner_area_sqm <= +(fields.area_sqm || current.extra?.area_sqm))) {
        throw Error('请核对建筑面积，套内面积应大于零且不超过建筑面积。');
      }
      const body = { fields, stage: data.get('stage'), note: data.get('note'), verified: data.has('verified') };
      const target = current.id;
      await api('items/' + target + '/decision', body);
      await readSaved();
      render();
      if (id !== ticket || !box.open) return;
      show(state.library.find(it => it.id === target));
    } catch (e) {
      if (ticket === id) box.querySelector('.form-error').textContent = e.message;
    } finally { btn.disabled = false; btn.textContent = label; }
  }
  return { handle, submit };
}
