import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import snapshots from '../lib/house-snapshots.js';

const preview = fileURLToPath(new URL('../.review/', import.meta.url));

export function main(args, dir = process.env.FATHOM_DATA || preview) {
  const [input, mode] = args;
  if (!input || (input.startsWith('-') && input !== '-') || args.length > 2 || (mode !== undefined && mode !== '--apply')) {
    throw new Error('用法：node tools/listing-import.mjs 挂牌.json [--apply]');
  }
  const data = fs.readFileSync(input === '-' ? 0 : input, 'utf8').replace(/^\uFEFF/, '');
  let rows;
  try { rows = JSON.parse(data); }
  catch { throw new Error('请提供 UTF-8 编码的挂牌 JSON 数组'); }
  return snapshots.importSnapshots(rows, path.resolve(dir), mode === '--apply');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(main(process.argv.slice(2)), null, 2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}

