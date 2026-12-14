import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import * as auth from '../public/src/auth_token.js';
import * as store from '../public/src/state.js';
import { getSessionToken } from '../public/src/api_config.js';
import { getSession } from '../public/src/api_client.js';
import { createRideOrder, cancelOrderOnBackend, updateOwnOrderTerms } from '../public/src/mock_api.js';
import { createAuthSessionBootstrap } from '../public/src/auth_session_bootstrap.js';
import { createAuthLogout } from '../public/src/auth_logout.js';
import * as boundary from '../public/src/mock_auth.js';

const endpoint = 'https://fixture.invalid/blue';
const profile = 'bazardrive.user.v1', favorite = 'bazardrive.favorite_routes.v1';
const orders = 'bazardrive.ride_orders.v1', draft = 'bazardrive.draft.v2';
const form = 'bazardrive.order_form.v1', nameDraft = 'bazardrive.profile_name_draft.v1';
function storage() {
  const entries = new Map();
  return { getItem: key => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, String(value)),
    removeItem: key => entries.delete(key) };
}
function device() {
  globalThis.__BD_API_BASE__ = endpoint;
  globalThis.localStorage = storage();
  globalThis.sessionStorage = storage();
  store.user.reset();
}
const actor = id => ({ userId: id, sessionId: 'session-' + id, phoneVerified: true, activeRole: 'passenger' });
function controller(id) {
  return createAuthSessionBootstrap({
    requestSession: async () => ({ user: actor(id) }),
    suspendRetainedData: store.hideRetainedLocalData,
    prepareConfirmedData: (confirmed, context) =>
      store.prepareLocalData(confirmed, { ...context, replace: boundary.replaceLocalAccountData }),
    activateConfirmedData: store.resumeLocalData, dataAvailable: store.localDataAvailable,
  });
}
async function signIn(id) {
  const c = controller(id);
  const result = await c.beginLogin()({ token: crypto.randomUUID(), user: { ...actor(id), roles: ['passenger'] } });
  assert.equal(result.ok, true, 'synthetic OTP must be confirmed by GET before release');
  return c;
}

for (const base of [endpoint, 'https://other.invalid', 'https://fixture.invalid/green/nested']) {
  test('R2-N1: pre-binding bearer never enters transport at ' + base, async () => {
    device();
    assert.ok(auth.setAuth({ token: 'legacy-fixture', userId: 'A' }));
    assert.ok(auth.commitAuthCandidate(auth.getAuthOwnerVersion()));
    assert.equal(auth.localDataOwner(), null);
    globalThis.__BD_API_BASE__ = base;
    let reads = 0;
    globalThis.fetch = async (url, opts) => {
      assert.equal(url, base + '/api/v1/auth/session');
      assert.equal(opts.headers.Authorization, undefined, 'legacy credential must not be sent even once');
      assert.equal(opts.redirect, 'error');
      assert.equal(opts.cache, 'no-store');
      reads++;
      return Response.json({ user: null });
    };
    assert.deepEqual(await getSession(), { user: null });
    assert.equal(reads, 1);
    assert.equal((await controller('A').reconcile()).state, 'ANONYMOUS');
  });
}

