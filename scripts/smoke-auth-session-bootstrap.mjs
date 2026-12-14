// 01B-A behavioral boot coverage. Uses actual controller/API/router and actual
// app.js in fresh processes with a minimal DOM and deferred fetch; no DB/network.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

function storage() {
  const values = new Map();
  return { getItem: k => values.get(k) ?? null,
    setItem: (k, v) => values.set(k, String(v)),
    removeItem: k => values.delete(k), clear: () => values.clear(),
    snapshot: () => Object.fromEntries(values) };
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function flush() { for (let i = 0; i < 35; i++) await Promise.resolve(); }
const fixtureBase = 'https://api.invalid';
const userDTO = (id = 'user-a') => ({ userId: id, sessionId: 'session-' + id,
  activeRole: 'driver', phoneVerified: true });
const response = (payload, status = 200) => ({ ok: status < 400, status,
  text: async () => JSON.stringify(payload) });

function installDOM({ parseIds = false, parseMarkup = false } = {}) {
  class Element {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase(); this.children = []; this.dataset = {};
      this.hidden = false; this.handlers = {}; this.attrs = {}; this.innerHTML = '';
      const classes = new Set();
      this.classList = {
        toggle: (name, on) => { if (on) classes.add(name); else classes.delete(name); },
        add: (...names) => names.forEach(n => classes.add(n)),
        remove: (...names) => names.forEach(n => classes.delete(n)),
        contains: name => classes.has(name),
      };
    }
    set innerHTML(html) {
      this.html = html;
      this.children = [];
      if (parseMarkup) {
        // Only create nodes present in screen markup. This is a DOM/event shim,
        // not a browser: no layout, styles, permissions, or network validation.
        const stack = [this];
        for (const match of html.matchAll(/<(\/)?([\w-]+)\b([^>]*?)>/g)) {
          const [, closing, tag, attributes] = match;
          if (closing) {
            if (stack.length > 1) stack.pop();
            continue;
          }
          const child = new Element(tag);
          for (const attr of attributes.matchAll(/([\w:-]+)(?:="([^"]*)"|='([^']*)')?/g)) {
            child.setAttribute(attr[1], (attr[2] ?? attr[3] ?? '').replaceAll('&amp;', '&'));
          }
          stack.at(-1).appendChild(child);
          if (!/\/$/.test(attributes) && !['input', 'br', 'hr', 'img', 'meta', 'link'].includes(tag)) stack.push(child);
        }
      } else if (parseIds) for (const match of html.matchAll(/\bid="([^"]+)"/g)) {
        const child = new Element(); child.id = match[1]; this.appendChild(child);
      }
    }
    get innerHTML() { return this.html; }
    insertAdjacentHTML(position, html) {
      assert.equal(position, 'beforeend');
      const fragment = new Element(); fragment.innerHTML = html;
      fragment.children.forEach(child => this.appendChild(child));
      this.html += html;
    }
    appendChild(node) { node.parentNode = this; this.children.push(node); return node; }
    insertBefore(node, before) {
      if (before == null) return this.appendChild(node);
      const index = this.children.indexOf(before);
      assert.notEqual(index, -1, 'insertBefore reference must be a child');
      node.parentNode = this; this.children.splice(index, 0, node); return node;
    }
    remove() {
      if (!this.parentNode) return;
      const parent = this.parentNode;
      parent.children = parent.children.filter(node => node !== this);
      this.parentNode = null;
    }
    replaceChildren(...nodes) {
      this.children.forEach(n => { n.parentNode = null; });
      this.children = []; nodes.forEach(n => this.appendChild(n));
    }
    setAttribute(key, value) {
      this.attrs[key] = String(value);
      if (key === 'id') this.id = value;
      if (key === 'value') this.value = value;
      if (key === 'class') this.className = value;
      if (key === 'disabled') this.disabled = true;
      if (key.startsWith('data-')) this.dataset[key.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value;
    }
    getAttribute(key) { return this.attrs[key] ?? null; }
    removeAttribute(key) { delete this.attrs[key]; }
    addEventListener(type, fn) { (this.handlers[type] ??= []).push(fn); }
    removeEventListener() {}
    click() {
      if (this.disabled) return;
      const event = { target: this, defaultPrevented: false, stopped: false,
        preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } };
      for (let node = this; node; node = parseMarkup ? node.parentNode : null) {
        for (const fn of node.handlers.click ?? []) fn(event);
        if (event.stopped) break;
      }
      const href = this.getAttribute('href');
      if (parseMarkup && !event.defaultPrevented && href?.startsWith('#/')) location.hash = href;
    }
    matches(selector) {
      if (!parseMarkup) return false;
      const attrs = [...selector.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)];
      if (attrs.some(([, key, value]) => !(key in this.attrs) || (value !== undefined && this.attrs[key] !== value))) return false;
      const plain = selector.replace(/\[[^\]]*\]/g, '');
      const id = plain.match(/#([\w-]+)/)?.[1];
      if (id && this.id !== id) return false;
      if ([...plain.matchAll(/\.([\w-]+)/g)].some(([, c]) => !(this.className || '').split(/\s+/).includes(c))) return false;
      const tag = plain.match(/^[\w-]+/)?.[0];
      return !tag || this.tagName === tag.toUpperCase();
    }
    closest(selector) { return this.matches(selector) ? this : this.parentNode?.closest(selector) ?? null; }
    focus() {}
    contains(node) { return node === this || this.children.some(c => c.contains?.(node)); }
    find(id) { return this.id === id ? this : this.children.map(c => c.find?.(id)).find(Boolean); }
    querySelector(selector) {
      return parseMarkup ? this.querySelectorAll(selector)[0] ?? null
        : selector.startsWith('#') ? this.find(selector.slice(1)) ?? null : null;
    }
    querySelectorAll(selector) {
      if (!parseMarkup) return [];
      return this.children.flatMap(child => [
        ...(selector.split(',').some(s => child.matches(s.trim())) ? [child] : []),
        ...child.querySelectorAll(selector),
      ]);
    }
    get isConnected() { return globalThis.document?.body?.contains(this) ?? false; }
  }
  const elements = Object.fromEntries(['app', 'tabbar', 'fab', 'shell'].map(id => {
    const el = new Element(); el.id = id; return [id, el];
  }));
  const body = new Element('body');
  body.appendChild(elements.shell);
  for (const id of ['app', 'tabbar', 'fab']) elements.shell.appendChild(elements[id]);
  const created = [];
  const document = {
    body, documentElement: new Element('html'),
    createElement: tag => { const el = new Element(tag); created.push(el); return el; },
    getElementById: id => body.find(id) ?? null,
    querySelector: selector => body.querySelector(selector),
    querySelectorAll: () => [],
    addEventListener() {}, removeEventListener() {},
  };
  let hash = '#/boot-proof?deep=1';
  const listeners = new Map();
  let startCount = 0;
  const location = {
    origin: 'https://pwa.invalid', href: 'https://pwa.invalid/#/boot-proof?deep=1',
    pathname: '/', search: '',
    get hash() { return hash; },
    set hash(value) {
      const next = value.startsWith('#') ? value : '#' + value;
      if (next === hash) return;
      hash = next;
      for (const fn of listeners.get('hashchange') ?? []) queueMicrotask(fn);
    },
  };
  const window = {
    location,
    addEventListener(type, fn) {
      if (type === 'hashchange' && fn.name === 'render') startCount++;
      const list = listeners.get(type) ?? [];
      list.push(fn); listeners.set(type, list);
    },
    removeEventListener(type, fn) {
      listeners.set(type, (listeners.get(type) ?? []).filter(item => item !== fn));
    },
  };
  Object.assign(globalThis, { document, window, location,
    localStorage: storage(), sessionStorage: storage() });
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
  return { elements, Element, created, starts: () => startCount,
    storageEvent: event => {
      for (const fn of listeners.get('storage') ?? []) fn(event);
    } };
}

async function authStorageSyncCase(name) {
  const dom = installDOM({ parseMarkup: true });
  const { register } = await import('../public/src/router.js');
  const { user, keepNameDraft, readNameDraft } = await import('../public/src/state.js');
  const auth = await import('../public/src/auth_token.js');
  user.set({ welcomeSeen: true, onboarded: true, role: 'passenger',
    phoneVerified: true, firstName: 'Current passenger' });
  localStorage.setItem(auth.AUTH_STORAGE_KEY, JSON.stringify({ base: fixtureBase, token: 'original-token', userId: 'a', phone: null }));
  const profile = user.get();
  const savedProfile = localStorage.getItem('bazardrive.user.v1');
  globalThis.__BD_API_BASE__ = 'https://api.invalid';
  let products = 0;
  register('/boot-proof', () => { products++; return new dom.Element('article'); });
  const refresh = deferred();
  const requests = [];
  const session = response({ user: { ...userDTO('a'), activeRole: 'passenger',
    profileName: { firstName: 'Current passenger', lastName: null, displayName: 'Current passenger' } } });
  globalThis.fetch = (url, options) => {
    assert.ok(url.endsWith('/auth/session'), 'only session reconciliation is requested');
    requests.push(options.headers.Authorization);
    return requests.length === 1 ? Promise.resolve(session) : refresh.promise;
  };
  await import('../public/src/app.js');
  await flush();
  assert.equal(products, 1);
  keepNameDraft('a', { firstName: 'Черновик', lastName: '' });
  const ownDraft = sessionStorage.getItem(nameDraftKey);
  assert.ok(ownDraft);
  const route = location.hash;
  const sameActor = name === 'same-actor';
  let next = name === 'logout' ? null : JSON.stringify({
    base: fixtureBase, token: 'refreshed-token', userId: sameActor ? 'a' : 'b', phone: null,
  });
  if (name === 'same-actor-rotation') {
    const thisTabSession = sessionStorage;
    globalThis.sessionStorage = storage();
    const otherAuth = await import('../public/src/auth_token.js?refresh-tab');
    const { createAuthSessionBootstrap } = await import('../public/src/auth_session_bootstrap.js');
    const otherController = createAuthSessionBootstrap({ backendEnabled: () => true,
      readToken: otherAuth.getAuthToken, readUserId: otherAuth.getAuthUserId,
      writeAuth: otherAuth.setAuth, dropAuth: otherAuth.clearAuth,
      pinTabUser: otherAuth.pinAuthTabUser,
      readOwnerVersion: otherAuth.getAuthOwnerVersion, authCandidate: otherAuth.isAuthCandidate,
      commitCandidate: otherAuth.commitAuthCandidate,
      tabRejected: otherAuth.isAuthTabRejected, detachAuth: otherAuth.detachRejectedAuth,
      requestSession: async () => ({ user: { ...userDTO('a'), activeRole: 'passenger' } }),
    });
    await otherController.reconcile();
    const originalSet = localStorage.setItem, originalRemove = localStorage.removeItem;
    const changes = [];
    localStorage.setItem = (key, value) => {
      originalSet(key, value);
      if (key === auth.AUTH_STORAGE_KEY) changes.push(value);
    };
    localStorage.removeItem = key => {
      originalRemove(key);
      if (key === auth.AUTH_STORAGE_KEY) changes.push(null);
    };
    const result = await otherController.beginLogin()({ token: 'refreshed-token', user: {
      userId: 'a', activeRole: 'passenger', phoneVerified: true, roles: ['passenger'],
    } });
    assert.equal(result.ok, true);
    assert.equal(changes.length, 1, 'same-account OTP replaces the token with one write');
    assert.notEqual(changes[0], null, 'same-account refresh never broadcasts logout');
    assert.match(sessionStorage.getItem(rejectionMarkerKey), /^bound:/);
    next = localStorage.getItem(auth.AUTH_STORAGE_KEY);
    globalThis.sessionStorage = thisTabSession;
    localStorage.setItem = originalSet; localStorage.removeItem = originalRemove;
  } else if (name === 'foreign-candidate') {
    const ownerVersion = crypto.randomUUID();
    next = JSON.stringify({ token: 'new-fixture', userId: 'b', ownerVersion });
    localStorage.setItem(auth.AUTH_STORAGE_KEY, next);
    dom.storageEvent({ key: auth.AUTH_STORAGE_KEY, newValue: next });
    await flush();
    assert.equal(sessionStorage.getItem(nameDraftKey), ownDraft, 'unconfirmed rotation is not a logout');
    localStorage.setItem(auth.CONFIRMED_KEY, ownerVersion);
    dom.storageEvent({ key: auth.CONFIRMED_KEY, newValue: ownerVersion });
    assert.equal(sessionStorage.getItem(nameDraftKey), null, 'the confirmed replacement physically purges the draft');
    assert.equal(auth.getAuthToken(), null, 'cleanup never adopts a foreign bearer');
    return;
  } else if (next === null) localStorage.removeItem(auth.AUTH_STORAGE_KEY);
  else localStorage.setItem(auth.AUTH_STORAGE_KEY, next);
  dom.storageEvent({ key: auth.AUTH_STORAGE_KEY, newValue: next });
  await flush();
  const preserve = sameActor || name === 'same-actor-rotation';
  assert.equal(sessionStorage.getItem(nameDraftKey), preserve ? ownDraft : null,
    'check actual storage in the receiving tab, not just a filtered read');
  if (preserve) assert.equal(readNameDraft('a'), null, 'retained is not readable before fresh confirmation');
  if (sameActor) {
    assert.equal(user.get().firstName, null);
    assert.equal(user.get().onboarded, false, 'unconfirmed replacement cannot open the retained local account');
    assert.equal(dom.elements.app.children[0].dataset.authBootState, 'SESSION_RECONCILING');
    // A queued removal that no longer matches the raw record must not erase the new owner's draft.
    dom.storageEvent({ key: auth.AUTH_STORAGE_KEY, newValue: null });
    await flush();
    assert.equal(sessionStorage.getItem(nameDraftKey), ownDraft);
    refresh.resolve(session);
    await flush();
    assert.equal(location.hash, route, 'same-account refresh stays on the product route');
    assert.deepEqual(user.get(), { ...profile, displayName: 'Current passenger' });
    assert.equal(readNameDraft('a').firstName, 'Черновик');
    assert.equal(auth.getAuthToken(), 'refreshed-token');
    assert.ok(products > 1, 'product route resumes after reconciliation');
    assert.ok(requests.slice(1).every(value => value === 'Bearer refreshed-token'));
  } else {
    assert.equal(user.get().firstName, null, 'logout/replacement clears this tab projection');
    assert.equal(user.get().onboarded, false);
    assert.equal(location.hash, '#/onboarding');
    assert.equal(auth.getAuthToken(), null);
    assert.equal(requests.length, 1, 'this tab never sends the foreign bearer');
    assert.equal(localStorage.getItem(auth.AUTH_STORAGE_KEY), next);
  }
  assert.equal(localStorage.getItem('bazardrive.user.v1'), savedProfile,
    'cross-tab reconciliation never rewrites shared profile storage');
}

async function authRollbackCase(name) {
  globalThis.__BD_API_BASE__ = fixtureBase;
  globalThis.localStorage = storage(); globalThis.sessionStorage = storage();
  const auth = await import('../public/src/auth_token.js');
  const { createAuthSessionBootstrap } = await import('../public/src/auth_session_bootstrap.js');
  let requests = 0;
  const controller = createAuthSessionBootstrap({ backendEnabled: () => true,
    requestSession: async () => { requests++; return { user: { ...userDTO('a'), activeRole: 'passenger' } }; } });
  assert.equal((await controller.reconcile()).state, 'ANONYMOUS');
  if (name.startsWith('remove-')) {
    const login = controller.beginLogin({ resetAccount: () => true });
    assert.equal((await login({ token: 'minted-token', user: { userId: 'a', activeRole: 'passenger',
      phoneVerified: true, roles: ['passenger'] } })).ok, true);
    assert.match(sessionStorage.getItem(rejectionMarkerKey), /^bound:/);
    const remove = localStorage.removeItem;
    localStorage.removeItem = key => {
      if (key === auth.AUTH_STORAGE_KEY) {
        if (name === 'remove-denied') throw new Error('fixture removal denied');
        return;
      }
      remove(key);
    };
    assert.equal(controller.abandonLogin(), false);
    assert.equal(controller.hasUncommittedLogin(), true, 'confirmed cleanup retains ownership on removal failure');
    assert.equal(controller.getSnapshot().error.code, 'AUTH_STORAGE_FAILED');
    localStorage.removeItem = remove;
    assert.equal(controller.abandonLogin(), true);
    assert.equal(localStorage.getItem(auth.AUTH_STORAGE_KEY), null);
    return;
  }
  const rawGet = localStorage.getItem;
  const rawSet = localStorage.setItem;
  let deniedReads = 0;
  localStorage.setItem = (key, value) => {
    rawSet(key, value);
    if (key === auth.AUTH_STORAGE_KEY) deniedReads = name === 'rollback-read-denied' ? 2 : 1;
  };
  localStorage.getItem = key => {
    if (key === auth.AUTH_STORAGE_KEY && deniedReads > 0) {
      deniedReads--;
      if (name === 'foreign-replacement') rawSet(key,
        JSON.stringify({ token: 'foreign-token', userId: 'b', phone: null }));
      if (name === 'readback-null') return null;
      throw new Error('fixture post-write read denied');
    }
    return rawGet(key);
  };
  const result = await controller.beginLogin({
    resetAccount: name === 'anonymous-read-denied' ? () => true : () => auth.clearAuth(),
  })({ token: 'minted-token', user: { userId: 'a', activeRole: 'passenger',
    phoneVerified: true, roles: ['passenger'] } }, '+79990000001');
  assert.equal(result.ok, false);
  assert.equal(result.code, name === 'rollback-read-denied' ? 'AUTH_STORAGE_FAILED' : 'AUTH_STALE');
  assert.equal(controller.getSnapshot().state, 'SESSION_UNKNOWN');
  assert.equal(requests, 0, 'unverified storage cannot start session reconciliation');
  assert.equal(auth.getAuthToken(), null);
  if (name === 'foreign-replacement') {
    assert.equal(JSON.parse(rawGet(auth.AUTH_STORAGE_KEY)).token, 'foreign-token');
    assert.equal(controller.hasUncommittedLogin(), false);
    return;
  }
  if (name === 'rollback-read-denied') {
    assert.equal(controller.hasUncommittedLogin(), true, 'failed cleanup retains Back ownership');
    assert.equal(JSON.parse(rawGet(auth.AUTH_STORAGE_KEY)).token, 'minted-token');
    assert.equal(controller.abandonLogin(), true, 'Back retries durable candidate detachment');
  }
  assert.ok(JSON.parse(rawGet(auth.AUTH_STORAGE_KEY)).ownerVersion, 'failed unconfirmed candidate may remain but is tab-unowned');
  assert.equal(controller.hasUncommittedLogin(), false);
  const reloadedAuth = await import('../public/src/auth_token.js?rollback-reload');
  assert.equal(reloadedAuth.getAuthToken(), null, 'fresh module cannot recover an abandoned bearer');
}

async function rejectedBootCase(name) {
  globalThis.localStorage = storage();
  globalThis.sessionStorage = storage();
  const auth = await import('../public/src/auth_token.js');
  const { user, prepareLocalData, resumeLocalData } = await import('../public/src/state.js');
  const { createAuthSessionBootstrap, sessionRouteAdmission } =
    await import('../public/src/auth_session_bootstrap.js');
  const { apiFetch } = await import('../public/src/api_client.js');
  assert.equal(auth.setAuth({ base: fixtureBase, token: 'rejected-token', userId: 'a' }), true);
  user.set({ welcomeSeen: true, onboarded: true, role: 'driver', phoneVerified: true });
  const profileBefore = user.get();
  const savedProfile = localStorage.getItem('bazardrive.user.v1');
  localStorage.setItem('bazardrive.ride_orders.v1', '[{"id":"preserved-order"}]');
  const savedOrders = localStorage.getItem('bazardrive.ride_orders.v1');
  const savedAuth = localStorage.getItem(auth.AUTH_STORAGE_KEY);
  const replacement = ['foreign', 'same-user'].includes(name);
  const foreignAuth = JSON.stringify({ token: 'foreign-token', userId: name === 'same-user' ? 'a' : 'b', phone: null });
  const rawRemove = localStorage.removeItem;
  const rawSet = sessionStorage.setItem;
  let removals = 0, drops = 0, callbacks = 0;
  localStorage.removeItem = key => {
    if (key === auth.AUTH_STORAGE_KEY) {
      removals++;
    }
    rawRemove(key);
  };
  sessionStorage.setItem = (key, value) => {
    if (key === rejectionMarkerKey) {
      if (name === 'detach-denied') throw new Error('fixture detach denied');
      if (name === 'detach-noop') return;
    }
    rawSet(key, value);
  };
  globalThis.__BD_API_BASE__ = name === 'off' ? '' : 'https://api.invalid';
  const pending = deferred(), requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, bearer: options.headers.Authorization });
    return url.endsWith('/auth/session') ? pending.promise : response({ items: [] });
  };
  const c = createAuthSessionBootstrap({ timeoutMs: name === 'timeout' ? 5 : 10000,
    prepareConfirmedData: (id, context) => prepareLocalData(id, { ...context, replace: assert.fail }),
    activateConfirmedData: resumeLocalData,
    detachAuth: () => {
      drops++;
      // Shared auth can change after the response and before durable detach.
      if (replacement) localStorage.setItem(auth.AUTH_STORAGE_KEY, foreignAuth);
      return auth.detachRejectedAuth();
    },
    onRejectedSession: () => { callbacks++; user.resetCacheOnly(); },
  });
  c.subscribe(s => {
    if (s.state === 'ANONYMOUS') {
      assert.equal(callbacks, 1, 'projection cleanup precedes anonymous publication');
      assert.equal(auth.getAuthToken(), null);
      assert.equal(user.get().onboarded, false);
    }
  });
  const boot = c.reconcile();
  await flush();
  if (name === 'network') pending.reject(new TypeError('fixture offline'));
  else if (['401', '403', '503'].includes(name))
    pending.resolve(response({ code: name === '503' ? 'SESSION_LOOKUP_FAILED' : 'UNAUTHORIZED' }, Number(name)));
  else if (name === 'malformed') pending.resolve(response({ user: {} }));
  else if (name !== 'timeout') pending.resolve(response({ user: name === 'valid' ? userDTO('a') : null }));
  const s = await boot;
  const rejected = name === 'ordinary' || replacement;
  const removalFailed = ['detach-denied', 'detach-noop'].includes(name);
  assert.equal(s.state, name === 'off' ? 'LOCAL_DEMO_BOOT'
    : name === 'valid' ? 'AUTHENTICATED' : rejected ? 'ANONYMOUS' : 'SESSION_UNKNOWN');
  assert.equal(callbacks, rejected ? 1 : 0);
  assert.equal(drops, rejected || removalFailed ? 1 : 0);
  assert.equal(removals, 0, 'rejected cleanup never mutates shared auth');
  assert.equal(localStorage.getItem(auth.AUTH_STORAGE_KEY), replacement ? foreignAuth : savedAuth);
  assert.equal(auth.getAuthToken(), rejected || removalFailed ? null : 'rejected-token');
  if (rejected) {
    assert.equal(user.get().role, null);
    assert.equal(user.get().phoneVerified, false);
  } else assert.deepEqual(user.get(), profileBefore);
  if (removalFailed) assert.equal(s.error.code, 'AUTH_STORAGE_FAILED');
  if (name === 'timeout') {
    assert.equal(s.error.code, 'SESSION_TIMEOUT');
    pending.resolve(response({ user: null })); await flush();
    assert.equal(c.getSnapshot(), s, 'late rejection cannot clean up a timed-out request');
    assert.equal(callbacks, 0);
  }
  if (!['off', 'valid'].includes(name)) {
    assert.notEqual(sessionRouteAdmission(s, '/driver-map'), true, 'product authority cannot resume');
    assert.equal(c.passengerConfirmed(), false);
  }
  if (rejected) {
    assert.equal((await c.reconcile()).state, 'ANONYMOUS');
    assert.equal(callbacks, 1, 'retry without a bearer does not repeat rejection cleanup');
  }
  assert.equal(requests.length, name === 'off' ? 0 : 1);
  if (name !== 'off') {
    assert.equal(requests[0].bearer, 'Bearer rejected-token');
    await apiFetch('/orders');
    assert.equal(requests[1].bearer, rejected || removalFailed ? undefined : 'Bearer rejected-token');
    assert.equal(requests.some(r => r.bearer === 'Bearer foreign-token'), false);
  }
  assert.equal(localStorage.getItem('bazardrive.user.v1'), savedProfile, 'shared profile is never rewritten');
  assert.equal(localStorage.getItem('bazardrive.ride_orders.v1'), savedOrders, 'no user-scoped store wipe');
}

const rejectionMarkerKey = 'bazardrive.auth.rejected_projection.v1';
const takeoverCacheKeys = ['bazardrive.ride_history.v1', 'bazardrive.favorite_routes.v1',
  'bazardrive.favorite_route_notice.v1', 'bazardrive.active_ride.v1', 'bazardrive.chat.v1',
  'bazardrive.responses.v1', 'bazardrive.respond.v1', 'bazardrive.trip_confirmation.v1',
  'bazardrive.driver_handoff_snapshot.v1', 'bazardrive.draft.v2', 'bazardrive.repeat_route.v1',
  'bazardrive.route_draft.v1', 'bazardrive.order_form.v1', 'bazardrive.ride_orders.v1',
  'bazardrive.driver_receipts.v1', 'bazardrive.myposts.v1', 'bazardrive.driver_offers.v1',
  'bazardrive.order_overlay.v1', 'profileTripDemo'];

