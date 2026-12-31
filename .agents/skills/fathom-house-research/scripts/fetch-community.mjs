import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const BASE = 'http://127.0.0.1:13023';
const FATHOM_ROOT = 'E:\\Code\\fathom';
const PREVIEW_SCRIPT = path.join(FATHOM_ROOT, 'tools', 'preview.js');

async function isUp() {
  try {
    const res = await fetch(BASE + '/api/references', { signal: AbortSignal.timeout(2500) });
    return res.ok;
  } catch {
    return false;
  }
}

async function ensureRunning(noStart) {
  if (await isUp()) return false;
  if (noStart) throw new Error('Fathom 本机预览服务未在 127.0.0.1:13023 运行');
  if (!fs.existsSync(PREVIEW_SCRIPT)) throw new Error('未找到启动脚本：' + PREVIEW_SCRIPT);
  const child = spawn(process.execPath, [PREVIEW_SCRIPT, '--house'], {
    cwd: FATHOM_ROOT,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    await delay(250);
    if (await isUp()) return true;
  }
  throw new Error('启动 Fathom 预览服务超时，请检查 13023 端口');
}

const compact = s => String(s || '').normalize('NFKC').toLowerCase().replace(/[\s()（）·]/g, '');

async function main() {
  const args = process.argv.slice(2);
  const checkOnly = args.includes('--check');
  const noStart = args.includes('--no-start');
  const name = args.filter(a => !a.startsWith('--')).join(' ').trim();

  if (!checkOnly && !name) {
    console.error('用法: node fetch-community.mjs "<小区名>" [--no-start] | --check');
    process.exit(1);
  }

  const started = await ensureRunning(noStart);

  if (checkOnly) {
    const [commsRes, coordsRes, refsRes] = await Promise.all([
      fetch(BASE + '/api/house/communities'),
      fetch(BASE + '/api/house/map-coords'),
      fetch(BASE + '/api/references'),
    ]);
    const comms = await commsRes.json();
    const coords = await coordsRes.json();
    const refs = await refsRes.json();
    console.log(JSON.stringify({
      ok: true,
      started,
      watchedCommunities: (comms.communities || []).map(c => c.name),
      mappedCoordsCount: Object.keys(coords.coords || {}).length,
      referencesCount: (refs.rows || []).length,
      urls: { list: BASE + '/#house', map: BASE + '/#house/map', references: BASE + '/#house/references' },
    }, null, 2));
    return;
  }

  const res = await fetch(BASE + '/api/house/communities', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE },
    body: JSON.stringify({ name }),
    signal: AbortSignal.timeout(45000),
  });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `采集失败（HTTP ${res.status}）`);
  }

  const refsData = await (await fetch(BASE + '/api/references')).json();
  const targetKey = compact(data.community.name);
  const matchingRefs = (refsData.rows || []).filter(r => {
    const key = compact(r.name);
    return key === targetKey || (targetKey.length >= 2 && (key.includes(targetKey) || targetKey.includes(key)));
  });

  console.log(JSON.stringify({
    ok: true,
    started,
    community: data.community,
    listingsCount: data.listingsCount,
    dealsFound: data.dealsFound,
    dealsSaved: data.dealsSaved,
    dealsSkipped: data.dealsSkipped,
    dealsFlagged: data.dealsFlagged,
    totalMatchingReferences: matchingRefs.length,
    recentReferences: matchingRefs
      .slice()
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
      .slice(0, 5)
      .map(r => ({ date: r.date, spec: r.spec, area: r.area, price: r.price, source: r.source })),
    urls: {
      list: BASE + '/#house',
      map: BASE + '/#house/map',
      references: BASE + '/#house/references',
    },
  }, null, 2));
}

main().catch(err => {
  console.error(JSON.stringify({ ok: false, error: err.message }));
  process.exit(1);
});
