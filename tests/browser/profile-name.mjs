// Run in a checkout containing the pinned R1 and R2 commits with Node 22:
// node tests/browser/profile-name.mjs <path-to-Chrome-or-Edge>
// Append --r1 for the old delayed-logout regression; --r2 for the pre-fix upgrade.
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
const r2 = 'dc0d8e83275d6e69d94e94aa0c40384cb7ae3eaf';
const baselineOnly = process.argv[3] === '--r1';
const compareR2 = process.argv[3] === '--r2';
const candidateVersion = compareR2 ? 'v443' : 'v444';
let servePrevious = true;
// Serve the pinned build without switching or creating a checkout. Only
// differing public assets need to be read from Git; unchanged assets are identical.
function historicalAssets(commit) {
  const assets = new Map();
  for (const name of execFileSync('git', ['diff', '--name-only', '--no-renames', commit, '--', 'public/'],
    { cwd: repoRoot, encoding: 'utf8' }).trim().split(/\r?\n/).filter(Boolean)) {
    assets.set(path.resolve(repoRoot, name), execFileSync('git', ['show', commit + ':' + name], { cwd: repoRoot }));
  }
  return assets;
}
const r2Assets = historicalAssets(r2);
let previousAssets = historicalAssets(r1);
const candidateAssets = compareR2 ? r2Assets : new Map();
const draftKey = 'bazardrive.profile_name_draft.v1';
const roles = ['passenger', 'driver'];
const accounts = roles.map((role, i) => ({
  role, phone: '+7000000000' + (i + 1),
  name: { firstName: null, lastName: null, displayName: role === 'passenger' ? 'Пассажир / Псевдоним' : null },
}));
const sessions = new Map();
const writes = [];
let nextWrite = 'save';
let pendingOrder;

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
    const apiPrefix = ['/api/v1/', '/tenant/blue/api/v1/'].find(prefix => pathname.startsWith(prefix));
    if (apiPrefix) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
      if (req.method === 'POST' && pathname === '/api/v1/orders' && pendingOrder) {
        const owner = sessions.get(req.headers.authorization?.slice(7))?.user.userId;
        pendingOrder.started(owner);
        await pendingOrder.release;
        res.writeHead(201, { 'content-type': 'application/json', 'cache-control': 'no-store' })
          .end(JSON.stringify({ order: { id: 'previous-order', status: 'CREATED' } }));
        return;
      }
      const [status, payload] = api(req.method, pathname.slice(apiPrefix.length - 1), body, req.headers.authorization?.slice(7));
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(payload));
      return;
    }
    const file = path.resolve(publicRoot, '.' + (pathname === '/' ? '/index.html' : decodeURIComponent(pathname)));
    if (!file.startsWith(publicRoot)) { res.writeHead(404).end(); return; }
    let contents = (servePrevious ? previousAssets : candidateAssets).get(file) ?? await readFile(file);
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

  await until(() => a.evaluate(`!!navigator.serviceWorker.controller && caches.has('bazardrive-${candidateVersion}')`), 'installed current worker');
  await a.evaluate(`globalThis.__BD_API_BASE__=location.origin+'/tenant/blue'`);
  const sessionRead = () => a.evaluate(`import('/src/api_client.js').then(m=>m.getSession()).then(s=>s.user?.profileName.displayName ?? null)`);
  // The root credential must not travel to the prefix. Fresh synthetic sign-in
  // there binds a different credential; two GETs must observe the live fixture.
  assert.equal(await sessionRead(), null);
  await a.evaluate(`(async()=>{
    const {apiFetch}=await import('/src/api_client.js'), auth=await import('/src/auth_token.js');
    const {getApiBase}=await import('/src/api_config.js');
    const phone='${accounts[0].phone}';
    await apiFetch('/auth/otp/request',{method:'POST',body:{phone}});
    const {token,user}=await apiFetch('/auth/otp/verify',{method:'POST',body:{phone,code:'1234'}});
    if (!auth.setAuth({token,userId:user.userId,base:getApiBase()})) throw Error('fixture sign-in failed');
  })()`);
  const before = await sessionRead();
  accounts[0].name = { firstName: 'Новый', lastName: null, displayName: 'Новый' };
  assert.notEqual(before, accounts[0].name.displayName);
  assert.equal(await sessionRead(), accounts[0].name.displayName);
  assert.ok(await a.evaluate(`(async()=>{
    const entries=(await Promise.all((await caches.keys()).map(async key=>(await caches.open(key)).keys()))).flat();
    return entries.some(r=>r.url.endsWith('/src/screens/onboarding.js')) && !entries.some(r=>new URL(r.url).pathname.includes('/api/'));
  })()`));
  console.log('PASS installed worker: root and nested Backend stay network-only; fresh session/profile, no API entries');
}