async function markerlessVersionedCase(name, saved) {
  globalThis.__BD_API_BASE__ = fixtureBase;
  installDOM({ parseMarkup: true });
  if (saved) {
    for (const [key, value] of Object.entries(JSON.parse(Buffer.from(saved, 'base64').toString()))) localStorage.setItem(key, value);
    assert.deepEqual(sessionStorage.snapshot(), {});
  }
  const auth = await import('../public/src/auth_token.js');
  const { createAuthSessionBootstrap: create } = await import('../public/src/auth_session_bootstrap.js');
  const session = () => ({ user: { ...userDTO('a'), activeRole: 'passenger', phoneVerified: true } });
  if (name === 'legacy' || name.startsWith('invalid-')) {
    // No tab version (legacy continuity), but the network endpoint is known.
    const record = { base: fixtureBase, token: 'legacy-token', userId: 'a', phone: null };
    if (name !== 'legacy') {
      const values = { null: null, empty: '', text: 'not-a-uuid', number: 17, object: {}, array: [] };
      record.ownerVersion = values[name.slice('invalid-'.length)];
    }
    localStorage.setItem(auth.AUTH_STORAGE_KEY, JSON.stringify(record));
    let requests = 0;
    const c = create({ backendEnabled: () => true, requestSession: async () => { requests++; return session(); } });
    assert.equal(auth.getAuthToken(), name === 'legacy' ? record.token : null);
    assert.equal(auth.getAuthUserId(), name === 'legacy' ? record.userId : null);
    assert.equal((await c.reconcile()).state, name === 'legacy' ? 'AUTHENTICATED' : 'ANONYMOUS');
    assert.equal(requests, name === 'legacy' ? 1 : 0);
    return;
  }
  if (!saved) {
    const rawSet = localStorage.setItem;
    let markerBeforeWrite = null;
    localStorage.setItem = (key, value) => {
      if (key === auth.AUTH_STORAGE_KEY) {
        markerBeforeWrite = sessionStorage.getItem(rejectionMarkerKey);
        assert.equal(markerBeforeWrite, 'candidate:' + JSON.parse(value).ownerVersion);
      }
      rawSet(key, value);
    };
    assert.equal(auth.setAuth({ base: fixtureBase, token: 'old-token', userId: 'a' }), true);
    assert.ok(markerBeforeWrite, 'ordinary markerless setAuth must establish matching candidate ownership first');
    localStorage.setItem = rawSet;
    assert.equal(auth.detachRejectedAuth(), true);
    const pending = deferred();
    const c = create({ backendEnabled: () => true, requestSession: () => pending.promise });
    const work = c.beginLogin({ resetAccount: () => true })({ token: 'candidate-token',
      user: { userId: 'a', activeRole: 'passenger', phoneVerified: true, roles: ['passenger'] } });
    await flush();
    if (name === 'bound') { pending.resolve(session()); assert.equal((await work).ok, true); }
    else {
      assert.equal(name === 'abandon' ? c.abandonLogin() : c.enterGuest(), true);
      pending.resolve(session()); await work;
      assert.equal(auth.getAuthToken(), null);
    }
    assert.ok(JSON.parse(localStorage.getItem(auth.AUTH_STORAGE_KEY)).ownerVersion, 'raw versioned record may remain');
    if (name.endsWith('-user')) localStorage.setItem('bazardrive.user.v1', JSON.stringify({
      userId: name === 'guest-same-user' ? 'a' : 'b', onboarded: true, role: 'passenger',
    }));
    const encoded = Buffer.from(JSON.stringify(localStorage.snapshot())).toString('base64');
    execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--markerless-versioned-case', name, encoded],
      { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    return;
  }
  const raw = localStorage.getItem(auth.AUTH_STORAGE_KEY);
  assert.equal(auth.isAuthTabRejected(), true);
  assert.equal(auth.getAuthToken(), null, 'markerless getters block the token before bootstrap');
  assert.equal(auth.getAuthUserId(), null, 'markerless getters block the user before bootstrap');
  let requests = 0;
  const c = create({ backendEnabled: () => true, requestSession: async () => { requests++; return session(); } });
  const result = await c.reconcile();
  if (name === 'bound') {
    // New-tab continuity (a phone relaunch is a fresh tab): a record the server CONFIRMED carries
    // `confirmed: true` and is taken back as a candidate, then confirmed again by /auth/session
    // before anything is trusted. A revoked session answers no user and detaches (pinned
    // separately in smoke-auth-new-tab-continuity.mjs).
    assert.equal(localStorage.getItem('bazardrive.auth.confirmed.v1'), JSON.parse(raw).ownerVersion, 'commit names the server-confirmed record');
    assert.equal(requests, 1, 'the adopted candidate is confirmed by the server first');
    assert.equal(result.state, 'AUTHENTICATED');
    assert.equal(auth.getAuthUserId(), 'a');
    assert.equal(auth.isAuthCandidate(), false, 'confirmed again and bound in this tab');
    return;
  }
  assert.notEqual(localStorage.getItem('bazardrive.auth.confirmed.v1'), JSON.parse(raw).ownerVersion, 'an abandoned / never-confirmed candidate is never named confirmed');
  assert.equal(requests, 0, 'markerless new tab must not adopt retained unconfirmed auth; state=' + result.state);
  assert.equal(result.state, 'ANONYMOUS');
  assert.equal(auth.getAuthToken(), null); assert.equal(auth.getAuthUserId(), null);
  assert.equal(localStorage.getItem(auth.AUTH_STORAGE_KEY), raw);
}

async function authOwnershipFailureCase(name) {
  globalThis.__BD_API_BASE__ = fixtureBase;
  installDOM({ parseMarkup: true });
  const auth = await import('../public/src/auth_token.js');
  const [previous, failure] = name.split(':');
  if (previous !== 'null') {
    assert.equal(auth.setAuth({ base: fixtureBase, token: 'previous-token', userId: 'a' }), true);
    if (previous === 'rejected') assert.equal(auth.detachRejectedAuth(), true);
    else {
      const { createAuthSessionBootstrap: create } = await import('../public/src/auth_session_bootstrap.js');
      const c = create({ backendEnabled: () => true,
        requestSession: async () => ({ user: { ...userDTO('a'), activeRole: 'passenger', phoneVerified: true } }) });
      assert.equal((await c.reconcile()).state, 'AUTHENTICATED');
    }
  }
  const priorMarker = sessionStorage.getItem(rejectionMarkerKey);
  const before = localStorage.getItem(auth.AUTH_STORAGE_KEY);
  const rawSet = localStorage.setItem, rawGet = localStorage.getItem;
  const markerSet = sessionStorage.setItem, markerGet = sessionStorage.getItem, markerRemove = sessionStorage.removeItem;
  let candidateWritten = false, markerFirst = false;
  let restoreDenied = false;
  sessionStorage.setItem = (key, value) => {
    if (value.startsWith('candidate:') && failure === 'marker-write') throw new Error('fixture candidate marker denied');
    if (value === priorMarker && failure === 'restore' && !restoreDenied) {
      restoreDenied = true;
      throw new Error('fixture previous marker restore denied');
    }
    markerSet(key, value);
  };
  sessionStorage.removeItem = key => {
    if (failure === 'restore') return;
    markerRemove(key);
  };
  localStorage.setItem = (key, value) => {
    markerFirst = markerGet(rejectionMarkerKey) === 'candidate:' + JSON.parse(value).ownerVersion;
    if (failure === 'write') throw new Error('fixture auth write denied');
    rawSet(key, value); candidateWritten = true;
  };
  localStorage.getItem = key => candidateWritten && key === auth.AUTH_STORAGE_KEY ? null : rawGet(key);
  assert.equal(auth.setAuth({ base: fixtureBase, token: 'new-token', userId: 'c' }), false);
  localStorage.setItem = rawSet; localStorage.getItem = rawGet;
  sessionStorage.setItem = markerSet; sessionStorage.getItem = markerGet; sessionStorage.removeItem = markerRemove;
  if (failure !== 'marker-write') assert.equal(markerFirst, true, 'every write establishes candidate ownership first');
  assert.equal(sessionStorage.getItem(rejectionMarkerKey), failure === 'restore' ? '1' : priorMarker);
  assert.equal(auth.getAuthToken(), null); assert.equal(auth.getAuthUserId(), null);
  const reloaded = await import('../public/src/auth_token.js?failed-owner-restore');
  const unchangedBound = previous === 'bound' && rawGet(auth.AUTH_STORAGE_KEY) === before && failure !== 'restore';
  assert.equal(reloaded.getAuthToken(), unchangedBound ? 'previous-token' : null);
  if (candidateWritten) {
    const encoded = Buffer.from(JSON.stringify(localStorage.snapshot())).toString('base64');
    execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--markerless-versioned-case', 'failed-write', encoded],
      { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
  }
}

async function rejectedReloadCase(role, saved) {
  const dom = installDOM({ parseMarkup: true });
  // Hydrate surviving browser storage before any runtime module initializes.
  if (saved) {
    const stores = JSON.parse(Buffer.from(saved, 'base64').toString());
    for (const [key, value] of Object.entries(stores.local)) localStorage.setItem(key, value);
    for (const [key, value] of Object.entries(stores.session)) sessionStorage.setItem(key, value);
  }
  const replacementReload = ['foreign', 'same-user', 'guest-foreign', 'driver-foreign'].includes(role);
  const guest = role === 'guest' || role === 'guest-foreign';
  const { user } = await import('../public/src/state.js');
  const { register, go } = await import('../public/src/router.js');
  globalThis.__BD_API_BASE__ = role === 'off' ? '' : 'https://api.invalid';
  location.hash = '#/ops/screens';
  let products = 0;
  register('/boot-proof', () => { products++; return new dom.Element(); });
  if (saved) {
    const profile = localStorage.getItem('bazardrive.user.v1');
    const requests = [];
    if (replacementReload) {
      globalThis.fetch = async (url, options) => {
        requests.push({ url, bearer: options.headers.Authorization });
        return response({ user: userDTO(role === 'same-user' ? 'a' : 'b') });
      };
    } else if (role === 'off') {
      globalThis.fetch = () => { throw new Error('backend OFF reload must not request a session'); };
    } else if (role === 'valid') {
      const { setAuth } = await import('../public/src/auth_token.js');
      assert.equal(setAuth({ base: fixtureBase, token: 'valid-token', userId: 'a' }), true);
      globalThis.fetch = async () => response({ user: { ...userDTO('a'), activeRole: 'passenger' } });
    } else globalThis.fetch = () => { throw new Error('rejected reload must have no bearer'); };
    await import('../public/src/app.js'); await flush();
    if (replacementReload) {
      assert.equal(requests.length, 0, 'marked reload must not reconcile a replacement bearer: ' + JSON.stringify(requests));
    }
    const auth = await import('../public/src/auth_token.js');
    if (!['off', 'valid'].includes(role)) {
      assert.equal(auth.getAuthToken(), null); assert.equal(auth.getAuthUserId(), null);
      assert.equal(sessionStorage.getItem(rejectionMarkerKey), '1');
    }
    if (guest || ['off', 'valid'].includes(role)) {
      assert.equal(user.get().role, guest ? 'guest' : 'passenger');
      assert.equal(user.get().onboarded, true);
      if (role === 'valid') assert.match(sessionStorage.getItem(rejectionMarkerKey), /^bound:/);
    } else {
      assert.equal(user.get().role, null, 'rejected authenticated projection must stay invalidated after reload');
      assert.equal(user.get().onboarded, false);
      assert.equal(user.get().phoneVerified, false);
      go('/boot-proof'); await flush();
      assert.equal(products, 0); assert.equal(location.hash, '#/onboarding');
    }
    assert.equal(localStorage.getItem('bazardrive.user.v1'), profile, 'reload cannot overwrite the shared profile');
    if (replacementReload) {
      const raw = localStorage.getItem(auth.AUTH_STORAGE_KEY);
      const { apiFetch } = await import('../public/src/api_client.js');
      await apiFetch('/orders');
      assert.equal(requests.length, 1);
      assert.equal(requests[0].bearer, undefined, 'public read does not send the replacement bearer');
      assert.equal(localStorage.getItem(auth.AUTH_STORAGE_KEY), raw, 'reload keeps replacement byte-identical');
    }
    return;
  }
  const initialRole = guest ? 'guest' : role === 'driver-foreign' ? 'driver'
    : ['off', 'valid'].includes(role) || replacementReload ? 'passenger' : role;
  user.set({ welcomeSeen: true, onboarded: true, role: initialRole, phoneVerified: true });
  const profile = localStorage.getItem('bazardrive.user.v1');
  const { setAuth, getAuthToken } = await import('../public/src/auth_token.js');
  assert.equal(setAuth({ base: fixtureBase, token: 'rejected-token', userId: 'a' }), true);
  const authBefore = localStorage.getItem('bazardrive.auth.v1');
  // The first load always obtains the authoritative rejection, even for the OFF reload case.
  globalThis.__BD_API_BASE__ = 'https://api.invalid';
  globalThis.fetch = async () => response({ user: null });
  await import('../public/src/app.js'); await flush();
  assert.equal(getAuthToken(), null);
  assert.equal(localStorage.getItem('bazardrive.auth.v1'), authBefore, 'raw rejected auth may remain, but getters detach');
  assert.equal(user.get().role, guest ? 'guest' : null);
  assert.equal(localStorage.getItem('bazardrive.user.v1'), profile);
  if (replacementReload) localStorage.setItem('bazardrive.auth.v1',
    JSON.stringify({ token: 'replacement-token', userId: role === 'same-user' ? 'a' : 'b', phone: null }));
  const encoded = Buffer.from(JSON.stringify({ local: localStorage.snapshot(), session: sessionStorage.snapshot() })).toString('base64');
  execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--rejected-reload-case', role, encoded],
    { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
  assert.equal(sessionStorage.getItem(rejectionMarkerKey), '1', 'marker carries only a sentinel, including Guest');
}

async function rejectedCompareDeleteCase(name) {
  globalThis.localStorage = storage();
  globalThis.sessionStorage = storage();
  globalThis.__BD_API_BASE__ = 'https://api.invalid';
  const auth = await import('../public/src/auth_token.js');
  const { createAuthSessionBootstrap } = await import('../public/src/auth_session_bootstrap.js');
  assert.equal(auth.setAuth({ base: fixtureBase, token: 'old-token', userId: 'a' }), true);
  const replacement = JSON.stringify({ token: 'replacement-token', userId: name === 'same-user' ? 'a' : 'b', phone: null });
  const rawRemove = localStorage.removeItem, rawSet = sessionStorage.setItem;
  let raced = false, authRemovals = 0;
  const replace = () => { raced = true; localStorage.setItem(auth.AUTH_STORAGE_KEY, replacement); };
  // Old cleanup races immediately before deletion; durable detach races at its
  // tab-local marker write. Neither transition may mutate the replacement.
  localStorage.removeItem = key => {
    if (key === auth.AUTH_STORAGE_KEY) { authRemovals++; replace(); }
    rawRemove(key);
  };
  sessionStorage.setItem = (key, value) => {
    if (key === rejectionMarkerKey) replace();
    rawSet(key, value);
  };
  const c = createAuthSessionBootstrap({ backendEnabled: () => true,
    requestSession: async () => ({ user: null }) });
  assert.equal((await c.reconcile()).state, 'ANONYMOUS');
  assert.equal(raced, true, 'fixture interleaves a real replacement during rejected cleanup');
  assert.equal(localStorage.getItem(auth.AUTH_STORAGE_KEY), replacement, 'compare/delete race must preserve B byte-for-byte');
  assert.equal(authRemovals, 0, 'rejected cleanup must never delete shared auth');
  assert.equal(auth.getAuthToken(), null); assert.equal(auth.getAuthUserId(), null);
  const { apiFetch } = await import('../public/src/api_client.js');
  globalThis.fetch = async (_url, options) => {
    assert.equal(options.headers.Authorization, undefined, 'stale tab cannot attach replacement');
    return response({ items: [] });
  };
  await apiFetch('/orders');
}

async function rejectedDetachRetryCase(name) {
  globalThis.__BD_API_BASE__ = fixtureBase;
  globalThis.localStorage = storage();
  globalThis.sessionStorage = storage();
  const auth = await import('../public/src/auth_token.js');
  const { createAuthSessionBootstrap } = await import('../public/src/auth_session_bootstrap.js');
  assert.equal(auth.setAuth({ base: fixtureBase, token: 'old-token', userId: 'a' }), true);
  const rawSet = sessionStorage.setItem, rawGet = sessionStorage.getItem;
  const original = localStorage.getItem(auth.AUTH_STORAGE_KEY);
  let allowDetach = false, writes = 0, drops = 0, callbacks = 0, requests = 0;
  localStorage.removeItem = () => { throw new Error('rejected cleanup must not remove shared auth'); };
  sessionStorage.setItem = (key, value) => {
    if (key === rejectionMarkerKey) {
      writes++;
      if (!allowDetach && !name.startsWith('read-')) {
        if (name === 'denied') throw new Error('fixture detach denied');
        return;
      }
    }
    rawSet(key, value);
  };
  sessionStorage.getItem = key => {
    if (key === rejectionMarkerKey && !allowDetach && name.startsWith('read-')) {
      if (name === 'read-denied') throw new Error('fixture detach read denied');
      return null;
    }
    return rawGet(key);
  };
  const c = createAuthSessionBootstrap({ backendEnabled: () => true,
    requestSession: async () => { requests++; return { user: null }; },
    detachAuth: () => { drops++; return auth.detachRejectedAuth(); },
    onRejectedSession: () => callbacks++,
  });
  assert.equal((await c.reconcile()).error.code, 'AUTH_STORAGE_FAILED');
  assert.equal(drops, 1); assert.equal(callbacks, 0); assert.equal(auth.getAuthToken(), null);
  const retry = await c.reconcile();
  assert.equal(drops, 2, 'retry must establish durable detach before anonymous admission');
  assert.equal(retry.state, 'SESSION_UNKNOWN'); assert.equal(retry.error.code, 'AUTH_STORAGE_FAILED');
  assert.equal(callbacks, 0); assert.equal(writes, 2);
  assert.ok(localStorage.getItem(auth.AUTH_STORAGE_KEY), 'raw rejected bearer still exists');
  let replacement = original;
  if (['same-user', 'foreign'].includes(name)) {
    replacement = JSON.stringify({ token: 'new-token', userId: name === 'same-user' ? 'a' : 'b', phone: null });
    localStorage.setItem(auth.AUTH_STORAGE_KEY, replacement);
  }
  allowDetach = true;
  const settled = await c.reconcile();
  assert.equal(settled.state, 'ANONYMOUS'); assert.equal(drops, 3); assert.equal(callbacks, 1);
  assert.equal(localStorage.getItem(auth.AUTH_STORAGE_KEY), replacement, 'durable detach never mutates shared auth');
  assert.equal(auth.getAuthToken(), null, 'replacement cannot be adopted by the stale tab');
  assert.equal(auth.getAuthUserId(), null);
  assert.equal(requests, name.startsWith('read-') ? 0 : 1,
    'an unreadable marker blocks even the initial session request');
  assert.equal((await c.reconcile()).state, 'ANONYMOUS'); assert.equal(drops, 3); assert.equal(callbacks, 1);
}

async function rejectedStorageCase(role) {
  const dom = installDOM({ parseMarkup: true });
  globalThis.__BD_API_BASE__ = 'https://api.invalid';
  location.hash = '#/ops/screens';
  const { user } = await import('../public/src/state.js');
  const auth = await import('../public/src/auth_token.js');
  const { go, register } = await import('../public/src/router.js');
  const { apiFetch } = await import('../public/src/api_client.js');
  user.set({ welcomeSeen: true, onboarded: true, role, phoneVerified: true });
  const profile = localStorage.getItem('bazardrive.user.v1');
  assert.equal(auth.setAuth({ base: fixtureBase, token: 'old-token', userId: 'a' }), true);
  const original = localStorage.getItem(auth.AUTH_STORAGE_KEY), requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, bearer: options.headers.Authorization });
    return response(url.endsWith('/auth/session') ? { user: null } : { items: [] });
  };
  await import('../public/src/app.js'); await flush();
  assert.equal(requests.length, 1);
  let protectedLoads = 0;
  register('/boot-proof', () => { protectedLoads++; return new dom.Element(); });
  for (const next of [
    JSON.stringify({ token: 'foreign-token', userId: 'b', phone: null }),
    JSON.stringify({ token: 'rotated-token', userId: 'a', phone: null }),
    original, null,
    JSON.stringify({ token: 'later-token', userId: 'c', phone: null }),
  ]) {
    if (next === null) localStorage.removeItem(auth.AUTH_STORAGE_KEY);
    else localStorage.setItem(auth.AUTH_STORAGE_KEY, next);
    dom.storageEvent({ key: auth.AUTH_STORAGE_KEY, newValue: next }); await flush();
    assert.equal(auth.getAuthToken(), null); assert.equal(auth.getAuthUserId(), null);
    assert.equal(sessionStorage.getItem(rejectionMarkerKey), '1');
    assert.equal(user.get().role, role === 'guest' ? 'guest' : null);
    assert.equal(localStorage.getItem(auth.AUTH_STORAGE_KEY), next, 'storage event preserves shared record exactly');
    assert.equal(localStorage.getItem('bazardrive.user.v1'), profile);
    await apiFetch('/orders');
    assert.equal(requests.at(-1).bearer, undefined);
    go('/boot-proof'); await flush();
    assert.equal(protectedLoads, 0); assert.equal(location.hash, '#/onboarding');
    go('/ops/screens'); await flush();
  }
  assert.equal(requests.filter(r => r.url.endsWith('/auth/session')).length, 1);
  assert.ok(requests.slice(1).every(r => r.bearer === undefined));
}

async function rejectedLoginCase(name) {
  globalThis.__BD_API_BASE__ = fixtureBase;
  globalThis.localStorage = storage(); globalThis.sessionStorage = storage();
  const auth = await import('../public/src/auth_token.js');
  assert.equal(auth.setAuth({ base: fixtureBase, token: 'old-token', userId: 'a' }), true);
  assert.equal(auth.detachRejectedAuth(), true);
  const original = localStorage.getItem(auth.AUTH_STORAGE_KEY);
  assert.equal(auth.pinAuthTabUser('b'), false, 'pinning cannot lift rejected detach');
  assert.equal(auth.clearAuth(), auth.AUTH_CLEAR_FOREIGN, 'logout cannot delete rejected shared auth or lift detach');
  assert.equal(localStorage.getItem(auth.AUTH_STORAGE_KEY), original);
  const rawSet = localStorage.setItem, rawGet = localStorage.getItem;
  const rawSetMarker = sessionStorage.setItem, rawGetMarker = sessionStorage.getItem;
  let verificationSawMarker = false;
  if (name !== 'success' && name !== 'otp') {
    localStorage.setItem = (key, value) => {
      if (key === auth.AUTH_STORAGE_KEY && name === 'write-denied') throw new Error('fixture write denied');
      if (key === auth.AUTH_STORAGE_KEY && name === 'write-noop') return;
      rawSet(key, value);
    };
    localStorage.getItem = key => {
      if (key === auth.AUTH_STORAGE_KEY && name === 'read-denied') throw new Error('fixture read denied');
      if (key === auth.AUTH_STORAGE_KEY && name === 'read-noop') return null;
      return rawGet(key);
    };
    sessionStorage.setItem = (key, value) => {
      if (key === rejectionMarkerKey && value.startsWith('candidate:')) {
        if (name === 'marker-write-denied') throw new Error('fixture marker write denied');
        if (name === 'marker-write-noop') return;
      }
      rawSetMarker(key, value);
    };
    sessionStorage.getItem = key => {
      if (key === rejectionMarkerKey && name === 'marker-read-denied') throw new Error('fixture marker read denied');
      return rawGetMarker(key);
    };
    assert.equal(auth.setAuth({ base: fixtureBase, token: 'intended-token', userId: 'intended-user' }), false);
    assert.equal(rawGetMarker(rejectionMarkerKey), '1', 'failed login retains durable marker');
    assert.equal(auth.getAuthToken(), null); assert.equal(auth.getAuthUserId(), null);
    localStorage.setItem = rawSet; localStorage.getItem = rawGet;
    sessionStorage.setItem = rawSetMarker; sessionStorage.getItem = rawGetMarker;
    // A later complete foreign bearer must stay unusable even after failed login.
    rawSet(auth.AUTH_STORAGE_KEY, JSON.stringify({ token: 'foreign-token', userId: 'b' }));
    const reloadedAuth = await import('../public/src/auth_token.js?failed-login-reload');
    assert.equal(reloadedAuth.getAuthToken(), null); assert.equal(reloadedAuth.getAuthUserId(), null);
  }
  localStorage.getItem = key => {
    if (key === auth.AUTH_STORAGE_KEY) {
      verificationSawMarker = rawGetMarker(rejectionMarkerKey)?.startsWith('candidate:');
      assert.equal(verificationSawMarker, true, 'candidate ownership is persisted before new record readback');
    }
    return rawGet(key);
  };
  if (name === 'otp') {
    const { createAuthSessionBootstrap } = await import('../public/src/auth_session_bootstrap.js');
    // Stop instrumenting readback after the intended write verification, before
    // the controller reads its new authority for handoff reconciliation.
    const verifyRead = localStorage.getItem;
    localStorage.getItem = key => { const value = verifyRead(key); localStorage.getItem = rawGet; return value; };
    const c = createAuthSessionBootstrap({ backendEnabled: () => true,
      requestSession: async () => ({ user: { ...userDTO('intended-user'), activeRole: 'passenger' } }) });
    const login = c.beginLogin({ resetAccount: () => true });
    const result = await login({ token: 'intended-token', user: { userId: 'intended-user',
      activeRole: 'passenger', phoneVerified: true, roles: ['passenger'] } });
    assert.equal(result.ok, true); assert.equal(c.passengerConfirmed(), true);
  } else assert.equal(auth.setAuth({ base: fixtureBase, token: 'intended-token', userId: 'intended-user' }), true);
  localStorage.getItem = rawGet;
  assert.equal(verificationSawMarker, true);
  assert.match(sessionStorage.getItem(rejectionMarkerKey), name === 'otp' ? /^bound:/ : /^candidate:/);
  assert.equal(auth.isAuthTabRejected(), false);
  assert.equal(auth.getAuthToken(), 'intended-token'); assert.equal(auth.getAuthUserId(), 'intended-user');
}

async function rejectedMarkerReadCase() {
  installDOM({ parseMarkup: true });
  const rawGet = sessionStorage.getItem;
  sessionStorage.setItem(rejectionMarkerKey, '1');
  const raw = JSON.stringify({ token: 'foreign-token', userId: 'b' });
  localStorage.setItem('bazardrive.auth.v1', raw);
  sessionStorage.getItem = () => { throw new Error('fixture marker unreadable'); };
  const auth = await import('../public/src/auth_token.js');
  const { createAuthSessionBootstrap } = await import('../public/src/auth_session_bootstrap.js');
  let callbacks = 0;
  const states = [];
  const c = createAuthSessionBootstrap({ backendEnabled: () => true,
    requestSession: () => { throw new Error('unreadable marker cannot start an authenticated request'); },
    onRejectedSession: () => callbacks++ });
  c.subscribe(s => states.push(s.state));
  assert.equal(auth.getAuthToken(), null); assert.equal(auth.getAuthUserId(), null);
  assert.equal((await c.reconcile()).error.code, 'AUTH_STORAGE_FAILED');
  assert.equal(c.enterGuest(), false, 'Guest cannot publish anonymous before durable detach');
  assert.equal(c.adoptAnonymousAfterExternalLogout(), false, 'external logout cannot bypass failed detach');
  assert.equal(callbacks, 0); assert.ok(states.every(s => s === 'SESSION_UNKNOWN'));
  sessionStorage.getItem = rawGet;
  assert.equal((await c.reconcile()).state, 'ANONYMOUS'); assert.equal(callbacks, 1);
  assert.equal(auth.getAuthToken(), null); assert.equal(auth.getAuthUserId(), null);
  assert.equal(sessionStorage.getItem(rejectionMarkerKey), '1');
  assert.equal(localStorage.getItem(auth.AUTH_STORAGE_KEY), raw);
}

async function racedLoginWriteCase(name) {
  globalThis.__BD_API_BASE__ = fixtureBase;
  globalThis.localStorage = storage(); globalThis.sessionStorage = storage();
  const auth = await import('../public/src/auth_token.js');
  assert.equal(auth.setAuth({ base: fixtureBase, token: 'old-token', userId: 'a' }), true);
  assert.equal(auth.detachRejectedAuth(), true);
  const rawGet = localStorage.getItem;
  const replacement = JSON.stringify({ token: 'replacement-token', userId: name === 'same-user' ? 'a' : 'b', phone: null });
  let raced = false;
  localStorage.getItem = key => {
    const value = rawGet(key);
    if (key === auth.AUTH_STORAGE_KEY && !raced && JSON.parse(value || 'null')?.token === 'intended-token') {
      raced = true;
      localStorage.setItem(key, replacement);
    }
    return value;
  };
  auth.setAuth({ base: fixtureBase, token: 'intended-token', userId: 'a' });
  localStorage.getItem = rawGet;
  assert.equal(raced, true, 'replacement follows successful candidate readback');
  assert.equal(rawGet(auth.AUTH_STORAGE_KEY), replacement, 'replacement is byte-identical');
  const markerMissing = sessionStorage.getItem(rejectionMarkerKey) === null;
  const reloaded = await import('../public/src/auth_token.js?raced-login-reload');
  const { createAuthSessionBootstrap } = await import('../public/src/auth_session_bootstrap.js');
  let requests = 0;
  const c = createAuthSessionBootstrap({ backendEnabled: () => true,
    readToken: reloaded.getAuthToken, readUserId: reloaded.getAuthUserId,
    pinTabUser: reloaded.pinAuthTabUser,
    tabRejected: reloaded.isAuthTabRejected, detachAuth: reloaded.detachRejectedAuth,
    requestSession: async () => { requests++; return { user: userDTO(name === 'same-user' ? 'a' : 'b') }; } });
  const s = await c.reconcile();
  assert.equal(requests, 0, 'reload must not adopt B after raced readback; markerMissing=' + markerMissing + ', state=' + s.state);
  assert.equal(markerMissing, false);
  assert.equal(reloaded.getAuthToken(), null); assert.equal(reloaded.getAuthUserId(), null);
}

async function ownerVersionCase(name, saved) {
  globalThis.__BD_API_BASE__ = fixtureBase;
  const dom = installDOM({ parseMarkup: true });
  if (saved) {
    const stores = JSON.parse(Buffer.from(saved, 'base64').toString());
    for (const [key, value] of Object.entries(stores.local)) localStorage.setItem(key, value);
    for (const [key, value] of Object.entries(stores.session)) sessionStorage.setItem(key, value);
  }
  const malformed = name.startsWith('malformed-');
  if (malformed) {
    const values = { empty: '', unknown: 'other', version: 'candidate:not-a-uuid',
      extra: 'bound:00000000-0000-4000-8000-000000000001:extra', json: '{"state":"bound"}' };
    sessionStorage.setItem(rejectionMarkerKey, values[name.slice('malformed-'.length)]);
    localStorage.setItem('bazardrive.auth.v1', JSON.stringify({ token: 'foreign-token', userId: 'b' }));
  }
  const auth = await import('../public/src/auth_token.js');
  const { createAuthSessionBootstrap: create, sessionRouteAdmission: admit } =
    await import('../public/src/auth_session_bootstrap.js');
  const session = () => ({ user: { ...userDTO('a'), activeRole: 'passenger', phoneVerified: true } });
  if (malformed) {
    const raw = localStorage.getItem(auth.AUTH_STORAGE_KEY);
    assert.equal(auth.getAuthToken(), null); assert.equal(auth.getAuthUserId(), null);
    const c = create({ backendEnabled: () => true, requestSession: () => assert.fail('malformed marker must not send a bearer') });
    assert.equal((await c.reconcile()).state, 'ANONYMOUS');
    assert.equal(localStorage.getItem(auth.AUTH_STORAGE_KEY), raw);
    return;
  }
  if (!saved) {
    assert.equal(auth.setAuth({ base: fixtureBase, token: 'old-token', userId: 'old-user' }), true);
    assert.equal(auth.detachRejectedAuth(), true);
    const oldRaw = localStorage.getItem(auth.AUTH_STORAGE_KEY);
    assert.equal(auth.clearAuth(), auth.AUTH_CLEAR_FOREIGN);
    assert.equal(localStorage.getItem(auth.AUTH_STORAGE_KEY), oldRaw);
    assert.equal(auth.setAuth({ base: fixtureBase, token: 'candidate-token', userId: 'a', phone: '+79990000001' }), true);
  }
  let record = JSON.parse(localStorage.getItem(auth.AUTH_STORAGE_KEY));
  let version = record.ownerVersion;
  assert.match(version, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  const marker = sessionStorage.getItem(rejectionMarkerKey);
  if (!saved) assert.equal(marker, 'candidate:' + version);
  assert.ok(![record.token, record.userId, record.phone].filter(Boolean).some(v => marker.includes(v + ':') || marker.endsWith(':' + v)),
    'marker contains only orchestration state and opaque UUID, never credential or PII');

  function replace(sameUser = false) {
    const next = JSON.stringify({ token: sameUser ? 'candidate-token' : 'foreign-token',
      userId: sameUser ? 'a' : 'b', phone: null, ownerVersion: crypto.randomUUID() });
    localStorage.setItem(auth.AUTH_STORAGE_KEY, next);
    return next;
  }
  function detached(raw) {
    assert.equal(auth.getAuthToken(), null); assert.equal(auth.getAuthUserId(), null);
    assert.equal(localStorage.getItem(auth.AUTH_STORAGE_KEY), raw, 'replacement is preserved byte-for-byte');
  }
  if (name === 'bound-identity-only') {
    const c = create({ backendEnabled: () => true, requestSession: async () => session() });
    assert.equal((await c.reconcile()).state, 'AUTHENTICATED');
    const next = create({ backendEnabled: () => true,
      requestSession: async () => ({ user: { ...userDTO('a'), activeRole: null, phoneVerified: false } }) });
    assert.equal((await next.reconcile()).state, 'AUTHENTICATED', 'bound boot preserves baseline identity-only session semantics');
    assert.equal(sessionStorage.getItem(rejectionMarkerKey), 'bound:' + version);
    return;
  }
  if (name.startsWith('reload-')) {
    const bound = name.includes('-bound-'), mismatch = !name.endsWith('-match');
    if (!saved) {
      if (bound) {
        const c = create({ backendEnabled: () => true, requestSession: async () => session() });
        assert.equal((await c.reconcile()).state, 'AUTHENTICATED');
        assert.equal(sessionStorage.getItem(rejectionMarkerKey), 'bound:' + version);
      }
      if (mismatch) replace(name.endsWith('-same-user'));
      const encoded = Buffer.from(JSON.stringify({ local: localStorage.snapshot(), session: sessionStorage.snapshot() })).toString('base64');
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--owner-version-case', name, encoded],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
      return;
    }
    const raw = localStorage.getItem(auth.AUTH_STORAGE_KEY);
    let requests = 0;
    const pending = deferred();
    const c = create({ backendEnabled: () => true, requestSession: () => { requests++; return pending.promise; } });
    const work = c.reconcile(); await flush();
    if (mismatch) {
      assert.equal(requests, 0); assert.equal((await work).state, 'ANONYMOUS'); detached(raw);
    } else {
      assert.equal(requests, 1); assert.equal(c.getSnapshot().state, 'SESSION_RECONCILING');
      assert.equal(admit(c.getSnapshot(), '/feed'), false);
      pending.resolve(session());
      assert.equal((await work).state, 'AUTHENTICATED');
      assert.equal(sessionStorage.getItem(rejectionMarkerKey), 'bound:' + version);
      assert.equal(auth.getAuthToken(), record.token);
    }
    return;
  }
  if (name.startsWith('storage-')) {
    const { user } = await import('../public/src/state.js');
    const { register, go } = await import('../public/src/router.js');
    const { apiFetch } = await import('../public/src/api_client.js');
    user.set({ welcomeSeen: true, onboarded: true, role: 'passenger', phoneVerified: true });
    const profile = localStorage.getItem('bazardrive.user.v1');
    globalThis.__BD_API_BASE__ = 'https://api.invalid';
    location.hash = '#/ops/screens';
    const pending = deferred(), requests = [];
    globalThis.fetch = async (url, options) => {
      requests.push({ url, bearer: options.headers.Authorization });
      return url.endsWith('/auth/session') ? pending.promise : response({ items: [] });
    };
    await import('../public/src/app.js'); await flush();
    assert.equal(requests.length, 1);
    if (name === 'storage-bound') {
      pending.resolve(response(session())); await flush();
      assert.equal(sessionStorage.getItem(rejectionMarkerKey), 'bound:' + version);
    }
    let products = 0;
    register('/boot-proof', () => { products++; return new dom.Element(); });
    for (const kind of ['foreign', 'same-user', 'arbitrary', 'remove']) {
      let raw;
      if (kind === 'remove') { localStorage.removeItem(auth.AUTH_STORAGE_KEY); raw = null; }
      else if (kind === 'arbitrary') {
        raw = JSON.stringify({ token: 'candidate-token', userId: 'a' });
        localStorage.setItem(auth.AUTH_STORAGE_KEY, raw);
      } else raw = replace(kind === 'same-user');
      dom.storageEvent({ key: auth.AUTH_STORAGE_KEY, newValue: raw }); await flush();
      detached(raw);
      assert.equal(user.get().role, null);
      assert.equal(localStorage.getItem('bazardrive.user.v1'), profile, 'replacement invalidates cache only');
      await apiFetch('/orders'); assert.equal(requests.at(-1).bearer, undefined);
      go('/boot-proof'); await flush(); assert.equal(products, 0);
      go('/ops/screens'); await flush();
    }
    pending.resolve(response(session())); await flush();
    assert.equal(products, 0);
    assert.equal(requests.filter(r => r.url.endsWith('/auth/session')).length, 1);
    return;
  }
  let requests = 0, racedRaw = null;
  const pending = deferred();
  const c = create({ backendEnabled: () => true, timeoutMs: name === 'timeout' ? 5 : 10000,
    requestSession: () => {
      requests++;
      if (['401', '503', 'network'].includes(name)) return Promise.reject({ code: name === 'network' ? 'NETWORK' : 'HTTP_' + name });
      if (name === 'protocol') return Promise.resolve({ user: { userId: 'a' } });
      return pending.promise;
    },
    commitCandidate: owner => {
      if (name.startsWith('pre-commit-')) racedRaw = replace(name.endsWith('same-user'));
      return auth.commitAuthCandidate(owner);
    },
  });
  const states = [];
  c.subscribe(s => states.push(s.state));
  let work;
  if (name.startsWith('pre-commit-')) {
    work = c.beginLogin({ resetAccount: () => true })({ token: 'candidate-token',
      user: { userId: 'a', roles: ['passenger'], activeRole: 'passenger', phoneVerified: true } }, '+79990000001');
    record = JSON.parse(localStorage.getItem(auth.AUTH_STORAGE_KEY)); version = record.ownerVersion;
  } else work = c.reconcile();
  await flush();
  if (['401', '503', 'network', 'timeout', 'protocol'].includes(name)) {
    const result = await work;
    assert.equal(result.state, 'SESSION_UNKNOWN');
    assert.equal(sessionStorage.getItem(rejectionMarkerKey), 'candidate:' + version);
    assert.equal(auth.getAuthToken(), record.token);
    assert.equal(admit(result, '/feed'), false);
    // Retry confirms the same candidate, not a replacement or invented identity.
    name = 'retry'; pending.resolve(session());
    assert.equal((await c.reconcile()).state, 'AUTHENTICATED');
    assert.equal(sessionStorage.getItem(rejectionMarkerKey), 'bound:' + version);
    return;
  }
  assert.equal(c.getSnapshot().state, 'SESSION_RECONCILING');
  assert.equal(admit(c.getSnapshot(), '/feed'), false);
  assert.equal(sessionStorage.getItem(rejectionMarkerKey), 'candidate:' + version);
  if (name.startsWith('guest') || name.startsWith('abandon')) {
    if (name.startsWith('abandon')) {
      // A mounted explicit login owns its handoff even while reconciliation waits.
      work = c.beginLogin({ resetAccount: () => true })({ token: 'candidate-token',
        user: { userId: 'a', roles: ['passenger'], activeRole: 'passenger', phoneVerified: true } });
      await flush();
    }
    const abandonedRaw = localStorage.getItem(auth.AUTH_STORAGE_KEY);
    if (name.includes('-')) racedRaw = replace(name.endsWith('same-user'));
    if (name.startsWith('abandon')) {
      assert.equal(c.abandonLogin(), true);
    } else assert.equal(c.enterGuest(), true);
    const raw = localStorage.getItem(auth.AUTH_STORAGE_KEY);
    assert.ok(raw); assert.equal(sessionStorage.getItem(rejectionMarkerKey), '1'); detached(raw);
    assert.equal(c.getSnapshot().state, 'ANONYMOUS');
    pending.resolve(session()); await work;
    assert.equal(states.includes('AUTHENTICATED'), false);
    if (racedRaw) assert.equal(raw, racedRaw);
    localStorage.setItem(auth.AUTH_STORAGE_KEY, abandonedRaw);
    const reloaded = await import('../public/src/auth_token.js?abandoned-candidate-reload');
    assert.equal(reloaded.getAuthToken(), null, 'abandon/Guest cannot reopen the old candidate after reload');
    return;
  }
  if (name.startsWith('response-race-')) racedRaw = replace(name.endsWith('same-user'));
  const originalMarkerSet = sessionStorage.setItem;
  const originalMarkerGet = sessionStorage.getItem;
  if (name.startsWith('bound-write-') || name.startsWith('bound-marker-')) {
    sessionStorage.setItem = (key, value) => {
      if (value.startsWith('bound:')) {
        if (name === 'bound-marker-denied') throw new Error('fixture bound marker denied');
        if (name === 'bound-marker-noop') return;
        if (name.startsWith('bound-write-')) racedRaw = replace(name.endsWith('same-user'));
      }
      originalMarkerSet(key, value);
    };
    sessionStorage.getItem = key => {
      const value = originalMarkerGet(key);
      if (value?.startsWith('bound:')) {
        if (name === 'bound-marker-read-denied') throw new Error('fixture bound marker read denied');
        if (name === 'bound-marker-read-noop') return 'candidate:' + version;
      }
      return value;
    };
  }
  pending.resolve(session());
  const result = await work;
  if (name === 'success') {
    assert.equal(result.state, 'AUTHENTICATED');
    assert.equal(sessionStorage.getItem(rejectionMarkerKey), 'bound:' + version);
    assert.equal(auth.getAuthOwnerVersion(), version); assert.equal(requests, 1);
    assert.equal(auth.clearAuth(), true, 'confirmed own logout retains baseline cleanup');
    assert.equal(localStorage.getItem(auth.AUTH_STORAGE_KEY), null);
    const replacement = replace(true); detached(replacement);
    const reloaded = await import('../public/src/auth_token.js?bound-logout-reload');
    assert.equal(reloaded.getAuthToken(), null, 'logout cannot reopen adoption on reload');
  } else {
    assert.equal(c.getSnapshot().state, 'SESSION_UNKNOWN');
    assert.equal(c.getSnapshot().error.code, 'AUTH_IDENTITY_MISMATCH');
    assert.equal(states.includes('AUTHENTICATED'), false);
    assert.equal(admit(c.getSnapshot(), '/feed'), false);
    assert.ok(sessionStorage.getItem(rejectionMarkerKey), 'commit never deletes ownership marker');
    if (racedRaw) detached(racedRaw);
    if (name.startsWith('bound-marker-')) {
      assert.equal(sessionStorage.getItem(rejectionMarkerKey), 'candidate:' + version);
      sessionStorage.setItem = originalMarkerSet;
      sessionStorage.getItem = originalMarkerGet;
      assert.equal((await c.reconcile()).state, 'AUTHENTICATED');
      assert.equal(sessionStorage.getItem(rejectionMarkerKey), 'bound:' + version);
    }
  }
}

async function explicitLogoutCase(name) {
  const dom = installDOM({ parseMarkup: true });
  const router = await import('../public/src/router.js');
  const { user } = await import('../public/src/state.js');
  const auth = await import('../public/src/auth_token.js');
  user.set({ welcomeSeen: true, onboarded: true, role: 'passenger',
    phoneVerified: true, firstName: 'Logout fixture' });
  assert.equal(auth.setAuth({ base: fixtureBase, token: 'logout-A', userId: 'user-A' }), true);
  if (name !== 'off') auth.commitAuthCandidate(auth.getAuthOwnerVersion());
  const authBefore = localStorage.getItem(auth.AUTH_STORAGE_KEY);
  localStorage.setItem('bazardrive.ride_history.v1', '[{"secret":"A"}]');
  globalThis.__BD_API_BASE__ = name === 'off' ? '' : 'https://api.invalid';
  const revoke = deferred();
  let posts = 0;
  globalThis.fetch = (url, options) => {
    if (url.endsWith('/auth/session')) return Promise.resolve(response({ user: {
      ...userDTO('user-A'), activeRole: 'passenger' } }));
    assert.equal(url, 'https://api.invalid/api/v1/auth/logout');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.Authorization, 'Bearer logout-A');
    assert.equal('body' in options, false);
    posts++;
    return revoke.promise;
  };
  location.hash = '#/settings';
  await import('../public/src/app.js');
  await flush();
  const button = document.getElementById('settings-logout');
  assert.ok(button, 'real app mounts backend-enabled Settings');
  button.click();
  if (name === 'off') {
    assert.equal(posts, 0);
    assert.equal(location.hash, '#/settings');
    assert.equal(localStorage.getItem(auth.AUTH_STORAGE_KEY), authBefore);
    assert.equal(document.getElementById('settings-toast').hidden, false);
  } else {
    assert.equal(posts, 0, 'first click only confirms');
    button.click();
    button.click();
    await flush();
    assert.equal(posts, 1, 'one real shared coordinator POST');
    assert.equal(button.disabled, true);
    assert.equal(localStorage.getItem(auth.AUTH_STORAGE_KEY), authBefore);
    assert.equal(location.hash, '#/settings');
    const remove = localStorage.removeItem;
    if (name === 'storage-failure') localStorage.removeItem = key => {
      if (key === auth.AUTH_STORAGE_KEY) throw new Error('fixture storage denied');
      remove(key);
    };
    revoke.resolve(name === 'lookup-failure'
      ? response({ code: 'SESSION_LOOKUP_FAILED', retryable: true }, 503)
      : response({ ok: true }));
    await flush();
    if (name === 'lookup-failure') {
      assert.equal(location.hash, '#/settings');
      assert.equal(localStorage.getItem(auth.AUTH_STORAGE_KEY), authBefore);
      assert.equal(localStorage.getItem('bazardrive.ride_history.v1'), '[{"secret":"A"}]');
      assert.equal(button.disabled, false);
      assert.match(button.querySelector('.settings__row-label').textContent, /Повторить/);
    } else {
      if (name === 'storage-failure') {
        assert.equal(location.hash, '#/settings');
        assert.equal(dom.elements.app.children[0].dataset.authBootState, 'SESSION_UNKNOWN');
        assert.equal(localStorage.getItem(auth.AUTH_STORAGE_KEY), authBefore);
        localStorage.removeItem = remove;
        document.getElementById('auth-boot-retry').click();
        await flush();
        assert.equal(posts, 1, 'retry uses prior confirmed revoke, not a new bearer');
      }
      assert.equal(localStorage.getItem(auth.AUTH_STORAGE_KEY), null);
      assert.equal(auth.getAuthToken(), null);
      assert.equal(location.hash, '#/welcome');
    }
  }
  router.setScreenChromeMount(null);
  router.setAdmissionGuard(null);
  router.register('/logout-cleanup', () => new dom.Element());
  router.go('/logout-cleanup');
  await flush();
}

