import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { loopback, startUpstream } from './fake-upstream.mjs';

const templateURL = new URL('../../gateway/nginx.conf.template', import.meta.url);
const repoRoot = fileURLToPath(new URL('../../../../../', import.meta.url));
const slots = ['blue', 'green'];
const emit = row => console.log(JSON.stringify(row));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const interrupted = new AbortController();
const interrupt = () => interrupted.abort();

function requireUnprivileged() {
  if (process.platform !== 'win32') {
    assert.notEqual(process.getuid(), 0, 'Use an unprivileged test account');
    return;
  }
  const check = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    'if ([Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){exit 1}'], { windowsHide: true, timeout: 5000 });
  assert.equal(check.status, 0, 'G1 requires a confirmed non-elevated Windows process');
}

function nginxCommand(binary, args, cwd) {
  const result = spawnSync(binary, args, { cwd, windowsHide: true, timeout: 5000,
    encoding: 'utf8', maxBuffer: 64 * 1024 });
  // Do not print a rendered config or dump argv/headers on failure.
  assert.equal(result.status, 0, 'Nginx command failed: ' + args[0]);
  return result.stderr + result.stdout;
}

async function preparePrefix(prefix, template, active, ports, credential) {
  await mkdir(prefix);
  await mkdir(path.join(prefix, 'logs'));
  await mkdir(path.join(prefix, 'temp'));
  const parameters = { ACTIVE_SLOT: active, LISTEN_ENDPOINT: loopback + ':' + ports.gateway,
    BLUE_ENDPOINT: loopback + ':' + ports.blue, GREEN_ENDPOINT: loopback + ':' + ports.green };
  const config = template.replace(/@@([A-Z_]+)@@/g, (_, key) => {
    assert(Object.hasOwn(parameters, key), 'Unknown template parameter');
    return parameters[key];
  });
  assert(!config.includes('@@'), 'Unexpanded template marker');
  await writeFile(path.join(prefix, 'nginx.conf'), config, { flag: 'wx', mode: 0o600 });
  // Data only; a case-sensitive anchored match, not a second nginx.conf.
  await writeFile(path.join(prefix, 'auth.entries'), '~^' + credential + '$ 1;\n', { flag: 'wx', mode: 0o600 });
}

