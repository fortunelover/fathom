'use strict';
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { nowISO } = require('../plugins/base');

function itemId(source, url) {
  return createHash('sha1').update(source + '\n' + url).digest('hex').slice(0, 16);
}

function decision(plugin, patch, previous = {}) {
  const fields = { ...previous.fields };
  for (const { key } of plugin?.fieldHints || []) {
    if (!patch.fields || !Object.hasOwn(patch.fields, key)) continue;
    const value = String(patch.fields[key] ?? '').trim().slice(0, 120);
    if (value) fields[key] = value;
    else delete fields[key];
  }
  return {
    ...previous, fields,
    stage: ['watch','contact','visit','offer','hold'].includes(patch.stage) ? patch.stage : previous.stage || 'watch',
    note: typeof patch.note === 'string' ? patch.note.trim().slice(0, 1500) : previous.note || '',
    verifiedAt: patch.verified === true ? nowISO() : previous.verifiedAt || null,
  };
}

// A timeline contains changes, not repeated checks of the same value.
// Use the original source value, never a personal annotation or AI output.
function observe(row, value, unavailable = false) {
  const log = row.observations || [];
  const last = log.at(-1);
  if (!row.lastVerifiedAt || (!value && !unavailable && !last?.unavailable)) return log;
  if (last && last.value === value && last.unavailable === unavailable) return log;
  return [...log, { at: row.lastVerifiedAt, value, unavailable }];
}

function normalized(input, starred) {
  return {
    id: itemId(input.source, input.url), source: input.source, url: input.url,
    kind: input.kind || 'text', title: String(input.title || ''), desc: String(input.desc || ''),
    author: String(input.author || ''), sourceLabel: input.sourceLabel || undefined,
    stats: input.stats || {}, publishedAt: input.publishedAt || null,
    media: (Array.isArray(input.media) ? input.media : [])
      .filter(m => m && typeof m.url === 'string').map(({ local, ...rest }) => rest),
    raw: input.raw ? JSON.stringify(input.raw).slice(0, 4000) : null,
    extra: input.extra || {}, lastVerifiedAt: input.lastVerifiedAt || null,
    collectedAt: nowISO(), starred,
  };
}

function openLibrary(file, write) {
  let records;
  try {
    records = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(records)) throw new Error('条目库格式错误');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    records = [];
  }

  function find(id) {
    const row = records.find(x => x.id === id);
    if (!row) throw new Error('找不到这条记录，请刷新后再试');
    return row;
  }

  function update(id, changes) {
    const row = find(id);
    const next = { ...row, ...changes };
    write(file, records.map(r => r === row ? next : r));
    Object.assign(row, changes);
    return row;
  }

  // Fetch and validate the whole selection before entering this synchronous transaction.
  function merge(entries, starred) {
    const added = [], skipped = [], refreshed = [], downloads = [];
    const next = records.slice();
    const seen = new Set();
    for (const { input, plugin, personal } of entries) {
      const row = normalized(input, starred);
      if (seen.has(row.id)) { skipped.push(row.id); continue; }
      seen.add(row.id);
      const index = next.findIndex(x => x.id === row.id);
      const old = next[index];
      const key = plugin.observationKey;
      if (old && (!(key && row.lastVerifiedAt) ||
          Date.parse(row.lastVerifiedAt) < Date.parse(old.checkedAt || old.lastVerifiedAt))) {
        skipped.push(row.id);
        if (starred) next[index] = { ...old, starred: true };
        continue;
      }
      if (old) {
        row.collectedAt = old.collectedAt;
        row.starred = old.starred || starred;
        row.decision = old.decision;
        row.observations = old.unavailable ? old.observations : observe(old, old.extra?.[key]);
        // Keep local media when a listing changes price. Do not copy stale AI fields.
        if (old.media?.some(m => m.local)) row.media = old.media;
        next[index] = row;
        refreshed.push(row);
      } else {
        if (personal) row.decision = decision(plugin, personal);
        next.unshift(row);
        added.push(row);
      }
      if (key) row.observations = observe(row, row.extra[key]);
      if (row.media.some(m => !m.local)) downloads.push(row);
    }
    write(file, next);
    records = next;
    return { added, skipped, refreshed, downloads };
  }

  function unavailable(id, plugin) {
    const row = find(id);
    const log = row.unavailable ? row.observations : observe(row, row.extra?.[plugin.observationKey]);
    const checkedAt = nowISO();
    return update(id, { unavailable: true, checkedAt,
      observations: observe({ observations: log, lastVerifiedAt: checkedAt }, null, true) });
  }

  return { all: () => records, persist: () => write(file, records), find, update, merge, unavailable };
}

module.exports = { openLibrary, decision, itemId };