async function appCase(name) {
  const dom = installDOM({ parseMarkup: true });
  const { register, go, setScreenChromeMount } = await import('../public/src/router.js');
  const { user } = await import('../public/src/state.js');
  const rejected = ['anonymous', 'anonymous-passenger', 'legacy-mismatch'].includes(name);
  // Contradictory legacy flags must not grant authentication or cause a
  // welcome/onboarding redirect loop. OFF/confirmed retain existing UX guards.
  user.set({ welcomeSeen: name !== 'no-token' && !rejected,
    onboarded: true, role: name === 'anonymous-passenger' ? 'passenger' : 'driver', phoneVerified: true });
  const originalProfile = localStorage.getItem('bazardrive.user.v1');
  const cachedId = name === 'legacy-mismatch' ? 'cached-id' : name.startsWith('retry-') ? 'retry-user' : 'user-a';
  if (name !== 'no-token') localStorage.setItem('bazardrive.auth.v1',
    JSON.stringify({ base: fixtureBase, token: 'fixture-token', userId: cachedId }));
  const originalAuth = localStorage.getItem('bazardrive.auth.v1');
  globalThis.__BD_API_BASE__ = name === 'off' ? '' : 'https://api.invalid';
  let products = 0;
  register('/boot-proof', () => { products++; return new dom.Element('article'); });
  const first = deferred();
  const next = deferred();
  const requests = [];
  globalThis.fetch = (url, options) => {
    requests.push({ url, options });
    return (requests.length === 1 ? first : next).promise;
  };
  const errors = [];
  const originalError = console.error, originalWarn = console.warn;
  console.error = (...args) => errors.push(args.join(' '));
  console.warn = (...args) => errors.push(args.join(' '));
  await import('../public/src/app.js');
  await flush();

  if (name === 'off') {
    assert.equal(requests.length, 0); assert.equal(products, 1);
  } else if (name === 'no-token') {
    assert.equal(requests.length, 0); assert.equal(products, 0);
    assert.equal(location.hash, '#/onboarding');
    go('/driver-map'); await flush();
    assert.equal(location.hash, '#/onboarding'); assert.equal(products, 0);
  } else {
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, 'https://api.invalid/api/v1/auth/session');
    assert.equal(requests[0].options.headers.Authorization, 'Bearer fixture-token');
    assert.equal(dom.starts(), 0); assert.equal(products, 0);
    assert.equal(dom.elements.app.children[0].dataset.authBootState, 'SESSION_RECONCILING');
    assert.equal(dom.elements.tabbar.hidden, true); assert.equal(dom.elements.fab.hidden, true);
    assert.equal(dom.elements.app.children[0].children[0].children[0].textContent, 'Проверяем вход…');
    // Both an external hash change and same-hash go() remain blocked before start.
    go('/boot-proof?deep=2'); go('/boot-proof?deep=2'); await flush();
    assert.equal(products, 0); assert.equal(dom.starts(), 0);

    if (name === 'valid' || name === 'legacy-mismatch') first.resolve(response({ user: userDTO() }));
    else if (rejected) first.resolve(response({ user: null }));
    else if (name === 'retry-network') first.reject(new TypeError('fixture network'));
    else if (name === 'retry-malformed') first.resolve(response({ user: { userId: 'incomplete' } }));
    else first.resolve(response({ code: 'SESSION_LOOKUP_FAILED', retryable: true }, 503));
    await flush();

    if (name.startsWith('retry-')) {
      assert.equal(dom.starts(), 0); assert.equal(products, 0);
      assert.equal(dom.elements.app.children[0].dataset.authBootState, 'SESSION_UNKNOWN');
      assert.equal(dom.elements.tabbar.hidden, true); assert.equal(dom.elements.fab.hidden, true);
      const retry = document.getElementById('auth-boot-retry');
      assert.equal(retry.textContent, 'Повторить');
      retry.click(); await flush();
      assert.equal(requests.length, 2);
      assert.equal(dom.elements.app.children[0].dataset.authBootState, 'SESSION_RECONCILING');
      assert.equal(dom.starts(), 0); assert.equal(products, 0);
      next.resolve(response({ user: userDTO('retry-user') })); await flush();
    }
    if (rejected) {
      assert.equal(products, 0); assert.equal(location.hash, '#/onboarding');
      assert.equal(user.get().onboarded, false, 'rejected boot invalidates the app projection');
      assert.equal(user.get().role, null);
      const { getAuthToken } = await import('../public/src/auth_token.js');
      assert.equal(getAuthToken(), null, 'rejected bearer is unavailable to future requests');
    } else {
      assert.equal(products, 1); assert.equal(location.hash, '#/boot-proof?deep=2');
    }
  }
  assert.equal(dom.starts(), 1, 'router.start adds exactly one hashchange listener');
  assert.equal(localStorage.getItem('bazardrive.auth.v1'), originalAuth,
    'authoritative rejection detaches without deleting shared auth');
  assert.equal(localStorage.getItem('bazardrive.user.v1'), originalProfile, 'R1 never migrates/deletes user.v1');
  assert.deepEqual(errors, [], 'app smoke emits no console errors/warnings');
  console.error = originalError; console.warn = originalWarn;
  // Dispose product-screen readers/timers through the real router lifecycle.
  setScreenChromeMount(null);
  register('/boot-cleanup', () => new dom.Element());
  go('/boot-cleanup'); await flush();
}

// #1043 (D2) — a confirmed session with a profile that is not onboarded and
// has welcomeSeen:false must settle on /onboarding, whatever the entry route.
// This is the state a role-rejected OTP login (#1044) leaves after its account
// reset, followed by a reload. app.js sends every other path to /onboarding;
// the router's welcome guard must not send /onboarding back to /welcome. A
// redirect loop throws from the bounded hash setter instead of hanging the case.
async function appAuthenticatedIncompleteCase(entry) {
  const dom = installDOM({ parseMarkup: true });
  location.hash = '#/' + entry;
  const hashWrites = [];
  const hashAccessor = Object.getOwnPropertyDescriptor(location, 'hash');
  Object.defineProperty(location, 'hash', {
    configurable: true,
    get: hashAccessor.get,
    set(value) {
      hashWrites.push(value);
      if (hashWrites.length > 50) {
        throw new Error('redirect loop: ' + hashWrites.slice(-6).join(' -> '));
      }
      hashAccessor.set.call(location, value);
    },
  });
  const { register, go, setScreenChromeMount } = await import('../public/src/router.js');
  const { user } = await import('../public/src/state.js');
  user.set({ welcomeSeen: false, onboarded: false, role: null });
  localStorage.setItem('bazardrive.auth.v1', JSON.stringify({ base: fixtureBase, token: 'fixture-token', userId: 'user-a' }));
  globalThis.__BD_API_BASE__ = 'https://api.invalid';
  const sessionRequests = [];
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/api/v1/auth/session')) {
      sessionRequests.push(url);
      return response({ user: userDTO() });
    }
    return response({ code: 'NOT_FOUND' }, 404);
  };
  const errors = [];
  const originalError = console.error, originalWarn = console.warn;
  console.error = (...args) => errors.push(args.join(' '));
  console.warn = (...args) => errors.push(args.join(' '));
  await import('../public/src/app.js');
  await flush(); await flush();
  assert.equal(sessionRequests.length, 1, 'the saved bearer is reconciled once');
  assert.equal(location.hash, '#/onboarding', `${entry} settles on /onboarding`);
  const settled = hashWrites.length;
  assert.ok(settled <= 2, `at most one redirect, saw ${settled}: ${hashWrites.join(' -> ')}`);
  assert.equal(dom.elements.app.children[0]?.dataset?.authBootState, undefined,
    'the session gate has handed over to the onboarding screen');
  // No delayed bounce: further turns leave the route alone.
  await flush(); await flush();
  assert.equal(location.hash, '#/onboarding');
  assert.equal(hashWrites.length, settled, 'no further redirects after settling');
  // The onboarding guard stays in force for product routes.
  go('/driver-map'); await flush();
  assert.equal(location.hash, '#/onboarding', 'a product route still lands on /onboarding');
  assert.deepEqual(errors, [], 'no console errors/warnings');
  console.error = originalError; console.warn = originalWarn;
  setScreenChromeMount(null);
  register('/boot-cleanup', () => new dom.Element());
  user.set({ onboarded: true, welcomeSeen: true });
  go('/boot-cleanup'); await flush();
}

// BD-CHAT-AUTH-01 (#825, R7) — the real app + chat on a live backend: the server serves only a
// ride's thread, so a response thread (before selection) never calls /chat/messages and is locked
// in place, while a ride thread still reads the server. Stubbed transport, signed-in driver.
async function chatPreselectCase(name) {
  const dom = installDOM({ parseMarkup: true });
  // The chat screen builds nodes with append/prepend/insertBefore; add them to the shim locally.
  const toNode = (n) => (typeof n === 'string' ? Object.assign(new dom.Element('span'), { textContent: n }) : n);
  if (!('value' in dom.Element.prototype)) dom.Element.prototype.value = ''; // inputs parsed from markup
  globalThis.requestAnimationFrame ??= (fn) => setTimeout(fn, 0);
  dom.Element.prototype.scrollTo ??= function scrollTo() {};
  dom.Element.prototype.append ??= function append(...nodes) { for (const n of nodes) this.appendChild(toNode(n)); };
  dom.Element.prototype.prepend ??= function prepend(...nodes) {
    for (const n of nodes.reverse()) { const node = toNode(n); this.appendChild(node); this.children.unshift(this.children.pop()); }
  };
  dom.Element.prototype.insertBefore ??= function insertBefore(node, ref) {
    this.appendChild(node);
    const at = this.children.indexOf(ref);
    if (at >= 0) { this.children.pop(); this.children.splice(at, 0, node); }
    return node;
  };
  const { user } = await import('../public/src/state.js');
  const auth = await import('../public/src/auth_token.js');
  user.set({ welcomeSeen: true, onboarded: true, role: 'driver', phoneVerified: true, firstName: 'Chat fixture' });
  assert.equal(auth.setAuth({ base: fixtureBase, token: 'chat-A', userId: 'user-A' }), true);
  auth.commitAuthCandidate(auth.getAuthOwnerVersion());
  globalThis.__BD_API_BASE__ = 'https://api.invalid';
  const requests = [];
  globalThis.fetch = async (url, options = {}) => {
    requests.push({ url, method: options.method || 'GET' });
    if (url.endsWith('/auth/session')) {
      return response({ user: { ...userDTO('user-A'), roles: ['passenger', 'driver'] } });
    }
    if (url.includes('/chat/messages')) return response({ items: [] });
    return response({ code: 'NOT_FOUND' }, 404);
  };
  location.hash = name === 'trip' ? '#/chat?tripId=trip_x&role=driver' : '#/chat?responseId=resp_x&role=driver';
  await import('../public/src/app.js');
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < 6; i++) await flush();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  const node = id => document.getElementById(id);
  const chatCalls = requests.filter((r) => r.url.includes('/chat/messages'));
  assert.ok(node('chat-input'), 'the chat is mounted');
  if (name === 'trip') {
    assert.ok(chatCalls.some((r) => r.url.includes(encodeURIComponent('trip-trip_x'))), 'a ride thread reads the server');
    return;
  }
  assert.deepEqual(chatCalls, [], 'a response thread never calls /chat/messages on a live backend');
  assert.equal(node('chat-input').disabled, true, 'the composer is locked');
  assert.equal(node('chat-input').placeholder, 'Чат откроется после выбора');
  const all = (el) => [el, ...(el.children ?? []).flatMap(all)];
  const notes = all(document.body).filter((el) => (el.className || '').split(/\s+/).includes('chat__readonly-note'));
  assert.deepEqual(notes.map((el) => el.textContent), ['Чат откроется после выбора водителя.']);
}

// BD-UX-ROLES-03 (#1140) — backend OFF, the real app: the composer draft belongs to the role that
// wrote it (a driver opens on «Поездка» unless an explicit intent says otherwise), and the driver's
// «Перейти в режим пассажира» switches the local role and lands on the feed.
async function roleUxCase(name) {
  installDOM({ parseMarkup: true });
  // collectDraft() reads the form through FormData: read the named inputs of the shim form.
  globalThis.FormData = class {
    constructor(form) { this.form = form; }
    get(field) {
      const find = (el) => {
        if (el.attrs?.name === field) return el;
        for (const child of el.children ?? []) { const hit = find(child); if (hit) return hit; }
        return null;
      };
      const el = find(this.form);
      return el ? (el.value ?? el.attrs.value ?? '') : null;
    }
  };
  const { user } = await import('../public/src/state.js');
  const { SMOKE_ROLE_KEY } = await import('../public/src/smoke_role.js');
  const KEY = 'bazardrive.draft.v2';
  const role = name.startsWith('passenger-') ? 'passenger' : 'driver';
  user.set({ welcomeSeen: true, onboarded: true, role, phoneVerified: true, firstName: 'Role UX' });
  const draft = {
    'driver-passenger-draft': { type: 'passenger', from: 'Чужой черновик', role: 'passenger' },
    'driver-legacy-draft': { type: 'passenger', from: 'Старый черновик' },
    'driver-intent': { type: 'passenger', from: 'Чужой черновик', role: 'passenger' },
    'driver-own-draft': { type: 'passenger', from: 'Свой черновик', role: 'driver' },
    'passenger-own-draft': { type: 'passenger', from: 'Пассажирский', role: 'passenger' },
    // CodeRabbit #1148: the backend-OFF profile switch sets only this tab's role; the draft follows it.
    'tab-passenger-draft': { type: 'passenger', from: 'По вкладке', role: 'passenger' },
    // CodeRabbit #1148 (nitpick): the passenger profile's «Мои черновики» counts only its role's draft.
    'passenger-drafts-own': { type: 'passenger', from: 'Мой', role: 'passenger' },
    'passenger-drafts-foreign': { type: 'trip', from: 'Водительский', role: 'driver' },
  }[name];
  if (draft) localStorage.setItem(KEY, JSON.stringify(draft));
  if (name === 'tab-passenger-draft') sessionStorage.setItem(SMOKE_ROLE_KEY, 'passenger'); // persisted: driver
  // CodeRabbit #1148: with no draft, the default type follows the tab's role too.
  if (name === 'passenger-tab-driver-default') sessionStorage.setItem(SMOKE_ROLE_KEY, 'driver'); // persisted: passenger
  location.hash = name === 'off-switch' || name.startsWith('passenger-drafts-') ? '#/profile'
    : name === 'driver-intent' ? '#/new?type=passenger_request' : '#/new';
  await import('../public/src/app.js');
  const settle = async () => { for (let i = 0; i < 6; i++) await flush(); };
  await settle();
  const node = id => document.getElementById(id);

  if (name.startsWith('passenger-drafts-')) {
    const row = node('pfp-menu-drafts');
    assert.ok(row, 'the passenger profile renders «Мои черновики»');
    assert.equal(row.disabled === true || row.getAttribute('disabled') !== null, name === 'passenger-drafts-foreign',
      name === 'passenger-drafts-own' ? 'enabled for this role\'s draft' : 'disabled for another role\'s draft');
    return;
  }

  if (name === 'off-switch') {
    const button = node('pf2-act-passenger-mode');
    assert.ok(button, 'the driver profile offers «Перейти в режим пассажира» with the backend OFF');
    sessionStorage.setItem(SMOKE_ROLE_KEY, 'driver');
    button.click(); await settle();
    assert.equal(user.get().role, 'passenger', 'the local role changes (the feed and tab bar read it)');
    assert.equal(sessionStorage.getItem(SMOKE_ROLE_KEY), null, 'no per-tab override is left behind');
    assert.equal(location.hash, '#/feed', 'it lands on the feed, not in the composer');
    return;
  }

  const all = (el) => [el, ...(el.children ?? []).flatMap(all)];
  const activeType = () => all(document.body)
    .filter((el) => el.attrs?.['data-type'] && el.attrs['aria-selected'] === 'true')
    .map((el) => el.attrs['data-type']);
  const expected = {
    'driver-no-draft': ['trip', ''],
    'driver-passenger-draft': ['trip', ''],
    'driver-legacy-draft': ['trip', ''],
    'driver-intent': ['passenger', ''],
    'driver-own-draft': ['passenger', 'Свой черновик'],
    'passenger-own-draft': ['passenger', 'Пассажирский'],
    'tab-passenger-draft': ['passenger', 'По вкладке'],
    'passenger-tab-driver-default': ['trip', ''],
    'driver-save': ['trip', ''],
  }[name];
  assert.ok(expected, 'unknown case ' + name);
  assert.ok(node('composer-form'), 'the composer is mounted');
  assert.deepEqual(activeType(), [expected[0]], 'the selected type');
  assert.equal(node('c-from').getAttribute('value') ?? '', expected[1], 'the prefilled «Откуда»');

  if (name === 'driver-save') {
    node('c-from').value = 'Новый';
    for (const fn of node('composer-form').handlers.input ?? []) fn({ target: node('c-from') });
    const stored = JSON.parse(localStorage.getItem(KEY));
    assert.equal(stored.role, 'driver', 'a saved draft is tagged with its role');
    assert.equal(stored.from, 'Новый');
  }
}

// BD-AUTH-OTP-CLIENT-01 (#1143) — the real app + onboarding against the OTP limits of
// BD-AUTH-HARDEN-01 (#824): the code field length comes from `codeLength` (then the devCode echo,
// then 6), and a 429 shows the server's wait instead of the generic retry text. Stubbed transport.
async function otpLimitsCase(name) {
  const dom = installDOM({ parseMarkup: true });
  const { user } = await import('../public/src/state.js');
  user.set({ welcomeSeen: true, onboarded: false, role: 'passenger' });
  globalThis.__BD_API_BASE__ = 'https://api.invalid';
  location.hash = '#/onboarding?step=phone';
  const problem = (status, body) => response({ retryable: false, error: 'refused', ...body }, status);
  const requestReply = {
    'length-code': () => response({ ok: true, expiresInSeconds: 300, codeLength: 6 }),
    'length-code-over-dev': () => response({ ok: true, expiresInSeconds: 300, codeLength: 6, devCode: '1234' }),
    'length-dev': () => response({ ok: true, expiresInSeconds: 300, devCode: '12345' }),
    'length-none': () => response({ ok: true, expiresInSeconds: 300 }),
    'length-bogus': () => response({ ok: true, expiresInSeconds: 300, codeLength: 99 }),
    'rate-limited-minutes': () => problem(429, { code: 'OTP_RATE_LIMITED', retryAfterSeconds: 125 }),
    'rate-limited-seconds': () => problem(429, { code: 'OTP_RATE_LIMITED', retryAfterSeconds: 45 }),
    'rate-limited-no-wait': () => problem(429, { code: 'OTP_RATE_LIMITED' }),
    'invalid-phone': () => problem(400, { code: 'INVALID_PHONE' }),
    'send-failure': () => problem(503, { code: 'SERVER_ERROR', retryable: true }),
  }[name] ?? (() => response({ ok: true, expiresInSeconds: 300, codeLength: 6 }));
  const verifyReply = {
    'locked-wait': () => problem(429, { code: 'OTP_LOCKED', retryAfterSeconds: 3412 }),
    'locked-code': () => problem(429, { code: 'OTP_LOCKED' }),
  }[name];
  globalThis.fetch = async (url) => {
    if (url.endsWith('/otp/request')) return requestReply();
    if (url.endsWith('/otp/verify') && verifyReply) return verifyReply();
    if (url.endsWith('/auth/session')) return response({ user: null });
    throw new Error('unexpected endpoint ' + url);
  };
  await import('../public/src/app.js'); await flush();
  const node = id => document.getElementById(id);
  const settle = async () => { for (let i = 0; i < 4; i++) await flush(); };
  function input(id, value) {
    const element = node(id); assert.ok(element, id);
    element.value = value;
    for (const fn of element.handlers.input ?? []) fn({ target: element });
  }
  input('ob-phone-input', '9990000002');
  node('ob-next').click(); await settle();

  const expectedLength = { 'length-dev': 5 }[name] ?? 6;
  if (name.startsWith('length-') || name.startsWith('locked-')) {
    const otp = node('ob-otp-input');
    assert.ok(otp, 'the code step opened');
    assert.equal(otp.getAttribute('maxlength'), String(expectedLength), 'maxlength follows the server');
    assert.ok(node(`ob-otp-box-${expectedLength - 1}`), 'the last box exists');
    assert.equal(node(`ob-otp-box-${expectedLength}`), null, 'no extra box');
  }
  if (name.startsWith('locked-')) {
    input('ob-otp-input', '123456'); await settle();
    node('ob-next').click(); await settle();
    const text = node('ob-err')?.textContent;
    assert.equal(text, name === 'locked-wait'
      ? 'Слишком много неверных попыток. Повторите через 57 мин.'
      : 'Слишком много попыток. Запросите код заново.');
    return;
  }
  if (!name.startsWith('length-')) {
    const expected = {
      'rate-limited-minutes': 'Слишком много запросов кода. Повторите через 3 мин.',
      'rate-limited-seconds': 'Слишком много запросов кода. Повторите через 45 с.',
      'rate-limited-no-wait': 'Слишком много запросов кода. Повторите позже.',
      'invalid-phone': 'Неверный номер телефона.',
      'send-failure': 'Не удалось отправить код. Попробуйте ещё раз.',
    }[name];
    assert.equal(node('ob-err')?.textContent, expected);
    assert.ok(node('ob-phone-input'), 'stays on the phone step');
    assert.equal(node('ob-phone-input').disabled, false, 'the phone input stays usable');
    assert.equal(node('ob-otp-input'), null, 'no code step');
  }
}

// BD-AUTH-POLICY-01C-1 (K4) — the real app + onboarding choosing «Водитель» when the account
// does NOT hold the chosen role, or holds it inactive. Stubbed transport mirrors the server:
// /auth/session reports the server's current active role, PUT /auth/session/active-role switches
// it only to a granted role (403 ROLE_NOT_GRANTED otherwise), /drivers/enrollment holds one
// application. Focus is recorded by patching the shim's no-op focus().
async function loginAccessCase(name) {
  const dom = installDOM({ parseMarkup: true });
  const focused = [];
  dom.Element.prototype.focus = function focus() { focused.push(this.id); };
  const router = await import('../public/src/router.js');
  const { user } = await import('../public/src/state.js');
  user.set({ welcomeSeen: true, onboarded: false, role: 'driver' });
  globalThis.__BD_API_BASE__ = 'https://api.invalid';
  location.hash = '#/onboarding?step=phone';
  const grantedInactive = ['granted-inactive', 'switch-failure-retry', 'switch-failure-twice',
    'switch-retry-revoked'].includes(name);
  const server = { roles: grantedInactive ? ['passenger', 'driver'] : ['passenger'], active: 'passenger', enrollment: null };
  const requests = [];
  let switchFailures = name === 'switch-failure-twice' ? 2
    : ['switch-failure-retry', 'switch-retry-revoked'].includes(name) ? 1 : 0;
  globalThis.fetch = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : undefined;
    requests.push({ url, method: options.method || 'GET', body, auth: options.headers?.Authorization });
    if (url.endsWith('/otp/request')) return response({ ok: true, expiresInSeconds: 300, devCode: '1234' });
    if (url.endsWith('/otp/verify')) return response({ token: 'new-token', user: {
      userId: 'new-user', roles: server.roles.slice(), activeRole: server.active, phoneVerified: true } });
    assert.equal(options.headers?.Authorization, 'Bearer new-token', 'every follow-up call carries the new bearer');
    if (url.endsWith('/auth/session/active-role')) {
      assert.equal(options.method, 'PUT');
      if (switchFailures > 0) { switchFailures--; return response({ code: 'ROLE_SWITCH_FAILED', retryable: true }, 503); }
      if (!server.roles.includes(body.activeRole)) return response({ code: 'ROLE_NOT_GRANTED' }, 403);
      server.active = body.activeRole;
      return response({ user: { userId: 'new-user', sessionId: 'new-session', activeRole: server.active,
        phoneVerified: true, roles: server.roles.slice() } });
    }
    if (url.endsWith('/drivers/enrollment')) {
      if ((options.method || 'GET') === 'POST') {
        assert.equal(options.body, undefined, 'the application sends no body');
        const created = !server.enrollment;
        server.enrollment ??= { status: 'PENDING', requestedAt: '2026-10-21T10:00:00.000Z', decidedAt: null };
        return response({ enrollment: server.enrollment, roles: server.roles.slice() }, created ? 201 : 200);
      }
      return response({ enrollment: server.enrollment, roles: server.roles.slice() });
    }
    if (url.endsWith('/auth/logout')) return response({ ok: true });
    assert.ok(url.endsWith('/auth/session'), 'unexpected endpoint ' + url);
    return response({ user: { userId: 'new-user', sessionId: 'new-session', activeRole: server.active, phoneVerified: true } });
  };
  await import('../public/src/app.js'); await flush();
  const node = id => document.getElementById(id);
  const screen = () => dom.elements.app.children[0];
  function input(id, value) {
    const element = node(id); assert.ok(element, id);
    element.value = value;
    for (const fn of element.handlers.input ?? []) fn({ target: element });
  }
  const settle = async () => { for (let i = 0; i < 4; i++) await flush(); };
  input('ob-phone-input', '9990000002');
  node('ob-next').click(); await settle();
  input('ob-otp-input', '1234');
  node('ob-next').click(); await settle();
  const puts = () => requests.filter(r => r.url.endsWith('/auth/session/active-role'));
  assert.equal(requests.filter(r => r.url.endsWith('/otp/verify')).length, 1);

  if (name === 'switch-retry-revoked') {
    // The switch fails, then the grant is revoked before the retry: the retry's 403 opens
    // «Вход выполнен» on the same verified login, without a new OTP.
    assert.equal(puts().length, 1);
    assert.match(node('ob-err').textContent, /Не удалось переключить роль/);
    server.roles = ['passenger'];
    focused.length = 0;
    node('ob-next').click(); await settle();
    assert.equal(requests.filter(r => r.url.endsWith('/otp/verify')).length, 1, 'no new OTP');
    assert.equal(puts().length, 2, 'the retry repeated the switch and got 403');
    assert.equal(JSON.parse(localStorage.getItem('bazardrive.auth.v1')).token, 'new-token', 'the identity stays installed');
    assert.equal(screen().dataset.step, 'access');
    assert.ok(screen().innerHTML.includes('Вход выполнен.') && screen().innerHTML.includes('Роль водителя пока не выдана'));
    assert.equal(screen().querySelector('[data-enroll-status]')?.getAttribute('data-enroll-status'), 'NONE');
    for (const id of ['ob-apply', 'ob-continue-passenger', 'ob-exit']) assert.ok(node(id), id);
    assert.equal(node('ob-continue-driver'), null, 'the refused grant is not offered');
    assert.equal(focused.at(-1), 'ob-title');
    node('ob-continue-passenger').click(); await settle();
    assert.deepEqual(puts().at(-1).body, { activeRole: 'passenger' });
    assert.equal(screen().dataset.step, 'profile', 'the login continues as passenger');
    return;
  }

  if (grantedInactive) {
    if (name === 'switch-failure-twice') {
      // Every failed switch keeps the verified login: retries repeat the switch, never the OTP.
      for (const expected of [1, 2]) {
        assert.equal(puts().length, expected);
        assert.ok(node('ob-otp-input'), 'a failed switch stays on the verified OTP step');
        assert.match(node('ob-err').textContent, /Не удалось переключить роль/);
        node('ob-next').click(); await settle();
      }
      assert.equal(requests.filter(r => r.url.endsWith('/otp/verify')).length, 1, 'the retries need no new OTP');
      assert.equal(puts().length, 3);
    } else if (name === 'switch-failure-retry') {
      assert.equal(puts().length, 1);
      assert.ok(node('ob-otp-input'), 'a failed switch stays on the verified OTP step');
      assert.match(node('ob-err').textContent, /Не удалось переключить роль/);
      node('ob-next').click(); await settle();
      assert.equal(requests.filter(r => r.url.endsWith('/otp/verify')).length, 1, 'the retry needs no new OTP');
      assert.equal(puts().length, 2, 'the retry repeats the switch');
    } else {
      assert.equal(puts().length, 1, 'a granted but inactive role is switched automatically');
    }
    assert.deepEqual(puts().at(-1).body, { activeRole: 'driver' });
    assert.ok(node('ob-firstname'), 'the login continues to the driver profile step');
    assert.equal(screen().dataset.step, 'profile');
    return;
  }

  // Not granted: the identity stays installed and «Вход выполнен» opens (no auto switch).
  assert.equal(puts().length, 0, 'an ungranted role is never switched blindly');
  assert.equal(JSON.parse(localStorage.getItem('bazardrive.auth.v1')).token, 'new-token', 'the identity stays installed');
  assert.equal(screen().dataset.step, 'access');
  assert.ok(screen().innerHTML.includes('Вход выполнен.') && screen().innerHTML.includes('Роль водителя пока не выдана'));
  assert.equal(screen().querySelector('[data-enroll-status]')?.getAttribute('data-enroll-status'), 'NONE');
  for (const id of ['ob-apply', 'ob-continue-passenger', 'ob-exit']) assert.ok(node(id), id);
  assert.equal(focused.at(-1), 'ob-title', 'the heading takes focus when the state appears');
  assert.ok(requests.some(r => r.url.endsWith('/drivers/enrollment') && r.method === 'GET'), 'an application on file is read first');

  if (name === 'not-granted-exit') {
    node('ob-exit').click(); await settle();
    assert.ok(requests.some(r => r.url.endsWith('/auth/logout') && r.auth === 'Bearer new-token'), '«Выйти» revokes server-first');
    assert.equal(location.hash, '#/welcome');
    return;
  }

  focused.length = 0;
  node('ob-apply').click(); await settle();
  assert.equal(requests.filter(r => r.url.endsWith('/drivers/enrollment') && r.method === 'POST').length, 1);
  assert.ok(node('ob-refresh'), 'PENDING offers «Проверить статус»');
  assert.equal(node('ob-apply'), null);
  assert.ok(screen().innerHTML.includes('Заявка на рассмотрении'));
  assert.equal(screen().querySelector('[data-enroll-status]')?.getAttribute('data-enroll-status'), 'PENDING');
  assert.equal(focused.at(-1), 'ob-title', 'the heading takes focus when the card changes');
  node('ob-refresh').click(); await settle();
  assert.ok(node('ob-refresh'), 'a repeated status check is safe');

  if (name === 'not-granted-approved') {
    // The operator approves meanwhile: the status check offers «Продолжить как водитель».
    server.enrollment = { ...server.enrollment, status: 'APPROVED', decidedAt: '2026-10-21T10:05:00.000Z' };
    server.roles.push('driver');
    node('ob-refresh').click(); await settle();
    assert.equal(screen().querySelector('[data-enroll-status]')?.getAttribute('data-enroll-status'), 'APPROVED');
    assert.ok(node('ob-continue-driver'));
    node('ob-continue-driver').click(); await settle();
    assert.deepEqual(puts().map(r => r.body), [{ activeRole: 'driver' }]);
    assert.equal(screen().dataset.step, 'profile', 'the login continues as driver');
    return;
  }

  // «Продолжить как водитель» is not offered while PENDING; continuing as passenger switches.
  assert.equal(node('ob-continue-driver'), null);
  node('ob-continue-passenger').click(); await settle();
  assert.deepEqual(puts().map(r => r.body), [{ activeRole: 'passenger' }]);
  assert.equal(screen().dataset.step, 'profile', 'the login continues as passenger');
  assert.ok(node('ob-firstname'));
  void router;
}

// BD-AUTH-POLICY-01C-2 — the real app's backend-ON profile role switch. An authenticated,
// onboarded passenger on /profile. Stubbed transport mirrors the server: PUT active-role switches
// only to a granted role (403 ROLE_NOT_GRANTED otherwise), /auth/session reports the server's
// active role, /drivers/enrollment holds one application. The PUT and the follow-up session read
// can be held open to observe the screen while the server decides.
async function profileRoleCase(name) {
  try {
    await profileRoleCaseBody(name);
  } finally {
    // The driver chrome polls (driver_ride_return.js): unmount it so this child process can exit.
    const router = await import('../public/src/router.js');
    router.setScreenChromeMount(null);
    router.setAdmissionGuard(null);
    router.register('/role-cleanup', () => document.createElement('section'));
    router.go('/role-cleanup');
    await flush();
  }
}

