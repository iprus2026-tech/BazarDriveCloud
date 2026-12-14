// Run in a checkout containing the pinned R1 commit with Node 22:
// node tests/browser/profile-name.mjs <path-to-Chrome-or-Edge>
// Append --r1 to run the delayed-logout regression against the previous build.
// Real PWA, browser autofill without an input event, real cross-tab storage events
// and Service Worker. The loopback server below owns ONLY in-memory test accounts.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const browser = process.argv[2];
if (!browser) throw Error('Pass the executable path of a local Chrome or Edge.');
await realpath(browser); // fail before creating a server/profile on a missing executable
const publicRoot = fileURLToPath(new URL('../../public/', import.meta.url));
const repoRoot = path.dirname(path.resolve(publicRoot));
const r1 = '7e384f26a1ea18121cca8f85ce0077a2371b527c';
const baselineOnly = process.argv[3] === '--r1';
let servePrevious = true;
// Serve the pinned build without switching or creating a checkout. Only
// differing public assets need to be read from Git; unchanged assets are identical.
const previousAssets = new Map();
for (const name of execFileSync('git', ['diff', '--name-only', '--no-renames', r1, '--', 'public/'],
  { cwd: repoRoot, encoding: 'utf8' }).trim().split(/\r?\n/).filter(Boolean)) {
  previousAssets.set(path.resolve(repoRoot, name), execFileSync('git', ['show', r1 + ':' + name], { cwd: repoRoot }));
}
const draftKey = 'bazardrive.profile_name_draft.v1';
const roles = ['passenger', 'driver'];
const accounts = roles.map((role, i) => ({
  role, phone: '+7000000000' + (i + 1),
  name: { firstName: null, lastName: null, displayName: role === 'passenger' ? 'Пассажир / Псевдоним' : null },
}));
const sessions = new Map();
const writes = [];
let nextWrite = 'save';

function api(method, route, body, bearer) {
  const account = accounts.find(row => row.phone === body?.phone);
  if (method === 'POST' && account && route === '/auth/otp/request') return [200, { ok: true, codeLength: 4 }];
  if (method === 'POST' && account && route === '/auth/otp/verify' && body.code === '1234') {
    const token = randomUUID();
    const user = { userId: account.role, activeRole: account.role, roles: [account.role],
      sessionId: randomUUID(), phoneVerified: true };
    sessions.set(token, { account, user });
    return [200, { token, user }];
  }
  const session = sessions.get(bearer);
  if (method === 'GET' && route === '/auth/session') {
    return [200, { user: session ? { ...session.user, profileName: session.account.name } : null }];
  }
  if (method === 'POST' && route === '/auth/logout') { sessions.delete(bearer); return [200, { ok: true }]; }
  if (method === 'PUT' && route === '/auth/session/profile-name') {
    assert.ok(session);
    assert.deepEqual(Object.keys(body).sort(), ['firstName', 'lastName']);
    const outcome = nextWrite;
    nextWrite = 'save';
    writes.push({ owner: session.user.userId, outcome });
    if (outcome === 'expire') { sessions.delete(bearer); return [401, { code: 'UNAUTHENTICATED' }]; }
    const firstName = body.firstName.trim(), lastName = body.lastName.trim() || null;
    session.account.name = { firstName, lastName, displayName: [firstName, lastName].filter(Boolean).join(' ') };
    if (outcome === 'lose-ack') return [200, {}]; // committed on server; response cannot confirm it
    return [200, { userId: session.user.userId, sessionId: session.user.sessionId, profileName: session.account.name }];
  }
  return method === 'GET' ? [200, { items: [] }] : [404, { code: 'NOT_FOUND' }];
}

