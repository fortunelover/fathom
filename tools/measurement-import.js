'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { importMeasurements } = require('../lib/house-measurements');
const [file, option] = process.argv.slice(2);
if (!file || process.argv.length > 4 || (option && option !== '--apply')) {
  throw Error('用法 node tools/measurement-import.js 详情记录.json [--apply]');
}
const dir = process.env.FATHOM_DATA || path.resolve(__dirname,'../.review');
const rows = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/,''));
console.log(JSON.stringify(importMeasurements(dir, rows, option === '--apply')));
