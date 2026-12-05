import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { PassThrough } from 'node:stream';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { listenViewer } from '../../viewer/server.mjs';
import { MAX_SNAPSHOT_BYTES } from '../../viewer/snapshot.mjs';
import { observation, START } from './fixture-publisher.mjs';

const canary = 'fixture-only-DO-NOT-PROJECT';
function get(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path, method, headers, agent: false }, res => {
      const parts = [];
      res.on('data', chunk => parts.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function setup(t, clock = { now: () => START, mono: () => 0 }) {
  const input = new PassThrough();
  const server = await listenViewer(input, clock);
  const { address, port } = server.address();
  assert.equal(address, '127.0.0.1');
  t.after(async () => {
    input.destroy();
    await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    assert.equal(server.address(), null);
  });
  return { port, input };
}

test('HTTP | fixed canonical assets, same-origin GET and exact bounded projection', async t => {
  const { port, input } = await setup(t);
  const empty = await get(port, '/api/snapshot');
  assert.equal(JSON.parse(empty.body).freshness, 'UNKNOWN');
  input.write(JSON.stringify(observation()) + '\n');
  const response = await get(port, '/api/snapshot', { headers: { Origin: 'http://127.0.0.1:' + port } });
  assert.equal(response.status, 200);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['access-control-allow-origin'], undefined);
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(Number(response.headers['content-length']), response.body.length);
  assert.ok(response.body.length <= MAX_SNAPSHOT_BYTES);
  assert.deepEqual(JSON.parse(response.body), { ...observation(), age: 0, freshness: 'FRESH', lastKnownStatus: null });
  for (const file of ['index.html', 'viewer.css', 'viewer.mjs', 'polling.mjs', 'snapshot.mjs']) {
    const asset = await get(port, file === 'index.html' ? '/' : '/' + file);
    const canonical = await readFile(new URL('../../viewer/' + file, import.meta.url));
    assert.equal(asset.status, 200);
    assert.deepEqual(asset.body, canonical);
    assert.ok(asset.body.length <= 16_384);
  }
  input.end();
  await once(input, 'end');
  assert.equal(JSON.parse((await get(port, '/api/snapshot')).body).freshness, 'UNKNOWN');
});

test('HTTP | denied controls cause zero fixture writes and zero effects at a calibrated synthetic target', async t => {
  const { port, input } = await setup(t);
  let publications = 0, effects = 0;
  input.on('data', () => publications++);
  const target = http.createServer((_req, res) => { effects++; res.end('synthetic'); });
  target.listen(0, '127.0.0.1');
  await once(target, 'listening');
  t.after(() => new Promise(resolve => target.close(resolve)));
  const targetPort = target.address().port;
  await get(targetPort, '/calibrate');
  assert.equal(effects, 1, 'positive control must exercise the effect counter');

  input.write(JSON.stringify(observation()) + '\n');
  const path = '/api/snapshot';
  const before = (await get(port, path)).body;
  const host = '127.0.0.1:' + port;
  const action = JSON.stringify({ operation: 'fixture-switch', target: 'http://127.0.0.1:' + targetPort + '/', note: canary });
  const cases = [
    [path, { headers: { Host: 'invalid.example' } }, 403],
    ['/', { headers: { Host: '127.0.0.1' } }, 403],
    [path, { headers: { Host: 'localhost:' + port, 'X-Forwarded-Host': host } }, 403],
    [path, { headers: { Origin: 'http://invalid.example' } }, 403],
    [path, { headers: { Origin: 'null' } }, 403],
    [path, { headers: { Origin: 'https://' + host } }, 403],
    [path, { headers: { Origin: ['http://' + host, 'http://' + host] } }, 403],
    ...['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'TRACE'].map(method => [path, { method }, 405]),
    ['/api/action', { method: 'POST', body: action }, 405],
    [path, { headers: { 'Content-Length': Buffer.byteLength(action) }, body: action }, 400],
    [path, { headers: { Expect: '100-continue', 'Content-Length': 1 }, body: 'x' }, 417],
    ...['/api/action', '/api/logs', '/api/snapshot?fresh=1', '/api/snapshot?path=' + canary, '//api/snapshot',
      '/viewer/server.mjs', '/feed.mjs', '/../README.md', '/%2e%2e/README.md', 'http://' + host + path]
      .map(url => [url, {}, 404]),
  ];
  for (const [url, options, status] of cases) {
    const response = await get(port, url, options);
    assert.equal(response.status, status, (options.method ?? 'GET') + ' ' + url);
    assert.equal(response.headers['access-control-allow-origin'], undefined);
    assert.ok(response.body.length <= 64 && !response.body.toString().includes(canary));
  }
  assert.deepEqual((await get(port, path)).body, before);
  assert.equal(publications, 1);
  assert.equal(effects, 1);
  t.diagnostic('rejections=' + cases.length + '; target positive control=1; additional target effects=0; additional publications=0; projection unchanged');
});

test('HTTP | malformed, oversized and canary-bearing fixture fails closed before it reaches HTTP', async t => {
  const { port, input } = await setup(t);
  input.write(JSON.stringify(observation()) + '\n');
  for (const bad of [JSON.stringify({ ...observation(), log: canary }), JSON.stringify(observation({ releaseRef: canary })),
    canary.repeat(MAX_SNAPSHOT_BYTES), '{']) {
    input.write(bad + '\n');
    const { body, status } = await get(port, '/api/snapshot');
    assert.equal(status, 200);
    assert.ok(body.length <= MAX_SNAPSHOT_BYTES);
    assert.ok(!body.toString().includes(canary));
    const view = JSON.parse(body);
    assert.deepEqual([view.freshness, view.serviceStatus, view.lastKnownStatus, view.releaseRef], ['UNKNOWN', 'UNKNOWN', null, null]);
  }
});

test('HTTP | missing/duplicate Host, excessive headers, upgrade and CONNECT never open another route', async t => {
  const { port } = await setup(t);
  const host = 'Host: 127.0.0.1:' + port;
  for (const [lines, permittedCode] of [
    [['GET /api/snapshot HTTP/1.1'], [400, 403]],
    [['GET /api/snapshot HTTP/1.1', host, host], [400, 403]],
    [['GET /api/snapshot HTTP/1.1', host, 'X-Fixture: ' + 'x'.repeat(5000)], [400]],
    [['GET /api/snapshot HTTP/1.1', host, 'Connection: Upgrade', 'Upgrade: example'], [400]],
    [['CONNECT synthetic.invalid:1 HTTP/1.1', host], [400]],
  ]) {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    socket.setEncoding('utf8');
    const chunks = [];
    socket.on('data', part => chunks.push(part));
    const closed = once(socket, 'close');
    socket.end(lines.join('\r\n') + '\r\nConnection: close\r\n\r\n');
    await closed;
    const raw = chunks.join('');
    assert.ok(permittedCode.includes(Number(raw.split(' ')[1])), raw.slice(0, 40));
    assert.ok(!raw.includes('serviceStatus') && raw.length < 1024);
  }
});

test('CLI | actual fixture publisher -> permission-limited viewer; EOF/cleanup; no raw output', { timeout: 12_000 }, async t => {
  const local = fileURLToPath(new URL('../../', import.meta.url));
  const options = { cwd: local, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] };
  const children = [];
  function start(args) {
    const child = spawn(process.execPath, args, options);
    children.push({ child, closed: once(child, 'close') });
    return child;
  }
  t.after(async () => {
    for (const { child } of children) child.kill();
    await Promise.all(children.map(entry => entry.closed));
  });
  const reader = start(['--permission', '--allow-fs-read=viewer', 'viewer/server.mjs']);
  const writer = start(['tests/viewer/fixture-publisher.mjs']);
  writer.stdout.pipe(reader.stdin);
  const stdout = createInterface({ input: reader.stdout });
  const lines = [];
  stdout.on('line', line => lines.push(line));
  const [address] = await once(stdout, 'line', { signal: AbortSignal.timeout(5000) });
  assert.match(address, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  const port = Number(new URL(address).port);
  async function waitView(expected) {
    for (let i = 0; i < 80; i++) {
      const view = JSON.parse((await get(port, '/api/snapshot')).body);
      if (view.freshness === expected) return view;
      await delay(25);
    }
    assert.fail('CLI did not reach ' + expected);
  }
  const fresh = await waitView('FRESH');
  assert.equal(fresh.serviceStatus, 'HEALTHY');
  writer.kill(); // only our synthetic publisher; pipe EOF reaches canonical reader
  const lost = await waitView('UNKNOWN');
  assert.equal(lost.serviceStatus, 'UNKNOWN');
  assert.equal(lost.generation, fresh.generation);
  reader.kill();
  await children[0].closed;
  assert.deepEqual(lines, [address], 'HTTP and source input are not logged');
  t.diagnostic('canonical CLI: no fs-write or child-process grant; two owned processes reaped in teardown');
});

test('I1B-QA-01A | real GET does not rejuvenate an unchanged observedAt on a higher generation', async t => {
  let wall = START + 59_000, mono = 0;
  const { port, input } = await setup(t, { now: () => wall, mono: () => mono });
  async function read() {
    const response = await get(port, '/api/snapshot');
    assert.equal(response.status, 200);
    const v = JSON.parse(response.body);
    const state = [v.generation, v.age, v.freshness, v.serviceStatus];
    t.diagnostic(JSON.stringify({ wallOffset: wall - START, mono, state }));
    return state;
  }
  input.write(JSON.stringify(observation()) + '\n');
  assert.deepEqual(await read(), [1, 59_000, 'FRESH', 'HEALTHY']);
  wall += 2000;
  mono += 2000;
  assert.deepEqual(await read(), [1, 61_000, 'STALE', 'UNKNOWN']);
  wall = START + 1000;
  assert.deepEqual(await read(), [1, 61_000, 'STALE', 'UNKNOWN']);
  input.write(JSON.stringify(observation({ generation: 2 })) + '\n');
  assert.deepEqual(await read(), [2, 61_000, 'STALE', 'UNKNOWN']);
});