const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png' };
let origin;
const server = createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, origin);
    if (pathname.startsWith('/api/v1/')) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
      const [status, payload] = api(req.method, pathname.slice(7), body, req.headers.authorization?.slice(7));
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(payload));
      return;
    }
    const file = path.resolve(publicRoot, '.' + (pathname === '/' ? '/index.html' : decodeURIComponent(pathname)));
    if (!file.startsWith(publicRoot)) { res.writeHead(404).end(); return; }
    let contents = servePrevious && previousAssets.has(file) ? previousAssets.get(file) : await readFile(file);
    if (file === path.join(publicRoot, 'index.html')) {
      contents = contents.toString().replace('<head>', '<head><meta name="bd-api-base" content="' + origin + '">');
    }
    res.writeHead(200, { 'content-type': mime[path.extname(file)] || 'application/octet-stream' }).end(contents);
  } catch (error) { res.writeHead(error.code === 'ENOENT' ? 404 : 500).end(); }
});

async function until(read, description) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const result = await read();
    if (result) return result;
    await delay(50);
  }
  throw Error('Timed out: ' + description);
}

// Only attach to the target created in this process's fresh browser profile.
async function connect(profile) {
  const descriptor = await until(() => readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => ''),
    'headless browser start');
  const [port, endpoint] = descriptor.trim().split(/\r?\n/);
  const socket = new WebSocket('ws://127.0.0.1:' + port + endpoint);
  await new Promise((ok, no) => { socket.onopen = ok; socket.onerror = no; });
  let id = 0;
  const pending = new Map();
  socket.onclose = () => {
    for (const handler of pending.values()) handler.reject(Error('Browser connection closed'));
    pending.clear();
  };
  socket.onmessage = ({ data }) => {
    const packet = JSON.parse(data), handler = pending.get(packet.id);
    if (!handler) return;
    pending.delete(packet.id);
    if (packet.error) handler.reject(Error(packet.error.message)); else handler.resolve(packet.result);
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const request = ++id;
    pending.set(request, { resolve, reject });
    socket.send(JSON.stringify({ id: request, method, params, sessionId }));
  });
  return { send, socket };
}

async function newTab(send, hash, browserContextId) {
  const target = await send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await send('Target.attachToTarget', { ...target, flatten: true });
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || 'Browser evaluation failed');
    return result.result.value;
  };
  await send('Page.enable', {}, sessionId);
  await send('Page.navigate', { url: origin + '/#' + hash }, sessionId);
  const element = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const visible = selector => until(() => evaluate('!!' + element(selector) + '?.getClientRects().length'), selector);
  return {
    evaluate, visible,
    lifecycle: state => send('Page.setWebLifecycleState', { state }, sessionId),
    async click(selector) {
      await visible(selector);
      await until(() => evaluate('!' + element(selector) + '.disabled'), 'enabled ' + selector);
      await evaluate(element(selector) + '.click()');
    },
    async type(selector, value, notifyInput = true) {
      await visible(selector);
      await evaluate('(()=>{const e=' + element(selector) + ';e.value=' + JSON.stringify(value) + ';'
        + (notifyInput ? 'e.dispatchEvent(new Event("input",{bubbles:true}));' : '') + '})()');
    },
    hash: value => evaluate('location.hash=' + JSON.stringify(value)),
    async value(selector) {
      await visible(selector);
      return evaluate(element(selector) + '.value');
    },
    async text(selector) {
      await visible(selector);
      return evaluate(element(selector) + '.textContent.trim()');
    },
    draft: () => evaluate('sessionStorage.getItem(' + JSON.stringify(draftKey) + ')'),
  };
}

async function signIn(tab, role, landing = '#ob-firstname') {
  const account = accounts.find(row => row.role === role);
  await tab.type('#ob-phone-input', account.phone.slice(-10)); await tab.click('#ob-next');
  await tab.type('#ob-otp-input', '1234');
  await tab.visible(landing);
}

async function chooseRole(tab, role, landing) {
  await tab.click('.ob-role-card[data-role="' + role + '"]'); await tab.click('#ob-next');
  await signIn(tab, role, landing);
}