async function profileRoleCaseBody(name) {
  const dom = installDOM({ parseMarkup: true });
  const focused = [];
  dom.Element.prototype.focus = function focus() { focused.push(this.id); };
  await import('../public/src/router.js');
  const { user } = await import('../public/src/state.js');
  const auth = await import('../public/src/auth_token.js');
  const { SMOKE_ROLE_KEY } = await import('../public/src/smoke_role.js');
  user.set({ welcomeSeen: true, onboarded: true, role: 'passenger', phoneVerified: true, firstName: 'Role fixture' });
  sessionStorage.setItem(SMOKE_ROLE_KEY, 'passenger');
  assert.equal(auth.setAuth({ base: fixtureBase, token: 'role-A', userId: 'user-A' }), true);
  auth.commitAuthCandidate(auth.getAuthOwnerVersion());
  globalThis.__BD_API_BASE__ = 'https://api.invalid';
  const notGranted = name.startsWith('not-granted');
  const server = { roles: notGranted ? ['passenger'] : ['passenger', 'driver'], active: 'passenger', enrollment: null };
  const requests = [];
  const gates = { put: null, session: null };
  let putFailures = name === 'failure-retry' ? 1 : 0;
  globalThis.fetch = async (url, options = {}) => {
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : undefined;
    requests.push({ url, method, body });
    assert.equal(options.headers?.Authorization, 'Bearer role-A', 'every call carries the session bearer');
    if (url.endsWith('/auth/session/active-role')) {
      assert.equal(method, 'PUT');
      if (gates.put) await gates.put.promise;
      if (putFailures > 0) { putFailures--; return response({ code: 'ROLE_SWITCH_FAILED', retryable: true }, 503); }
      if (name === 'session-lost') return response({ code: 'UNAUTHENTICATED' }, 401);
      if (name === 'passenger-mode-refused' && body.activeRole === 'passenger') return response({ code: 'ROLE_NOT_GRANTED' }, 403);
      if (!server.roles.includes(body.activeRole)) return response({ code: 'ROLE_NOT_GRANTED' }, 403);
      // 'unconfirmed': the reply claims a switch that the server's session never shows.
      if (name !== 'unconfirmed' && name !== 'foreign-reply') server.active = body.activeRole;
      // 'foreign-reply': the reply belongs to another account.
      return response({ user: { userId: name === 'foreign-reply' ? 'user-B' : 'user-A', sessionId: 'session-user-A',
        activeRole: body.activeRole,
        phoneVerified: true, roles: server.roles.slice() } });
    }
    if (url.endsWith('/auth/session')) {
      if (gates.session) await gates.session.promise;
      if (name === 'session-lost' && requests.some(r => r.url.endsWith('/active-role'))) return response({ user: null });
      return response({ user: { ...userDTO('user-A'), activeRole: server.active } });
    }
    if (url.endsWith('/drivers/enrollment')) {
      if (method === 'POST') {
        assert.equal(options.body, undefined, 'the application sends no body');
        const created = !server.enrollment;
        server.enrollment ??= { status: 'PENDING', requestedAt: '2026-10-21T10:00:00.000Z', decidedAt: null };
        return response({ enrollment: server.enrollment, roles: server.roles.slice() }, created ? 201 : 200);
      }
      return response({ enrollment: server.enrollment, roles: server.roles.slice() });
    }
    // Profile hydration reads are not under test; nothing else may mutate.
    assert.equal(method, 'GET', 'unexpected mutation ' + method + ' ' + url);
    if (url.endsWith('/history') || url.endsWith('/orders')) return response({ items: [] });
    return response({ code: 'NOT_FOUND' }, 404);
  };
  location.hash = '#/profile';
  await import('../public/src/app.js');
  const settle = async () => { for (let i = 0; i < 4; i++) await flush(); };
  await settle();
  const node = id => document.getElementById(id);
  const screen = () => dom.elements.app.children[0];
  const bootState = () => screen()?.dataset?.authBootState;
  const sessionReads = () => requests.filter(r => r.url.endsWith('/auth/session')).length;
  const puts = () => requests.filter(r => r.url.endsWith('/auth/session/active-role'));
  assert.ok(node('pfp-role-switch'), 'the passenger profile is mounted');
  assert.ok(screen().innerHTML.includes('Сменить роль аккаунта'), 'backend-ON names the account role switch');
  assert.equal(node('pfp-role-switch-err').getAttribute('hidden'), '', 'the error line starts hidden');

  if (name === 'both-ways') {
    gates.put = deferred();
    gates.session = deferred();
    node('pfp-role-switch').click(); await settle();
    assert.equal(puts().length, 1);
    assert.deepEqual(puts()[0].body, { activeRole: 'driver' });
    assert.equal(node('pfp-role-switch').disabled, true, 'the control is busy while the server decides');
    assert.equal(node('pfp-role-switch').getAttribute('aria-busy'), 'true');
    assert.equal(user.get().role, 'passenger', 'nothing local changes before the server answers');
    assert.equal(sessionStorage.getItem(SMOKE_ROLE_KEY), 'passenger');
    const readsBefore = sessionReads();
    gates.put.resolve(); await settle();
    assert.equal(sessionReads(), readsBefore + 1, 'the PUT reply is re-read through the session');
    assert.equal(bootState(), undefined, 'the profile stays mounted while the session read is pending');
    assert.ok(node('pfp-role-switch'));
    assert.equal(user.get().role, 'passenger', 'a PUT reply alone changes nothing locally');
    gates.session.resolve(); await settle();
    gates.put = null; gates.session = null;
    assert.equal(user.get().role, 'driver', 'the confirmed session read changes the local role');
    assert.equal(sessionStorage.getItem(SMOKE_ROLE_KEY), null, 'the per-tab override is cleared');
    assert.ok(node('pf2-act-role-switch'), 'the driver profile renders');
    assert.equal(node('pfp-role-switch'), null);
    assert.equal(bootState(), undefined);
    node('pf2-act-role-switch').click(); await settle();
    assert.deepEqual(puts().at(-1).body, { activeRole: 'passenger' });
    assert.equal(user.get().role, 'passenger');
    assert.ok(node('pfp-role-switch'), 'back on the passenger profile');
    assert.equal(server.active, 'passenger');
    return;
  }

  // BD-UX-ROLES-03 (#1140) — the driver's «Перейти в режим пассажира» is a real server switch that
  // lands on the FEED as a passenger; a refusal stays on the driver profile with its text.
  if (name === 'passenger-mode-feed' || name === 'passenger-mode-refused') {
    node('pfp-role-switch').click(); await settle();
    assert.equal(user.get().role, 'driver', 'first become the driver');
    const button = node('pf2-act-passenger-mode');
    assert.ok(button, '#1140: «Перейти в режим пассажира» is rendered with the backend ON');
    assert.ok(node('pf2-passenger-mode-err'), 'with its own error line');
    const readsBefore = sessionReads();
    button.click(); await settle();
    assert.deepEqual(puts().at(-1).body, { activeRole: 'passenger' }, 'the server switch, not a composer link');
    if (name === 'passenger-mode-feed') {
      assert.equal(sessionReads(), readsBefore + 1, 'the PUT reply is re-read through the session');
      assert.equal(user.get().role, 'passenger', 'the confirmed session changes the local role');
      assert.equal(sessionStorage.getItem(SMOKE_ROLE_KEY), null);
      assert.equal(location.hash, '#/feed', 'it lands on the feed, not on /profile or /new');
      assert.equal(server.active, 'passenger');
      return;
    }
    assert.equal(user.get().role, 'driver', 'a refusal changes nothing');
    assert.ok(node('pf2-act-passenger-mode'), 'the driver profile stays');
    assert.equal(location.hash, '#/profile');
    assert.equal(node('pf2-passenger-mode-err').hidden, false);
    assert.equal(node('pf2-passenger-mode-err').textContent, 'Роль пассажира для этого аккаунта не выдана.');
    assert.equal(node('pf2-act-passenger-mode').disabled, false, 'the control is usable again');
    return;
  }

  if (name === 'failure-retry' || name === 'unconfirmed') {
    const readsBefore = sessionReads();
    node('pfp-role-switch').click(); await settle();
    assert.equal(puts().length, 1);
    assert.equal(sessionReads(), readsBefore + (name === 'unconfirmed' ? 1 : 0),
      name === 'unconfirmed' ? 'the claimed switch is re-read' : 'a refused PUT is not re-read');
    assert.equal(bootState(), undefined, 'the profile that asked stays mounted');
    assert.ok(node('pfp-role-switch'), 'still the passenger profile');
    assert.equal(node('pfp-role-switch').disabled, false, 'the control is usable again');
    assert.equal(node('pfp-role-switch-err').hidden, false);
    assert.equal(node('pfp-role-switch-err').textContent, 'Не удалось переключить роль. Повторите попытку.');
    assert.equal(user.get().role, 'passenger', 'the local role is unchanged');
    assert.equal(sessionStorage.getItem(SMOKE_ROLE_KEY), 'passenger', 'the per-tab override is unchanged');
    if (name === 'unconfirmed') return;
    node('pfp-role-switch').click(); await settle();
    assert.equal(puts().length, 2, 'the retry repeats the switch');
    assert.equal(user.get().role, 'driver');
    assert.ok(node('pf2-act-role-switch'), 'the retry reaches the driver profile');
    return;
  }

  if (name === 'foreign-reply') {
    // A reply for another account is never applied: the session is re-read and admission
    // re-renders the route for whoever the server confirms (here still user-A, passenger).
    const readsBefore = sessionReads();
    const before = node('pfp-role-switch');
    before.click(); await settle();
    assert.equal(puts().length, 1);
    assert.equal(sessionReads(), readsBefore + 1, 'the bearer is re-read');
    assert.equal(user.get().role, 'passenger', 'nothing from the foreign reply is applied');
    assert.equal(sessionStorage.getItem(SMOKE_ROLE_KEY), 'passenger');
    assert.ok(node('pfp-role-switch'), 'the confirmed account is shown again');
    assert.notEqual(node('pfp-role-switch'), before, 'admission re-rendered the route');
    assert.equal(bootState(), undefined);
    return;
  }

  if (name === 'session-lost') {
    node('pfp-role-switch').click(); await settle();
    assert.equal(puts().length, 1);
    assert.equal(node('pfp-role-switch'), null, 'a dead session hands over to admission');
    assert.equal(location.hash, '#/onboarding', 'the rejected session falls back to the login entry');
    assert.equal(auth.getAuthToken(), null, 'the dead bearer is no longer the authority of this tab');
    assert.equal(server.active, 'passenger');
    return;
  }

  // Not granted: 403 opens the application sheet over the passenger profile.
  const readsBefore = sessionReads();
  focused.length = 0;
  node('pfp-role-switch').click(); await settle();
  assert.equal(puts().length, 1);
  assert.equal(sessionReads(), readsBefore, 'a refused switch is not re-read');
  const sheet = node('pf-enroll-sheet');
  assert.ok(sheet, 'ROLE_NOT_GRANTED opens the driver application sheet');
  assert.equal(sheet.getAttribute('role'), 'dialog');
  assert.equal(sheet.getAttribute('aria-modal'), 'true');
  assert.equal(sheet.getAttribute('aria-labelledby'), 'pfe-title');
  assert.ok(requests.some(r => r.url.endsWith('/drivers/enrollment') && r.method === 'GET'), 'an application on file is read first');
  assert.equal(sheet.querySelector('[data-enroll-status]')?.getAttribute('data-enroll-status'), 'NONE');
  assert.ok(sheet.innerHTML.includes('Роль водителя пока не выдана'));
  for (const id of ['pfe-apply', 'pfe-close']) assert.ok(node(id), id);
  for (const id of ['pfe-exit', 'pfe-continue-passenger']) assert.equal(node(id), null, id + ' is not offered in the profile');
  assert.equal(focused.at(-1), 'pfe-title', 'the sheet heading takes focus');
  assert.equal(user.get().role, 'passenger');
  assert.ok(node('pfp-role-switch'), 'the profile stays under the sheet');

  if (name === 'not-granted-close') {
    node('pfe-close').click(); await settle();
    assert.equal(node('pf-enroll-sheet'), null, '«Закрыть» removes the sheet');
    assert.equal(focused.at(-1), 'pfp-role-switch', 'focus returns to the control that opened the sheet');
    assert.ok(node('pfp-role-switch'));
    assert.equal(requests.filter(r => r.url.endsWith('/drivers/enrollment') && r.method === 'POST').length, 0);
    return;
  }

  focused.length = 0;
  node('pfe-apply').click(); await settle();
  assert.equal(requests.filter(r => r.url.endsWith('/drivers/enrollment') && r.method === 'POST').length, 1);
  assert.equal(node('pf-enroll-sheet').querySelector('[data-enroll-status]')?.getAttribute('data-enroll-status'), 'PENDING');
  assert.ok(node('pfe-refresh'), 'PENDING offers «Проверить статус»');
  assert.equal(node('pfe-continue-driver'), null);
  assert.equal(focused.at(-1), 'pfe-title', 'the heading takes focus when the card changes');
  // The operator approves meanwhile.
  server.enrollment = { ...server.enrollment, status: 'APPROVED', decidedAt: '2026-10-21T10:05:00.000Z' };
  server.roles.push('driver');
  node('pfe-refresh').click(); await settle();
  assert.equal(node('pf-enroll-sheet').querySelector('[data-enroll-status]')?.getAttribute('data-enroll-status'), 'APPROVED');
  node('pfe-continue-driver').click(); await settle();
  assert.deepEqual(puts().map(r => r.body), [{ activeRole: 'driver' }, { activeRole: 'driver' }]);
  assert.equal(user.get().role, 'driver');
  assert.ok(node('pf2-act-role-switch'), 'the approved application continues to the driver profile');
  assert.equal(node('pf-enroll-sheet'), null);
}

// BD-AUTH-POLICY-01B-C (K3-2) — the real app's /responses when the server refuses the offers read
// of a driver-mode session (403 PASSENGER_ROLE_REQUIRED): the role-gate state with the profile way
// out, no retry. 'responses-unavailable' is the control: a 503 keeps the generic retry state.
async function roleGateCase(name) {
  try {
    await roleGateCaseBody(name);
  } finally {
    const router = await import('../public/src/router.js');
    router.setScreenChromeMount(null);
    router.setAdmissionGuard(null);
    router.register('/role-gate-cleanup', () => document.createElement('section'));
    router.go('/role-gate-cleanup');
    await flush();
  }
}

async function roleGateCaseBody(name) {
  const dom = installDOM({ parseMarkup: true });
  await import('../public/src/router.js');
  const { user } = await import('../public/src/state.js');
  const auth = await import('../public/src/auth_token.js');
  user.set({ welcomeSeen: true, onboarded: true, role: 'passenger', phoneVerified: true, firstName: 'Gate fixture' });
  assert.equal(auth.setAuth({ base: fixtureBase, token: 'gate-A', userId: 'user-A' }), true);
  auth.commitAuthCandidate(auth.getAuthOwnerVersion());
  globalThis.__BD_API_BASE__ = 'https://api.invalid';
  const requests = [];
  globalThis.fetch = async (url, options = {}) => {
    const method = options.method || 'GET';
    requests.push({ url, method });
    assert.equal(method, 'GET', 'no mutation on this screen: ' + url);
    if (url.endsWith('/auth/session')) return response({ user: { ...userDTO('user-A'), activeRole: 'passenger' } });
    if (url.includes('/matching/offers')) {
      return name === 'responses-refused'
        ? response({ error: 'a granted, active passenger role is required', code: 'PASSENGER_ROLE_REQUIRED', retryable: false }, 403)
        : response({ error: 'authority lookup failed', code: 'AUTHORITY_LOOKUP_FAILED', retryable: true }, 503);
    }
    if (url.endsWith('/history') || url.endsWith('/orders')) return response({ items: [] });
    return response({ code: 'NOT_FOUND' }, 404);
  };
  location.hash = '#/responses?orderId=order-gate';
  await import('../public/src/app.js');
  const settle = async () => { for (let i = 0; i < 4; i++) await flush(); };
  await settle();
  await new Promise(resolve => setTimeout(resolve, 0));
  await settle();
  const screen = () => dom.elements.app.children[0];
  assert.equal(requests.filter(r => r.url.includes('/matching/offers')).length, 1, 'one guarded offers read');
  const region = screen().querySelector('#responses-read-region');
  assert.ok(region, 'the responses read region is mounted');
  if (name === 'responses-unavailable') {
    assert.equal(region.dataset.readState, 'error');
    assert.ok(region.querySelector('[data-action="retry-offers"]'), 'a transient failure keeps the retry');
    assert.equal(region.querySelector('[data-action="open-profile"]'), null);
    return;
  }
  assert.equal(region.dataset.readState, 'role-gate');
  assert.ok(region.innerHTML.includes('Отклики доступны в режиме пассажира'));
  assert.equal(region.querySelector('[data-action="retry-offers"]'), null, 'no retry that cannot succeed');
  assert.equal(region.querySelector('#responses-check'), null);
  const cta = region.querySelector('[data-action="open-profile"]');
  assert.ok(cta, 'the profile way out is offered');
  cta.click(); await settle();
  assert.equal(location.hash, '#/profile', '«Перейти в профиль» opens the profile switch');
}

// #1048 — the driver earnings sheet: every navigation button closes the sheet WITHOUT the sheet's
// onClose exit (/driver-map) and navigates exactly once; the dismiss control keeps onClose.
async function earningsNavCase() {
  const dom = installDOM({ parseMarkup: true });
  globalThis.Element = dom.Element;
  const sheets = await import('../public/src/screens/active_ride_driver_sheets.js');
  const zero = { onClose: 0, onOrders: 0, onFeed: 0, onHistory: 0 };
  const open = (payload = { netLabel: '572 ₽', fareLabel: '650 ₽' }) => {
    const root = new dom.Element('section');
    dom.elements.app.appendChild(root);
    const calls = { ...zero };
    const spy = key => () => { calls[key]++; };
    const overlay = sheets.openDriverEarningsSheet(root, { state: 'summary', payload,
      onClose: spy('onClose'), onOrders: spy('onOrders'), onFeed: spy('onFeed'), onHistory: spy('onHistory') });
    assert.ok(overlay, 'the sheet opens');
    return { root, overlay, calls };
  };
  for (const [id, expected, payload] of [
    ['driver-earnings-orders', 'onOrders'],
    ['driver-earnings-feed', 'onFeed'],
    ['driver-earnings-history', 'onHistory'],
    ['driver-earnings-online', 'onOrders'],
    ['driver-earnings-empty-feed', 'onFeed', null],
  ]) {
    const s = open(payload === undefined ? undefined : payload);
    const button = s.overlay.querySelector('#' + id);
    assert.ok(button, id + ' is rendered');
    button.click();
    assert.deepEqual(s.calls, { ...zero, [expected]: 1 }, id + ' navigates exactly once, without the onClose exit');
    assert.equal(s.root.querySelector('.active-ride-driver-sheet'), null, id + ' closes the sheet');
  }
  const dismissed = open();
  dismissed.overlay.querySelector('[data-driver-sheet-close="true"]').click();
  assert.deepEqual(dismissed.calls, { ...zero, onClose: 1 }, 'the dismiss control keeps the onClose exit');
}

// #1085 — only the «Сейчас / Позже» tabs carry a schedule-mode click; the form wrapper also holds
// data-mode, and every other in-form control must reach its [data-action] dispatch.
async function omdModeCase() {
  const dom = installDOM({ parseMarkup: true });
  const { scheduleModeFromTarget } = await import('../public/src/screens/order_map_draft.js');
  const el = (tag, className, attrs = {}, parent = null) => {
    const node = new dom.Element(tag);
    node.className = className;
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    if (parent) parent.appendChild(node);
    return node;
  };
  const form = el('div', 'omd-form', { 'data-mode': 'now' });
  const tabs = el('div', 'omd-tabs', {}, form);
  const later = el('button', 'omd-tab', { 'data-mode': 'later' }, tabs);
  const laterLabel = el('span', 'omd-tab__label', {}, later);
  const plus = el('button', 'omd-price__btn', { 'data-action': 'price-up' }, form);
  const plusIcon = el('span', 'omd-price__icon', {}, plus);
  const profile = el('button', 'bd-btn ghost sm omd-notice__action', { 'data-action': 'open-profile' }, form);
  assert.equal(scheduleModeFromTarget(later), 'later');
  assert.equal(scheduleModeFromTarget(laterLabel), 'later', 'a tap inside the tab');
  for (const [label, target] of [['±50', plus], ['the ±50 icon', plusIcon], ['the profile CTA', profile], ['the wrapper', form]]) {
    assert.equal(scheduleModeFromTarget(target), null, label + ' is not a schedule-mode click');
  }
  assert.equal(scheduleModeFromTarget(null), null);
  assert.equal(scheduleModeFromTarget({}), null, 'a target without closest()');
}

// #1086 / #1088 — the real app's backend-ON profile adopts the server session's active role on mount.
// The boot session read reports the same role as the server; the mount read is the one under test.
async function profileSyncCase(name) {
  try {
    await profileSyncCaseBody(name);
  } finally {
    const router = await import('../public/src/router.js');
    router.setScreenChromeMount(null);
    router.setAdmissionGuard(null);
    router.register('/profile-sync-cleanup', () => document.createElement('section'));
    router.go('/profile-sync-cleanup');
    await flush();
  }
}

async function profileSyncCaseBody(name) {
  const dom = installDOM({ parseMarkup: true });
  await import('../public/src/router.js');
  const { user } = await import('../public/src/state.js');
  const auth = await import('../public/src/auth_token.js');
  const { SMOKE_ROLE_KEY } = await import('../public/src/smoke_role.js');
  const localRole = name === 'adopt-passenger' ? 'driver' : 'passenger';
  // 'divergent-override': this tab's override already shows the server role, the persisted role
  // does not — the persisted role must still be corrected (CodeRabbit #1099).
  const tabOverride = name === 'divergent-override' ? 'driver' : localRole;
  const serverRole = name === 'adopt-driver' || name === 'divergent-override' ? 'driver'
    : name === 'adopt-passenger' ? 'passenger' : name === 'role-preview' ? 'driver' : 'passenger';
  user.set({ welcomeSeen: true, onboarded: true, role: localRole, phoneVerified: true, firstName: 'Sync fixture' });
  sessionStorage.setItem(SMOKE_ROLE_KEY, tabOverride);
  assert.equal(auth.setAuth({ base: fixtureBase, token: 'sync-A', userId: 'user-A' }), true);
  auth.commitAuthCandidate(auth.getAuthOwnerVersion());
  globalThis.__BD_API_BASE__ = 'https://api.invalid';
  const requests = [];
  let sessionReads = 0;
  globalThis.fetch = async (url, options = {}) => {
    const method = options.method || 'GET';
    requests.push({ url, method });
    assert.equal(method, 'GET', 'the mount sync never writes: ' + method + ' ' + url);
    if (url.endsWith('/auth/session')) {
      sessionReads++;
      if (sessionReads > 1 && name === 'read-failure') return response({ code: 'SESSION_LOOKUP_FAILED', retryable: true }, 503);
      if (sessionReads > 1 && name === 'session-gone') return response({ user: null });
      return response({ user: { ...userDTO('user-A'), activeRole: sessionReads > 1 ? serverRole : tabOverride } });
    }
    if (url.endsWith('/history') || url.endsWith('/orders')) return response({ items: [] });
    return response({ code: 'NOT_FOUND' }, 404);
  };
  location.hash = name === 'role-preview' ? '#/profile?role=passenger' : '#/profile';
  await import('../public/src/app.js');
  const settle = async () => {
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 4; i++) await flush();
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    for (let i = 0; i < 4; i++) await flush();
  };
  await settle();
  const node = id => document.getElementById(id);
  const bootState = () => dom.elements.app.children[0]?.dataset?.authBootState;

  if (name === 'adopt-driver' || name === 'adopt-passenger') {
    const role = serverRole;
    assert.equal(user.get().role, role, 'the local role follows the server session');
    assert.equal(sessionStorage.getItem(SMOKE_ROLE_KEY), null, 'the per-tab override is cleared');
    if (role === 'driver') {
      assert.ok(node('pf2-act-role-switch'), 'the driver profile renders, offering «Продолжить как пассажир»');
      // #1140 (owner's option A) supersedes #1088's hiding: the button is now a real role switch in
      // both modes (its behaviour is pinned by the passenger-mode-* profile-role cases).
      assert.ok(node('pf2-act-passenger-mode'), '#1140: «Перейти в режим пассажира» is rendered with the backend ON');
    } else {
      assert.ok(node('pfp-role-switch'), 'the passenger profile renders, offering «Продолжить как водитель»');
    }
    assert.equal(bootState(), undefined, 'no boot screen');
    assert.ok(sessionReads >= 2, 'the mount re-read the session');
    return;
  }
  if (name === 'divergent-override') {
    assert.equal(user.get().role, 'driver', 'the persisted role is corrected although the tab already showed it');
    assert.equal(sessionStorage.getItem(SMOKE_ROLE_KEY), null);
    assert.ok(node('pf2-act-role-switch'), 'the driver profile stays');
    assert.equal(sessionReads, 2, 'no re-render: the visible role did not change');
    return;
  }
  if (name === 'in-sync') {
    const mounted = node('pfp-role-switch');
    assert.ok(mounted);
    assert.equal(sessionReads, 2, 'boot read + one mount read');
    assert.equal(user.get().role, 'passenger');
    assert.equal(sessionStorage.getItem(SMOKE_ROLE_KEY), 'passenger', 'nothing local changes when the roles agree');
    return;
  }
  if (name === 'read-failure') {
    assert.equal(sessionReads, 2);
    assert.ok(node('pfp-role-switch'), 'the profile stays mounted');
    assert.equal(bootState(), undefined, 'no boot screen replaces it');
    assert.equal(user.get().role, 'passenger', 'a failed read changes nothing');
    return;
  }
  if (name === 'session-gone') {
    assert.equal(node('pfp-role-switch'), null, 'a dead session hands over to admission');
    assert.equal(location.hash, '#/onboarding');
    return;
  }
  // role-preview: an explicit ?role= preview is not synced.
  assert.equal(sessionReads, 1, 'only the boot read');
  assert.equal(user.get().role, 'passenger');
  assert.ok(node('pfp-role-switch'));
}

async function devDocsRouteCase(name) {
  const dom = installDOM();
  const router = await import('../public/src/router.js');
  const { user } = await import('../public/src/state.js');
  const { createAuthSessionBootstrap, sessionRouteAdmission } =
    await import('../public/src/auth_session_bootstrap.js');
  const pending = deferred();
  let requests = 0;
  const controller = createAuthSessionBootstrap({
    backendEnabled: () => name !== 'off',
    readToken: () => name === 'no-bearer' ? null : 'fixture-token',
    requestSession: () => {
      requests++;
      if (name === 'reconciling') return pending.promise;
      if (name === 'unknown') throw new Error('fixture network');
      return { user: null };
    },
  });
  const reconciliation = controller.reconcile();
  await flush();
  const expected = name === 'off' ? 'LOCAL_DEMO_BOOT'
    : name === 'reconciling' ? 'SESSION_RECONCILING'
    : name === 'unknown' ? 'SESSION_UNKNOWN' : 'ANONYMOUS';
  assert.equal(controller.getSnapshot().state, expected);
  assert.equal(requests, ['off', 'no-bearer'].includes(name) ? 0 : 1);
  const admissions = [];
  router.setAdmissionGuard(path => {
    admissions.push(path);
    return sessionRouteAdmission(controller.getSnapshot(), path);
  });
  user.set({ welcomeSeen: false, onboarded: false, role: null });
  let opsLoads = 0, productLoads = 0, authLoads = 0, welcomeLoads = 0, disposed = 0;
  const opsView = new dom.Element('section');
  router.register('/ops/screens', () => {
    opsLoads++;
    return { view: opsView, dispose: () => disposed++ };
  });
  router.register('/boot-proof', () => { productLoads++; return new dom.Element(); });
  router.register('/onboarding', () => { authLoads++; return new dom.Element(); });
  router.register('/welcome', () => { welcomeLoads++; return new dom.Element(); });
  location.hash = '#/ops/screens';
  router.start(); await flush();
  assert.equal(opsLoads, 1, 'dev/docs loader must remain reachable from a clean profile');
  assert.equal(dom.elements.app.children[0], opsView, 'dev/docs must also pass admission at mount');
  assert.equal(location.hash, '#/ops/screens');
  assert.equal(authLoads, 0, 'dev/docs must not redirect to onboarding');
  assert.equal(welcomeLoads, 0);
  assert.equal(admissions.includes('/ops/screens'), false, 'router owns the dev/docs exemption');
  assert.equal(dom.elements.tabbar.hidden, true); assert.equal(dom.elements.fab.hidden, true);

  // Local completion flags cannot widen the exemption to a product route.
  user.set({ welcomeSeen: true, onboarded: true, role: 'driver', phoneVerified: true });
  router.go('/boot-proof'); await flush();
  assert.equal(productLoads, name === 'off' ? 1 : 0);
  assert.ok(admissions.includes('/boot-proof'), 'product route still evaluates auth admission');
  assert.equal(location.hash, expected === 'ANONYMOUS' ? '#/onboarding' : '#/boot-proof');
  assert.equal(authLoads, expected === 'ANONYMOUS' ? 1 : 0);
  assert.equal(disposed, 1, 'leaving ScreenOps disposes its mounted instance exactly once');

  // Anonymous auth entry still bypasses legacy UX flags; demo keeps its welcome
  // guard, and pending/unknown still block all non-dev/docs loaders.
  user.set({ welcomeSeen: false });
  const blocked = ['SESSION_RECONCILING', 'SESSION_UNKNOWN'].includes(expected);
  const previousAuthLoads = authLoads;
  router.go('/welcome'); await flush();
  assert.equal(welcomeLoads, blocked ? 0 : 1);
  router.go('/onboarding'); await flush();
  assert.equal(authLoads - previousAuthLoads, expected === 'ANONYMOUS' ? 1 : 0);
  if (name === 'off') {
    assert.equal(location.hash, '#/welcome'); assert.equal(welcomeLoads, 2);
    user.set({ welcomeSeen: true });
    router.go('/onboarding'); await flush();
    assert.equal(authLoads, 1, 'demo onboarding remains reachable after welcome');
  }
  assert.equal(productLoads, name === 'off' ? 1 : 0);
  assert.equal(disposed, 1); assert.equal(dom.starts(), 1);
  pending.resolve({ user: null }); await reconciliation;
}

async function appDevDocsBootCase(name) {
  // Render the real ScreenOps module via app.js. ID-only parsing supplies its
  // DOM controls; this is behavior coverage, not a browser/layout assertion.
  const dom = installDOM({ parseIds: true });
  const router = await import('../public/src/router.js');
  const { user } = await import('../public/src/state.js');
  user.set({ welcomeSeen: true, onboarded: true, role: 'passenger', phoneVerified: true });
  const profileBefore = localStorage.getItem('bazardrive.user.v1');
  if (name !== 'no-bearer') localStorage.setItem('bazardrive.auth.v1',
    JSON.stringify({ base: fixtureBase, token: 'fixture-token', userId: 'user-a' }));
  const authBefore = localStorage.getItem('bazardrive.auth.v1');
  globalThis.__BD_API_BASE__ = name === 'off' ? '' : 'https://api.invalid';
  const hashEntry = name.startsWith('hash-');
  location.hash = hashEntry ? '#/boot-proof' : '#/ops/screens';
  let productLoads = 0, requests = 0;
  router.register('/boot-proof', () => { productLoads++; return new dom.Element(); });
  const first = deferred(), retry = deferred();
  globalThis.fetch = () => (++requests === 1 ? first : retry).promise;
  const errors = [], oldError = console.error, oldWarn = console.warn;
  console.error = (...args) => errors.push(args.join(' '));
  console.warn = (...args) => errors.push(args.join(' '));
  const opsLoads = () => dom.created.filter(el => el.className === 'screen screen--ops-screens').length;
  const mountedOps = () => {
    const view = dom.elements.app.children[0];
    assert.equal(view?.className, 'screen screen--ops-screens', 'actual ScreenOps must mount');
    assert.equal(dom.starts(), 1);
    assert.equal(dom.elements.tabbar.hidden, true); assert.equal(dom.elements.fab.hidden, true);
    return view;
  };
  await import('../public/src/app.js'); await flush();
  if (hashEntry) {
    assert.equal(dom.starts(), 0); assert.equal(productLoads, 0);
    assert.equal(dom.elements.app.children[0].dataset.authBootState, 'SESSION_RECONCILING');
    if (name === 'hash-unknown') {
      first.resolve(response({ code: 'SESSION_LOOKUP_FAILED', retryable: true }, 503)); await flush();
      assert.equal(dom.elements.app.children[0].dataset.authBootState, 'SESSION_UNKNOWN');
    }
    // Browser hash navigation must work without a direct router.start()/go().
    location.hash = '#/ops/screens'; await flush();
  }
  assert.equal(opsLoads(), 1, 'app startup must execute the actual ScreenOps loader once');
  const initialView = mountedOps();
  assert.equal(requests, ['off', 'no-bearer'].includes(name) ? 0 : 1);
  assert.equal(productLoads, 0);

  if (!['off', 'no-bearer', 'leave-pending', 'hash-unknown'].includes(name)) {
    if (name === 'network') first.reject(new TypeError('fixture offline'));
    else if (['503', 'leave-unknown'].includes(name))
      first.resolve(response({ code: 'SESSION_LOOKUP_FAILED', retryable: true }, 503));
    else if (name === 'malformed') first.resolve(response({ user: {} }));
    else first.resolve(response({ user: name === 'user-null' ? null : userDTO() }));
    await flush();
  }
  assert.equal(mountedOps(), initialView, 'session result must not replace or remount ScreenOps');
  assert.equal(location.hash, '#/ops/screens', 'session result must not navigate away');
  assert.equal(opsLoads(), 1);

  let disposed = 0;
  if (name.startsWith('leave-')) {
    // Keep the real ScreenOps loader; add a disposer spy to its next instance
    // to verify app orchestration cooperates with the router lifecycle seam.
    const { default: opsScreens } = await import('../public/src/screens/ops_screens.js');
    router.register('/ops/screens', () => ({ view: opsScreens(), dispose: () => disposed++ }));
    router.go('/ops/screens'); await flush(); mountedOps();
  }
  router.go('/boot-proof'); await flush();
  const blocked = ['503', 'network', 'malformed', 'leave-pending', 'leave-unknown', 'hash-unknown'].includes(name);
  const anonymous = ['no-bearer', 'user-null'].includes(name);
  assert.equal(productLoads, blocked || anonymous ? 0 : 1);
  if (blocked) {
    const phase = name === 'leave-pending' ? 'SESSION_RECONCILING' : 'SESSION_UNKNOWN';
    assert.equal(dom.elements.app.children[0].dataset.authBootState, phase);
    assert.equal(dom.elements.tabbar.hidden, true); assert.equal(dom.elements.fab.hidden, true);
  } else if (anonymous) {
    assert.equal(location.hash, '#/onboarding');
  }
  if (name.startsWith('leave-')) {
    assert.equal(disposed, 1, 'actual navigation disposes the ScreenOps instance once');
    if (name === 'leave-unknown') {
      document.getElementById('auth-boot-retry').click(); await flush();
      assert.equal(requests, 2); assert.equal(productLoads, 0);
      assert.equal(dom.elements.app.children[0].dataset.authBootState, 'SESSION_RECONCILING');
      retry.resolve(response({ user: userDTO() }));
    } else first.resolve(response({ user: userDTO() }));
    await flush();
    assert.equal(productLoads, 1, 'settlement resumes the blocked product route without a second start');
    assert.equal(disposed, 1);
    assert.equal(location.hash, '#/boot-proof');
  }
  assert.equal(dom.starts(), 1);
  assert.equal(localStorage.getItem('bazardrive.auth.v1'), authBefore);
  if (name === 'user-null') {
    assert.equal(user.get().onboarded, false);
    const auth = await import('../public/src/auth_token.js');
    assert.equal(auth.getAuthToken(), null); assert.equal(auth.getAuthUserId(), null);
    assert.equal(sessionStorage.getItem(rejectionMarkerKey), '1');
  }
  assert.equal(localStorage.getItem('bazardrive.user.v1'), profileBefore);
  assert.deepEqual(errors, []);
  console.error = oldError; console.warn = oldWarn;
}