for (const replacement of ['A', 'B']) {
  test('R1-N1: cold expired pre-R2 account, no prior endpoint, candidate ' + replacement, async () => {
    device();
    assert.ok(auth.setAuth({ token: 'expired-fixture', userId: 'A' }));
    assert.ok(auth.commitAuthCandidate(auth.getAuthOwnerVersion()));
    localStorage.setItem(profile, JSON.stringify({ onboarded: true, vehicleModel: 'old fixture' }));
    localStorage.setItem(favorite, '[{"id":"old"}]');
    assert.equal(auth.localDataOwner(), null);
    const c = controller(replacement);
    assert.equal((await c.reconcile()).state, 'ANONYMOUS');
    assert.equal(store.user.get().vehicleModel, null);
    assert.equal(getSessionToken(), null);
    const result = await c.beginLogin({ resetAccount() { assert.fail('OTP must not preemptively reset'); } })({
      token: 'fresh-fixture', user: { ...actor(replacement), roles: ['passenger'] },
    });
    assert.equal(store.user.get().vehicleModel, null);
    if (replacement === 'A') {
      assert.equal(result.ok, false, 'a matching local ID without provenance cannot open the slot');
      assert.equal(result.code, 'LOCAL_DATA_ORIGIN_UNKNOWN');
      assert.equal(localStorage.getItem(favorite), '[{"id":"old"}]');
      assert.equal(JSON.parse(localStorage.getItem(profile)).vehicleModel, 'old fixture');
      let revoke = 0;
      const discard = createAuthLogout({ requestLogout: async () => { revoke++; return { ok: true }; },
        localLogout: ({ expectedAuth }) => boundary.resetLocalSession({ expectedAuth }) });
      assert.equal((await discard.logout()).ok, true, 'explicit verified logout can discard the sealed legacy slot');
      assert.equal(revoke, 1);
      assert.equal(localStorage.getItem(favorite), null);
    } else {
      assert.equal(result.ok, true);
      assert.equal(localStorage.getItem(favorite), null, 'different confirmed owner gets a clean slot');
    }
  });
}

test('R1-N1: failing to persist legacy attribution does not overwrite its credential or data', async () => {
  device();
  assert.ok(auth.setAuth({ token: 'legacy', userId: 'A' }));
  assert.ok(auth.commitAuthCandidate(auth.getAuthOwnerVersion()));
  localStorage.setItem(profile, JSON.stringify({ onboarded: true, role: 'passenger' }));
  sessionStorage.setItem(nameDraft, JSON.stringify({ base: endpoint, userId: 'A', firstName: 'Имя', lastName: '' }));
  const raw = localStorage.getItem(auth.AUTH_STORAGE_KEY);
  const put = localStorage.setItem;
  localStorage.setItem = (key, value) => { if (key !== auth.DATA_OWNER_KEY) put(key, value); };
  const c = controller('A');
  const failed = await c.beginLogin()({ token: 'new', user: { ...actor('A'), roles: ['passenger'] } });
  assert.equal(failed.code, 'AUTH_STORAGE_FAILED');
  assert.equal(localStorage.getItem(auth.AUTH_STORAGE_KEY), raw);
  assert.equal(store.user.get().onboarded, false);
  localStorage.setItem = put;
  await signIn('A');
  assert.equal(store.user.get().onboarded, true);
});

test('R1-N1: a surviving legacy draft without its credential quarantines but cannot identify the account', async () => {
  device();
  localStorage.setItem(profile, JSON.stringify({ onboarded: true, role: 'driver', vehicleModel: 'old fixture' }));
  sessionStorage.setItem(nameDraft, JSON.stringify({ base: endpoint, userId: 'A', firstName: 'Имя', lastName: '' }));
  assert.equal(store.user.get().vehicleModel, null);
  const result = await controller('A').beginLogin({ resetAccount() { assert.fail('must not erase the slot'); } })({
    token: 'new', user: { ...actor('A'), roles: ['passenger'] },
  });
  assert.equal(result.code, 'LOCAL_DATA_ORIGIN_UNKNOWN');
  assert.equal(JSON.parse(localStorage.getItem(profile)).vehicleModel, 'old fixture');
  assert.equal(store.localDataAvailable(), false);
});