async function exercise(send) {
  const a = await newTab(send, '/welcome');
  await a.click('#ob-login'); await chooseRole(a, 'passenger');
  assert.match(await a.text('#ob-current-name'), /Пассажир \/ Псевдоним/);
  await a.type('#ob-firstname', 'Не заменять', false); await a.click('#ob-next');
  assert.equal(await a.text('#ob-next'), 'Сохранить'); assert.equal(writes.length, 0);
  await a.click('#ob-skip'); await a.click('#ob-finish');
  await a.hash('/profile'); await a.click('#pfp-edit-name');
  assert.equal(await a.value('#ob-firstname'), ''); assert.equal(await a.value('#ob-lastname'), '');
  await a.click('#ob-next'); await a.visible('#pfp-edit-name'); assert.equal(writes.length, 0);
  console.log('PASS Passenger: decline silent autofill; unchanged display-only editor closes without PUT');

  const receiving = await newTab(send, '/profile');
  await receiving.click('#pfp-edit-name'); await receiving.type('#ob-firstname', 'Черновик пассажира');
  const draft = await receiving.draft(); assert.ok(draft);
  // A fresh OTP in the first tab rotates the session without deleting the other tab's same-owner draft.
  await a.hash('/onboarding?step=phone'); await signInVerifyOnly(a);
  await until(() => receiving.evaluate('!document.querySelector("#ob-firstname")'), 'old tab detached from rotated session');
  assert.equal(await receiving.draft(), draft);
  // Freeze the real receiving document. No events or credentials are copied.
  await receiving.lifecycle('frozen');
  await a.click('#pfp-logout');
  await until(async () => (await a.text('#pfp-logout')).includes('Подтвердить выход'), 'first logout click confirmed');
  await a.click('#pfp-logout');
  try { await a.visible('#ob-login'); } catch (error) {
    const state = await a.evaluate(`({route:location.hash, boot:document.querySelector('[data-auth-boot-state]')?.dataset.authBootState,
      logout:document.querySelector('#pfp-logout .pfp-menu-title')?.textContent,
      credentialPresent:!!localStorage.getItem('bazardrive.auth.v1')})`);
    throw Error(error.message + ': ' + JSON.stringify(state));
  }
  await a.click('#ob-login'); await chooseRole(a, 'passenger');
  await a.click('#ob-skip'); await a.click('#ob-finish'); await a.hash('/profile'); await a.visible('#pfp-edit-name');
  const delayedLogout = "window.dispatchEvent(new StorageEvent('storage',{key:'bazardrive.auth.v1',newValue:null,storageArea:localStorage}))";
  await receiving.lifecycle('active');
  await receiving.evaluate(delayedLogout);
  await until(async () => (await receiving.draft()) === null, 'T11/T13: delayed logout expires old generation');
  await receiving.hash('/onboarding'); await chooseRole(receiving, 'passenger', '#pfp-edit-name');
  await receiving.click('#pfp-edit-name');
  await receiving.type('#ob-firstname', 'Новый черновик');
  const freshDraft = await receiving.draft(); assert.ok(freshDraft);
  assert.notEqual(JSON.parse(freshDraft).generation, JSON.parse(draft).generation);
  await receiving.evaluate(delayedLogout); await receiving.evaluate(delayedLogout);
  assert.equal(await receiving.draft(), freshDraft, 'T14/T15: delayed/duplicate removal preserves new generation');
  console.log('PASS R2-T11..T15: delayed logout, same-owner OTP, old/new generation and duplicate delivery');

  await a.hash('/onboarding'); await chooseRole(a, 'driver');
  assert.equal(await a.value('#ob-firstname'), ''); // no passenger draft or legacy display label
  await a.type('#ob-firstname', 'Алексей', false); await a.type('#ob-lastname', 'Тест', false);
  await a.click('#ob-next'); assert.equal(writes.length, 0);
  nextWrite = 'expire';
  await a.click('#ob-next'); await a.visible('#ob-phone-input');
  assert.equal(await a.evaluate('!!document.querySelector("#ob-skip,#ob-finish")'), false);
  assert.match(await a.text('#ob-err'), /Сессия истекла/); assert.ok(await a.draft());
  await signIn(a, 'driver');
  assert.equal(await a.value('#ob-firstname'), 'Алексей'); assert.equal(writes.length, 1);
  nextWrite = 'lose-ack';
  await a.click('#ob-next');
  await until(async () => (await a.text('#ob-err'))?.includes('корректное подтверждение'), 'unknown write result');
  assert.ok(await a.draft()); await a.click('#ob-next'); await a.visible('#ob-make');
  await a.click('#ob-next'); await a.click('#ob-skip'); await a.click('#ob-finish'); await a.visible('#pf2-edit-name');
  assert.deepEqual(writes.map(w => w.outcome), ['expire', 'lose-ack', 'save']);
  assert.ok(writes.every(w => w.owner === 'driver')); assert.equal(await a.draft(), null);
  assert.equal(await a.text('.pf2-hero__name'), 'Алексей Тест');
  await a.click('#pf2-edit-name'); assert.equal(await a.value('#ob-lastname'), 'Тест'); await a.click('#ob-skip');
  console.log('PASS Driver: explicit autofill confirmation, 401 -> fresh OTP, lost ACK -> manual retry -> real profile');

  const driverTab = await newTab(send, '/profile');
  await driverTab.click('#pf2-edit-name'); await driverTab.type('#ob-firstname', 'Только водитель');
  assert.ok(await driverTab.draft());
  await a.hash('/onboarding'); await chooseRole(a, 'passenger');
  await until(async () => (await driverTab.draft()) === null, 'physical deletion after external account switch');
  assert.equal(await a.value('#ob-firstname'), ''); assert.match(await a.text('#ob-current-name'), /Псевдоним/);
  assert.equal(writes.length, 3);
  console.log('PASS two tabs: Driver -> Passenger account switch removes the old draft without uploading it');

  await until(() => a.evaluate("caches.keys().then(keys=>keys.includes('bazardrive-v443'))"), 'v443 cache');
  assert.ok(await a.evaluate("caches.open('bazardrive-v443').then(c=>c.keys()).then(rs=>rs.some(r=>r.url.endsWith('/src/screens/onboarding.js')) && !rs.some(r=>new URL(r.url).pathname.startsWith('/api/')))"));
  console.log('PASS Service Worker v443 precaches the editor, not API replies');
}

