'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseArgs, main, running } = require('../tools/preview');
const origin = 'http://127.0.0.1:13023';

test('启动命令默认为看房，支持 --house 和房源引擎地址，拒绝 --car', () => {
  const engine = 'http://127.0.0.1:8900';
  assert.deepEqual(parseArgs([]), { openBrowser: false, url: origin + '/#house', engine: undefined });
  assert.equal(parseArgs(['--open']).url, origin + '/#house');
  assert.equal(parseArgs([engine]).engine, engine);
  assert.equal(parseArgs(['--house', '--open', engine + '/']).engine, engine);
  assert.equal(parseArgs([engine, '--house']).engine, engine);
  assert.throws(() => parseArgs(['--car']), /参数/);
  assert.throws(() => parseArgs(['--unknown']), /参数/);
  assert.throws(() => parseArgs([engine, engine]), /一个房源引擎/);
  for (const bad of ['file:///x', 'https://user:pass@example.test/', 'oops']) {
    assert.throws(() => parseArgs(['--house', bad]), /HTTP/);
  }
});

test('仅连接被拒时允许冷启动，陌生服务和超时不会启动第二个写入进程', async () => {
  const page = html => async url => { assert.equal(url, origin + '/'); return { ok: true, text: async () => html }; };
  assert.equal(await running(page('<script src="web/app.js"></script>')), true);
  assert.equal(await running(page('<script type="module" src="/web/app.js?v=2"></script>')), true);
  assert.equal(await running(async () => { throw { cause: { code: 'ECONNREFUSED' } }; }), false);
  await assert.rejects(running(page('other service')), /13023/);
  await assert.rejects(running(async () => { throw Error('timeout'); }), /13023/);
});

function simulation(ready = false) {
  const calls = { starts: [], opened: [], logged: [], locks: 0, released: 0 };
  let held = false, elapsed = 0;
  const io = {
    running: async () => ready,
    acquire: async () => {
      if (held) return null;
      held = true;
      calls.locks++;
      return () => { held = false; calls.released++; };
    },
    start: engine => { calls.starts.push(engine); ready = true; },
    now: () => elapsed,
    delay: async ms => { elapsed += ms; },
    open: url => calls.opened.push(url),
    log: line => calls.logged.push(line),
  };
  return { io, calls };
}

test('并发启动只创建一个实例，已有服务时直接复用', async () => {
  const { io, calls } = simulation();
  await Promise.all([main(['--open'], io), main(['--house', '--open'], io)]);
  assert.deepEqual(calls.starts, [undefined]);
  assert.equal(calls.locks, 1);
  assert.equal(calls.released, 1);
  assert.deepEqual(calls.opened, [origin + '/#house', origin + '/#house']);

  const reused = simulation(true);
  await main([], reused.io);
  assert.deepEqual(reused.calls.starts, []);
  assert.deepEqual(reused.calls.opened, []);
  assert.deepEqual(reused.calls.logged, ['Fathom  ' + origin + '/#house']);
});

test('启动失败会释放保护，不误开页面或重复启动', async () => {
  const { io, calls } = simulation();
  io.running = async () => false;
  const engine = 'http://127.0.0.1:8900';
  await assert.rejects(main(['--open', '--house', engine], io), /超时/);
  assert.equal(calls.released, 1);
  assert.deepEqual(calls.starts, [engine]);
  assert.deepEqual(calls.opened, []);
});