async function guestPublicCase(name) {
  const dom = installDOM({ parseMarkup: true });
  const router = await import('../public/src/router.js');
  const { user } = await import('../public/src/state.js');
  const { setSmokeRole } = await import('../public/src/smoke_role.js');
  const negativeRole = name.startsWith('role-');
  const role = negativeRole ? (name === 'role-null' ? null : name.slice(5)) : 'guest';
  user.set({ welcomeSeen: true, onboarded: true, phoneVerified: true, role });
  const originalProjection = user.get();
  const originalProfile = localStorage.getItem('bazardrive.user.v1');
  const rejectedBearer = ['user-null', 'user-null-foreign'].includes(name);
  const foreignRejected = name === 'user-null-foreign';
  const foreignAuth = JSON.stringify({ token: 'foreign-token', userId: 'foreign-user', phone: null });
  const foreignProfile = JSON.stringify({ ...originalProjection, role: 'driver', firstName: 'Foreign driver' });
  const off = name === 'off';
  const pending = name === 'reconciling', unknown = name === 'unknown';
  const guestReadOnly = !off && !pending && !unknown && name !== 'authenticated' && !negativeRole;
  globalThis.__BD_API_BASE__ = off ? '' : 'https://api.invalid';
  const hasBearer = rejectedBearer || ['authenticated', 'reconciling', 'unknown'].includes(name);
  if (hasBearer) localStorage.setItem('bazardrive.auth.v1',
    JSON.stringify({ base: fixtureBase, token: 'fixture-token', userId: 'user-a' }));
  const authBefore = localStorage.getItem('bazardrive.auth.v1');
  const session = deferred(), requests = [];
  const order = { id: 'guest-order', status: 'CREATED', pickup: { label: 'A' },
    dropoff: { label: 'B' }, estimatedPrice: 250, comment: 'Guest read fixture' };
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    if (url.endsWith('/auth/session')) return session.promise;
    assert.equal(url, 'https://api.invalid/api/v1/orders', 'no private read endpoint');
    assert.equal(options.method, 'GET', 'Guest never performs a server mutation');
    return response({ items: [order] });
  };
  const errors = [], oldError = console.error, oldWarn = console.warn;
  console.error = (...args) => errors.push(args.join(' '));
  console.warn = (...args) => errors.push(args.join(' '));
  // Real app starts on real ScreenOps even before session settlement. Every
  // subsequent public navigation uses the app's installed admission callback.
  location.hash = '#/ops/screens';
  await import('../public/src/app.js'); await flush();
  assert.equal(dom.elements.app.children[0].className, 'screen screen--ops-screens');
  if (hasBearer && !pending) {
    const reply = unknown ? response({ code: 'SESSION_LOOKUP_FAILED' }, 503)
      : response({ user: name === 'authenticated' ? userDTO() : null });
    if (foreignRejected) {
      const rawSet = sessionStorage.setItem;
      sessionStorage.setItem = (key, value) => {
        if (key === rejectionMarkerKey) {
          localStorage.setItem('bazardrive.auth.v1', foreignAuth);
          localStorage.setItem('bazardrive.user.v1', foreignProfile);
        }
        rawSet(key, value);
      };
    }
    session.resolve(reply);
    await flush();
    if (rejectedBearer) {
      const { getAuthToken } = await import('../public/src/auth_token.js');
      assert.equal(getAuthToken(), null, 'Guest cannot attach the rejected or foreign bearer');
      assert.deepEqual(user.get(), originalProjection, 'explicit Guest projection survives rejection unchanged');
      assert.equal(localStorage.getItem('bazardrive.auth.v1'), foreignRejected ? foreignAuth : authBefore);
      assert.equal(localStorage.getItem('bazardrive.user.v1'), foreignRejected ? foreignProfile : originalProfile);
    }
  }
  const loads = new Map();
  // Module naming exceptions, not a second public-route allowlist. Every route
  // comes from router's immutable inventory; loaders call the actual screens.
  for (const path of router.GUEST_PUBLIC_ROUTES) {
    const moduleName = path === '/post' ? 'post_detail' : path.slice(1).replaceAll('-', '_');
    const screen = (await import('../public/src/screens/' + moduleName + '.js')).default;
    loads.set(path, 0);
    router.register(path, context => { loads.set(path, loads.get(path) + 1); return screen(context); });
  }
  let protectedLoads = 0;
  const protectedDestinations = ['/new', '/respond', '/chat', '/route-picker', '/route-preview',
    '/order-map-draft', '/driver-map', '/order/guest-order', '/receipt', '/settings', '/inbox'];
  for (const path of protectedDestinations) router.register(path, () => {
    protectedLoads++; return new dom.Element('article');
  });
  const postId = off ? 'trip-1' : order.id;
  const navigate = async path => {
    router.go(path); await flush(); await new Promise(resolve => setImmediate(resolve));
    return dom.elements.app.children[0];
  };
  const screenNode = selector => {
    const node = dom.elements.app.querySelector(selector);
    assert.ok(node, 'actual rendered control exists: ' + selector); return node;
  };
  if (guestReadOnly) setSmokeRole('driver'); // retained preview must not grant authority
  for (const path of router.GUEST_PUBLIC_ROUTES) {
    const url = path === '/post' ? path + '?id=' + postId : path;
    const before = loads.get(path);
    const view = await navigate(url);
    const allowed = guestReadOnly || off || name === 'authenticated';
    assert.equal(loads.get(path) - before, allowed ? 1 : 0, name + ' admission: ' + path);
    if (allowed) {
      assert.ok(view, 'mounted screen: ' + url + ' / ' + errors.join('; ')); assert.equal(location.hash, '#' + url);
    } else if (negativeRole) assert.equal(location.hash, '#/onboarding');
    else assert.equal(view.dataset.authBootState, pending ? 'SESSION_RECONCILING' : 'SESSION_UNKNOWN');
  }

  if (foreignRejected) {
    await navigate('/profile');
    assert.equal(dom.elements.app.querySelectorAll('.pf-guest-card').length, 1);
    for (const destination of protectedDestinations) {
      await navigate(destination);
      assert.equal(location.hash, '#/onboarding', 'foreign-detached Guest cannot enter protected routes');
    }
    assert.equal(protectedLoads, 0);
    assert.equal(localStorage.getItem('bazardrive.auth.v1'), foreignAuth);
    assert.equal(localStorage.getItem('bazardrive.user.v1'), foreignProfile);
    assert.equal(user.get().role, 'guest');
    assert.ok(requests.every(r => r.options.method === 'GET'), 'no server mutation');
    assert.ok(requests.every(r => r.options.headers.Authorization !== 'Bearer foreign-token'), 'no foreign actor adoption');
    assert.equal(requests.filter(r => r.url.endsWith('/auth/session')).length, 1);
    assert.deepEqual(errors, []);
    console.error = oldError; console.warn = oldWarn;
    return;
  }
  if (guestReadOnly) {
    // Real onboarding Guest choice must terminate at Feed, including retained
    // local completion flags. No token cleanup/OTP lifecycle is introduced.
    user.set({ role: null });
    await navigate('/onboarding');
    screenNode('[data-role="guest"]').click();
    screenNode('#ob-next').click(); await flush();
    assert.equal(user.get().role, 'guest'); assert.equal(location.hash, '#/feed');
    // #1125 R1 — the live order feed is for signed-in viewers (GET /orders → 401): a Guest
    // gets the sign-in prompt, never the order and never a doomed /orders read.
    assert.ok(screenNode('.feed-signin'), 'Guest feed shows the sign-in prompt');
    assert.equal(screenNode('.feed-list').innerHTML.includes('guest-order'), false);
    assert.equal(screenNode('.feed-chip-row').hidden, true, 'no filters before sign-in');
    assert.equal(dom.elements.tabbar.hidden, false);
    screenNode('#feed-signin').click(); await flush();
    assert.equal(location.hash, '#/onboarding', '«Войти» opens sign-in');

    for (const query of ['', '?role=driver', '?role=passenger', '?smokeRole=passenger']) {
      await navigate('/profile' + query);
      assert.equal(dom.elements.app.querySelectorAll('.pf-guest-card').length, 1);
      assert.equal(dom.elements.app.querySelector('#pfp-settings-btn'), null);
      assert.equal(dom.elements.app.querySelector('#pf2-act-role-switch'), null);
      screenNode('#pf-onboard').click(); await flush();
      assert.equal(location.hash, '#/onboarding');
    }
    await navigate('/feed');
    const feed = dom.elements.app.children[0];
    const list = screenNode('.feed-list');
    assert.equal(list.querySelector('[data-action="accept-order"]'), null);
    // Even an injected accept event cannot reach a mutation through old driver data.
    const storesBefore = localStorage.getItem('bazardrive.ride_orders.v1');
    const forged = new dom.Element('button');
    forged.setAttribute('data-action', 'accept-order'); forged.setAttribute('data-post-id', postId);
    list.appendChild(forged); forged.click(); await flush();
    assert.equal(localStorage.getItem('bazardrive.ride_orders.v1'), storesBefore);
    assert.equal(location.hash, '#/feed');
    // A shared /post link gets the same sign-in prompt instead of the order (#1125 R1).
    const detail = await navigate('/post?id=' + postId);
    assert.ok(screenNode('#pd-signin'), 'Guest post detail shows the sign-in prompt');
    assert.equal(detail.innerHTML.includes('post-detail__card'), false);
    assert.equal(/href="tel:/.test(detail.innerHTML), false);
    assert.equal(detail.querySelector('#pd-respond'), null);
    screenNode('#pd-signin').click(); await flush();
    assert.equal(location.hash, '#/onboarding');
    await navigate('/post?id=' + postId);
    screenNode('#pd-back').click(); await flush();
    assert.equal(location.hash, '#/feed');
    assert.equal(dom.elements.app.querySelector('.feed-btn-new'), null, 'feed has no duplicate creation button');
    assert.equal(dom.elements.fab.hidden, false, 'the shell creation CTA remains available');
    dom.elements.fab.click(); await flush();
    assert.equal(location.hash, '#/onboarding');
    // No card is rendered for a Guest, so exercise the real delegated respond and chat
    // handlers with injected controls: both still end at sign-in.
    await navigate('/feed');
    const respond = new dom.Element('button');
    respond.setAttribute('data-action', 'respond'); respond.setAttribute('data-post-id', postId);
    screenNode('.feed-list').appendChild(respond); respond.click(); await flush();
    assert.equal(location.hash, '#/onboarding');
    await navigate('/feed');
    const chat = new dom.Element('button');
    chat.setAttribute('data-action', 'chat'); chat.setAttribute('data-post-id', postId);
    screenNode('.feed-list').appendChild(chat); chat.click(); await flush();
    assert.equal(location.hash, '#/onboarding');
    // Each protected deep link remains blocked from BOTH public entry surfaces.
    for (const source of ['/feed', '/post?id=' + postId]) {
      for (const destination of protectedDestinations) {
        await navigate(source); await navigate(destination);
        assert.equal(location.hash, '#/onboarding', source + ' -> ' + destination);
      }
    }
    assert.equal(protectedLoads, 0);
    // Real app tabbar ignores the retained driver preview for Guest Map entry.
    await navigate('/feed');
    const tab = new dom.Element('button'); tab.setAttribute('data-route', '/map');
    dom.elements.tabbar.appendChild(tab); tab.click(); await flush();
    assert.equal(location.hash, '#/map');
    await navigate('/map?state=permission');
    screenNode('[data-action="my-location"]').click(); await flush();
    assert.equal(location.hash, '#/location-permission');
    screenNode('[data-action="allow"]').click(); await flush();
    assert.equal(location.hash, '#/map?state=default');
    await navigate('/location-permission');
    screenNode('[data-action="manual"]').click(); await flush();
    assert.equal(location.hash, '#/onboarding');
    await navigate('/map');
    screenNode('[data-action="route"]').click(); await flush();
    assert.equal(location.hash, '#/onboarding');
    await navigate('/rules');
    const search = screenNode('#rules-search'); search.value = 'unmatched-guest-fixture';
    for (const listener of search.handlers.input) listener({ target: search });
    assert.ok(screenNode('#rules-list').innerHTML.includes('Ничего не найдено'));
    screenNode('[data-rules-reset]').click();
    assert.equal(search.value, ''); assert.equal(location.hash, '#/rules');
    assert.equal(protectedLoads, 0);
    assert.equal(requests.filter(r => r.url.endsWith('/orders')).length, 0, 'a Guest never reads /orders');
    assert.ok(feed !== dom.elements.app.children[0]);
  } else if (off || name === 'authenticated') {
    const detail = await navigate('/post?id=' + postId);
    if (off) {
      assert.ok(/href="tel:/.test(detail.innerHTML), 'existing onboarded demo contact remains');
    } else {
      assert.equal(detail.innerHTML.includes('post-detail__contact'), false,
        'authenticated backend canonical order without phone has no contact block');
      assert.equal(/href="tel:/.test(detail.innerHTML), false,
        'authenticated backend canonical order without phone has no dialable contact');
    }
    assert.ok(detail.querySelector('#pd-respond'));
    await navigate('/new'); assert.equal(protectedLoads, 1);
  }
  await navigate('/ops/screens');
  assert.equal(dom.elements.app.children[0].className, 'screen screen--ops-screens');
  assert.equal(dom.starts(), 1);
  assert.equal(localStorage.getItem('bazardrive.auth.v1'), rejectedBearer ? authBefore : guestReadOnly ? null : authBefore,
    'Guest detaches rejected auth; non-rejected explicit Guest retains its existing cleanup');
  assert.equal(localStorage.getItem('bazardrive.user.v1'), guestReadOnly ? localStorage.getItem('bazardrive.user.v1') : originalProfile,
    'non-Guest paths preserve the profile cache');
  assert.equal(requests.filter(r => r.url.endsWith('/auth/session')).length, hasBearer ? 1 : 0);
  if (pending) { session.resolve(response({ user: null })); await flush(); }
  assert.deepEqual(errors, []);
  console.error = oldError; console.warn = oldWarn;
}

// Real app/router, synthetic transport. Each case runs in a fresh process/tab.
const nameDraftKey = 'bazardrive.profile_name_draft.v1';
async function nameFormFixture(role, { wizard = false, legacy = false } = {}) {
  const dom = installDOM({ parseMarkup: true });
  const { user, readNameDraft } = await import('../public/src/state.js');
  const auth = await import('../public/src/auth_token.js');
  const router = await import('../public/src/router.js');
  const phone = '+79990000001';
  user.set({ welcomeSeen: true, onboarded: !wizard, role, phone, phoneVerified: !wizard, firstName: 'Unrelated cache' });
  let generation = 0;
  let stored = legacy ? { firstName: null, lastName: null, displayName: 'Старый <псевдоним>' }
    : { firstName: 'Марина', lastName: null, displayName: 'Марина' };
  const writes = [];
  const node = id => document.getElementById(id);
  const input = (id, value) => {
    const field = node(id); assert.ok(field, id); field.value = value;
    for (const fn of field.handlers.input) fn({ target: field });
  };
  const click = async id => { assert.ok(node(id), id); node(id).click(); await flush(); };
  const token = () => 'name-fixture-' + generation;
  const session = () => ({ ...userDTO(fixture.account), sessionId: 'name-session-' + generation, activeRole: role, profileName: stored });
  const fixture = { auth, dom, user, router, phone, writes, node, input, click, readNameDraft,
    account: 'a', refuse: null, confirm: null, denyOtp: false };
  if (!wizard) localStorage.setItem(auth.AUTH_STORAGE_KEY, JSON.stringify({ base: fixtureBase, token: token(), userId: 'a', phone }));
  globalThis.__BD_API_BASE__ = 'https://api.invalid';
  location.hash = wizard ? '#/onboarding?step=phone' : '#/onboarding?step=name';
  globalThis.fetch = async (url, options) => {
    if (url.endsWith('/otp/request')) return response({ ok: true, codeLength: 4 });
    if (url.endsWith('/otp/verify')) {
      if (fixture.denyOtp) return response({ code: 'OTP_INVALID' }, 401);
      generation++;
      return response({ token: token(), user: { ...session(), roles: [role] } });
    }
    assert.equal(options.headers.Authorization, 'Bearer ' + token());
    if (url.endsWith('/auth/session')) return fixture.confirm ? fixture.confirm(session()) : response({ user: session() });
    assert.ok(url.endsWith('/auth/session/profile-name'), url);
    const payload = JSON.parse(options.body);
    assert.deepEqual(Object.keys(payload).sort(), ['firstName', 'lastName']);
    writes.push({ ...payload, generation });
    if (fixture.refuse) return fixture.refuse();
    const firstName = payload.firstName.trim(), lastName = payload.lastName.trim() || null;
    stored = { firstName, lastName, displayName: [firstName, lastName].filter(Boolean).join(' ') };
    return response({ userId: fixture.account, sessionId: session().sessionId, profileName: stored });
  };
  await import('../public/src/app.js'); await flush();
  router.setScreenChromeMount(null); // the unrelated driver ride strip polls while a product screen is mounted
  for (const path of ['/profile', '/feed']) router.register(path, () => new dom.Element('article'));
  fixture.login = async () => {
    input('ob-phone-input', phone.slice(-10)); await click('ob-next');
    assert.equal(node('ob-otp-input').getAttribute('maxlength'), '4');
    assert.equal(node('ob-otp-input').getAttribute('aria-label'), 'Код подтверждения из 4 цифр');
    input('ob-otp-input', '1234'); await click('ob-next');
    assert.ok(node('ob-firstname'), 'fresh OTP + session read opens the name step');
  };
  fixture.finish = async () => {
    if (role === 'driver') { await click('ob-next'); await click('ob-skip'); } // car, documents
    await click('ob-finish');
    assert.equal(user.get().onboarded, true);
    assert.equal(user.get().role, role); assert.equal(user.get().phone, phone);
    assert.equal(location.hash, role === 'driver' ? '#/profile' : '#/feed');
  };
  if (wizard) await fixture.login();
  assert.equal(writes.length, 0, 'loading or login never uploads a name');
  return fixture;
}

// R2-T01..T10/T20/T21: use actual navigation/OTP/GET/PUT; no database or SMS.
async function recoveryBoundaryCase(scenario, role) {
  const f = await nameFormFixture(role);
  const keys = ['bazardrive.favorite_routes.v1', 'bazardrive.order_form.v1', 'bazardrive.draft.v2', 'bazardrive.ride_history.v1'];
  const records = [JSON.stringify([{ id: 'fav-A', role, pickup: 'А', dropoff: 'Б', customLabel: 'Избранное А' }]),
    '{"mode":"now","price":150,"comment":"order-A"}', JSON.stringify({ role, type: 'trip', from: 'А', to: 'Б', comment: 'publication-A' }),
    '[{"tripId":"ride-A"}]'];
  keys.forEach((key, i) => localStorage.setItem(key, records[i]));
  f.user.set({ vehicleMake: 'Fixture A', vehicleModel: 'Model A', driverDocuments: {
    driverLicense: { status: 'uploaded' }, taxiOsago: { status: 'review_required' }, taxiRegistry: { status: 'uploaded' },
  } });
  const { appendGarageVehicle } = await import('../public/src/state.js');
  const { loadFavoriteRoutes } = await import('../public/src/favorite_routes.js');
  appendGarageVehicle({ model: 'Garage A', color: 'Grey', plate: 'TEST' }, { makeActive: true });
  const profile = localStorage.getItem('bazardrive.user.v1');
  const unchanged = () => {
    assert.deepEqual(keys.map(key => localStorage.getItem(key)), records, 'unrelated owner stores must survive');
    assert.equal(localStorage.getItem('bazardrive.user.v1'), profile, 'whole completed profile including documents and garage');
  };
  const rejected = deferred();
  const sentToken = f.auth.getAuthToken();
  f.refuse = () => rejected.promise;
  f.input('ob-firstname', 'Новое'); await f.click('ob-next');
  if (scenario.startsWith('late-')) {
    f.router.go('/feed'); await flush(); assert.equal(f.node('ob-firstname'), null);
    if (scenario === 'late-backend') {
      globalThis.__BD_API_BASE__ = 'https://other.invalid';
      const { getSessionToken } = await import('../public/src/api_config.js');
      assert.equal(getSessionToken(), null, 'do not transmit the original credential to this backend');
    }
    if (scenario === 'late-renewed') {
      f.router.go('/onboarding?step=phone'); await flush();
      f.input('ob-phone-input', f.phone.slice(-10)); await f.click('ob-next');
      f.input('ob-otp-input', '1234'); await f.click('ob-next');
    }
    const newRoute = location.hash, newToken = f.auth.getAuthToken();
    if (scenario === 'late-renewed') assert.notEqual(newToken, sentToken, 'fresh OTP installed a different credential');
    rejected.resolve(response({}, 401)); await flush();
    if (scenario === 'late-current') {
      assert.equal(f.auth.getAuthToken(), null, 'T08: a disposed form cannot keep an expired session authorized');
      assert.notEqual(location.hash, '#/feed'); assert.equal(f.user.get().onboarded, false);
    } else {
      assert.equal(f.auth.getAuthToken(), newToken); assert.equal(location.hash, newRoute);
    }
    assert.equal(f.writes.length, 1);
    return;
  }
  rejected.resolve(response({}, 401)); await flush();
  assert.equal(f.auth.getAuthToken(), null); assert.equal(f.user.get().vehicleMake, null);
  if (scenario === 'protected') {
    assert.deepEqual(loadFavoriteRoutes(), []);
    f.user.set({ welcomeSeen: true }); // a temporary login screen must not persist its blank projection
  }
  assert.equal(f.node('ob-finish'), null); unchanged();
  if (scenario === 'foreign' || scenario === 'cleanup-retry') f.account = 'b';
  if (scenario === 'other-backend') globalThis.__BD_API_BASE__ = 'https://other.invalid';
  f.denyOtp = scenario === 'denied';
  f.input('ob-phone-input', f.phone.slice(-10)); await f.click('ob-next');
  const proof = deferred();
  let serverUser;
  f.confirm = u => { serverUser = u; return proof.promise; };
  f.input('ob-otp-input', '1234'); await f.click('ob-next');
  unchanged(); // the candidate, even if it names B, is NOT the confirming GET
  assert.equal(f.user.get().onboarded, false);
  assert.equal(f.node('ob-firstname'), null);
  if (scenario === 'denied') {
    assert.equal(serverUser, undefined); assert.equal(f.auth.getAuthToken(), null);
    assert.equal(JSON.parse(sessionStorage.getItem(nameDraftKey)).firstName, 'Новое');
    assert.equal(f.readNameDraft('a'), null); return;
  }
  assert.ok(serverUser);
  if (scenario === 'mismatch') {
    proof.resolve(response({ user: { ...serverUser, userId: 'not-the-OTP-owner' } })); await flush();
    unchanged(); assert.deepEqual(loadFavoriteRoutes(), []);
    assert.equal(f.user.get().onboarded, false); assert.equal(f.node('ob-firstname'), null); return;
  }
  if (scenario === 'protected') {
    let mounts = 0;
    f.router.register('/new', () => { mounts++; return new f.dom.Element('article'); });
    f.router.go('/new'); await flush();
    assert.equal(mounts, 0); assert.equal(f.readNameDraft('a'), null);
    assert.deepEqual(loadFavoriteRoutes(), []); unchanged();
    proof.resolve(response({}, 503)); await flush(); assert.equal(mounts, 0); return;
  }
  if (scenario === 'unavailable') {
    proof.resolve(response({ code: 'UNAVAILABLE' }, 503)); await flush(); unchanged();
    assert.equal(f.user.get().onboarded, false); assert.equal(f.node('ob-firstname'), null);
    f.confirm = null; await f.click('ob-next');
    assert.equal(f.node('ob-firstname').value, 'Новое'); assert.equal(f.user.get().onboarded, true);
    assert.equal(f.writes.length, 1, 're-confirmation does not upload the draft');
    unchanged();
    return;
  }
  const remove = localStorage.removeItem;
  if (scenario === 'cleanup-retry') localStorage.removeItem = key => { if (key !== keys[0]) remove(key); };
  proof.resolve(response({ user: serverUser })); await flush();
  if (scenario === 'cleanup-retry') {
    assert.equal(localStorage.getItem(keys[0]), records[0], 'injected incomplete cleanup');
    assert.deepEqual(loadFavoriteRoutes(), []);
    assert.equal(f.user.get().onboarded, false); assert.equal(f.node('ob-firstname'), null);
    assert.equal(JSON.parse(localStorage.getItem(f.auth.DATA_OWNER_KEY)).userId, 'a', 'failed purge cannot relabel residue');
    localStorage.removeItem = remove;
    f.confirm = null; await f.click('ob-next');
  }
  if (['foreign', 'other-backend', 'cleanup-retry'].includes(scenario)) {
    for (const key of keys) assert.equal(localStorage.getItem(key), null);
    assert.notEqual(f.user.get().vehicleMake, 'Fixture A');
    assert.equal(f.readNameDraft(f.account), null); assert.equal(sessionStorage.getItem(nameDraftKey), null);
    assert.equal(f.user.get().onboarded, false); return;
  }
  unchanged();
  assert.equal(f.user.get().onboarded, true);
  assert.equal(loadFavoriteRoutes()[0].id, 'fav-A');
  assert.equal(f.user.get().driverGarage.vehicles[0].model, 'Garage A');
  assert.equal(f.node('ob-firstname').value, 'Новое');
  f.refuse = null; await f.click('ob-next');
  assert.equal(location.hash, '#/profile', 'existing profile does not repeat full onboarding');
  assert.equal(f.user.get().displayName, 'Новое'); unchanged();
}

// Replay exactly the two possible receiving-tab payloads against a real
// logout + fresh OTP/GET. The Edge test independently freezes an actual tab.
async function delayedDraftCase() {
  const f = await nameFormFixture('passenger');
  f.input('ob-firstname', 'До выхода');
  const before = sessionStorage.getItem(nameDraftKey);
  assert.ok(before);
  const { performLocalLogout } = await import('../public/src/mock_auth.js');
  assert.equal(performLocalLogout({ navigate: () => false }), true);
  f.router.go('/onboarding?step=phone'); await flush(); await f.login();
  f.input('ob-firstname', 'После входа');
  const after = sessionStorage.getItem(nameDraftKey);
  assert.ok(after);
  for (const [tabDraft, wanted] of [[before, null], [after, after]]) {
    sessionStorage.setItem(nameDraftKey, tabDraft);
    for (let delivery = 0; delivery < 2; delivery++) {
      f.dom.storageEvent({ key: f.auth.AUTH_STORAGE_KEY, newValue: null });
      await flush();
      assert.equal(sessionStorage.getItem(nameDraftKey), wanted, 'physical key after delayed/duplicate logout');
    }
  }
  assert.notEqual(JSON.parse(before).generation, JSON.parse(after).generation);
  assert.deepEqual(Object.keys(JSON.parse(localStorage.getItem(f.auth.DATA_OWNER_KEY))).sort(),
    ['base', 'generation', 'legacyDraft', 'userId'], 'generation record contains no credential/OTP');
}

async function profileNameCase(scenario, role = 'passenger') {
  const f = await nameFormFixture(role, { legacy: scenario === 'legacy' });
  const first = f.node('ob-firstname'), last = f.node('ob-lastname');
  if (scenario === 'legacy') {
    assert.equal(first.value, ''); assert.equal(last.value, '');
    assert.ok(f.dom.elements.app.children[0].innerHTML.includes('Текущее имя: Старый &lt;псевдоним&gt;'));
    f.input('ob-firstname', 'Правка'); f.input('ob-firstname', ''); // edited back to unchanged
    await f.click('ob-next');
    assert.equal(location.hash, '#/profile'); assert.equal(f.writes.length, 0);
    assert.equal(f.user.get().displayName, 'Старый <псевдоним>');
    f.router.go('/onboarding?step=name'); await flush();
    f.input('ob-lastname', 'Фамилия'); await f.click('ob-next');
    assert.match(f.node('ob-err').textContent, /Введите имя/); assert.equal(f.writes.length, 0);
    f.input('ob-firstname', 'Новое'); await f.click('ob-next');
    assert.equal(f.user.get().displayName, 'Новое Фамилия'); assert.equal(f.writes.length, 1);
    return;
  }
  if (scenario === 'autofill') {
    last.value = 'Из браузера';
    f.input('ob-firstname', 'Введено');
    assert.equal(f.readNameDraft('a').lastName, '', 'the other silently filled field is not an edit');
    await f.click('ob-next'); assert.equal(f.writes.length, 0);
    assert.equal(f.node('ob-next').textContent, 'Сохранить');
    assert.equal(f.node('ob-skip').textContent, 'Оставить без изменений');
    await f.click('ob-skip');
    assert.equal(f.user.get().displayName, 'Марина'); assert.equal(f.writes.length, 0);
    assert.equal(location.hash, '#/profile');
    return;
  }
  assert.equal(first.value, 'Марина');
  f.input('ob-firstname', 'Мария');
  const pending = deferred();
  f.refuse = () => pending.promise;
  const button = f.node('ob-next');
  button.click(); button.click(); await flush();
  assert.equal(f.writes.length, 1, 'one in-flight write');
  assert.equal(f.user.get().firstName, 'Марина');
  assert.equal(f.readNameDraft('a').firstName, 'Мария');
  assert.equal(f.readNameDraft('b'), null);
  if (scenario === 'late-account-change') {
    const newAuth = JSON.stringify({ token: 'fixture-b', userId: 'b' });
    localStorage.setItem(f.auth.AUTH_STORAGE_KEY, newAuth);
    f.dom.storageEvent({ key: f.auth.AUTH_STORAGE_KEY, newValue: newAuth });
    await flush();
    assert.notEqual(f.node('ob-firstname'), first);
    assert.equal(sessionStorage.getItem(nameDraftKey), null, 'physical deletion in the receiving tab');
    pending.resolve(response({ code: 'UNAUTHENTICATED' }, 401)); await flush();
    assert.equal(localStorage.getItem(f.auth.AUTH_STORAGE_KEY), newAuth, 'late 401 must not detach replacement');
    assert.equal(f.user.get().firstName, null);
    return;
  }
  if (scenario === 'late-backend-change') {
    globalThis.__BD_API_BASE__ = 'https://other.invalid';
    assert.equal(f.readNameDraft('a'), null);
    const before = sessionStorage.getItem(nameDraftKey);
    pending.resolve(response({ userId: 'a', sessionId: 'name-session-0',
      profileName: { firstName: 'Мария', lastName: null, displayName: 'Мария' } })); await flush();
    assert.equal(f.user.get().firstName, null); assert.equal(sessionStorage.getItem(nameDraftKey), before);
    button.click(); await flush(); assert.equal(f.writes.length, 1, 'no PUT to the other backend');
    return;
  }
  if (scenario === 'network') pending.reject(Error('offline'));
  if (scenario === 'wrong-owner' || scenario === 'wrong-name') {
    const name = scenario === 'wrong-name' ? 'Не то имя' : 'Мария';
    pending.resolve(response({ userId: scenario === 'wrong-owner' ? 'b' : 'a', sessionId: 'name-session-0',
      profileName: { firstName: name, lastName: null, displayName: name } }));
  }
  const refusals = { expired: 401, forbidden: 403, unsupported: 404, format: 400, large: 413, unavailable: 503 };
  if (scenario in refusals) pending.resolve(response({ code: scenario === 'forbidden' ? 'PHONE_NOT_VERIFIED' : 'REFUSED' }, refusals[scenario]));
  await flush();
  if (scenario === 'expired') {
    assert.ok(f.node('ob-phone-input')); assert.equal(f.node('ob-skip'), null);
    assert.equal(f.auth.getAuthToken(), null); assert.equal(f.user.get().firstName, null);
    assert.match(f.node('ob-err').textContent, /Сессия истекла/);
    assert.equal(JSON.parse(sessionStorage.getItem(nameDraftKey)).firstName, 'Мария');
    assert.equal(f.readNameDraft('a'), null);
    f.refuse = null; await f.login(); assert.equal(f.node('ob-firstname').value, 'Мария');
    await f.click('ob-next'); assert.equal(location.hash, '#/profile');
    assert.equal(f.user.get().firstName, 'Мария'); return;
  }
  const message = { network: /по сети/, 'wrong-owner': /корректное подтверждение/, 'wrong-name': /корректное подтверждение/,
    forbidden: /подтверждённый телефон/, unsupported: /версия сервера/, format: /формат/, large: /КиБ/, unavailable: /временно недоступен/ };
  assert.match(f.node('ob-err').textContent, message[scenario]);
  assert.equal(f.node('ob-firstname'), first); assert.equal(first.value, 'Мария');
  assert.equal(f.user.get().firstName, 'Марина'); assert.equal(f.readNameDraft('a').firstName, 'Мария');
  assert.ok(f.auth.getAuthToken());
  if (scenario === 'forbidden' || scenario === 'unsupported') {
    f.input('ob-lastname', 'Тест'); assert.ok(button.disabled); button.click();
    await f.click('ob-skip'); assert.equal(f.writes.length, 1); assert.equal(location.hash, '#/profile'); return;
  }
  if (scenario === 'format' || scenario === 'large') {
    assert.ok(button.disabled); button.click(); assert.equal(f.writes.length, 1);
    f.input('ob-firstname', 'Мария Тест');
  }
  assert.equal(button.disabled, false);
  f.refuse = null; await f.click('ob-next');
  assert.equal(f.writes.length, 2); assert.equal(location.hash, '#/profile');
  assert.equal(f.user.get().firstName, f.writes[1].firstName);
  assert.equal(sessionStorage.getItem(nameDraftKey), null); assert.equal(f.user.get().role, role);
  assert.equal(f.user.get().phone, f.phone);
}

async function nameWizardCase(scenario, role) {
  const f = await nameFormFixture(role, { wizard: true });
  if (scenario === 'expired') {
    const oldSkip = f.node('ob-skip');
    f.input('ob-firstname', 'Новый');
    // HTTP status is authoritative even when the response body is lost in transit.
    f.refuse = () => ({ ok: false, status: 401, text: async () => { throw Error('truncated'); } });
    await f.click('ob-next');
    oldSkip.click(); await flush();
    assert.ok(f.node('ob-phone-input')); assert.equal(f.node('ob-skip'), null); assert.equal(f.node('ob-finish'), null);
    assert.equal(f.user.get().onboarded, false); assert.equal(f.auth.getAuthToken(), null);
    assert.equal(f.user.get().firstName, null); assert.equal(f.readNameDraft('a'), null);
    assert.equal(JSON.parse(sessionStorage.getItem(nameDraftKey)).firstName, 'Новый');
    f.refuse = null; await f.login();
    assert.equal(f.node('ob-firstname').value, 'Новый'); assert.equal(f.user.get().firstName, 'Марина');
    assert.equal(f.writes.length, 1, 'recovery does not send the draft');
    await f.click('ob-next'); assert.deepEqual(f.writes.map(w => w.generation), [1, 2]); await f.finish();
    assert.equal(f.user.get().firstName, 'Новый');
  } else {
    const first = f.node('ob-firstname'), last = f.node('ob-lastname');
    first.value = 'Подстановка'; last.value = 'Фамилия'; // browser fill with NO input event
    await f.click('ob-next');
    assert.equal(f.writes.length, 0); assert.equal(sessionStorage.getItem(nameDraftKey), null);
    assert.equal(f.node('ob-next').textContent, 'Сохранить'); assert.equal(f.node('ob-skip').textContent, 'Оставить без изменений');
    assert.equal(f.node('ob-firstname').value, 'Подстановка'); assert.equal(f.node('ob-lastname').value, 'Фамилия');
    if (scenario === 'autofill-save') {
      first.value = 'Уточнено'; await f.click('ob-next'); // even a second silent change needs consent
      assert.equal(f.writes.length, 0); await f.click('ob-next');
      assert.deepEqual(f.writes, [{ firstName: 'Уточнено', lastName: 'Фамилия', generation: 1 }]);
      assert.equal(f.user.get().displayName, 'Уточнено Фамилия');
    } else {
      await f.click('ob-skip'); assert.equal(f.writes.length, 0); assert.equal(f.user.get().displayName, 'Марина');
    }
    await f.finish();
  }
}

async function loginHandoffCase(name) {
  const dom = installDOM({ parseMarkup: true });
  const router = await import('../public/src/router.js');
  const { user } = await import('../public/src/state.js');
  const verifySwitch = name === 'verify-switch-reonboard';
  const rejectedFresh = ['rejected-fresh', 'foreign-cache-takeover'].includes(name);
  let cacheBoundary = null;
  const preservedDeviceState = {
    'bazardrive.posts.v1': JSON.stringify([{ id: 'global-demo-post' }]),
    'bazardrive.map_prefs.v1': JSON.stringify({ mode: 'hybrid' }),
    'bazardrive.debug.publish': '1',
  };
  user.set({ welcomeSeen: true, onboarded: verifySwitch, role: 'passenger', firstName: 'Old account' });
  if (name === 'account-switch' || verifySwitch || rejectedFresh) localStorage.setItem('bazardrive.auth.v1',
    JSON.stringify({ base: fixtureBase, token: 'old-token', userId: 'old-user' }));
  globalThis.__BD_API_BASE__ = name === 'off-demo' ? '' : 'https://api.invalid';
  location.hash = '#/onboarding?step=phone';
  const pending = deferred();
  const requests = [];
  let sessions = 0;
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    if (url.endsWith('/otp/request')) return response({ ok: true, expiresInSeconds: 300, devCode: '1234' });
    if (url.endsWith('/otp/verify')) return response({ token: 'new-token', user: {
      userId: 'new-user', roles: ['passenger'], activeRole: 'passenger', phoneVerified: true } });
    if (url.endsWith('/auth/logout')) {
      assert.ok(['guest-after-verify', 'back-exit-after-verify'].includes(name));
      assert.equal(options.headers.Authorization, 'Bearer new-token');
      assert.ok(localStorage.getItem('bazardrive.auth.v1'), 'revoke precedes local detach');
      return response({ ok: true });
    }
    if (url.endsWith('/auth/session/profile-name')) {
      assert.equal(options.headers.Authorization, 'Bearer new-token');
      assert.deepEqual(JSON.parse(options.body), { firstName: 'QA', lastName: '' });
      return response({ userId: 'new-user', sessionId: 'new-session',
        profileName: { firstName: 'QA', lastName: null, displayName: 'QA' } });
    }
    assert.ok(url.endsWith('/auth/session'), 'handoff cannot call domain endpoints');
    if (rejectedFresh && options.headers.Authorization === 'Bearer old-token') return response({ user: null });
    if ((name === 'account-switch' || verifySwitch) && options.headers.Authorization === 'Bearer old-token') {
      return response({ user: { userId: 'old-user', sessionId: 'old-session',
        activeRole: 'passenger', phoneVerified: true } });
    }
    assert.equal(options.headers.Authorization, 'Bearer new-token');
    sessions++;
    if (name === 'retry' && sessions === 1) return response({ code: 'SESSION_LOOKUP_FAILED' }, 503);
    return pending.promise;
  };
  await import('../public/src/app.js'); await flush();
  if (rejectedFresh) {
    const auth = await import('../public/src/auth_token.js');
    assert.equal(auth.getAuthToken(), null); assert.equal(auth.getAuthUserId(), null);
    assert.equal(sessionStorage.getItem(rejectionMarkerKey), '1');
    if (name === 'foreign-cache-takeover') {
      localStorage.setItem(auth.AUTH_STORAGE_KEY, JSON.stringify({ base: fixtureBase, token: 'foreign-token', userId: 'b', ownerVersion: crypto.randomUUID() }));
      user.set({ firstName: 'Foreign profile', role: 'driver', onboarded: true });
      for (const key of takeoverCacheKeys) localStorage.setItem(key, JSON.stringify({ foreignAccount: 'b' }));
      for (const [key, value] of Object.entries(preservedDeviceState)) localStorage.setItem(key, value);
      const foreignProfile = localStorage.getItem('bazardrive.user.v1');
      const { resetLocalSession, AUTH_CLEAR_FOREIGN } = await import('../public/src/mock_auth.js');
      assert.equal(resetLocalSession({ allowForeignDetach: true }), AUTH_CLEAR_FOREIGN);
      for (const key of takeoverCacheKeys) assert.ok(localStorage.getItem(key), 'default detach must preserve foreign caches');
      assert.equal(localStorage.getItem('bazardrive.user.v1'), foreignProfile, 'default detach preserves the foreign persisted profile');
    }
    const shared = localStorage.getItem(auth.AUTH_STORAGE_KEY);
    const rawRemove = localStorage.removeItem, rawSet = localStorage.setItem;
    localStorage.removeItem = key => {
      assert.notEqual(key, auth.AUTH_STORAGE_KEY, 'explicit reset must accept a foreign cache-only detach');
      rawRemove(key);
    };
    localStorage.setItem = (key, value) => {
      if (key === auth.AUTH_STORAGE_KEY) {
        assert.equal(localStorage.getItem(key), shared, 'foreign auth is preserved until intentional candidate write');
        assert.match(sessionStorage.getItem(rejectionMarkerKey), /^candidate:/);
        if (name === 'foreign-cache-takeover') {
          cacheBoundary = { survivors: takeoverCacheKeys.filter(k => {
            const value = localStorage.getItem(k);
            return value !== null && value !== '{}';
          }),
            profile: JSON.parse(localStorage.getItem('bazardrive.user.v1')), onboarded: user.get().onboarded };
          for (const [key, value] of Object.entries(preservedDeviceState)) {
            assert.equal(localStorage.getItem(key), value, 'account takeover preserves device/global state');
          }
        }
      }
      rawSet(key, value);
    };
  }
  if (name === 'account-switch' || verifySwitch) {
    const { setSmokeRole } = await import('../public/src/smoke_role.js');
    setSmokeRole('driver');
    if (name === 'account-switch') {
      router.setPendingAction(() => assert.fail('old account pending action must not run'));
    }
  }
  let products = 0;
  router.register('/feed', () => { products++; return new dom.Element(); });
  const node = id => document.getElementById(id);
  function input(id, value) {
    const element = node(id); assert.ok(element, id);
    element.value = value;
    for (const fn of element.handlers.input ?? []) fn({ target: element });
  }
  async function click(id) { assert.ok(node(id), id); node(id).click(); await flush(); }
  input('ob-phone-input', '9990000001');
  node('ob-next').click(); await flush();
  const otpScreen = dom.elements.app.children[0];
  if (name === 'storage-failure') {
    const originalSet = localStorage.setItem;
    localStorage.setItem = (key, value) => {
      if (key === 'bazardrive.auth.v1') throw new Error('fixture storage denied');
      originalSet(key, value);
    };
  }
  input('ob-otp-input', name === 'off-demo' ? '123456' : '1234');
  node('ob-next').click(); await flush();
  if (name === 'foreign-cache-takeover') {
    assert.ok(cacheBoundary, 'candidate write boundary was observed');
    assert.deepEqual(cacheBoundary.survivors, [], 'foreign account caches survive BEFORE candidate C write');
    assert.notEqual(cacheBoundary.profile.firstName, 'Foreign profile');
    assert.equal(cacheBoundary.onboarded, false);
  }
  if (rejectedFresh) {
    assert.equal(requests.filter(r => r.url.endsWith('/otp/verify')).length, 1);
    assert.equal(sessions, 1, 'rejected fresh OTP is blocked before session reconciliation: ' + node('ob-err')?.textContent);
    assert.match(sessionStorage.getItem(rejectionMarkerKey), /^candidate:/);
    assert.equal(products, 0, 'candidate must not admit product routes before session confirmation');
  }
  if (name === 'off-demo') {
    assert.ok(node('ob-firstname'));
    input('ob-firstname', 'Demo');
    node('ob-next').click(); await flush();
    node('ob-finish').click(); await flush();
    assert.equal(products, 1);
    assert.equal(requests.length, 0);
    assert.equal(user.get().firstName, 'Demo');
    assert.equal(JSON.parse(localStorage.getItem('bazardrive.user.v1')).displayName, 'Demo');
    assert.equal(localStorage.getItem('bazardrive.auth.v1'), null);
    return;
  }
  if (name === 'storage-failure') {
    assert.equal(sessions, 0);
    assert.equal(products, 0);
    assert.ok(node('ob-err').textContent.includes('сохранить'));
    assert.ok(node('ob-phone-input'), 'storage failure returns to phone verification');
    assert.equal(node('ob-otp-input'), null);
    return;
  }
  assert.equal(JSON.parse(localStorage.getItem('bazardrive.auth.v1')).userId, 'new-user',
    'verify persists before profile completion');
  assert.equal(dom.elements.app.children[0], otpScreen, 'reconciliation cannot remount draft');
  assert.equal(products, 0);
  assert.notEqual(user.get().firstName, 'Old account', 'unowned local profile detached');
  if (name === 'retry') {
    assert.ok(node('ob-err').textContent);
    node('ob-next').click(); await flush();
    assert.equal(sessions, 2);
    assert.equal(requests.filter(r => r.url.endsWith('/otp/verify')).length, 1);
  }
  pending.resolve(response({ user: { userId: name === 'mismatch' ? 'other-user' : 'new-user',
    sessionId: 'new-session', activeRole: 'passenger', phoneVerified: true } }));
  await flush();
  if (rejectedFresh) assert.match(sessionStorage.getItem(rejectionMarkerKey), /^bound:/);
  assert.equal(dom.starts(), 1, 'handoff never restarts router or reloads page');
  if (name === 'mismatch') {
    assert.ok(node('ob-otp-input'));
    assert.ok(node('ob-err').textContent.includes('не совпала'));
    assert.equal(products, 0);
  } else {
    if (verifySwitch) {
      assert.ok(node('ob-firstname'),
        'switched identity continues directly into profile with the verified handoff');
      assert.equal(user.get().onboarded, false, 'switched identity must rebuild its local profile');
      assert.notEqual(user.get().firstName, 'Old account', 'old account profile data cannot survive the switch');
      assert.equal(JSON.parse(localStorage.getItem('bazardrive.auth.v1')).userId, 'new-user');
      assert.equal(requests.filter(r => r.url.endsWith('/otp/verify')).length, 1,
        'profile rebuild must not request a second OTP');
      input('ob-firstname', 'QA');
      await click('ob-next');
      await click('ob-finish');
      assert.equal(user.get().onboarded, true);
      assert.equal(requests.filter(r => r.url.endsWith('/otp/verify')).length, 1,
        'finish commits the original verified handoff');
      assert.equal(products, 1);
      return;
    }
    assert.ok(node('ob-firstname'), 'verified handoff advances immediately to profile');
    if (!verifySwitch && name !== 'account-switch') {
      assert.equal(user.get().welcomeSeen, true,
        'verified incomplete login skips unauthenticated Welcome on reload');
      assert.equal(user.get().onboarded, false, 'profile completion remains required');
      assert.equal(user.get().role, 'passenger', 'incomplete projection uses server-confirmed role');
    }
    if (name === 'guest-after-verify') {
      // Seed account-scoped data that must not survive entering Guest.
      localStorage.setItem('bazardrive.ride_orders.v1', JSON.stringify([{ id: 'private-order' }]));
      user.set({ firstName: 'Private Name' });
      await click('ob-back'); // profile -> otp
      await click('ob-back'); // otp -> phone, invalidates attempt
      await click('ob-back'); // phone -> role
      const guest = dom.elements.app.querySelector('[data-role="guest"]');
      assert.ok(guest); guest.click(); await flush();
      await click('ob-next');
      assert.equal(localStorage.getItem('bazardrive.auth.v1'), null, 'Guest cannot retain the minted bearer');
      assert.equal(localStorage.getItem('bazardrive.ride_orders.v1'), null, 'Guest clears account-scoped ride data');
      assert.equal(user.get().firstName, null, 'Guest clears the prior profile');
      assert.equal(user.get().role, 'guest');
      assert.equal(products, 1, 'Guest enters the public feed only after auth is abandoned');
      return;
    }
    if (name === 'back-exit-after-verify') {
      await click('ob-back'); // profile -> otp
      await click('ob-back'); // otp -> phone
      await click('ob-back'); // phone -> role
      await click('ob-back'); // role -> welcome, abandons auth
      assert.equal(location.hash, '#/welcome');
      assert.equal(localStorage.getItem('bazardrive.auth.v1'), null, 'back-exit clears the bearer');
      assert.equal(products, 0);
      return;
    }
    input('ob-firstname', 'QA');
    node('ob-next').click(); await flush();
    if (name === 'authority-loss-finish') {
      localStorage.setItem('bazardrive.auth.v1',
        JSON.stringify({ token: 'other-token', userId: 'other-user', phone: '+79990000999' }));
      node('ob-finish').click(); await flush();
      assert.ok(node('ob-phone-input'), 'authority loss returns to phone verification');
      assert.ok(node('ob-err').textContent.includes('Подтвердите номер'));
      assert.equal(products, 0, 'authority loss cannot enter product routes');
      return;
    }
    node('ob-finish').click(); await flush();
    assert.equal(products, 1, 'AUTHENTICATED admits passenger without reload');
    assert.equal(user.get().role, 'passenger');
    assert.equal(user.get().phoneVerified, true);
    if (name === 'account-switch') {
      const { getSmokeRole } = await import('../public/src/smoke_role.js');
      assert.equal(getSmokeRole(), null);
    }
  }
}