async function installedUpgrade(send) {
  const { browserContextId } = await send('Target.createBrowserContext');
  try {
    const tab = await newTab(send, '/welcome', browserContextId);
    await tab.click('#ob-login'); await chooseRole(tab, 'driver');
    await tab.click('#ob-skip'); await tab.visible('#ob-make'); await tab.click('#ob-next');
    await tab.click('#ob-skip'); await tab.click('#ob-finish'); await tab.click('#pf2-edit-name');
    await tab.type('#ob-firstname', 'Черновик до обновления');
    const storedData = `['bazardrive.favorite_routes.v1','bazardrive.draft.v2','bazardrive.order_form.v1','bazardrive.user.v1']
      .map(k=>localStorage.getItem(k))`;
    await tab.evaluate(`(async()=>{
      const {user,appendGarageVehicle}=await import('/src/state.js');
      appendGarageVehicle({model:'Fixture SW',plate:'TEST'},{makeActive:true});
      user.set({vehicleModel:'Fixture SW',driverDocuments:{driverLicense:{status:'uploaded'}}});
      localStorage.setItem('bazardrive.favorite_routes.v1',JSON.stringify([{id:'fav',pickup:'А',dropoff:'Б'}]));
      localStorage.setItem('bazardrive.draft.v2',JSON.stringify({role:'driver',type:'trip',comment:'trip-A'}));
      localStorage.setItem('bazardrive.order_form.v1',JSON.stringify({mode:'now',comment:'order-A'}));
    })()`);
    const saved = await tab.evaluate(storedData);
    await until(() => tab.evaluate("!!navigator.serviceWorker.controller && caches.has('bazardrive-v442')"), 'installed R1 controller');
    servePrevious = false;
    await tab.evaluate("navigator.serviceWorker.getRegistration().then(r=>r.update()).then(()=>true)");
    await tab.click('#sw-update-btn');
    await until(async () => {
      try { return await tab.evaluate("performance.getEntriesByType('navigation')[0]?.type==='reload' && caches.has('bazardrive-v443')"); }
      catch { return false; } // navigation replaces the old browser execution context
    }, 'updated controller and page reload');
    assert.equal(await tab.value('#ob-firstname'), 'Черновик до обновления');
    assert.ok(JSON.parse(await tab.draft()).generation, 'confirmed legacy draft acquired its data generation');
    assert.deepEqual(await tab.evaluate(storedData), saved);
    assert.equal(await tab.evaluate("caches.has('bazardrive-v442')"), false);
    assert.equal(writes.length, 0);
    nextWrite = 'expire';
    await tab.click('#ob-next'); await tab.visible('#ob-phone-input');
    assert.deepEqual(await tab.evaluate(storedData), saved);
    assert.equal(await tab.evaluate(`(async()=>{
      const {user,readNameDraft}=await import('/src/state.js');
      const {loadFavoriteRoutes}=await import('/src/favorite_routes.js');
      return !user.get().onboarded && !user.get().vehicleModel && !loadFavoriteRoutes().length && !readNameDraft('driver');
    })()`), true, 'T21: preserved on disk, hidden in the application');
    await signIn(tab, 'driver');
    assert.equal(await tab.value('#ob-firstname'), 'Черновик до обновления');
    await tab.click('#ob-skip'); await tab.visible('#pf2-edit-name');
    assert.deepEqual(await tab.evaluate(storedData), saved);
    console.log('PASS R2-T01..05/T22: installed R1 -> R2 activation/reload, then 401/same-owner OTP; completed Driver profile and populated data preserved');
  } finally { await send('Target.disposeBrowserContext', { browserContextId }); }
}