async function installedUpgrade(send, sourceVersion) {
  const legacy = sourceVersion === 'v442';
  servePrevious = true;
  if (!legacy) previousAssets = r2Assets;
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
    await until(() => tab.evaluate(`!!navigator.serviceWorker.controller && caches.has('bazardrive-${sourceVersion}')`), 'previous controller');
    const expire = async () => {
      nextWrite = 'expire';
      await tab.click('#ob-next'); await tab.visible('#ob-phone-input');
      assert.deepEqual(await tab.evaluate(storedData), saved);
    };
    if (legacy) {
      await expire();
      assert.equal(await tab.evaluate("localStorage.getItem('bazardrive.local_data_owner.v1')"), null);
    }
    servePrevious = false;
    await tab.evaluate("navigator.serviceWorker.getRegistration().then(r=>r.update()).then(()=>true)");
    await tab.click('#sw-update-btn');
    await until(async () => {
      try { return await tab.evaluate(`performance.getEntriesByType('navigation')[0]?.type==='reload' && caches.has('bazardrive-${candidateVersion}')`); }
      catch { return false; } // navigation replaces the old browser execution context
    }, 'updated controller and page reload');
    assert.equal(await tab.evaluate(`caches.has('bazardrive-${sourceVersion}')`), false);
    if (!legacy) {
      assert.equal(await tab.value('#ob-firstname'), 'Черновик до обновления');
      assert.deepEqual(await tab.evaluate(storedData), saved);
      assert.equal(writes.length, 0);
      await expire();
    }
    assert.deepEqual(writes.map(w => w.outcome), ['expire']);
    assert.deepEqual(await tab.evaluate(storedData), saved);
    const sealed = await tab.evaluate(`(async()=>{
      const {user,readNameDraft}=await import('/src/state.js');
      const {loadFavoriteRoutes}=await import('/src/favorite_routes.js');
      return {onboarded:user.get().onboarded, vehicle:!!user.get().vehicleModel,
        favorites:loadFavoriteRoutes().length, draftVisible:!!readNameDraft('driver')};
    })()`);
    if (legacy) { await tab.hash('/onboarding'); await chooseRole(tab, 'driver'); }
    else await signIn(tab, 'driver');
    const afterOtp = await tab.evaluate(storedData);
    const changed = ['favorites', 'publication draft', 'order draft', 'profile/garage/documents']
      .filter((_field, i) => afterOtp[i] !== saved[i]);
    assert.deepEqual(changed, [], 'fresh same-owner OTP changed local data');
    assert.deepEqual(sealed, {onboarded:false, vehicle:false, favorites:0, draftVisible:false}, 'T21: retained data was hidden');
    assert.equal(await tab.value('#ob-firstname'), 'Черновик до обновления');
    assert.ok(JSON.parse(await tab.draft()).generation, 'confirmed legacy draft acquired its data generation');
    await tab.click('#ob-skip'); await tab.visible('#pf2-edit-name');
    assert.deepEqual(await tab.evaluate(storedData), saved);
    console.log(`PASS R1-N1 / T01..05/T22: ${sourceVersion} to ${candidateVersion}, 401 ${legacy ? 'before' : 'after'} activation; completed Driver slot and draft preserved`);
  } finally { await send('Target.disposeBrowserContext', { browserContextId }); }
}

async function signInVerifyOnly(tab) {
  await tab.type('#ob-phone-input', accounts[0].phone.slice(-10)); await tab.click('#ob-next');
  await tab.type('#ob-otp-input', '1234'); await tab.visible('#pfp-edit-name');
}