async function onboardingDetachCase(name) {
  const dom = installDOM({ parseMarkup: true });
  const router = await import('../public/src/router.js');
  const { user } = await import('../public/src/state.js');
  const auth = await import('../public/src/auth_token.js');
  const kind = name.split('-')[0], abandon = name.includes('abandon'), off = kind === 'off';
  const installed = ['stable', 'recovered', 'verifyonly'].includes(kind);
  user.set({ welcomeSeen: true, onboarded: kind === 'stable' || kind === 'verifyonly',
    role: 'passenger', firstName: 'Private A', phone: '9990000001' });
  if (installed) {
    assert.equal(auth.setAuth({ base: fixtureBase, token: 'A', userId: 'a' }), true);
    assert.equal(auth.commitAuthCandidate(auth.getAuthOwnerVersion()), true);
  }
  globalThis.__BD_API_BASE__ = off ? '' : 'https://api.invalid';
  location.hash = kind === 'verifyonly' ? '#/onboarding?step=phone' : '#/onboarding';
  let pending = deferred();
  const lateVerify = deferred();
  let posts = 0, cleanupPosts = 0, verifies = 0, feed = 0, welcome = 0;
  const originalSet = user.set;
  user.set = patch => {
    if (patch.role === 'guest' && !off) assert.equal(auth.getAuthToken(), null);
    originalSet(patch);
  };
  globalThis.fetch = async (url, options) => {
    if (url.endsWith('/auth/logout')) {
      if (options.headers.Authorization === 'Bearer late-S') {
        cleanupPosts++;
        assert.equal('body' in options, false, 'late cleanup is bodyless');
        assert.notEqual(auth.getAuthToken(), 'late-S', 'late token is never installed');
        return response({ ok: true });
      }
      posts++;
      assert.equal(options.headers.Authorization, 'Bearer A', 'never revoke B');
      assert.equal(auth.getAuthToken(), 'A', 'bearer retained before revoke');
      assert.notEqual(user.get().role, 'guest');
      return pending.promise;
    }
    if (url.endsWith('/otp/request')) return response({ ok: true, expiresInSeconds: 300, devCode: '1234' });
    if (url.endsWith('/otp/verify')) {
      verifies++;
      return kind === 'deferred' ? lateVerify.promise : response({ token: 'A', user: {
        userId: 'a', roles: ['passenger'], activeRole: 'passenger', phoneVerified: true } });
    }
    assert.ok(url.endsWith('/auth/session'), url);
    return kind === 'candidate' ? response({ code: 'SESSION_LOOKUP_FAILED' }, 503)
      : response({ user: { userId: 'a', sessionId: 'session-a', activeRole: 'passenger', phoneVerified: true } });
  };
  await import('../public/src/app.js'); await flush();
  router.register('/feed', context => {
    if (!off) assert.equal(context.guestReadOnly, true, 'Guest admission requires bootstrap ANONYMOUS');
    feed++; return new dom.Element();
  });
  router.register('/welcome', () => { welcome++; return new dom.Element(); });
  router.register('/profile', () => new dom.Element());
  router.register('/ops/screens', () => new dom.Element());
  const node = id => document.getElementById(id);
  async function click(id) { assert.ok(node(id), id); node(id).click(); await flush(); }
  function input(id, value) {
    const el = node(id); assert.ok(el, id); el.value = value;
    for (const fn of el.handlers.input ?? []) fn({ target: el });
  }
  async function requestOtp() {
    dom.elements.app.querySelector('[data-role="passenger"]').click();
    await click('ob-next'); input('ob-phone-input', '9990000001'); await click('ob-next');
  }
  if (kind === 'verifyonly') {
    const before = localStorage.getItem(auth.AUTH_STORAGE_KEY);
    await click('ob-back');
    assert.equal(location.hash, '#/profile?role=passenger');
    assert.equal(localStorage.getItem(auth.AUTH_STORAGE_KEY), before);
    assert.equal(posts, 0); return;
  }
  if (kind === 'requested') {
    await requestOtp(); await click('ob-back');
    assert.ok(node('ob-phone-input')); assert.equal(posts, 0);
    assert.equal(auth.getAuthToken(), null); return;
  }
  if (['handoff', 'candidate', 'deferred'].includes(kind)) {
    await requestOtp(); input('ob-otp-input', '1234'); await click('ob-next');
    if (kind === 'handoff') { assert.ok(node('ob-firstname')); await click('ob-back'); }
    await click('ob-back'); await click('ob-back');
    assert.equal(posts, 0, 'ordinary step Back never revokes');
  }
  const cacheKey = 'bazardrive.ride_orders.v1';
  localStorage.setItem(cacheKey, '[{"private":"A"}]');
  const action = () => assert.fail('Guest/abandon must not execute pending action');
  router.setPendingAction(action);
  let sharedB, profileB;
  function replace() {
    sharedB = JSON.stringify({ token: 'B', userId: name.includes('rotation') ? 'a' : 'b',
      ownerVersion: crypto.randomUUID() });
    localStorage.setItem(auth.AUTH_STORAGE_KEY, sharedB);
    user.set({ firstName: 'Private B', role: 'driver' });
    profileB = localStorage.getItem('bazardrive.user.v1');
    localStorage.setItem(cacheKey, '[{"private":"B"}]');
  }
  const preforeign = name.includes('preforeign') || name.includes('prerotation');
  if (preforeign) replace();
  const remove = localStorage.removeItem, read = localStorage.getItem;
  let readFailure = false;
  const storageFailure = name.includes('storage') || name.includes('ambiguous');
  if (storageFailure) {
    localStorage.removeItem = key => {
      if (key === auth.AUTH_STORAGE_KEY) {
        if (name.includes('storage')) throw new Error('fixture denied');
        remove(key); readFailure = true; return;
      }
      remove(key);
    };
    localStorage.getItem = key => {
      if (key === auth.AUTH_STORAGE_KEY && readFailure) {
        readFailure = false; throw new Error('ambiguous verification');
      }
      return read(key);
    };
  }
  if (!abandon) dom.elements.app.querySelector('[data-role="guest"]').click();
  const button = node(abandon ? 'ob-back' : 'ob-next');
  button.click();
  if (!off) button.click();
  await flush();
  const localOnly = !installed && !['handoff', 'candidate'].includes(kind);
  if (!off && !localOnly && !preforeign) {
    assert.equal(posts, 1, 'duplicate detach is coalesced');
    assert.equal(button.disabled, true);
    assert.equal(auth.getAuthToken(), 'A');
    assert.equal(localStorage.getItem(cacheKey), '[{"private":"A"}]');
    assert.notEqual(user.get().role, 'guest');
    assert.equal(location.hash, '#/onboarding');
    assert.equal(router.consumePendingAction(), action); router.setPendingAction(action);
    const failure = name.endsWith('lookup') ? 'SESSION_LOOKUP_FAILED'
      : name.endsWith('revoke') ? 'SESSION_REVOKE_FAILED'
      : name.endsWith('network') ? 'NETWORK' : name.endsWith('abort') ? 'ABORTED'
      : name.endsWith('protocol') ? 'SESSION_PROTOCOL' : null;
    const disposed = name.endsWith('disposed'), oldError = node('ob-err');
    const oldMessage = oldError.textContent;
    if (disposed) { router.go('/ops/screens'); await flush(); }
    if ((name.includes('foreign') || name.includes('rotation')) && !storageFailure) replace();
    if (failure === 'NETWORK' || failure === 'ABORTED') pending.reject({ code: failure });
    else pending.resolve(failure === 'SESSION_PROTOCOL' ? response({ ok: false })
      : failure ? response({ code: failure }, 503) : response({ ok: true }));
    await flush();
    if (failure) {
      assert.equal(auth.getAuthToken(), 'A');
      assert.equal(localStorage.getItem(cacheKey), '[{"private":"A"}]');
      assert.notEqual(user.get().role, 'guest'); assert.equal(feed, 0); assert.equal(welcome, 0);
      assert.equal(router.consumePendingAction(), action); router.setPendingAction(action);
      assert.match(node('ob-err').textContent, /Повторите/);
      assert.notEqual(button.disabled, true);
      pending = deferred(); button.click(); await flush();
      assert.equal(posts, 2, 'retry revokes the same captured A');
      pending.resolve(response({ ok: true })); await flush();
    }
    if (storageFailure) {
      assert.equal(posts, 1); assert.notEqual(user.get().role, 'guest');
      assert.equal(feed, 0); assert.equal(welcome, 0); assert.equal(auth.getAuthToken(), null);
      assert.equal(localStorage.getItem(cacheKey), '[{"private":"A"}]');
      assert.equal(router.consumePendingAction(), action); router.setPendingAction(action);
      assert.match(node('ob-err').textContent, /Повторите/);
      localStorage.removeItem = remove; localStorage.getItem = read;
      if (name.includes('foreign') || name.includes('rotation')) replace();
      button.click(); await flush(); assert.equal(posts, 1, 'repair does not repeat revoke');
    }
    if (sharedB) {
      assert.equal(read(auth.AUTH_STORAGE_KEY), sharedB);
      assert.equal(localStorage.getItem('bazardrive.user.v1'), profileB);
      assert.equal(localStorage.getItem(cacheKey), '[{"private":"B"}]');
      assert.equal(feed, 0); assert.equal(welcome, 0);
      assert.equal(router.consumePendingAction(), action); return;
    }
    if (disposed) {
      assert.equal(location.hash, '#/ops/screens'); assert.equal(oldError.textContent, oldMessage);
      assert.notEqual(user.get().role, 'guest');
      assert.equal(router.consumePendingAction(), action);
      assert.equal(feed, 0); assert.equal(welcome, 0);
      assert.equal(read(auth.AUTH_STORAGE_KEY), null); return;
    }
  } else assert.equal(posts, 0, 'local/foreign/OFF paths never invent revoke authority');
  if (kind === 'deferred') {
    const malformed = name.includes('malformed');
    lateVerify.resolve(response(malformed
      ? { user: { userId: 's', roles: ['passenger'], activeRole: 'passenger', phoneVerified: true } }
      : { token: 'late-S', user: { userId: 's', roles: ['passenger'],
          activeRole: 'passenger', phoneVerified: true } }));
    await flush(); await flush();
    assert.equal(cleanupPosts, malformed ? 0 : 1,
      'B2-B2 R1 revokes only a client-observed late response carrying a bearer');
    assert.equal(posts, 0, 'late cleanup never reuses the owned-detach bearer path');
    if (!preforeign) assert.equal(auth.getAuthToken(), null, 'late response cannot install authority');
  }
  if (preforeign) {
    assert.equal(localStorage.getItem(auth.AUTH_STORAGE_KEY), sharedB);
    assert.equal(localStorage.getItem('bazardrive.user.v1'), profileB);
    assert.equal(localStorage.getItem(cacheKey), '[{"private":"B"}]');
  } else if (!off && !localOnly) {
    assert.equal(read(auth.AUTH_STORAGE_KEY), null); assert.equal(localStorage.getItem(cacheKey), null);
  }
  if (abandon) {
    assert.equal(location.hash, '#/welcome'); assert.equal(router.consumePendingAction(), action);
    assert.equal(feed, 0); assert.equal(welcome, 1);
  } else {
    assert.equal(user.get().role, 'guest'); assert.equal(location.hash, '#/feed');
    assert.equal(router.consumePendingAction(), null); assert.equal(feed, 1);
  }
  assert.equal(verifies, ['handoff', 'candidate', 'deferred'].includes(kind) ? 1 : 0);
}

async function repairHandoffCase(name) {
  const dom = installDOM({ parseMarkup: true });
  const router = await import('../public/src/router.js');
  const { user } = await import('../public/src/state.js');
  const auth = await import('../public/src/auth_token.js');
  user.set({ welcomeSeen: true, onboarded: false, role: 'passenger', firstName: 'Untouched draft' });
  globalThis.__BD_API_BASE__ = 'https://api.invalid';
  location.hash = '#/onboarding?step=phone';
  const oldVerify = deferred(), oldSession = deferred(), retrySession = deferred();
  const routeCase = name.startsWith('retry-');
  const lateSession = name === 'late-session';
  const requests = [];
  let verifies = 0, sessions = 0, products = 0, welcomeEntries = 0;
  const verified = id => ({ token: 'fixture-token-' + id, user: {
    userId: id, roles: ['passenger'], activeRole: 'passenger', phoneVerified: true } });
  const session = id => response({ user: { userId: id, sessionId: 'fixture-session',
    activeRole: 'passenger', phoneVerified: true } });
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    if (url.endsWith('/otp/request')) return response({ ok: true, expiresInSeconds: 300, devCode: '1234' });
    if (url.endsWith('/otp/verify')) {
      verifies++;
      if (verifies === 1) return routeCase || lateSession ? response(verified('a')) : oldVerify.promise;
      return response(verified(name === 'same-phone-request' ? 'a' : 'b'));
    }
    if (url.endsWith('/auth/session/profile-name')) {
      const id = name === 'same-phone-request' ? 'a' : 'b';
      assert.equal(options.headers.Authorization, 'Bearer fixture-token-' + id);
      return response({ userId: id, sessionId: 'fixture-session',
        profileName: { firstName: 'QA', lastName: null, displayName: 'QA' } });
    }
    assert.ok(url.endsWith('/auth/session'), 'repair only exercises auth endpoints');
    sessions++;
    if (routeCase) return sessions === 1 ? oldSession.promise : retrySession.promise;
    if (lateSession && sessions === 1) return oldSession.promise;
    return session(name === 'same-phone-request' ? 'a' : 'b');
  };
  await import('../public/src/app.js'); await flush();
  router.register('/feed', () => { products++; return new dom.Element(); });
  router.register('/welcome', () => { welcomeEntries++; return new dom.Element(); });
  const node = id => document.getElementById(id);
  function input(id, value) {
    const element = node(id); assert.ok(element, id);
    element.value = value;
    for (const fn of element.handlers.input ?? []) fn({ target: element });
  }
  async function click(id) { assert.ok(node(id), id); node(id).click(); await flush(); }
  input('ob-phone-input', '9990000001'); await click('ob-next');
  input('ob-otp-input', '1234'); await click('ob-next');

  if (routeCase) {
    assert.equal(auth.getAuthUserId(), 'a'); assert.equal(sessions, 1);
    router.go('/feed'); await flush();
    oldSession.resolve(session('a')); await flush();
    assert.equal(dom.elements.app.children[0].dataset.authBootState, 'SESSION_UNKNOWN');
    assert.equal(products, 0); assert.equal(node('ob-firstname'), null);
    if (name === 'retry-credential-before') auth.setAuth({ base: fixtureBase, token: 'fixture-token-c', userId: 'c' });
    await click('auth-boot-retry');
    if (name === 'retry-credential-before') {
      assert.equal(sessions, 1, 'obsolete credential ownership cannot send a retry');
    } else {
      assert.equal(sessions, 2, 'exactly one new session GET');
      if (name === 'retry-credential-during') auth.setAuth({ base: fixtureBase, token: 'fixture-token-c', userId: 'c' });
      retrySession.resolve(session(name === 'retry-mismatch' ? 'other' : 'a'));
      await flush();
    }
    assert.equal(verifies, 1);
    assert.equal(requests.filter(r => r.url.endsWith('/otp/request')).length, 1);
    assert.equal(products, 0, 'retry cannot automatically enter passenger UI');
    assert.equal(node('ob-firstname'), null, 'disposed onboarding cannot resume');
    if (name === 'retry-match') {
      assert.equal(dom.elements.app.children[0].dataset.authBootState, 'AUTHENTICATED');
      assert.equal(welcomeEntries, 0);
      await click('auth-boot-continue');
      assert.equal(location.hash, '#/onboarding',
        'authenticated-incomplete recovery returns to authoritative onboarding');
      assert.equal(welcomeEntries, 0, 'recovery never enters unauthenticated Welcome Start');
      assert.equal(user.get().welcomeSeen, true);
      assert.equal(user.get().onboarded, false);
      assert.equal(user.get().role, 'passenger');
      assert.equal(products, 0, 'recovery does not fabricate a completed local profile');
    } else {
      assert.equal(dom.elements.app.children[0].dataset.authBootState, 'SESSION_UNKNOWN');
      assert.equal(node('auth-boot-continue'), null);
    }
    assert.equal(dom.starts(), 1);
    return;
  }

  await click('ob-back');
  if (name !== 'back-only') {
    if (name !== 'same-phone-request') input('ob-phone-input', '9990000002');
    await click('ob-next');
  }
  const currentScreen = dom.elements.app.children[0];
  const beforeLateAuth = localStorage.getItem('bazardrive.auth.v1');
  const beforeLateProfile = {
    role: user.get().role, phone: user.get().phone, firstName: user.get().firstName,
    onboarded: user.get().onboarded, welcomeSeen: user.get().welcomeSeen,
  };
  if (lateSession) oldSession.resolve(session('a'));
  else oldVerify.resolve(response(verified('a')));
  await flush();
  assert.equal(localStorage.getItem('bazardrive.auth.v1'), beforeLateAuth, name + ': late A cannot save auth');
  assert.deepEqual({
    role: user.get().role, phone: user.get().phone, firstName: user.get().firstName,
    onboarded: user.get().onboarded, welcomeSeen: user.get().welcomeSeen,
  }, beforeLateProfile, name + ': late A cannot reset the current account');
  assert.equal(dom.elements.app.children[0], currentScreen);
  assert.equal(products, 0); assert.equal(node('ob-firstname'), null);
  assert.equal(sessions, lateSession ? 1 : 0, 'stale verify cannot reconcile');
  if (name === 'back-only') {
    assert.ok(node('ob-phone-input')); assert.equal(auth.getAuthToken(), null);
    return;
  }
  assert.ok(node('ob-otp-input'), 'the new OTP attempt remains mounted');
  input('ob-otp-input', '1234'); await click('ob-next');
  assert.ok(node('ob-firstname'), 'the current generation still works');
  const expectedId = name === 'same-phone-request' ? 'a' : 'b';
  const expectedPhone = name === 'same-phone-request' ? '+79990000001' : '+79990000002';
  assert.equal(auth.getAuthUserId(), expectedId);
  assert.equal(JSON.parse(localStorage.getItem('bazardrive.auth.v1')).phone, expectedPhone);
  input('ob-firstname', 'QA'); await click('ob-next'); await click('ob-finish');
  assert.equal(user.get().phone, expectedPhone, 'profile phone comes from the confirmed attempt');
  assert.equal(products, 1); assert.equal(dom.starts(), 1);
}