async function signInVerifyOnly(tab) {
  await tab.type('#ob-phone-input', accounts[0].phone.slice(-10)); await tab.click('#ob-next');
  await tab.type('#ob-otp-input', '1234'); await tab.visible('#pfp-edit-name');
}

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
origin = 'http://127.0.0.1:' + server.address().port;
const temp = await realpath(tmpdir());
const profile = await mkdtemp(path.join(temp, 'bd-name-r1-'));
const child = spawn(browser, ['--headless=new', '--remote-debugging-port=0', '--no-first-run', '--disable-sync',
  '--disable-background-networking', '--disable-component-update', '--disable-background-mode', '--no-proxy-server',
  '--disable-background-timer-throttling', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
  '--user-data-dir=' + profile, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
const exited = new Promise(resolve => child.once('exit', resolve));
const started = new Promise((resolve, reject) => {
  child.once('spawn', resolve);
  child.once('error', reject);
});
let connection;
try {
  await started;
  connection = await connect(profile);
  const { product } = await connection.send('Browser.getVersion'); console.log(product);
  if (!baselineOnly) {
    await installedUpgrade(connection.send);
    writes.length = 0;
  }
  await exercise(connection.send);
} finally {
  if (connection) {
    connection.send('Browser.close').catch(() => {});
    await Promise.race([exited, delay(3000)]);
    connection.socket.close();
  }
  if (child.pid && child.exitCode === null) child.kill();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  const owned = await realpath(profile);
  assert.ok(path.dirname(owned) === temp && path.basename(owned).startsWith('bd-name-r1-'));
  await rm(owned, { recursive: true, maxRetries: 5, retryDelay: 200 });
}
