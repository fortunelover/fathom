import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { importFilings } = require('../lib/house-launch');

function parseArgs(argv) {
  let community = '', filingName = '', file = '', apply = false, replace = false;
  let dir = process.env.FATHOM_DATA || path.resolve(import.meta.dirname, '..', '.review');
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') apply = true;
    else if (a === '--replace') replace = true;
    else if (a === '--community' && argv[i + 1]) community = argv[++i];
    else if (a === '--filing-name' && argv[i + 1]) filingName = argv[++i];
    else if (a === '--dir' && argv[i + 1]) dir = path.resolve(argv[++i]);
    else if (!a.startsWith('-') && !file) file = a;
    else throw new Error('未知参数：' + a);
  }
  if (!community || !file) {
    throw new Error('用法：node tools/launch-import.mjs --community <小区名> <一房一价文件.csv|.tsv|.json> [--apply] [--replace]');
  }
  return { community, filingName, file: path.resolve(file), apply, replace, dir };
}

try {
  const opts = parseArgs(process.argv.slice(2));
  const text = fs.readFileSync(opts.file, 'utf8');
  const result = importFilings({
    dir: opts.dir,
    communityName: opts.community,
    filingName: opts.filingName,
    text,
    replace: opts.replace,
    apply: opts.apply,
  });
  console.log(JSON.stringify(result, null, 2));
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