for (const base of [endpoint, endpoint + '/other']) {
  test('R1-N1: first cold launch with expired v442 record and attributed draft at ' + base, async () => {
    device();
    assert.ok(auth.setAuth({ token: 'expired', userId: 'A' }));
    assert.ok(auth.commitAuthCandidate(auth.getAuthOwnerVersion()));
    localStorage.setItem(profile, JSON.stringify({ onboarded: true, role: 'driver', vehicleModel: 'old fixture' }));
    sessionStorage.setItem(nameDraft, JSON.stringify({ base: endpoint, userId: 'A', firstName: 'Черновик', lastName: '' }));
    globalThis.__BD_API_BASE__ = base;
    const c = controller('A');
    assert.equal((await c.reconcile()).state, 'ANONYMOUS');
    assert.equal(store.user.get().vehicleModel, null);
    assert.equal(getSessionToken(), null);
    await signIn('A');
    assert.equal(store.user.get().vehicleModel, base === endpoint ? 'old fixture' : null);
    assert.equal(sessionStorage.getItem(nameDraft) === null, base !== endpoint);
  });
}

for (const switchTo of ['owner', 'backend', 'generation']) {
  test('R2-N2: late create/edit/cancel cannot change successor Store after ' + switchTo, async () => {
    device();
    await signIn('A');
    localStorage.setItem(orders, '[{"id":"one","status":"CREATED"}]');
    const pending = [];
    globalThis.fetch = (_url, opts) => new Promise(resolve => {
      assert.ok(opts.headers.Authorization);
      pending.push(() => resolve(Response.json({ order: { id: 'one', status: 'CANCELED', comment: 'old' } })));
    });
    const old = [createRideOrder(), updateOwnOrderTerms('one', { comment: 'old' }), cancelOrderOnBackend('one')];
    assert.equal(pending.length, 3);
    if (switchTo === 'backend') globalThis.__BD_API_BASE__ = endpoint + '/next';
    if (switchTo === 'generation') auth.writeDataOwner({ base: endpoint, userId: 'A' });
    await signIn(switchTo === 'owner' ? 'B' : 'A');
    const next = '[{"id":"one","status":"CREATED","comment":"new"}]';
    localStorage.setItem(orders, next);
    localStorage.setItem(draft, 'new draft');
    const settled = Promise.allSettled(old);
    pending.forEach(deliver => deliver());
    for (const result of await settled) {
      assert.equal(result.status, 'rejected');
      assert.equal(result.reason.code, 'AUTH_STALE');
    }
    assert.equal(localStorage.getItem(orders), next);
    assert.equal(localStorage.getItem(draft), 'new draft');
    await createWithImmediateResponse();
    assert.equal(JSON.parse(localStorage.getItem(orders))[0].id, 'own-new-order');
  });
}
async function createWithImmediateResponse() {
  globalThis.fetch = async () => Response.json({ order: { id: 'own-new-order', status: 'CREATED' } });
  await createRideOrder();
}

for (const key of [favorite, draft, form, profile, nameDraft]) {
  test('R2-N4: ordinary logout verifies ' + key + ' and repairs locally', async () => {
    device();
    await signIn('A');
    store.user.set({ onboarded: true, vehicleModel: 'old fixture' });
    for (const k of [favorite, draft, form]) localStorage.setItem(k, '{"value":"old fixture"}');
    sessionStorage.setItem(nameDraft, '{"firstName":"fixture"}');
    const target = key === nameDraft ? sessionStorage : localStorage;
    const method = key === profile ? 'setItem' : 'removeItem';
    const original = target[method];
    target[method] = (k, ...args) => { if (k !== key) original(k, ...args); };
    let revocations = 0;
    const coordinator = createAuthLogout({
      requestLogout: async () => { revocations++; return { ok: true }; },
      localLogout: ({ expectedAuth }) => boundary.resetLocalSession({ expectedAuth }),
    });
    assert.equal((await coordinator.logout()).code, 'AUTH_STORAGE_FAILED');
    assert.equal(coordinator.getSnapshot().phase, 'local-error');
    assert.equal(localStorage.getItem(auth.AUTH_STORAGE_KEY), null);
    assert.equal(auth.localDataOwner().cleanupPending, true);
    globalThis.__BD_API_BASE__ = '';
    assert.equal(store.localDataAvailable(), false);
    assert.equal(store.user.get().vehicleModel, null);
    assert.notEqual(target.getItem(key), null, 'first cleanup physically incomplete');
    assert.equal(boundary.recoverLocalLogout(), false, 'reload cannot bypass failed cleanup either');
    target[method] = original;
    globalThis.__BD_API_BASE__ = endpoint;
    assert.equal((await coordinator.logout()).ok, true);
    assert.equal(revocations, 1);
    assert.equal(auth.localDataOwner().userId, null);
    assert.ok(!auth.localDataOwner().cleanupPending);
    for (const k of [favorite, draft, form]) assert.equal(localStorage.getItem(k), null);
    assert.equal(sessionStorage.getItem(nameDraft), null);
    assert.equal(JSON.parse(localStorage.getItem(profile)).vehicleModel, null);
  });
}

