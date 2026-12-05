// Optional real-browser control. Supply an installed Chromium/Edge executable;
// no browser download, installed profile, working listener or automation package.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { listenViewer } from '../../viewer/server.mjs';
import { TTL_MS } from '../../viewer/snapshot.mjs';
import { observation } from './fixture-publisher.mjs';

const exe = process.argv[2];
if (!exe || !path.isAbsolute(exe)) {
  console.error('BROWSER NOT_RUN: supply the absolute path of an installed Chromium or Edge.');
  process.exit(2);
}

async function until(check, label, timeout = 8000) {
  const end = performance.now() + timeout;
  do {
    const result = await check();
    if (result) return result;
    await delay(50);
  } while (performance.now() < end);
  throw new Error('Timed out: ' + label);
}

// CDP is confined to this new profile and an OS-assigned loopback port.
async function connect(profile, child) {
  const endpoint = await until(async () => {
    if (child.exitCode !== null) throw new Error('Browser exited before startup');
    const file = await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
    const [port, route] = file.trim().split(/\r?\n/);
    if (/^\d+$/.test(port) && /^\/devtools\/browser\/[\da-f-]+$/i.test(route)) return 'ws://127.0.0.1:' + port + route;
  }, 'disposable browser listener', 20_000);
  const socket = new WebSocket(endpoint);
  await once(socket, 'open', { signal: AbortSignal.timeout(5000) });
  const pending = new Map(), requests = [], exceptions = [];
  let sequence = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === 'Network.requestWillBeSent') requests.push(message.params.request);
    if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.method);
    const task = pending.get(message.id);
    if (!task) return;
    pending.delete(message.id);
    clearTimeout(task.timer);
    if (message.error) task.reject(new Error(task.method + ' failed'));
    else task.resolve(message.result);
  };
  function call(method, params = {}, sessionId) {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('No reply: ' + method)); }, 5000);
      pending.set(id, { method, resolve, reject, timer });
      socket.send(JSON.stringify({ id, sessionId, method, params }));
    });
  }
  return { call, socket, requests, exceptions };
}

const input = new PassThrough();
const server = await listenViewer(input);
const origin = 'http://127.0.0.1:' + server.address().port;
const tempRoot = await realpath(tmpdir());
const profile = await mkdtemp(path.join(tempRoot, 'bd-i1b-browser-'));
let child, closed, cdp;
try {
  child = spawn(exe, [
    '--headless=new', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', '--user-data-dir=' + profile,
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update',
    '--disable-sync', '--disable-extensions', '--disable-default-apps', '--disable-background-mode', '--no-pings',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', 'about:blank',
  ], { windowsHide: true, stdio: 'ignore' });
  closed = once(child, 'close');
  await once(child, 'spawn');
  cdp = await connect(profile, child);
  const version = await cdp.call('Browser.getVersion');
  const { targetId } = await cdp.call('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.call('Target.attachToTarget', { targetId, flatten: true });
  const page = (method, params) => cdp.call(method, params, sessionId);
  async function evaluate(expression) {
    const result = await page('Runtime.evaluate', { expression, returnByValue: true });
    assert.ok(!result.exceptionDetails, 'page evaluation failed');
    return result.result.value;
  }
  const value = id => evaluate('document.getElementById(' + JSON.stringify(id) + ')?.textContent');
  const click = () => evaluate('document.getElementById("refresh").click()');
  const reads = () => cdp.requests.filter(r => r.url === origin + '/api/snapshot').length;
  async function waitText(id, expected) {
    await until(async () => (await value(id)) === expected, id + ' = ' + expected);
  }

  await page('Network.enable');
  await page('Runtime.enable');
  await page('Page.bringToFront');
  await page('Page.navigate', { url: origin + '/' });
  await until(() => reads() === 1, 'initial passive GET');
  await waitText('notice', 'Подтверждённого наблюдения нет.');
  await waitText('current', 'UNKNOWN');
  assert.equal(await evaluate('document.querySelectorAll("button").length'), 1);

  const observedAt = new Date(Date.now() - TTL_MS + 2500).toISOString();
  input.write(JSON.stringify(observation({ observedAt })) + '\n');
  await click();
  await waitText('freshness', 'FRESH');
  await waitText('current', 'HEALTHY');
  await waitText('freshness', 'STALE'); // real elapsed time, no new HTTP request
  await waitText('current', 'UNKNOWN');
  assert.match(await value('notice'), /Последнее известное состояние: HEALTHY/);
  assert.match(await value('age'), /^6\d с$/);
  assert.equal(reads(), 2);

  input.write(JSON.stringify(observation({ generation: 2, serviceStatus: 'DEGRADED', observedAt: new Date().toISOString() })) + '\n');
  await click();
  await waitText('current', 'DEGRADED');
  const background = await cdp.call('Target.createTarget', { url: 'about:blank', background: false });
  await cdp.call('Target.activateTarget', { targetId: background.targetId });
  await until(() => evaluate('document.hidden'), 'actual hidden tab');
  const atHide = reads();
  await click(); // even a programmatic click in a hidden document must not fetch
  assert.equal(reads(), atHide);
  await page('Page.bringToFront');
  await until(async () => !(await evaluate('document.hidden')) && reads() === atHide + 1, 'one visible resume GET');
  await waitText('current', 'DEGRADED');

  const ended = once(input, 'end');
  input.end();
  await ended;
  await click();
  await waitText('freshness', 'UNKNOWN');
  await waitText('current', 'UNKNOWN');
  await waitText('age', '—');
  const allowed = new Set(['/', '/viewer.css', '/viewer.mjs', '/polling.mjs', '/snapshot.mjs', '/api/snapshot', '/favicon.ico']);
  for (const { url, method } of cdp.requests) {
    assert.equal(method, 'GET');
    assert.equal(new URL(url).origin, origin);
    assert.ok(allowed.has(new URL(url).pathname));
  }
  assert.equal(cdp.exceptions.length, 0);
  assert.equal(reads(), 5);
  console.log(version.product + '; GET /api/snapshot=5; missing, manual FRESH, local TTL -> STALE/history only, DEGRADED, hidden/resume, EOF -> UNKNOWN: PASS');
} finally {
  if (cdp) {
    await cdp.call('Browser.close').catch(() => {});
    cdp.socket.close();
  }
  if (child?.pid) {
    try { await until(() => child.exitCode !== null || child.signalCode !== null, 'browser exit', 3500); }
    catch { child.kill(); }
    await closed;
  } else {
    await closed?.catch(() => {});
  }
  input.destroy();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  assert.equal(server.address(), null);
  const owned = await realpath(profile);
  assert.equal(owned, profile);
  assert.equal(path.dirname(owned), tempRoot);
  assert.ok(path.basename(owned).startsWith('bd-i1b-browser-'));
  await rm(owned, { recursive: true, maxRetries: 5, retryDelay: 200 });
  console.log('Cleanup: disposable browser closed, viewer listener closed, temporary profile removed.');
}
