'use strict';
const { decision } = require('./library');

function matching(items, query) {
  const keyword = (query.get('q') || '').toLowerCase();
  const tag = query.get('tag')?.toLowerCase();
  const kind = query.get('kind'), source = query.get('source');
  const savedOnly = query.get('starred') === '1';
  return items.filter(row =>
    (!savedOnly || row.starred) &&
    (!source || row.source === source) && (!kind || row.kind === kind) &&
    (!tag || row.ai?.tags?.some(t => String(t).toLowerCase() === tag)) &&
    (!keyword || (row.title + ' ' + row.desc).toLowerCase().includes(keyword)));
}

function manualLink(plugin, body) {
  let link;
  try { link = new URL(String(body.url || '').slice(0, 1500)); }
  catch { throw new Error('请输入有效的原链接'); }
  if (!['http:', 'https:'].includes(link.protocol) || link.username || link.password) {
    throw new Error('请填写不含账号密码的 HTTP 或 HTTPS 链接');
  }
  link.hash = '';
  return plugin.normalizeManualURL ? plugin.normalizeManualURL(link, body.verified === true) : link.href;
}

function itemActions({ library, pluginById, pluginEnabled, pluginConfig, makeFetcher, afterSave, dataDir }) {
  function source(id) {
    const plugin = pluginById(id);
    if (!plugin || !pluginEnabled(id)) throw new Error('来源不存在或已停用');
    return plugin;
  }

  async function prepare(item, personal) {
    if (!item || typeof item.url !== 'string' || !item.url) throw new Error('请提供原链接');
    const plugin = source(item.source);
    let input = item;
    if (plugin.prepareCollect && (!personal || plugin.canHandle(item.url))) {
      input = await plugin.prepareCollect({ item, config: pluginConfig(plugin.id), fetcher: makeFetcher(plugin), dataDir });
    }
    if (!input?.url || input.source !== plugin.id) throw new Error('来源校验失败');
    return { input, plugin, personal };
  }

  function store(entries, starred) {
    for (const { plugin } of entries) source(plugin.id);
    const changes = library.merge(entries, starred);
    afterSave(changes);
    return changes;
  }

  async function candidate(body) {
    const plugin = source(body.source);
    let entry;
    if (body.ref != null && typeof plugin.browse === 'function') {
      const [input] = await plugin.browse({ query: new URLSearchParams({ ref: body.ref }),
        config: pluginConfig(plugin.id), fetcher: makeFetcher(plugin), dataDir });
      if (!input?.url) throw new Error('找不到这条挂牌，请重新筛选');
      entry = { input, plugin };
    } else if (plugin.manualEntry) {
      const url = manualLink(plugin, body);
      const title = String(body.title || '').trim().slice(0, 160);
      if (!title) throw new Error('请填写候选名称');
      entry = await prepare({ source: plugin.id, kind: 'card', title, url,
        sourceLabel: plugin.canHandle(url) ? plugin.name : new URL(url).hostname }, body);
    } else throw new Error('该来源不支持手动收录');
    const { added, skipped, refreshed } = store([entry], true);
    return { id: added[0]?.id || refreshed[0]?.id || skipped[0], existing: !added.length };
  }

  async function collect(body) {
    if (!Array.isArray(body.items) || !body.items.length) throw new Error('请先选择内容');
    const prepared = [];
    for (const item of body.items) prepared.push(await prepare(item));
    const { added, skipped, refreshed } = store(prepared, body.starred === true);
    return { added: added.map(x => x.id), skipped, refreshed: refreshed.map(x => x.id) };
  }

  async function change(id, action, body) {
    const item = library.find(id);
    if (action === 'star') {
      if (typeof body.starred !== 'boolean') throw new Error('缺少收藏状态');
      return { id, starred: library.update(id, { starred: body.starred }).starred };
    }
    if (action === 'decision') {
      const patch = decision(pluginById(item.source), body, item.decision);
      return { id, decision: library.update(id, { decision: patch }).decision };
    }
    const plugin = source(item.source);
    if (!plugin.recheck) throw new Error('这个来源需要手动核验');
    try {
      const input = await plugin.recheck({ item, config: pluginConfig(plugin.id), fetcher: makeFetcher(plugin), dataDir });
      if (!input || input.url !== item.url || input.source !== item.source || !input.lastVerifiedAt) {
        throw new Error('无法匹配原记录，已保留上次资料');
      }
      store([{ plugin, input }], false);
    } catch (error) {
      if (error.code !== 'LISTING_UNAVAILABLE') throw error;
      library.unavailable(id, plugin);
    }
    return { id, item: library.find(id) };
  }

  return { candidate, collect, change, list: q => matching(library.all(), q) };
}

module.exports = { itemActions };