async function checkFreePort(port) {
  const reservation = net.createServer(socket => socket.destroy());
  const listening = once(reservation, 'listening');
  reservation.listen({ host: loopback, port, exclusive: true });
  await listening;
  await new Promise((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
}

async function request(port, route, token) {
  const headers = token === undefined ? {} : { 'X-Staging-Invoker-Token': token };
  const signal = AbortSignal.any([interrupted.signal, AbortSignal.timeout(2000)]);
  const req = http.get({ host: loopback, port, path: route, headers, agent: false, signal });
  // once() handles errors until headers; the response iterator handles body errors.
  req.on('error', () => {});
  const [response] = await once(req, 'response');
  const chunks = [];
  let length = 0;
  for await (const chunk of response) {
    length += chunk.length;
    assert(length <= 4096, 'Response larger than fixture budget');
    chunks.push(chunk);
  }
  const slotHeaders = [];
  for (let i = 0; i < response.rawHeaders.length; i += 2) {
    if (response.rawHeaders[i].toLowerCase() === 'x-staging-slot') slotHeaders.push(response.rawHeaders[i + 1]);
  }
  return { status: response.statusCode, body: Buffer.concat(chunks), slotHeaders };
}

// Also usable offline with sanitized, recorded observations. No credential value is needed.
export function assertG1Observation(actual, expected) {
  assert.equal(actual.status, expected.status, 'Wrong HTTP status');
  assert(actual.body.equals(Buffer.from(expected.body)), 'Wrong HTTP entity bytes');
  assert.deepEqual(actual.slotHeaders, expected.slotHeaders, 'Wrong or duplicate slot metadata');
  assert.deepEqual(actual.effects, expected.effects, 'Wrong upstream request counts [blue, green]');
  if (expected.upstreamURL !== null) {
    assert.deepEqual(actual.upstreamRequest, { url: expected.upstreamURL, receivedInvokerToken: false },
      'Upstream must receive the original API path/query and no invocation credential');
  }
  assert.deepEqual(actual.malformed, [0, 0], 'Malformed upstream request');
  if (!expected.slotHeaders.length) assert.deepEqual(actual.connections, [0, 0], 'Denied request opened an upstream connection');
}

async function runMatrix(active, ports, upstreams, credential) {
  const routes = [{ name: 'normal', prefix: '', slot: active },
    ...slots.map(slot => ({ name: 'candidate-' + slot, prefix: '/_candidate/' + slot, slot }))];
  for (const route of routes) {
    const cases = [
      { name: 'anonymous', token: undefined }, { name: 'invalid', token: 'not-admitted' },
      { name: 'wrong-case', token: credential.toUpperCase() },
      { name: 'upstream-200', token: credential }, { name: 'upstream-401', token: credential },
    ];
    for (const sample of cases) {
      interrupted.signal.throwIfAborted();
      const admitted = sample.token === credential;
      const upstream401 = sample.name === 'upstream-401';
      const target = '/api/g1/' + (upstream401 ? 'private' : 'ok') + '?round=' + active + '&probe=1';
      const before = slots.map(slot => upstreams[slot].state.count);
      const badBefore = upstreamCounts(upstreams, 'malformed');
      const connBefore = upstreamCounts(upstreams, 'connections');
      const result = await request(ports.gateway, route.prefix + target, sample.token);
      const effects = slots.map((slot, i) => upstreams[slot].state.count - before[i]);
      const malformed = slots.map((s, i) => upstreams[s].state.malformed - badBefore[i]);
      const connections = slots.map((s, i) => upstreams[s].state.connections - connBefore[i]);
      const upstreamRequest = effects[slots.indexOf(route.slot)] ? upstreams[route.slot].state.last : null;
      const expectedStatus = admitted && !upstream401 ? 200 : 401;
      const expectedBody = admitted
        ? (upstream401 ? '{"error":"UNAUTHENTICATED"}' : JSON.stringify({ servedBy: route.slot }))
        : '{"error":"STAGING_AUTH_REQUIRED"}';
      const expectedEffects = slots.map(slot => Number(admitted && slot === route.slot));
      emit({ event: 'observation', active, route: route.name, sample: sample.name, status: result.status,
        bodySHA256: sha256(result.body), slotHeaderCount: result.slotHeaders.length,
        slotHeaders: result.slotHeaders.map(v => slots.includes(v) ? v : 'unexpected'), effects, malformed, connections,
        receivedInvokerToken: upstreamRequest?.receivedInvokerToken ?? null });
      assertG1Observation({ ...result, effects, malformed, connections, upstreamRequest }, {
        status: expectedStatus, body: expectedBody, slotHeaders: admitted ? [route.slot] : [],
        effects: expectedEffects, upstreamURL: admitted ? target : null,
      });
    }
  }
}

const uriSamples = [
  ['plain', 'plain?probe=1'],
  ['space', 'space%20here?probe=1&q=a%2Bb'],
  ['utf8', '%D0%BF%D1%83%D1%82%D1%8C'],
  ['plus', 'a%2Bb?lower=%2b'],
  ['percent', 'value%25?percent=%25'],
  ['separators-in-data', 'a%2fb%3Fc%23d%3Be?val=x%26y'],
  ['repeated-query', 'list?k=first&k=second&k=third'],
  ['empty-values', 'items?empty=&k=one&k=&flag'],
  ['no-query', 'no-query'],
];

function upstreamCounts(upstreams, field) {
  return slots.map(slot => upstreams[slot].state[field]);
}

async function checkUri(active, ports, upstreams, credential, sample, sent, wanted, slot, totals) {
  const before = upstreamCounts(upstreams, 'count');
  const badBefore = upstreamCounts(upstreams, 'malformed');
  const connBefore = upstreamCounts(upstreams, 'connections');
  const reply = await request(ports.gateway, sent, credential);
  const delta = slots.map((s, i) => upstreams[s].state.count - before[i]);
  const malformed = slots.map((s, i) => upstreams[s].state.malformed - badBefore[i]);
  const connections = slots.map((s, i) => upstreams[s].state.connections - connBefore[i]);
  const targets = slots.map((s, i) => delta[i] ? upstreams[s].state.last.url : null);
  const credentialSeen = slots.some((s, i) => delta[i] && upstreams[s].state.last.receivedInvokerToken);
  const admitted = slot !== null;
  const expectedStatus = admitted ? 200 : 404;
  const expectedBody = admitted ? JSON.stringify({ servedBy: slot }) : '{"error":"NOT_FOUND"}';
  const rightTarget = !admitted || (typeof targets[slots.indexOf(slot)] === 'string' &&
    Buffer.from(targets[slots.indexOf(slot)], 'latin1').equals(Buffer.from(wanted, 'ascii')));
  const pass = reply.status === expectedStatus && reply.body.equals(Buffer.from(expectedBody)) &&
    reply.slotHeaders.length === Number(admitted) && (!admitted || reply.slotHeaders[0] === slot) &&
    delta.every((count, i) => count === Number(slots[i] === slot)) && malformed.every(n => n === 0) &&
    (admitted || connections.every(n => n === 0)) && rightTarget && !credentialSeen;
  emit({ event: 'uri-observation', active, sample, sent, expectedTarget: wanted, expectedSlot: slot,
    status: reply.status, expectedStatus, bodySHA256: sha256(reply.body), expectedBodySHA256: sha256(expectedBody),
    slotHeaders: reply.slotHeaders.map(v => slots.includes(v) ? v : 'unexpected'), effects: delta,
    malformed, connections, observedTargets: targets, credentialSeen, pass });
  totals.uriCases += 1;
  if (!pass) totals.uriFailures += 1;
}

async function runUriMatrix(active, ports, upstreams, credential, totals) {
  for (const [sample, suffix] of uriSamples) {
    const target = '/api/g1/uri/' + suffix;
    await checkUri(active, ports, upstreams, credential, sample, target, target, active, totals);
    for (const slot of slots) {
      await checkUri(active, ports, upstreams, credential, sample,
        '/_candidate/' + slot + target, target, slot, totals);
    }
  }
  // These are not canonical routing prefixes even when location matching
  // could normalize them to the spelling of an admitted route.
  const rejected = [
    ['normal-encoded-prefix', '/api%2Fg1/uri/plain'],
    ['normal-extra-slash', '//api/g1/uri/plain'],
    ['unlisted-slot', '/_candidate/other/api/g1/uri/plain'],
    ['missing-api-prefix', '/_candidate/green/g1/uri/plain'],
  ];
  for (const slot of slots) {
    rejected.push([slot + '-encoded-prefix', '/_candidate/' + slot + '%2Fapi/g1/uri/plain']);
    rejected.push([slot + '-extra-slash', '/_candidate//' + slot + '/api/g1/uri/plain']);
  }
  for (const [sample, sent] of rejected) {
    await checkUri(active, ports, upstreams, credential, sample, sent, null, null, totals);
  }
}

async function ownedPid(prefix, child) {
  try {
    return Number((await readFile(path.join(prefix, 'logs', 'nginx.pid'), 'utf8')).trim()) === child.pid;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function stopChild(binary, child, exited, args, prefix) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  // Never send a control operation via another prefix/PID.
  if (await ownedPid(prefix, child)) {
    const send = spawnSync(binary, [...args, '-s', 'quit'], { cwd: prefix, windowsHide: true, stdio: 'ignore', timeout: 2000 });
    if (send.status === 0 && await Promise.race([exited, delay(3000, false, { ref: false })])) return;
  }
  // Failure path: terminate only the process/tree created by this invocation.
  if (child.exitCode === null && child.signalCode === null) {
    if (process.platform === 'win32') {
      spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 3000 });
    } else {
      process.kill(-child.pid, 'SIGKILL'); // own detached process group
    }
  }
  assert(await Promise.race([exited, delay(3000, false, { ref: false })]), 'Owned Nginx process did not exit');
  throw new Error('Nginx required forced cleanup; G1 not passed');
}

async function runPhase(binary, prefix, template, active, ports, upstreams, credential, totals) {
  await preparePrefix(prefix, template, active, ports, credential);
  const args = ['-p', prefix.replaceAll('\\', '/') + '/', '-c', 'nginx.conf', '-e', 'stderr'];
  await checkFreePort(ports.gateway);
  const launchArgs = [...args, '-g', 'daemon off;'];
  nginxCommand(binary, [...launchArgs, '-t'], prefix);
  emit({ event: 'config-test', active, exit: 0, configSHA256: sha256(await readFile(path.join(prefix, 'nginx.conf'))) });
  const child = spawn(binary, launchArgs, {
    cwd: prefix, stdio: 'ignore', windowsHide: true, detached: process.platform !== 'win32',
  });
  const exited = new Promise(resolve => {
    child.once('exit', () => resolve(true));
    child.once('error', () => resolve(true));
  });
  try {
    await once(child, 'spawn');
    const deadline = Date.now() + 5000;
    for (;;) {
      interrupted.signal.throwIfAborted();
      assert(child.exitCode === null && child.signalCode === null, 'Nginx exited during startup');
      assert(Date.now() < deadline, 'Nginx startup timed out');
      if (await ownedPid(prefix, child)) {
        try {
          const ready = await request(ports.gateway, '/g1-not-an-api-route');
          assert(ready.status === 404 && ready.body.equals(Buffer.from('{"error":"NOT_FOUND"}')) && !ready.slotHeaders.length,
            'Unexpected probe response');
          break;
        } catch (error) {
          if (error.code !== 'ECONNREFUSED') throw error;
        }
      }
      await delay(50);
    }
    const beforeG1 = upstreamCounts(upstreams, 'count');
    await runMatrix(active, ports, upstreams, credential);
    slots.forEach((s, i) => { totals.g1[i] += upstreams[s].state.count - beforeG1[i]; });
    await runUriMatrix(active, ports, upstreams, credential, totals);
    assert(child.exitCode === null && child.signalCode === null, 'Nginx exited before phase completion');
  } finally {
    await stopChild(binary, child, exited, args, prefix);
    await checkFreePort(ports.gateway);
  }
}

async function main() {
  const [nginxPath, qaPath, portArg] = process.argv.slice(2);
  assert(process.argv.length === 5 && path.isAbsolute(nginxPath) && path.isAbsolute(qaPath),
    'Usage: node g1.mjs ABSOLUTE_NGINX ABSOLUTE_QA_DIRECTORY BASE_PORT');
  const basePort = Number(portArg);
  assert(Number.isInteger(basePort) && basePort >= 20000 && basePort <= 65533, 'Choose three consecutive high test ports');
  requireUnprivileged();
  const binary = await realpath(nginxPath);
  const qa = await realpath(qaPath);
  const relative = path.relative(await realpath(repoRoot), qa);
  assert(path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep),
    'QA directory must be outside the repository');
  const version = nginxCommand(binary, ['-v'], qa).trim();
  assert(/^nginx version: [^\r\n]+$/.test(version), 'Expected a standalone Nginx binary');
  const template = await readFile(templateURL, 'utf8');
  const ports = { gateway: basePort, blue: basePort + 1, green: basePort + 2 };
  const dir = await mkdtemp(path.join(qa, 'g1-'));
  const upstreams = {};
  const totals = { g1: [0, 0], uriCases: 0, uriFailures: 0 };
  const timer = setTimeout(interrupt, 60_000);
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    emit({ event: 'preflight', version, binarySHA256: sha256(await readFile(binary)),
      templateSHA256: sha256(template), address: loopback, ports, temporaryPrefix: dir,
      budgetMs: 60000, requestMs: 2000, assignments: slots, cleanup: 'owned processes, listeners and prefix only' });
    await checkFreePort(ports.gateway);
    for (const slot of slots) upstreams[slot] = await startUpstream(slot, ports[slot]);
    const credential = 'g1-' + randomBytes(24).toString('hex');
    for (const active of slots) {
      await runPhase(binary, path.join(dir, active), template, active, ports, upstreams, credential, totals);
    }
    assert.deepEqual(totals.g1, [6, 6]);
  } finally {
    clearTimeout(timer);
    try {
      await Promise.all(Object.values(upstreams).map(upstream => upstream.close()));
    } finally {
      // Only remove the fresh direct child we created, never the caller's QA directory.
      assert.equal(path.dirname(await realpath(dir)), qa);
      assert(path.basename(dir).startsWith('g1-'));
      await rm(dir, { recursive: true, maxRetries: 3, retryDelay: 100 });
      process.removeListener('SIGINT', interrupt);
      process.removeListener('SIGTERM', interrupt);
    }
  }
  for (const port of Object.values(ports)) await checkFreePort(port);
  interrupted.signal.throwIfAborted();
  emit({ result: 'G1_PASS', platform: process.platform, cases: 30, denied: 18, admitted: 12,
    upstreamRequests: { blue: 6, green: 6 }, cleanup: 'complete' });
  emit({ result: 'URI_MATRIX', platform: process.platform, cases: totals.uriCases, failures: totals.uriFailures });
  assert.equal(totals.uriFailures, 0, 'URI request-target contract failed');
}

if (process.argv[1] && path.relative(fileURLToPath(import.meta.url), process.argv[1]) === '') {
  main().catch(error => {
    console.error('G1 not passed:', error.message);
    process.exitCode = 1;
  });
}