async function unknownLegacyEndpoint(send) {
  const { browserContextId } = await send('Target.createBrowserContext');
  try {
    const tab = await newTab(send, '/welcome', browserContextId);
    await tab.visible('#ob-login');
    // Exact pre-binding shape with a last-confirmed subject but no endpoint
    // evidence in this cold tab; the expired synthetic token has no session.
    await tab.evaluate(`(async()=>{
      const {user}=await import('/src/state.js'), auth=await import('/src/auth_token.js');
      user.set({onboarded:true,role:'driver',vehicleModel:'legacy fixture'});
      auth.setAuth({token:'expired fixture',userId:'driver'});
      auth.commitAuthCandidate(auth.getAuthOwnerVersion());
      localStorage.setItem('bazardrive.favorite_routes.v1','[{"id":"retained"}]');
    })()`);
    await tab.evaluate("setTimeout(()=>location.reload(),0)");
    await until(async () => {
      try { return await tab.evaluate("performance.getEntriesByType('navigation')[0]?.type==='reload'"); }
      catch { return false; }
    }, 'cold boot');
    await tab.hash('/onboarding');
    await chooseRole(tab, 'driver', '#auth-discard-legacy');
    assert.equal(await tab.evaluate("!!document.querySelector('#ob-skip,#ob-finish')"), false);
    await tab.evaluate("window.confirm=()=>false");
    await tab.click('#auth-discard-legacy');
    assert.equal(await tab.evaluate("localStorage.getItem('bazardrive.favorite_routes.v1')"), '[{"id":"retained"}]');
    await tab.evaluate("window.confirm=()=>true");
    await tab.click('#auth-discard-legacy'); await tab.visible('#ob-login');
    assert.equal(await tab.evaluate("localStorage.getItem('bazardrive.favorite_routes.v1')"), null);
    console.log('PASS cold unbound slot without endpoint evidence: matching OTP does not open it; cancel preserves, explicit logout verifies clearance');
  } finally { await send('Target.disposeBrowserContext', { browserContextId }); }
}

// Exercise the actual submit handler as well as the Store. An old UI can
// finish after another tab has already typed and persisted its own draft.
async function latePublication(send) {
  const { browserContextId } = await send('Target.createBrowserContext');
  let release;
  try {
    const a = await newTab(send, '/welcome', browserContextId);
    await a.click('#ob-login'); await chooseRole(a, 'passenger');
    await a.click('#ob-skip'); await a.click('#ob-finish');
    await a.hash('/new?type=passenger');
    await a.type('#c-from', 'Первый'); await a.type('#c-to', 'Второй'); await a.type('#c-when', 'Сейчас');
    await a.evaluate('performance.clearResourceTimings()');
    let sentBy;
    pendingOrder = { started: id => { sentBy = id; }, release: new Promise(done => { release = done; }) };
    await a.click('#composer-submit');
    await until(() => sentBy, 'passenger POST dispatched'); assert.equal(sentBy, 'passenger');
    const b = await newTab(send, '/onboarding', browserContextId);
    await chooseRole(b, 'driver');
    await b.click('#ob-skip'); await b.click('#ob-next'); await b.click('#ob-skip'); await b.click('#ob-finish');
    await b.hash('/new?type=trip'); await b.type('#c-from', 'Маршрут второго владельца');
    const readStores = () => b.evaluate("[localStorage.getItem('bazardrive.draft.v2'),localStorage.getItem('bazardrive.ride_orders.v1')]");
    const newer = await readStores();
    assert.equal(JSON.parse(newer[0]).from, 'Маршрут второго владельца');
    release();
    await until(() => a.evaluate("performance.getEntriesByType('resource').some(r=>r.name.endsWith('/api/v1/orders') && r.responseStatus===201)"),
      'old POST response delivered to the first tab');
    await a.evaluate('new Promise(done=>setTimeout(done,0))');
    assert.deepEqual(await readStores(), newer, 'old publication cannot write an order or clear the current draft');
    assert.notEqual(await a.evaluate('location.hash'), '#/feed', 'stale submit must not navigate to success');
    console.log('PASS R2-N2: delayed Passenger composer POST after Driver sign-in; current draft and order Store unchanged');
  } finally { release?.(); pendingOrder = null; await send('Target.disposeBrowserContext', { browserContextId }); }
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
    await installedUpgrade(connection.send, 'v442');
    writes.length = 0;
    if (!compareR2) await installedUpgrade(connection.send, 'v443');
    writes.length = 0;
  }
  await exercise(connection.send);
  if (!baselineOnly) {
    await latePublication(connection.send);
    await unknownLegacyEndpoint(connection.send);
  }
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