if (process.argv[2] === '--onboarding-detach-case') {
  await onboardingDetachCase(process.argv[3]);
  console.log('PASS B2-B1 actual onboarding detach: ' + process.argv[3]);
} else if (process.argv[2] === '--auth-ownership-failure-case') {
  await authOwnershipFailureCase(process.argv[3]);
  console.log('PASS candidate ownership failure: ' + process.argv[3]);
} else if (process.argv[2] === '--markerless-versioned-case') {
  await markerlessVersionedCase(process.argv[3], process.argv[4]);
  console.log('PASS markerless versioned record: ' + process.argv[3]);
} else if (process.argv[2] === '--owner-version-case') {
  await ownerVersionCase(process.argv[3], process.argv[4]);
  console.log('PASS opaque owner-version boundary: ' + process.argv[3]);
} else if (process.argv[2] === '--raced-login-write-case') {
  await racedLoginWriteCase(process.argv[3]);
  console.log('PASS raced fresh-login readback: ' + process.argv[3]);
} else if (process.argv[2] === '--rejected-compare-delete-case') {
  await rejectedCompareDeleteCase(process.argv[3]);
  console.log('PASS rejected compare/delete race: ' + process.argv[3]);
} else if (process.argv[2] === '--rejected-marker-read-case') {
  await rejectedMarkerReadCase();
  console.log('PASS rejected marker read failure');
} else if (process.argv[2] === '--rejected-storage-case') {
  await rejectedStorageCase(process.argv[3]);
  console.log('PASS rejected storage event: ' + process.argv[3]);
} else if (process.argv[2] === '--rejected-login-case') {
  await rejectedLoginCase(process.argv[3]);
  console.log('PASS rejected same-tab login: ' + process.argv[3]);
} else if (process.argv[2] === '--rejected-reload-case') {
  await rejectedReloadCase(process.argv[3], process.argv[4]);
  console.log('PASS rejected projection reload: ' + process.argv[3]);
} else if (process.argv[2] === '--rejected-detach-retry-case') {
  await rejectedDetachRetryCase(process.argv[3]);
  console.log('PASS rejected detach retry: ' + process.argv[3]);
} else if (process.argv[2] === '--rejected-boot-case') {
  await rejectedBootCase(process.argv[3]);
  console.log('PASS rejected boot cleanup: ' + process.argv[3]);
} else if (process.argv[2] === '--storage-sync-case') {
  await authStorageSyncCase(process.argv[3]);
  console.log('PASS actual app cross-tab storage: ' + process.argv[3]);
} else if (process.argv[2] === '--auth-rollback-case') {
  await authRollbackCase(process.argv[3]);
  console.log('PASS real auth-token rollback: ' + process.argv[3]);
} else if (process.argv[2] === '--repair-handoff-case') {
  await repairHandoffCase(process.argv[3]);
  console.log('PASS actual app OTP/retry repair: ' + process.argv[3]);
} else if (process.argv[2] === '--profile-name-case') {
  await profileNameCase(process.argv[3], process.argv[4]);
} else if (process.argv[2] === '--recovery-boundary-case') {
  if (process.argv[3] === 'delayed-logout') await delayedDraftCase();
  else await recoveryBoundaryCase(process.argv[3], process.argv[4] || 'passenger');
} else if (process.argv[2] === '--name-wizard-case') {
  await nameWizardCase(process.argv[3], process.argv[4]);
} else if (process.argv[2] === '--login-handoff-case') {
  await loginHandoffCase(process.argv[3]);
  console.log('PASS actual app/onboarding handoff — ' + process.argv[3]);
} else if (process.argv[2] === '--chat-preselect-case') {
  await chatPreselectCase(process.argv[3]);
  console.log('PASS actual app chat on a live backend (#825 R7) — ' + process.argv[3]);
  process.exit(0); // the chat screen keeps its poll timers alive
} else if (process.argv[2] === '--role-ux-case') {
  await roleUxCase(process.argv[3]);
  console.log('PASS actual app role UX (#1140) — ' + process.argv[3]);
  // The mounted composer / feed keep their timers alive; the case is done.
  process.exit(0);
} else if (process.argv[2] === '--otp-limits-case') {
  await otpLimitsCase(process.argv[3]);
  console.log('PASS actual app/onboarding OTP limits (#1143) — ' + process.argv[3]);
} else if (process.argv[2] === '--login-access-case') {
  await loginAccessCase(process.argv[3]);
  console.log('PASS actual app/onboarding chosen-role access (K4) — ' + process.argv[3]);
} else if (process.argv[2] === '--profile-role-case') {
  await profileRoleCase(process.argv[3]);
  console.log('PASS actual app/profile server role switch (01C-2) — ' + process.argv[3]);
} else if (process.argv[2] === '--role-gate-case') {
  await roleGateCase(process.argv[3]);
  console.log('PASS actual app /responses role gate (K3-2) — ' + process.argv[3]);
} else if (process.argv[2] === '--earnings-nav-case') {
  await earningsNavCase();
  console.log('PASS driver earnings sheet navigates once (#1048)');
} else if (process.argv[2] === '--omd-mode-case') {
  await omdModeCase();
  console.log('PASS order-map-draft schedule-mode click scope (#1085)');
} else if (process.argv[2] === '--profile-sync-case') {
  await profileSyncCase(process.argv[3]);
  console.log('PASS actual app/profile adopts the server role on mount (#1086) — ' + process.argv[3]);
} else if (process.argv[2] === '--guest-public-case') {
  await guestPublicCase(process.argv[3]);
  console.log('PASS actual app/router/screens Guest boundary — ' + process.argv[3]);
} else if (process.argv[2] === '--app-dev-docs-case') {
  await appDevDocsBootCase(process.argv[3]);
  console.log('PASS actual app ScreenOps boot — ' + process.argv[3]);
} else if (process.argv[2] === '--dev-docs-case') {
  await devDocsRouteCase(process.argv[3]);
  console.log('PASS dev/docs router — ' + process.argv[3]);
} else if (process.argv[2] === '--explicit-logout-case') {
  await explicitLogoutCase(process.argv[3]);
  console.log('PASS explicit app/Settings logout: ' + process.argv[3]);
} else if (process.argv[2] === '--app-case') {
  await appCase(process.argv[3]);
  console.log('PASS app — ' + process.argv[3]);
} else if (process.argv[2] === '--app-authenticated-incomplete-case') {
  await appAuthenticatedIncompleteCase(process.argv[3]);
  console.log('PASS app authenticated-incomplete entry — ' + process.argv[3]);
} else {
  const { createAuthSessionBootstrap: createRuntime, sessionRouteAdmission: admit } =
    await import('../public/src/auth_session_bootstrap.js');
  // Unit fixtures own their synthetic credential source; real tab ownership is
  // exercised by the isolated browser-storage cases above.
  const create = options => createRuntime({ pinTabUser: () => true,
    readOwnerVersion: () => null, authCandidate: () => false,
    tabRejected: () => false, detachAuth: () => true, ...options });
  globalThis.sessionStorage = storage();
  let count = 0;
  async function check(name, fn) {
    try {
      await fn();
      count++;
      console.log('PASS — ' + name);
    } catch (error) {
      const summary = String(error?.message || error).split('\n')[0];
      throw new Error('FAIL — ' + name + ': ' + summary);
    }
  }
  const fixture = overrides => create({ backendEnabled: () => true,
    detachAuth: () => true, tabRejected: () => false,
    readToken: () => 'fixture-token', requestSession: async () => ({ user: userDTO() }), ...overrides });

  await check('current name 401 invalidates the OTP handoff and fences a pending authoritative GET', async () => {
    let token = null, pending = null;
    const owner = { ...userDTO('a'), activeRole: 'passenger' };
    const c = fixture({
      readToken: () => token, readUserId: () => token ? 'a' : null,
      writeAuth: next => { token = next.token; return true; },
      detachAuth: () => { token = null; return true; },
      requestSession: () => pending ? pending.promise : Promise.resolve({ user: owner }),
    });
    assert.ok((await c.beginLogin()({ token: 'current', user: { ...owner, roles: ['passenger'] } })).ok);
    assert.equal(c.roleConfirmed('passenger'), true);
    const binding = { base: '', token, userId: 'a', sessionId: owner.sessionId, ownerVersion: null };
    assert.equal(c.rejectCurrentSession({ ...binding, token: 'superseded' }), false);
    assert.equal(c.rejectCurrentSession({ ...binding, sessionId: 'other-session' }), false);
    assert.equal(c.getSnapshot().state, 'AUTHENTICATED');
    pending = deferred();
    const lateRead = c.reconcile();
    await flush();
    assert.equal(c.rejectCurrentSession(binding), true);
    pending.resolve({ user: owner });
    await lateRead;
    assert.equal(c.getSnapshot().state, 'ANONYMOUS');
    assert.equal(admit(c.getSnapshot(), '/driver-map'), '/onboarding');
    assert.equal(c.roleConfirmed('passenger'), false);
    assert.equal(c.finishLogin(), false);
    assert.equal(c.hasUncommittedLogin(), false);
  });

  for (const scenario of ['success', 'lookup-failure', 'storage-failure', 'off']) {
    await check('B2-A actual app/Settings logout: ' + scenario, () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--explicit-logout-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }

  await check('B2-A logout fences pending OTP acceptance without clearing committed actor', async () => {
    let token = 'A', userId = 'user-A', writes = 0;
    const c = fixture({ readToken: () => token, readUserId: () => userId,
      writeAuth: () => { writes++; return true; },
      requestSession: async () => ({ user: userDTO('user-A') }) });
    await c.reconcile();
    const accept = c.beginLogin();
    const lease = c.beginExplicitLogout();
    const result = await accept({ token: 'B', user: { userId: 'user-B',
      activeRole: 'passenger', phoneVerified: true, roles: ['passenger'] } });
    assert.equal(result.code, 'AUTH_STALE');
    assert.equal(writes, 0);
    assert.equal(c.getSnapshot().state, 'AUTHENTICATED');
    assert.equal(lease.isCurrent(), true);
    c.beginLogin();
    assert.equal(lease.isCurrent(), false, 'new login supersedes old logout');
  });
  await check('B2-A logout cancels late session responses and publishes anonymous only after detach', async () => {
    let token = 'A', userId = 'user-A';
    let pending = null;
    const c = fixture({ readToken: () => token, readUserId: () => userId,
      requestSession: () => pending ? pending.promise : Promise.resolve({ user: userDTO('user-A') }) });
    await c.reconcile();
    pending = deferred();
    const old = c.reconcile();
    await flush();
    c.beginExplicitLogout();
    pending.resolve({ user: userDTO('user-A') });
    await old;
    assert.notEqual(c.getSnapshot().state, 'ANONYMOUS', 'revoke failure cannot claim local detach');
    assert.equal(c.adoptAnonymousAfterExternalLogout(), false, 'retained bearer blocks anonymous commit');
    token = null; userId = null;
    assert.equal(c.adoptAnonymousAfterExternalLogout(), true);
    assert.equal(c.getSnapshot().state, 'ANONYMOUS');
    await flush();
    assert.equal(c.getSnapshot().state, 'ANONYMOUS', 'old session response cannot restore actor');
  });
  await check('B2-A failed local detach remains UNKNOWN until explicit repair', async () => {
    let token = 'A', userId = 'user-A';
    const c = fixture({ readToken: () => token, readUserId: () => userId });
    await c.reconcile();
    const lease = c.beginExplicitLogout();
    token = null; userId = null;
    assert.equal(c.failExplicitLogout(lease), true);
    assert.equal((await c.reconcile()).state, 'SESSION_UNKNOWN');
    assert.equal(c.getSnapshot().error.code, 'AUTH_STORAGE_FAILED');
    assert.equal(c.adoptAnonymousAfterExternalLogout(), true);
    assert.equal(c.getSnapshot().state, 'ANONYMOUS');
  });
  await check('B2-A logout fences a rebound recovery continuation without erasing its actor', async () => {
    let token = null, userId = null, uiCurrent = true;
    const c = fixture({ readToken: () => token, readUserId: () => userId,
      writeAuth: next => { token = next.token; userId = next.userId; return true; },
      resetAccount: () => true,
      requestSession: async () => ({ user: { ...userDTO('user-A'), activeRole: 'passenger' } }) });
    const accept = c.beginLogin({ isCurrent: () => uiCurrent });
    assert.equal((await accept({ token: 'A', user: { userId: 'user-A',
      activeRole: 'passenger', phoneVerified: true, roles: ['passenger'] } })).ok, true);
    uiCurrent = false;
    assert.ok(c.rebindRecoveryOwner(() => true));
    c.beginExplicitLogout();
    assert.equal((await c.resumeLogin()).code, 'AUTH_STALE');
    assert.equal(c.finishLogin(), false);
    assert.equal(c.getSnapshot().state, 'AUTHENTICATED');
    assert.equal(token, 'A');
  });

  for (const mode of ['stable', 'handoff', 'recovered', 'rebound']) {
    await check('B2-B1 bootstrap detach lease preserves and commits ' + mode, async () => {
      let record = mode === 'handoff' || mode === 'rebound' ? null : { token: 'A', userId: 'a' };
      let mounted = true;
      const c = fixture({ readToken: () => record?.token ?? null,
        readUserId: () => record?.userId ?? null, readOwnerVersion: () => null,
        writeAuth: next => { record = next; return true; },
        pinTabUser: () => true, requestSession: async () => ({ user: userDTO('a') }) });
      if (mode === 'handoff' || mode === 'rebound') {
        const accept = c.beginLogin({ expectedRole: 'driver', isCurrent: () => mounted });
        assert.equal((await accept({ token: 'A', user: { userId: 'a', roles: ['driver'],
          activeRole: 'driver', phoneVerified: true } })).ok, true);
        if (mode === 'rebound') {
          mounted = false; assert.ok(c.rebindRecoveryOwner(() => true));
        }
      } else {
        await c.reconcile();
        if (mode === 'recovered') assert.equal(c.retainAuthenticatedCleanupOwner(() => true), true);
      }
      const handoff = c.hasUncommittedLogin();
      const accept = c.beginLogin({ expectedRole: 'driver' });
      const lease = c.beginOnboardingDetach({ token: 'A', userId: 'a', ownerVersion: null });
      assert.equal(lease.isCurrent(), true);
      assert.equal(c.getSnapshot().state, 'AUTHENTICATED');
      assert.equal(c.hasUncommittedLogin(), handoff);
      assert.equal(record.token, 'A');
      assert.equal((await accept({ token: 'B', user: { userId: 'b', roles: ['driver'],
        activeRole: 'driver', phoneVerified: true } })).code, 'AUTH_STALE');
      assert.equal(c.finishLogin(), false);
      assert.equal(c.commitOnboardingDetach(lease), false, 'retained bearer blocks anonymous commit');
      record = null;
      assert.equal(c.commitOnboardingDetach(lease), true);
      assert.equal(c.getSnapshot().state, 'ANONYMOUS');
      assert.equal(c.hasUncommittedLogin(), false);
      assert.equal(lease.isCurrent(), false);
    });
  }
  await check('B2-B1 newer login invalidates captured detach lease', async () => {
    const c = fixture();
    const lease = c.beginOnboardingDetach({ token: 'A', userId: 'a', ownerVersion: null });
    c.beginLogin();
    assert.equal(lease.isCurrent(), false);
    assert.equal(c.commitOnboardingDetach(lease), false);
  });
  await check('explicit foreign OTP takeover clears account caches/profile before installing C', async () => {
    execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--login-handoff-case', 'foreign-cache-takeover'],
      { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
  });
  for (const scenario of ['guest', 'abandon', 'bound', 'guest-same-user', 'guest-foreign-user', 'legacy',
    'invalid-null', 'invalid-empty', 'invalid-text', 'invalid-number', 'invalid-object', 'invalid-array']) {
    await check('markerless auth compatibility and tab-owned isolation: ' + scenario, async () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--markerless-versioned-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }
  for (const previous of ['null', 'bound', 'rejected']) {
    for (const failure of ['marker-write', 'write', 'readback', 'restore']) {
      const scenario = previous + ':' + failure;
      await check('candidate ownership failure restores a safe marker: ' + scenario, async () => {
        execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--auth-ownership-failure-case', scenario],
          { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
      });
    }
  }

  for (const scenario of ['foreign', 'same-user']) {
    await check('raced fresh-login readback retains marker: ' + scenario, async () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--raced-login-write-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }
  await check('real rejected onboarding accepts foreign cache-only reset and confirms fresh OTP', async () => {
    execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--login-handoff-case', 'rejected-fresh'],
      { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
  });
  for (const scenario of ['success', 'bound-identity-only', 'guest', 'abandon',
    'guest-foreign', 'guest-same-user', 'abandon-foreign', 'abandon-same-user',
    '401', '503', 'network', 'timeout', 'protocol',
    'pre-commit-foreign', 'pre-commit-same-user', 'response-race-foreign', 'response-race-same-user',
    'bound-write-foreign', 'bound-write-same-user', 'bound-marker-denied', 'bound-marker-noop',
    'bound-marker-read-denied', 'bound-marker-read-noop',
    'reload-candidate-match', 'reload-candidate-foreign', 'reload-candidate-same-user',
    'reload-bound-match', 'reload-bound-foreign', 'reload-bound-same-user',
    'storage-candidate', 'storage-bound',
    'malformed-empty', 'malformed-unknown', 'malformed-version', 'malformed-extra', 'malformed-json']) {
    await check('opaque owner-version boundary: ' + scenario, async () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--owner-version-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }

  await check('rejected marker read failure blocks adoption and anonymous exits until retry', async () => {
    execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--rejected-marker-read-case'],
      { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
  });
  for (const scenario of ['passenger', 'driver', 'guest']) {
    await check('rejected storage event: ' + scenario, async () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--rejected-storage-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }
  for (const scenario of ['success', 'otp', 'write-denied', 'write-noop', 'read-denied', 'read-noop',
    'marker-write-denied', 'marker-write-noop', 'marker-read-denied']) {
    await check('rejected same-tab login: ' + scenario, async () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--rejected-login-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }
  for (const role of ['passenger', 'driver', 'guest', 'off', 'valid', 'foreign', 'same-user', 'guest-foreign', 'driver-foreign']) {
    await check('rejected projection reload: ' + role, async () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--rejected-reload-case', role],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }
  for (const scenario of ['foreign', 'same-user']) {
    await check('rejected compare/delete race: ' + scenario, async () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--rejected-compare-delete-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }
  for (const scenario of ['denied', 'noop', 'same-user', 'foreign', 'read-denied', 'read-noop']) {
    await check('rejected detach retry: ' + scenario, async () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--rejected-detach-retry-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }
  for (const scenario of ['ordinary', 'foreign', 'same-user', 'detach-denied', 'detach-noop',
    '401', '403', '503', 'network', 'timeout', 'malformed', 'valid', 'off']) {
    await check('rejected boot credential/projection boundary: ' + scenario, async () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--rejected-boot-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }
  await check('ordinary rejected boot fails closed when injected detachAuth returns false', async () => {
    let callbacks = 0, drops = 0;
    const c = fixture({ requestSession: async () => ({ user: null }),
      detachAuth: () => { drops++; return false; }, onRejectedSession: () => callbacks++ });
    const s = await c.reconcile();
    assert.equal(drops, 1); assert.equal(callbacks, 0);
    assert.equal(s.state, 'SESSION_UNKNOWN'); assert.equal(s.error.code, 'AUTH_STORAGE_FAILED');
    assert.equal(admit(s, '/driver-map'), false);
  });

  const verified = (id = 'b', role = 'passenger') => ({ token: 'token-' + id,
    user: { userId: id, activeRole: role, phoneVerified: true, roles: [role] } });
  const sessionFor = (id, role = 'passenger') => ({
    user: { ...userDTO(id), activeRole: role, phoneVerified: true },
  });
  const passenger = id => sessionFor(id, 'passenger');
  function loginFixture(overrides = {}) {
    let record = { token: 'token-a', userId: 'a' }, clears = 0;
    const c = create({ backendEnabled: () => true,
      readToken: () => record?.token ?? null, readUserId: () => record?.userId ?? null,
      writeAuth: next => { record = next; return true; },
      dropAuth: () => { record = null; },
      requestSession: async () => passenger('b'), ...overrides });
    return { c, record: () => record, clears: () => clears,
      begin: options => c.beginLogin({ resetAccount: () => clears++, ...options }) };
  }
  await check('handoff A->B persists B, clears old profile boundary, authenticates without reload', async () => {
    const f = loginFixture();
    const states = [];
    f.c.subscribe(s => states.push(s.state));
    assert.equal((await f.begin()(verified(), '+15550000001')).ok, true);
    assert.equal(f.record().userId, 'b'); assert.equal(f.record().token, 'token-b');
    assert.equal(f.clears(), 1);
    assert.deepEqual(states, ['SESSION_RECONCILING', 'AUTHENTICATED']);
    assert.equal(f.c.passengerConfirmed(), true);
  });
  await check('mismatched identity drops the credential and never authenticates after reload/retry', async () => {
    const f = loginFixture({ requestSession: async () => passenger('other') });
    const states = []; f.c.subscribe(s => states.push(s.state));
    assert.equal((await f.begin()(verified())).code, 'AUTH_IDENTITY_MISMATCH');
    assert.equal(f.record(), null, 'terminal identity mismatch drops the persisted bearer');
    assert.equal((await f.c.resumeLogin()).ok, false);
    assert.equal(states.includes('AUTHENTICATED'), false);
    assert.equal(f.c.passengerConfirmed(), false);
  });
  await check('role-aware handoff accepts an existing granted driver without granting passenger', async () => {
    const f = loginFixture({ requestSession: async () => sessionFor('b', 'driver') });
    assert.equal((await f.begin({ expectedRole: 'driver' })(verified('b', 'driver'))).ok, true);
    assert.equal(f.c.roleConfirmed('driver'), true);
    assert.equal(f.c.passengerConfirmed(), false);
  });

  // BD-AUTH-POLICY-01C-1 (K4) — the server-side role switch inside the login handoff.
  const dualRole = (id = 'b', active = 'passenger') => ({ token: 'token-' + id,
    user: { userId: id, activeRole: active, phoneVerified: true, roles: ['passenger', 'driver'] } });
  const passengerOnly = (id = 'b') => ({ token: 'token-' + id,
    user: { userId: id, activeRole: 'passenger', phoneVerified: true, roles: ['passenger'] } });
  function switchFixture({ sessionRole = () => 'passenger', switchImpl } = {}) {
    let serverRole = 'passenger';
    const calls = [];
    const f = loginFixture({ requestSession: async () => sessionFor('b', sessionRole(serverRole)) });
    const switchRole = async (role) => {
      calls.push(role);
      const out = await (switchImpl ?? (async r => ({ userId: 'b', activeRole: r })))(role, calls.length);
      serverRole = out.activeRole;
      return out;
    };
    return { f, calls, switchRole, serverRole: () => serverRole };
  }
  await check('K4: a granted but inactive chosen role is switched on the server before authority', async () => {
    const s = switchFixture({ sessionRole: role => role });
    const result = await s.f.begin({ expectedRole: 'driver', switchRole: s.switchRole })(dualRole());
    assert.equal(result.ok, true, result.code);
    assert.deepEqual(s.calls, ['driver']);
    assert.equal(s.f.c.roleConfirmed('driver'), true);
    assert.equal(s.f.c.finishLogin(), true);
  });
  await check('K4: a switch is trusted only once the session read shows the role', async () => {
    const s = switchFixture({ sessionRole: () => 'passenger' }); // the server never really switched
    const result = await s.f.begin({ expectedRole: 'driver', switchRole: s.switchRole })(dualRole());
    assert.equal(result.ok, false);
    assert.equal(s.f.c.roleConfirmed('driver'), false);
    assert.equal(s.f.c.finishLogin(), false);
  });
  await check('K4: a failed switch is retryable through resumeLogin without a new OTP', async () => {
    const s = switchFixture({ sessionRole: role => role, switchImpl: async (role, n) => {
      if (n === 1) throw Object.assign(new Error('fixture network'), { code: 'NETWORK' });
      return { userId: 'b', activeRole: role };
    } });
    const first = await s.f.begin({ expectedRole: 'driver', switchRole: s.switchRole })(dualRole());
    assert.deepEqual([first.ok, first.code, first.handoffInstalled], [false, 'ROLE_SWITCH_FAILED', true]);
    assert.equal(s.f.record().token, 'token-b', 'the verified identity stays installed');
    assert.equal(s.f.c.roleConfirmed('driver'), false);
    const retry = await s.f.c.resumeLogin();
    assert.equal(retry.ok, true);
    assert.deepEqual(s.calls, ['driver', 'driver']);
    assert.equal(s.f.c.roleConfirmed('driver'), true);
  });
  await check('K4: a retried switch keeps the handoff — a 403 reports the remaining grants', async () => {
    const s = switchFixture({ sessionRole: role => role, switchImpl: async (role, n) => {
      if (n <= 2) throw Object.assign(new Error('fixture network'), { code: 'NETWORK' });
      throw Object.assign(new Error('fixture 403'), { code: 'ROLE_NOT_GRANTED' });
    } });
    const first = await s.f.begin({ expectedRole: 'driver', switchRole: s.switchRole })(dualRole());
    assert.deepEqual([first.code, first.handoffInstalled], ['ROLE_SWITCH_FAILED', true]);
    const again = await s.f.c.resumeLogin();
    assert.deepEqual([again.ok, again.code, again.handoffInstalled, [...again.roles]],
      [false, 'ROLE_SWITCH_FAILED', true, ['passenger', 'driver']]);
    const revoked = await s.f.c.resumeLogin();
    assert.deepEqual([revoked.ok, revoked.code, revoked.handoffInstalled, [...revoked.roles]],
      [false, 'ROLE_NOT_GRANTED', true, ['passenger']]);
    assert.deepEqual(s.calls, ['driver', 'driver', 'driver']);
    assert.equal(s.f.record().token, 'token-b', 'the verified identity stays installed');
    assert.equal(s.f.c.roleConfirmed('driver'), false);
  });
  await check('K4: a switch reply for another role or account is not a switch', async () => {
    for (const reply of [{ userId: 'b', activeRole: 'passenger' }, { userId: 'other', activeRole: 'driver' }, null]) {
      const s = switchFixture({ sessionRole: () => 'driver', switchImpl: async () => reply });
      const result = await s.f.begin({ expectedRole: 'driver', switchRole: s.switchRole })(dualRole());
      assert.equal(result.code, 'ROLE_SWITCH_FAILED', JSON.stringify(reply));
      assert.equal(s.f.c.roleConfirmed('driver'), false);
    }
  });
  await check('K4: an ungranted chosen role keeps the identity, reports roles and never switches blindly', async () => {
    const s = switchFixture();
    const result = await s.f.begin({ expectedRole: 'driver', switchRole: s.switchRole })(passengerOnly());
    assert.deepEqual([result.ok, result.code, result.handoffInstalled], [false, 'ROLE_AUTHORITY_REQUIRED', true]);
    assert.deepEqual([...result.roles], ['passenger']);
    assert.deepEqual(s.calls, [], 'no switch is attempted for a role the account does not hold');
    assert.equal(s.f.record().token, 'token-b');
    assert.equal(s.f.c.roleConfirmed('driver'), false);
  });
  await check('K4: adoptRole lets the server decide — 403 grants nothing, a held role is confirmed', async () => {
    const s = switchFixture({ sessionRole: role => role, switchImpl: async (role) => {
      if (role === 'driver') throw Object.assign(new Error('fixture 403'), { code: 'ROLE_NOT_GRANTED' });
      return { userId: 'b', activeRole: role };
    } });
    await s.f.begin({ expectedRole: 'driver', switchRole: s.switchRole })(passengerOnly());
    const refused = await s.f.c.adoptRole('driver');
    assert.deepEqual([refused.ok, refused.code], [false, 'ROLE_NOT_GRANTED']);
    assert.equal(s.f.c.roleConfirmed('driver'), false);
    const asPassenger = await s.f.c.adoptRole('passenger');
    assert.equal(asPassenger.ok, true, asPassenger.code);
    assert.equal(s.f.c.roleConfirmed('passenger'), true);
    assert.equal(s.f.c.roleConfirmed('driver'), false);
    assert.equal(s.f.c.finishLogin(), true);
  });
  await check('K4: adoptRole without an owned handoff or a transport is stale', async () => {
    const bare = loginFixture();
    assert.equal((await bare.c.adoptRole('passenger')).code, 'AUTH_STALE', 'no handoff');
    await bare.begin({ expectedRole: 'driver' })(passengerOnly());
    assert.equal((await bare.c.adoptRole('passenger')).code, 'AUTH_STALE', 'no injected transport');
    assert.equal((await bare.c.adoptRole('guest')).code, 'AUTH_STALE', 'unsupported role');
    const s = switchFixture();
    let current = true;
    await s.f.begin({ expectedRole: 'driver', switchRole: s.switchRole, isCurrent: () => current })(passengerOnly());
    current = false;
    assert.equal((await s.f.c.adoptRole('passenger')).code, 'AUTH_STALE', 'the screen lost ownership');
    assert.deepEqual(s.calls, []);
  });
  await check('authority mismatch may replace identity but never grants the selected role', async () => {
    const f = loginFixture();
    const wrongRole = verified('b', 'driver');
    const result = await f.begin({ expectedRole: 'passenger' })(wrongRole);
    assert.equal(result.code, 'ROLE_AUTHORITY_REQUIRED');
    assert.equal(result.handoffInstalled, true);
    assert.equal(f.record().userId, 'b');
    assert.equal(f.record().token, 'token-b');
    assert.equal(f.clears(), 1, 'verified B identity detaches A account cache');
    assert.equal(f.c.getSnapshot().state, 'AUTHENTICATED');
    assert.equal(f.c.passengerConfirmed(), false,
      'identity replacement cannot manufacture passenger authority');
  });
  await check('explicit abandon clears the minted bearer and handoff', async () => {
    const f = loginFixture();
    assert.equal((await f.begin()(verified())).ok, true);
    assert.equal(f.c.passengerConfirmed(), true);
    assert.equal(f.c.abandonLogin(), true);
    assert.equal(f.record(), null);
    assert.equal(f.c.getSnapshot().state, 'ANONYMOUS');
    assert.equal(f.c.passengerConfirmed(), false);
  });
  await check('abandon without a replacement handoff preserves an existing authenticated session', async () => {
    let record = { token: 'driver-token', userId: 'driver-a' }, drops = 0;
    const c = create({ backendEnabled: () => true,
      readToken: () => record?.token ?? null, readUserId: () => record?.userId ?? null,
      writeAuth: next => { record = next; return true; },
      dropAuth: () => { drops++; record = null; },
      requestSession: async () => sessionFor('driver-a', 'driver') });
    assert.equal(c.abandonLogin(), false);
    assert.deepEqual(record, { token: 'driver-token', userId: 'driver-a' });
    assert.equal(drops, 0);
    assert.equal(c.getSnapshot().state, 'BOOT');
  });
  await check('failed replacement attempt retains prior handoff ownership for Back exit', async () => {
    const f = loginFixture();
    assert.equal((await f.begin()(verified())).ok, true);
    assert.equal(f.record().userId, 'b');
    // Starting a second OTP attempt must not erase the committed handoff before
    // that replacement verify returns successfully.
    f.begin();
    assert.equal(f.c.abandonLogin(), true);
    assert.equal(f.record(), null);
    assert.equal(f.c.getSnapshot().state, 'ANONYMOUS');
  });
  await check('identity-only replacement cannot resume or inherit prior passenger authority', async () => {
    let sessions = 0;
    const f = loginFixture({ requestSession: async () => (
      ++sessions === 1 ? passenger('b') : sessionFor('c', 'driver')
    ) });
    const first = await f.begin()(verified());
    assert.equal(first.ok, true);
    assert.equal(f.c.passengerConfirmed(), true);

    const replacement = await f.begin({ expectedRole: 'passenger' })(verified('c', 'driver'));
    assert.equal(replacement.ok, false);
    assert.equal(replacement.code, 'ROLE_AUTHORITY_REQUIRED');
    assert.equal(replacement.handoffInstalled, true);
    assert.equal(f.record().userId, 'c');
    assert.equal(f.c.getSnapshot().state, 'AUTHENTICATED');
    assert.equal(f.c.getSnapshot().user.userId, 'c');
    assert.equal(f.c.passengerConfirmed(), false,
      'new identity-only handoff supersedes old passenger authority');
  });
  await check('stale handoff cannot delete a credential replaced by another tab', async () => {
    let record = { token: 'token-a', userId: 'a' };
    const c = create({ backendEnabled: () => true,
      readToken: () => record?.token ?? null, readUserId: () => record?.userId ?? null,
      writeAuth: next => { record = next; return true; },
      dropAuth: () => { record = null; },
      requestSession: async () => passenger('b') });
    assert.equal((await c.beginLogin()(verified())).ok, true);
    record = { token: 'token-c', userId: 'c' }; // another tab/account won
    c.markLoginStale();
    assert.equal(c.abandonLogin(), false);
    assert.deepEqual(record, { token: 'token-c', userId: 'c' });
    assert.equal(c.getSnapshot().state, 'SESSION_UNKNOWN');
  });
  await check('terminal handoff with a rejected detached bearer can exit ANONYMOUS', async () => {
    let record = { token: 'token-a', userId: 'a' };
    let detached = false;
    const c = create({ backendEnabled: () => true,
      readToken: () => detached ? null : record?.token ?? null,
      readUserId: () => detached ? null : record?.userId ?? null,
      writeAuth: next => { record = next; return true; },
      detachAuth: () => { detached = true; return true; }, tabRejected: () => detached,
      dropAuth: () => { record = null; },
      requestSession: async () => ({ user: null }) });
    const result = await c.beginLogin()(verified());
    assert.equal(result.ok, false);
    assert.equal(detached, true, 'terminal reconciliation detaches without physical deletion');
    assert.equal(record.token, 'token-b');
    assert.equal(c.abandonLogin(), true);
    assert.equal(c.getSnapshot().state, 'ANONYMOUS');
  });
  await check('failed auth write rollback retains cleanup ownership until removal succeeds', async () => {
    let record = { token: 'token-a', userId: 'a' }, writes = 0, drops = 0;
    let allowRollbackRetry = false;
    const c = create({ backendEnabled: () => true,
      readToken: () => record?.token ?? null, readUserId: () => record?.userId ?? null,
      writeAuth: next => {
        writes++;
        record = next;
        return false; // models write succeeded but readback/verification failed
      },
      dropAuth: () => {
        drops++;
        if (!allowRollbackRetry) return false; // rollback removal fails
        record = null;
        return true;
      },
      requestSession: async () => passenger('a') });
    const result = await c.beginLogin({ expectedRole: 'passenger' })(verified('a', 'passenger'));
    assert.equal(result.ok, false);
    assert.equal(result.code, 'AUTH_STORAGE_FAILED');
    assert.equal(writes, 1);
    assert.equal(drops, 1, 'only rollback removes a same-account token');
    assert.equal(c.hasUncommittedLogin(), true);
    assert.equal(record.userId, 'a');
    allowRollbackRetry = true;
    assert.equal(c.abandonLogin(), true);
    assert.equal(record, null);
    assert.equal(c.hasUncommittedLogin(), false);
  });

  await check('same-account refresh stops when another tab owns the replacement credential', async () => {
    let record = { token: 'token-a', userId: 'a' }, writes = 0;
    const c = create({ backendEnabled: () => true,
      readToken: () => record?.token ?? null, readUserId: () => record?.userId ?? null,
      writeAuth: next => { writes++; record = next; return true; },
      dropAuth: () => { throw new Error('stale refresh must not delete a foreign token'); },
      requestSession: async () => passenger('a') });
    const accept = c.beginLogin({ expectedRole: 'passenger' });
    record = { token: 'token-b', userId: 'b' };
    const result = await accept(verified('a', 'passenger'));
    assert.equal(result.ok, false);
    assert.equal(result.code, 'AUTH_STALE');
    assert.equal(writes, 0);
    assert.deepEqual(record, { token: 'token-b', userId: 'b' });
  });

  await check('reloaded authenticated incomplete actor can recreate cleanup ownership', async () => {
    let record = { token: 'token-b', userId: 'b' };
    const c = create({ backendEnabled: () => true,
      readToken: () => record?.token ?? null, readUserId: () => record?.userId ?? null,
      dropAuth: () => { record = null; return true; },
      requestSession: async () => passenger('b') });
    assert.equal((await c.reconcile()).state, 'AUTHENTICATED');
    assert.equal(c.hasUncommittedLogin(), false);
    assert.equal(c.retainAuthenticatedCleanupOwner(() => true), true);
    assert.equal(c.hasUncommittedLogin(), true);
    assert.equal(c.abandonLogin(), true);
    assert.equal(record, null);
    assert.equal(c.getSnapshot().state, 'ANONYMOUS');
  });

  // #1177 — a reload-reconstructed owner is cleanup-only until the SERVER confirms it again.
  await check('#1177: a reloaded incomplete login resumes only through the server role switch + session read', async () => {
    let record = { token: 'token-b', userId: 'b' }, phone = '+79000000001', role = 'passenger', switches = [];
    let live = true;
    const make = (extra = {}) => create({ backendEnabled: () => true,
      readToken: () => record?.token ?? null, readUserId: () => record?.userId ?? null,
      readPhone: () => phone,
      dropAuth: () => { record = null; return true; },
      requestSession: async () => sessionFor('b', role),
      switchActiveRole: async (next) => {
        switches.push(next);
        if (next === 'driver') throw Object.assign(new Error('not granted'), { code: 'ROLE_NOT_GRANTED', status: 403 });
        role = next;
        return { userId: 'b', activeRole: next };
      },
      ...extra });
    const c = make();
    assert.equal((await c.reconcile()).state, 'AUTHENTICATED');
    assert.equal(c.resumableLogin(), null, 'nothing to resume before the owner is retained');
    assert.equal(c.retainAuthenticatedCleanupOwner(() => live), true);
    assert.deepEqual({ ...c.resumableLogin() }, { phone: '+79000000001', activeRole: 'passenger' });
    // Retaining grants nothing: no role is confirmed and the login cannot be finished.
    assert.equal(c.roleConfirmed('passenger'), false);
    assert.equal(c.finishLogin(), false);
    assert.equal(switches.length, 0, 'the projection asks the server nothing');
    // A role the account does not hold is refused by the server and stays unconfirmed.
    const refused = await c.adoptRole('driver');
    assert.equal(refused.ok, false); assert.equal(refused.code, 'ROLE_NOT_GRANTED');
    assert.equal(c.roleConfirmed('driver'), false); assert.equal(c.finishLogin(), false);
    assert.equal(c.hasUncommittedLogin(), true, 'the cleanup owner survives a refusal');
    // The granted role: server switch, then the session read confirms it.
    const adopted = await c.adoptRole('passenger');
    assert.equal(adopted.ok, true); assert.equal(adopted.user.activeRole, 'passenger');
    assert.deepEqual(switches, ['driver', 'passenger']);
    assert.equal(c.roleConfirmed('passenger'), true);
    assert.equal(c.finishLogin(), true);
    assert.equal(c.hasUncommittedLogin(), false);
    assert.equal(c.resumableLogin(), null, 'a finished login is not resumable');

    // Not resumable: no transport, no stored phone, a stale UI owner, a changed bearer.
    switches = [];
    const noTransport = make({ switchActiveRole: null });
    await noTransport.reconcile(); noTransport.retainAuthenticatedCleanupOwner(() => true);
    assert.equal(noTransport.resumableLogin(), null);
    assert.equal((await noTransport.adoptRole('passenger')).code, 'AUTH_STALE', 'without a transport the owner stays cleanup-only');
    phone = null;
    const noPhone = make(); await noPhone.reconcile(); noPhone.retainAuthenticatedCleanupOwner(() => true);
    assert.equal(noPhone.resumableLogin(), null);
    phone = '+79000000001';
    const stale = make(); await stale.reconcile(); stale.retainAuthenticatedCleanupOwner(() => live);
    live = false;
    assert.equal(stale.resumableLogin(), null);
    assert.equal((await stale.adoptRole('passenger')).code, 'AUTH_STALE');
    live = true;
    const swapped = make(); await swapped.reconcile(); swapped.retainAuthenticatedCleanupOwner(() => true);
    record = { token: 'token-c', userId: 'c' };
    assert.equal(swapped.resumableLogin(), null);
    assert.equal((await swapped.adoptRole('passenger')).code, 'AUTH_STALE');
    assert.equal(switches.length, 0, 'none of the refused cases reached the server');
  });
  await check('#1177: onboarding resumes a reloaded login only after the explicit role choice', async () => {
    const source = readFileSync(new URL('../public/src/screens/onboarding.js', import.meta.url), 'utf8');
    const app = readFileSync(new URL('../public/src/app.js', import.meta.url), 'utf8');
    assert.match(app, /switchActiveRole: role => putSessionActiveRole\(role\)/);
    assert.match(app, /resumableLogin: \(\) => bootSession\.resumableLogin\(\)/);
    assert.match(source, /if \(reloadedLoginResumable\(\)\) \{\s*void resumeReloadedLogin\(draft\.role\);/);
    assert.match(source, /result = await auth\.adoptRole\(role\)/);
    assert.match(source, /if \(result\?\.code === 'ROLE_NOT_GRANTED'\) \{\s*enterAccess\(attempt, result\.roles \|\| \[\]\);/);
    // A resumed attempt is marked verified, so Back onto the code step re-confirms through
    // auth.resumeLogin() instead of verifying a code nobody requested (Codex P2 on #1194).
    assert.match(source, /if \(result\?\.ok === true \|\| result\?\.code === 'ROLE_NOT_GRANTED'\) \{[\s\S]{0,420}verifiedResponseReceived = true;/);
    assert.match(source, /if \(verifiedResponseReceived\) \{\s*result = await auth\.resumeLogin\(\);/);
    // Never automatic: the resume has exactly one caller, the role step's «Продолжить».
    assert.equal(source.match(/resumeReloadedLogin\(/g).length, 2, 'one definition, one call');
  });

  await check('app registers rebound and reloaded onboarding contexts as handoff owners', async () => {
    const source = readFileSync(new URL('../public/src/app.js', import.meta.url), 'utf8');
    assert.match(source, /if \(recoveredLogin\) \{[\s\S]*onboardingHandoffOwner = context/);
    assert.match(source, /retainAuthenticatedCleanupOwner\(\(\) => context\.isCurrent\(\)\)[\s\S]*onboardingHandoffOwner = context/);
  });
  for (const scenario of ['same-actor', 'same-actor-rotation', 'foreign-actor', 'foreign-candidate', 'logout']) {
    await check('actual app cross-tab storage: ' + scenario, async () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--storage-sync-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }
  for (const scenario of ['anonymous-read-denied', 'readback-null', 'rollback-read-denied',
    'remove-denied', 'remove-noop', 'foreign-replacement']) {
    await check('real auth-token rollback: ' + scenario, async () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--auth-rollback-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }

  await check('authority rejection keeps handoff pinned when terminal credential removal fails', async () => {
    let record = { token: 'token-a', userId: 'a' }, allowDrop = false;
    const c = create({ backendEnabled: () => true,
      readToken: () => record?.token ?? null, readUserId: () => record?.userId ?? null,
      writeAuth: next => { record = next; return true; },
      dropAuth: () => {
        if (!allowDrop) return false;
        record = null;
        return true;
      },
      requestSession: async () => sessionFor('b', 'driver') });
    const result = await c.beginLogin({
      expectedRole: 'passenger',
      resetAccount: () => true,
    })(verified('b', 'passenger'));
    assert.equal(result.ok, false);
    assert.equal(result.code, 'AUTH_STORAGE_FAILED');
    assert.equal(c.hasUncommittedLogin(), true,
      'failed terminal removal must retain handoff ownership');
    assert.equal(record.token, 'token-b');
    assert.equal(record.userId, 'b');
    allowDrop = true;
    assert.equal(c.abandonLogin(), true, 'Back retries the pending credential removal');
    assert.equal(record, null);
    assert.equal(c.hasUncommittedLogin(), false);
    assert.equal(c.getSnapshot().state, 'ANONYMOUS');
  });
  await check('full-flow account switch cannot reuse previous driver draft data', async () => {
    const source = readFileSync(new URL('../public/src/screens/onboarding.js', import.meta.url), 'utf8');
    assert.match(source, /function clearAccountDerivedDraft\(\)/);
    assert.match(source, /draft\.docs\.clear\(\)/);
    assert.match(source, /accountBoundaryResetDuringLogin \? \{\} : \(currentUser\.driverDocuments \|\| \{\}\)/);
  });
  await check('explicit Guest transition clears stored auth and publishes ANONYMOUS without a handoff', async () => {
    let record = { token: 'driver-token', userId: 'driver-a' };
    const c = create({ backendEnabled: () => true,
      readToken: () => record?.token ?? null, readUserId: () => record?.userId ?? null,
      dropAuth: () => { record = null; },
      requestSession: async () => sessionFor('driver-a', 'driver') });
    assert.equal(c.enterGuest(), true);
    assert.equal(record, null);
    assert.equal(c.getSnapshot().state, 'ANONYMOUS');
  });
  await check('logout/Guest stay fail-closed when credential removal cannot be confirmed', async () => {
    let record = { token: 'token-b', userId: 'b' }, allowDrop = true;
    const c = create({ backendEnabled: () => true,
      readToken: () => record?.token ?? null, readUserId: () => record?.userId ?? null,
      writeAuth: next => { record = next; return true; },
      dropAuth: () => {
        if (!allowDrop) return false;
        record = null;
        return true;
      },
      requestSession: async () => passenger('b') });
    assert.equal((await c.beginLogin()(verified())).ok, true);
    allowDrop = false;
    assert.equal(c.abandonLogin(), false);
    assert.equal(c.hasUncommittedLogin(), true, 'failed removal keeps handoff ownership for retry');
    assert.equal(record.token, 'token-b');
    assert.equal(record.userId, 'b');
    assert.equal(c.getSnapshot().state, 'SESSION_UNKNOWN');
    assert.equal(c.getSnapshot().error.code, 'AUTH_STORAGE_FAILED');
    allowDrop = true;
    assert.equal(c.abandonLogin(), true, 'second Back can retry credential removal');
    assert.equal(c.hasUncommittedLogin(), false);
    assert.equal(record, null);
    assert.equal(c.getSnapshot().state, 'ANONYMOUS');

    const guest = create({ backendEnabled: () => true,
      readToken: () => 'driver-token', readUserId: () => 'driver-a',
      dropAuth: () => false });
    assert.equal(guest.enterGuest(), false);
    assert.equal(guest.getSnapshot().state, 'SESSION_UNKNOWN');
    assert.equal(guest.getSnapshot().error.code, 'AUTH_STORAGE_FAILED');
  });
  await check('verified Back abandonment clears the complete local-session boundary', async () => {
    const source = readFileSync(new URL('../public/src/screens/onboarding.js', import.meta.url), 'utf8');
    assert.match(source, /const hadHandoff = auth\?\.hasUncommittedLogin\?\.\(\) === true/);
    assert.match(source, /void detach\('abandon'\)/);
    const app = readFileSync(new URL('../public/src/app.js', import.meta.url), 'utf8');
    assert.match(app, /resetLocalSession\(\{ allowForeignDetach: true, expectedAuth \}\)/);
    assert.match(app, /commitOnboardingDetach\(controller\)/);
  });
  await check('legacy local profile reset clears captured driver drafts without a prior bearer', async () => {
    const source = readFileSync(new URL('../public/src/screens/onboarding.js', import.meta.url), 'utf8');
    assert.match(source, /accountBoundaryResetDuringLogin = true/);
    assert.match(source, /clearAccountDerivedDraft\(\)/);
    assert.match(source, /const prevDocs = accountBoundaryResetDuringLogin \? \{\}/);
  });
  await check('detached recovery exposes confirmed phone and commits it before consuming ownership', async () => {
    let current = true, record = { token: 'token-a', userId: 'a' }, committed = null;
    const c = create({ backendEnabled: () => true,
      readToken: () => record?.token ?? null, readUserId: () => record?.userId ?? null,
      writeAuth: next => { record = next; return true; },
      dropAuth: () => { record = null; return true; },
      requestSession: async () => passenger('b') });
    assert.equal((await c.beginLogin({ isCurrent: () => current })(verified(), '+15550000009')).ok, true);
    current = false;
    const projection = c.recoveryProjection();
    assert.equal(projection.phone, '+15550000009');
    assert.equal(projection.user.phoneVerified, true);
    assert.equal(c.finishRecovery(p => { committed = p; }), true);
    assert.equal(committed.phone, '+15550000009');
    assert.equal(c.hasUncommittedLogin(), false);
  });
  await check('normal local logout can publish ANONYMOUS in the boot controller', async () => {
    let record = null;
    const c = create({ backendEnabled: () => true,
      readToken: () => record?.token ?? null, readUserId: () => record?.userId ?? null });
    assert.equal(c.adoptAnonymousAfterExternalLogout(), true);
    assert.equal(c.getSnapshot().state, 'ANONYMOUS');
    const appSource = readFileSync(new URL('../public/src/app.js', import.meta.url), 'utf8');
    assert.match(appSource,
      /setLocalLogoutObserver\(\(\) => !isBackendEnabled\(\)[\s\S]*adoptAnonymousAfterExternalLogout\(\)\)/,
      'backend OFF logout preserves LOCAL_DEMO_BOOT instead of adopting ANONYMOUS');
  });
  await check('per-tab auth pin blocks a bearer replaced by another tab', async () => {
    const auth = await import('../public/src/auth_token.js');
    globalThis.localStorage = storage();
    auth.clearAuth();
    assert.equal(auth.setAuth({ base: fixtureBase, token: 'token-a', userId: 'a' }), true);
    localStorage.setItem('bazardrive.auth.v1',
      JSON.stringify({ token: 'token-b', userId: 'b', phone: null }));
    assert.equal(auth.getAuthToken(), null);
    assert.equal(auth.getAuthUserId(), null);
    assert.equal(auth.setAuth({ base: fixtureBase, token: 'token-b', userId: 'b' }), true,
      'explicit same-tab replacement can claim the new actor');
    assert.equal(auth.getAuthToken(), 'token-b');
    auth.clearAuth();
  });
  await check('foreign-tab logout preserves the replacement credential and shared cache', async () => {
    const auth = await import('../public/src/auth_token.js');
    const boundary = await import('../public/src/storage_boundary.js');
    globalThis.localStorage = storage();
    auth.clearAuth();
    assert.equal(auth.setAuth({ base: fixtureBase, token: 'token-a', userId: 'a' }), true);
    localStorage.setItem('bazardrive.ride_orders.v1',
      JSON.stringify([{ id: 'b-private-order' }]));
    localStorage.setItem('bazardrive.auth.v1',
      JSON.stringify({ token: 'token-b', userId: 'b', phone: null }));

    const cleared = boundary.clearUserScopedStorage();
    assert.equal(cleared, auth.AUTH_CLEAR_FOREIGN);
    assert.equal(JSON.parse(localStorage.getItem('bazardrive.auth.v1')).userId, 'b');
    assert.ok(localStorage.getItem('bazardrive.ride_orders.v1').includes('b-private-order'));
    assert.equal(auth.getAuthToken(), null);

    assert.equal(auth.setAuth({ base: fixtureBase, token: 'token-b', userId: 'b' }), true);
    auth.clearAuth();
  });

  await check('anonymous boot pin treats a later credential as foreign on clear', async () => {
    const auth = await import('../public/src/auth_token.js');
    globalThis.localStorage = storage();
    auth.clearAuth();
    auth.pinAuthTabUser(null);
    localStorage.setItem('bazardrive.auth.v1',
      JSON.stringify({ token: 'token-b', userId: 'b', phone: null }));
    assert.equal(auth.clearAuth(), auth.AUTH_CLEAR_FOREIGN);
    assert.equal(JSON.parse(localStorage.getItem('bazardrive.auth.v1')).userId, 'b');
    assert.equal(auth.getAuthToken(), null);
    assert.equal(auth.setAuth({ base: fixtureBase, token: 'token-b', userId: 'b' }), true);
    auth.clearAuth();
  });

  await check('recovered handoff can transfer UI ownership and finish without a second OTP', async () => {
    let current = true, nextCurrent = true;
    const f = loginFixture();
    assert.equal((await f.begin({ isCurrent: () => current })(verified(), '+79990000001')).ok, true);
    current = false;
    assert.ok(f.c.recoveryProjection());
    const projection = f.c.rebindRecoveryOwner(() => nextCurrent);
    assert.equal(projection.user.userId, 'b');
    assert.equal(f.c.roleConfirmed('passenger'), true);
    assert.equal(f.c.finishLogin(), true);
    assert.equal(f.c.hasUncommittedLogin(), false);
  });

  await check('foreign-detached Guest projection stays tab-local', async () => {
    const source = readFileSync(new URL('../public/src/app.js', import.meta.url), 'utf8');
    assert.match(source, /result === AUTH_CLEAR_FOREIGN[\s\S]*user\.setCacheOnly/);
    const stateSource = readFileSync(new URL('../public/src/state.js', import.meta.url), 'utf8');
    assert.match(stateSource, /setCacheOnly\(patch\)[\s\S]*cache = normalize\(\{ \.\.\.cache, \.\.\.patch \}\)/);
    const appSource = readFileSync(new URL('../public/src/app.js', import.meta.url), 'utf8');
    assert.match(appSource, /pendingRecoveryTransfer[\s\S]*rebindRecoveryOwner/);
  });

  await check('boot pins the initial actor before request and retry cannot adopt a replacement', async () => {
    let record = { token: 'token-a', userId: 'a' };
    let pinned = null;
    let calls = 0;
    const pendingBoot = deferred();
    const readOwned = key => {
      if (pinned && record?.userId !== pinned) return null;
      return record?.[key] ?? null;
    };
    const c = create({ backendEnabled: () => true,
      readToken: () => readOwned('token'),
      readUserId: () => readOwned('userId'),
      pinTabUser: userId => { pinned = userId; return true; },
      requestSession: async () => { calls++; return pendingBoot.promise; } });

    const first = c.reconcile();
    await flush();
    assert.equal(pinned, 'a');
    assert.equal(calls, 1);

    record = { token: 'token-b', userId: 'b' };
    pendingBoot.resolve(sessionFor('a', 'passenger'));
    await first;
    assert.equal(c.getSnapshot().state, 'SESSION_UNKNOWN');
    assert.equal(c.getSnapshot().error.code, 'AUTH_IDENTITY_MISMATCH');

    const retry = await c.reconcile();
    assert.equal(retry.state, 'ANONYMOUS');
    assert.equal(calls, 1);
    assert.equal(pinned, 'a');
  });
  await check('uncommitted handoff sentinel remains true until finishLogin commits', async () => {
    const f = loginFixture();
    assert.equal((await f.begin()(verified())).ok, true);
    assert.equal(f.c.hasUncommittedLogin(), true);
    assert.equal(f.c.finishLogin(), true);
    assert.equal(f.c.hasUncommittedLogin(), false);
  });
  await check('app pins incomplete authority and verifies recovery before profile mutation', async () => {
    const source = readFileSync(new URL('../public/src/app.js', import.meta.url), 'utf8');
    assert.match(source, /hasUncommittedLogin\(\) \|\| authenticatedIncomplete/);
    assert.match(source, /authenticatedIncomplete[\s\S]*path !== '\/onboarding'/);
    const projection = source.indexOf('const projection = bootSession.recoveryProjection()');
    const incomplete = source.indexOf('if (incomplete) {', projection);
    const mutation = source.indexOf('user.set({', incomplete);
    const route = source.indexOf("go('/onboarding')", incomplete);
    assert.ok(projection >= 0 && incomplete > projection && mutation > incomplete && route > mutation,
      'incomplete recovery must obtain an ownership-checked projection before account mutation and route');
    const incompleteBlock = source.slice(incomplete, route);
    assert.equal(incompleteBlock.includes('finishRecovery()'), false,
      'incomplete recovery must retain handoff ownership until onboarding commits or abandons');
  });
  await check('first login reset is distinguished from an A-to-B account switch', async () => {
    let record = null, reset = null;
    const c = create({ backendEnabled: () => true,
      readToken: () => record?.token ?? null, readUserId: () => record?.userId ?? null,
      writeAuth: next => { record = next; return true; }, dropAuth: () => { record = null; },
      requestSession: async () => passenger('b') });
    const result = await c.beginLogin({ resetAccount: info => { reset = info; } })(verified(), '+15550000001');
    assert.equal(result.ok, true);
    assert.equal(reset.accountSwitch, false);
    assert.equal(reset.priorUserId, null);
    assert.equal(reset.nextUserId, 'b');
  });
  await check('account switch aborts before persisting B when local reset fails', async () => {
    let record = { token: 'token-a', userId: 'a' }, writes = 0;
    const c = create({ backendEnabled: () => true,
      readToken: () => record?.token ?? null, readUserId: () => record?.userId ?? null,
      writeAuth: next => { writes++; record = next; return true; },
      dropAuth: () => true,
      requestSession: async () => passenger('b') });
    const result = await c.beginLogin({ resetAccount: () => false })(verified());
    assert.equal(result.ok, false);
    assert.equal(result.code, 'AUTH_STORAGE_FAILED');
    assert.equal(writes, 0);
    assert.deepEqual(record, { token: 'token-a', userId: 'a' });
  });
  await check('persisted authenticated-incomplete gate and retained recovery ownership are explicit', async () => {
    const source = readFileSync(new URL('../public/src/app.js', import.meta.url), 'utf8');
    assert.match(source, /snapshot\.state === 'AUTHENTICATED'[\s\S]*user\.get\(\)\.onboarded !== true/);
    assert.match(source, /const projection = bootSession\.recoveryProjection\(\)[\s\S]*if \(incomplete\) \{[\s\S]*go\('\/onboarding'\)/);
    const incompleteBlock = source.match(/if \(incomplete\) \{([\s\S]*?)\n      \}/)?.[1] || '';
    assert.equal(incompleteBlock.includes('finishRecovery()'), false,
      'incomplete recovery must retain handoff ownership');
  });
  await check('ungranted verify retains authenticated identity without granting selected role', async () => {
    let current = true;
    const rolelessVerify = { token: 'token-b', user: {
      userId: 'b', activeRole: null, phoneVerified: true, roles: [] } };
    const f = loginFixture({ requestSession: async () => ({
      user: { userId: 'b', sessionId: 'session-b', activeRole: null, phoneVerified: true },
    }) });
    const result = await f.begin({ isCurrent: () => current })(rolelessVerify);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'ROLE_AUTHORITY_REQUIRED');
    assert.equal(result.handoffInstalled, true,
      'verified identity is retained while role authority remains absent');
    assert.equal(f.record().userId, 'b');
    assert.equal(f.record().token, 'token-b');
    assert.equal(f.c.getSnapshot().state, 'AUTHENTICATED');
    assert.equal(f.c.getSnapshot().user.activeRole, null);
    assert.equal(f.c.passengerConfirmed(), false);
    current = false;
    assert.equal(f.c.recoveryConfirmed(), false,
      'detaching cannot turn identity-only authentication into role authority');
    assert.equal(f.c.finishRecovery(), false);
  });
  await check('session retry uses stored identity without repeating verify or account cleanup', async () => {
    let requests = 0;
    const f = loginFixture({ requestSession: async () => {
      if (++requests === 1) throw Object.assign(new Error('fixture'), { code: 'SESSION_LOOKUP_FAILED' });
      return passenger('b');
    } });
    assert.equal((await f.begin()(verified())).ok, false);
    assert.equal((await f.c.resumeLogin()).ok, true);
    assert.equal(requests, 2); assert.equal(f.clears(), 1);
  });
  await check('identity may survive verify-role mismatch but authority requires both responses', async () => {
    for (const change of [
      p => { p.user.roles = []; },
      p => { p.user.activeRole = null; },
      p => { p.user.activeRole = 'driver'; },
    ]) {
      const f = loginFixture(), payload = verified(); change(payload);
      const result = await f.begin()(payload);
      assert.equal(result.ok, false);
      assert.equal(result.code, 'ROLE_AUTHORITY_REQUIRED');
      assert.equal(result.handoffInstalled, true);
      assert.equal(f.record().userId, 'b', 'verified identity B replaces A');
      assert.equal(f.record().token, 'token-b');
      assert.equal(f.c.getSnapshot().state, 'AUTHENTICATED');
      assert.equal(f.c.passengerConfirmed(), false,
        'verify-role mismatch cannot grant passenger authority');
    }

    {
      const f = loginFixture(), payload = verified();
      payload.user.phoneVerified = false;
      const result = await f.begin()(payload);
      assert.equal(result.ok, false);
      assert.equal(result.handoffInstalled, false);
      assert.equal(f.record().userId, 'a',
        'unverified identity cannot replace the current actor');
      assert.equal(f.record().token, 'token-a');
    }

    for (const change of [p => { p.user.activeRole = null; }, p => { p.user.phoneVerified = false; }]) {
      const session = passenger('b'); change(session);
      const f = loginFixture({ requestSession: async () => session });
      assert.equal((await f.begin()(verified())).ok, false,
        'post-verify session must retain role + phone authority');
      assert.equal(f.c.passengerConfirmed(), false);
    }
  });
  await check('stale OTP completion and late session cannot install an older actor', async () => {
    const f = loginFixture();
    const old = f.begin(), latest = f.begin();
    assert.equal((await old(verified('old'))).code, 'AUTH_STALE');
    assert.equal(f.record().userId, 'a');
    assert.equal((await latest(verified())).ok, true);
    const late = deferred(); let current = true;
    const g = loginFixture({ requestSession: () => late.promise });
    const task = g.begin({ isCurrent: () => current })(verified());
    await flush(); current = false;
    late.resolve(passenger('b'));
    assert.equal((await task).ok, false);
    assert.notEqual(g.c.getSnapshot().state, 'AUTHENTICATED');
  });
  await check('malformed verify never persists or clears another account', async () => {
    const f = loginFixture();
    assert.equal((await f.begin()({ token: 'incomplete', user: {} })).ok, false);
    assert.equal(f.record().userId, 'a'); assert.equal(f.clears(), 0);
  });
  await check('real clearAuth reports a retained credential instead of completing logout', async () => {
    globalThis.__BD_API_BASE__ = fixtureBase;
    const auth = await import('../public/src/auth_token.js');
    const sticky = storage();
    globalThis.localStorage = sticky;
    assert.equal(auth.setAuth({ base: fixtureBase, token: 'sticky-token', userId: 'sticky-user' }), true);
    const confirmed = createRuntime({ backendEnabled: () => true,
      requestSession: async () => passenger('sticky-user') });
    assert.equal((await confirmed.reconcile()).state, 'AUTHENTICATED');
    assert.equal(auth.isAuthCandidate(), false);
    const originalRemove = localStorage.removeItem;
    localStorage.removeItem = key => {
      if (key === 'bazardrive.auth.v1') return;
      originalRemove(key);
    };
    assert.equal(auth.clearAuth(), false);
    assert.ok(sticky.getItem('bazardrive.auth.v1'));
    globalThis.localStorage = storage();
    auth.clearAuth();
  });
  for (const failure of ['write', 'readback', 'wrong-user']) {
    await check('real auth_token storage failure blocks handoff: ' + failure, async () => {
      const auth = await import('../public/src/auth_token.js');
      globalThis.localStorage = storage();
      auth.clearAuth();
      assert.equal(auth.setAuth({ base: fixtureBase, token: 'old-token', userId: 'a' }), true);
      const prior = createRuntime({ backendEnabled: () => true,
        requestSession: async () => passenger('a') });
      assert.equal((await prior.reconcile()).state, 'AUTHENTICATED');
      const originalSet = localStorage.setItem;
      localStorage.setItem = (key, value) => {
        if (failure === 'write') throw new Error('fixture storage denied');
        originalSet(key, failure === 'wrong-user'
          ? JSON.stringify({ ...JSON.parse(value), userId: 'wrong' }) : value);
      };
      if (failure === 'readback') {
        const originalGet = localStorage.getItem;
        localStorage.getItem = key => {
          const value = originalGet(key);
          if (value?.includes('token-b')) throw new Error('fixture read denied');
          return value;
        };
      }
      let requests = 0;
      const c = createRuntime({ backendEnabled: () => true,
        requestSession: async () => { requests++; return passenger('b'); } });
      const result = await c.beginLogin()(verified());
      assert.equal(result.code, failure === 'wrong-user' ? 'AUTH_STALE' : 'AUTH_STORAGE_FAILED',
        'storage failure or a foreign replacement must block the handoff');
      assert.equal(c.getSnapshot().state, 'SESSION_UNKNOWN');
      assert.equal(c.passengerConfirmed(), false); assert.equal(requests, 0);
      assert.equal(auth.getAuthToken(), null);
      if (failure === 'wrong-user') {
        const raw = JSON.parse(localStorage.getItem('bazardrive.auth.v1'));
        assert.equal(raw.userId, 'wrong', 'foreign credential is preserved, not deleted/overwritten');
      }
      globalThis.localStorage = storage(); auth.clearAuth();
    });
  }
  for (const scenario of ['stable-guest', 'handoff-guest', 'recovered-guest', 'candidate-guest',
    'handoff-abandon', 'recovered-abandon', 'stable-guest-lookup', 'handoff-guest-revoke',
    'handoff-guest-network', 'stable-guest-abort', 'stable-guest-protocol', 'handoff-abandon-revoke',
    'stable-guest-storage', 'candidate-guest-storage', 'candidate-guest-ambiguous', 'stable-guest-ambiguous',
    'stable-guest-ambiguous-foreign', 'stable-guest-ambiguous-rotation', 'stable-guest-foreign',
    'stable-guest-rotation', 'handoff-abandon-foreign', 'stable-guest-preforeign', 'stable-guest-prerotation',
    'handoff-abandon-preforeign', 'stable-guest-disposed', 'handoff-abandon-disposed', 'anonymous-guest',
    'off-guest', 'anonymous-abandon', 'requested-back', 'verifyonly-back', 'deferred-guest',
    'deferred-guest-preforeign', 'deferred-guest-malformed']) {
    await check('B2-B1 actual app/onboarding: ' + scenario, () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--onboarding-detach-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }
  for (const scenario of ['network', 'expired', 'wrong-owner', 'wrong-name', 'late-account-change',
    'late-backend-change', 'forbidden', 'unsupported', 'format', 'large', 'unavailable', 'legacy', 'autofill']) {
    await check('own name: ' + scenario, () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--profile-name-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }
  for (const role of ['passenger', 'driver']) {
    for (const scenario of ['expired', 'autofill-keep', 'autofill-save']) {
      await check(role + ' full name wizard: ' + scenario, () => {
        execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--name-wizard-case', scenario, role],
          { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
      });
    }
  }
  for (const scenario of ['same', 'foreign', 'other-backend', 'cleanup-retry', 'denied', 'unavailable', 'mismatch', 'protected',
    'late-current', 'late-renewed', 'late-backend', 'delayed-logout']) {
    await check('R2 data/credential boundary: ' + scenario, () =>
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--recovery-boundary-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 }));
  }
  for (const scenario of ['expired', 'network', 'legacy', 'autofill']) {
    await check('driver name editor: ' + scenario, () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--profile-name-case', scenario, 'driver'],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }
  for (const scenario of ['success', 'account-switch', 'mismatch', 'retry', 'storage-failure',
    'authority-loss-finish', 'verify-switch-reonboard', 'guest-after-verify', 'back-exit-after-verify',
    'off-demo']) {
    await check('actual app/onboarding handoff: ' + scenario, async () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--login-handoff-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }
  for (const scenario of ['response', 'trip']) {
    await check('actual app chat on a live backend — response thread locked, ride thread served (#825 R7): ' + scenario, async () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--chat-preselect-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }
  for (const scenario of ['driver-no-draft', 'driver-passenger-draft', 'driver-legacy-draft', 'driver-intent',
    'driver-own-draft', 'passenger-own-draft', 'driver-save', 'off-switch', 'tab-passenger-draft',
    'passenger-tab-driver-default', 'passenger-drafts-own', 'passenger-drafts-foreign']) {
    await check('actual app role UX — role-scoped draft and «Перейти в режим пассажира» (#1140, BD-UX-ROLES-03): ' + scenario, async () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--role-ux-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }
  for (const scenario of ['length-code', 'length-code-over-dev', 'length-dev', 'length-none', 'length-bogus',
    'rate-limited-minutes', 'rate-limited-seconds', 'rate-limited-no-wait', 'invalid-phone', 'send-failure',
    'locked-wait', 'locked-code']) {
    await check('actual app/onboarding OTP limits (#1143, BD-AUTH-OTP-CLIENT-01): ' + scenario, async () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--otp-limits-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }
  for (const scenario of ['not-granted', 'not-granted-approved', 'not-granted-exit', 'granted-inactive',
    'switch-failure-retry', 'switch-failure-twice', 'switch-retry-revoked']) {
    await check('actual app/onboarding chosen-role access (K4, BD-AUTH-POLICY-01C-1): ' + scenario, async () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--login-access-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }
  for (const scenario of ['both-ways', 'failure-retry', 'unconfirmed', 'foreign-reply', 'session-lost',
    'not-granted', 'not-granted-close', 'passenger-mode-feed', 'passenger-mode-refused']) {
    await check('actual app/profile server role switch (BD-AUTH-POLICY-01C-2): ' + scenario, async () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--profile-role-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }
  for (const scenario of ['responses-refused', 'responses-unavailable']) {
    await check('actual app /responses role gate (BD-AUTH-POLICY-01B-C K3-2): ' + scenario, async () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--role-gate-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }
  for (const [flag, label] of [['--earnings-nav-case', 'driver earnings sheet navigates once (#1048)'],
    ['--omd-mode-case', 'order-map-draft: only the schedule tabs are mode clicks (#1085)']]) {
    await check(label, async () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), flag],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }
  for (const scenario of ['adopt-driver', 'adopt-passenger', 'divergent-override', 'in-sync', 'read-failure', 'session-gone', 'role-preview']) {
    await check('actual app/profile adopts the server role on mount (#1086, #1088): ' + scenario, async () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--profile-sync-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }
  for (const scenario of ['phone-switch', 'back-only', 'same-phone-request', 'late-session',
    'retry-match', 'retry-mismatch', 'retry-credential-before', 'retry-credential-during']) {
    await check('actual app OTP/retry repair: ' + scenario, async () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--repair-handoff-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }

  await check('A: backend OFF skips token lookup and all session requests', async () => {
    const c = fixture({ backendEnabled: () => false,
      readToken() { throw Error('OFF read token'); },
      requestSession() { throw Error('OFF request'); } });
    assert.equal((await c.reconcile()).state, 'LOCAL_DEMO_BOOT');
    assert.equal(admit(c.getSnapshot(), '/driver-map'), true);
  });
  await check('B: no bearer is ANONYMOUS, never a local authenticated product', async () => {
    const c = fixture({ readToken: () => null, requestSession() { throw Error('no-token request'); } });
    const s = await c.reconcile();
    assert.equal(s.state, 'ANONYMOUS'); assert.equal(s.user, null);
    assert.equal(admit(s, '/driver-map'), '/onboarding');
    assert.equal(admit(s, '/welcome'), true);
  });
  await check('B2: AUTHENTICATED keeps the auth entry clear of the welcome guard (#1043)', async () => {
    const c = fixture({ requestSession: async () => ({ user: userDTO() }) });
    const s = await c.reconcile();
    assert.equal(s.state, 'AUTHENTICATED');
    assert.deepEqual(admit(s, '/onboarding'), { skipWelcome: true });
    assert.equal(admit(s, '/welcome'), true);
    assert.equal(admit(s, '/driver-map'), true);
  });
  await check('C: confirmed DTO is immutable identity only', async () => {
    const dto = { ...userDTO(), roles: ['driver'], readiness: true };
    const c = fixture({ requestSession: async () => ({ user: dto }) });
    const s = await c.reconcile();
    assert.equal(s.state, 'AUTHENTICATED'); assert.deepEqual(s.user, userDTO());
    assert.equal(s.grants, 'UNKNOWN'); assert.equal(s.readiness, 'UNKNOWN');
    assert.ok(Object.isFrozen(s) && Object.isFrozen(s.user));
    dto.userId = 'changed'; assert.equal(s.user.userId, 'user-a');
  });
  await check('C: nullable activeRole and false phoneVerified do not invalidate identity', async () => {
    const c = fixture({ requestSession: async () => ({
      user: { ...userDTO(), activeRole: null, phoneVerified: false },
    }) });
    assert.equal((await c.reconcile()).state, 'AUTHENTICATED');
  });
  await check('D: explicit null is anonymous; no mock fallback', async () => {
    const c = fixture({ requestSession: async () => ({ user: null }) });
    assert.equal((await c.reconcile()).state, 'ANONYMOUS');
  });

  globalThis.localStorage = storage();
  const realAuthForApiMapping = await import('../public/src/auth_token.js');
  realAuthForApiMapping.clearAuth();
  assert.equal(realAuthForApiMapping.setAuth({
    base: fixtureBase, token: 'fixture-token', userId: 'fixture-user',
  }), true);
  globalThis.__BD_API_BASE__ = 'https://api.invalid';
  for (const kind of ['503', 'network', '401']) {
    await check('E/F: actual API mapping keeps ' + kind + ' UNKNOWN with bearer retained', async () => {
      globalThis.fetch = async () => {
        if (kind === 'network') throw new TypeError('fixture offline');
        return response({ code: kind === '503' ? 'SESSION_LOOKUP_FAILED' : 'UNAUTHORIZED',
          retryable: kind === '503' }, Number(kind));
      };
      const c = createRuntime();
      const s = await c.reconcile();
      assert.equal(s.state, 'SESSION_UNKNOWN'); assert.equal(s.user, null);
      assert.equal(s.error.retryable, true);
      assert.ok(localStorage.getItem('bazardrive.auth.v1').includes('fixture-token'));
      assert.equal(admit(s, '/driver-map'), false);
    });
  }
  await check('G: malformed payloads never become anonymous/authenticated', async () => {
    for (const payload of [null, {}, [], { user: [] }, { user: false },
      { user: { ...userDTO(), userId: '' } }, { user: { ...userDTO(), sessionId: 1 } },
      { user: { ...userDTO(), activeRole: undefined } },
      { user: { ...userDTO(), activeRole: 'admin' } },
      { user: { ...userDTO(), phoneVerified: 'true' } }]) {
      const c = fixture({ requestSession: async () => payload });
      const s = await c.reconcile();
      assert.equal(s.state, 'SESSION_UNKNOWN'); assert.equal(s.error.code, 'SESSION_PROTOCOL');
    }
  });
  for (const oldKind of ['success', 'null', 'error']) {
    await check('H: superseded ' + oldKind + ' cannot replace the latest snapshot', async () => {
      const first = deferred(), second = deferred();
      const signals = [];
      const c = fixture({ readUserId: () => 'latest', requestSession: ({ signal }) => {
        signals.push(signal); return (signals.length === 1 ? first : second).promise;
      } });
      const p1 = c.reconcile(); await flush();
      const p2 = c.reconcile(); await flush();
      assert.equal(signals[0].aborted, true); assert.equal(signals[1].aborted, false);
      second.resolve({ user: userDTO('latest') });
      await p2; const latest = c.getSnapshot();
      if (oldKind === 'error') first.reject(new Error('old failure'));
      else first.resolve({ user: oldKind === 'null' ? null : userDTO('old') });
      await p1; await flush();
      assert.equal(c.getSnapshot(), latest); assert.equal(latest.user.userId, 'latest');
    });
  }
  for (const newest of ['anonymous', 'unknown']) {
    await check('H: late success cannot undo latest ' + newest, async () => {
      const first = deferred(); let calls = 0;
      const c = fixture({ requestSession: () => {
        if (++calls === 1) return first.promise;
        if (newest === 'unknown') throw new Error('current failure');
        return { user: null };
      } });
      const old = c.reconcile(); await flush(); await c.reconcile();
      const latest = c.getSnapshot(); first.resolve({ user: userDTO('old') });
      await old; await flush();
      assert.equal(c.getSnapshot(), latest);
      assert.equal(latest.state, newest === 'anonymous' ? 'ANONYMOUS' : 'SESSION_UNKNOWN');
    });
  }
  await check('timeout settles even an abort-ignoring request and ignores late success', async () => {
    const late = deferred(); let signal;
    const c = fixture({ timeoutMs: 5, requestSession: options => {
      signal = options.signal; return late.promise;
    } });
    const s = await c.reconcile();
    assert.equal(s.state, 'SESSION_UNKNOWN'); assert.equal(s.error.code, 'SESSION_TIMEOUT');
    assert.equal(signal.aborted, true);
    late.resolve({ user: userDTO('too-late') }); await flush();
    assert.equal(c.getSnapshot(), s);
  });
  await check('real router rechecks admission before a late loader mounts', async () => {
    const dom = installDOM();
    const router = await import('../public/src/router.js');
    const { user } = await import('../public/src/state.js');
    user.set({ welcomeSeen: true, role: 'passenger' });
    let allowed = true, disposed = 0;
    const late = deferred();
    router.setAdmissionGuard(() => allowed);
    router.register('/boot-proof', () => late.promise);
    router.start(); allowed = false;
    late.resolve({ view: new dom.Element(), dispose: () => disposed++ }); await flush();
    assert.equal(dom.elements.app.children.length, 0); assert.equal(disposed, 1);
    router.setAdmissionGuard(null);
  });

  for (const scenario of ['off', 'no-token', 'valid', 'legacy-mismatch', 'anonymous', 'anonymous-passenger',
    'retry-503', 'retry-network', 'retry-malformed']) {
    await check('actual app/router integration: ' + scenario, async () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--app-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }
  for (const scenario of ['welcome', 'onboarding', 'boot-proof']) {
    await check('actual app: authenticated-incomplete profile settles on /onboarding, no welcome loop (#1043): ' + scenario, async () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--app-authenticated-incomplete-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }
  for (const scenario of ['no-bearer', 'user-null', 'reconciling', 'unknown', 'off']) {
    await check('real router dev/docs exemption and product admission: ' + scenario, async () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--dev-docs-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }
  for (const scenario of ['valid', 'user-null', '503', 'network', 'malformed', 'no-bearer',
    'off', 'leave-pending', 'leave-unknown', 'hash-pending', 'hash-unknown']) {
    await check('actual app ScreenOps boot: ' + scenario, async () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--app-dev-docs-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }
  for (const scenario of ['no-bearer', 'user-null', 'user-null-foreign', 'role-null', 'role-passenger', 'role-driver',
    'reconciling', 'unknown', 'authenticated', 'off']) {
    await check('actual app/router/screens Guest boundary: ' + scenario, async () => {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--guest-public-case', scenario],
        { stdio: 'pipe', encoding: 'utf8', timeout: 15000 });
    });
  }
  console.log('auth-session-bootstrap: ' + count + ' behavioral checks PASS');
}