for (const repair of ['reload', 'replacement']) {
  test('R2-N4: partial logout followed by ' + repair, async () => {
    device();
    await signIn('A');
    let revocations = 0;
    const coordinator = createAuthLogout({ requestLogout: async () => { revocations++; return { ok: true }; },
      localLogout: ({ expectedAuth }) => boundary.resetLocalSession({ expectedAuth }) });
    localStorage.setItem(favorite, '[{"id":"A"}]');
    const remove = localStorage.removeItem;
    localStorage.removeItem = key => { if (key !== favorite) remove(key); };
    assert.equal((await coordinator.logout()).code, 'AUTH_STORAGE_FAILED');
    localStorage.removeItem = remove;
    if (repair === 'reload') {
      assert.ok(boundary.recoverLocalLogout());
      assert.equal(auth.localDataOwner().userId, null);
      assert.equal(localStorage.getItem(favorite), null);
    } else {
      await signIn('B');
      localStorage.setItem(favorite, '[{"id":"B"}]');
      assert.equal((await coordinator.logout()).code, 'AUTH_STALE');
      assert.equal(auth.localDataOwner().userId, 'B');
      assert.equal(localStorage.getItem(favorite), '[{"id":"B"}]');
      assert.ok(getSessionToken());
    }
    assert.equal(revocations, 1);
  });
}

test('R2-N3: worker never consults Cache Storage for API, Authorization or nonpublic assets', async () => {
  const events = {}, cached = new Map(), consulted = [];
  const base = 'https://pwa.invalid/product/';
  const key = request => new URL(request.url || request, base).href;
  const responseFor = url => {
    const policy = url.endsWith('/manifest.webmanifest') ? 'private' : url.endsWith('/cloud.css') ? 'no-store' : 'public';
    return new Response('asset', { headers: { 'cache-control': policy } });
  };
  const cache = { put: (request, res) => cached.set(key(request), res),
    delete: request => cached.delete(key(request)),
    addAll: async paths => { for (const p of paths) cached.set(key(p), responseFor(key(p))); },
    match: request => { consulted.push(key(request)); return cached.get(key(request)); } };
  vm.runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), {
    self: { location: new URL('sw.js', base), addEventListener: (type, cb) => { events[type] = cb; } },
    Request, URL, caches: { open: async () => cache },
    fetch: async req => {
      assert.equal(req.credentials, 'omit', 'public install must not send account cookies');
      return responseFor(req.url);
    },
  });
  let install;
  events.install({ waitUntil: p => { install = p; } });
  await install;
  assert.ok(cached.has(base + 'index.html'));
  assert.ok(!cached.has(base + 'manifest.webmanifest') && !cached.has(base + 'styles/cloud.css'));
  for (const relative of ['/api/v1/auth/session', '/blue/api/v1/auth/session', '/blue/green/api/v1/auth/session/profile-name',
    '/not-a-public-asset', '/product/index.html']) {
    let handled = false;
    const request = new Request(new URL(relative, base), { headers: relative.endsWith('.html') ? { Authorization: 'fixture' } : {} });
    events.fetch({ request, respondWith() { handled = true; } });
    assert.equal(handled, false, relative);
  }
  assert.deepEqual(consulted, []);
});
