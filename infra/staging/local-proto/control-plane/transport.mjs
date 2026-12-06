import { BODY_LIMIT, HOST, ORIGIN, failure, httpResult, parseRequest } from './protocol.mjs';
import { BROWSER, NATIVE } from './fixtures.mjs';

function browserHead(meta) {
  const bad = { status: 400, reason: 'BAD_REQUEST' };
  if (!meta || meta.method !== 'POST') return { ...bad, status: 405 };
  if (meta.path !== '/preview') return { ...bad, status: 404 };
  if (!Array.isArray(meta.fields) || meta.fields.length > 64) return bad;
  const h = new Map();
  let bytes = 0;
  for (const pair of meta.fields) {
    if (!Array.isArray(pair) || pair.length !== 2) return bad;
    const [name, value] = pair;
    if (typeof name !== 'string' || name.length > 64 || typeof value !== 'string' || value.length > 8192) return bad;
    bytes += Buffer.byteLength(name) + Buffer.byteLength(value) + 4;
    const key = name.toLowerCase();
    if (bytes > 8192 || !/^[a-z0-9-]+$/.test(key) || /[\r\n\0]/.test(value) || h.has(key)) return bad;
    h.set(key, value);
  }
  if (h.get('host') !== HOST || h.get('origin') !== ORIGIN) return { status: 403, reason: 'OUT_OF_SCOPE' };
  if (h.has('content-encoding') || !/^application\/json(?:;[ \t]*charset=utf-8)?$/i.test(h.get('content-type') ?? '')) return { ...bad, status: 415 };
  const allowed = ['host', 'origin', 'content-length', 'content-type', 'x-preview-challenge'];
  if ([...h.keys()].some(k => !allowed.includes(k))) return bad;
  const length = h.get('content-length');
  if (typeof length !== 'string' || !/^[1-9][0-9]*$/.test(length)) return bad;
  const proof = h.get('x-preview-challenge');
  if (typeof proof !== 'string' || proof.length > 128) return { reason: 'CSRF', status: 403 };
  return { length: Number(length), proof };
}

// Explicit in-process byte adapters, not listening HTTP or OS peer implementations.
export function makeTransports(auth, admission, clock) {
  const readers = new Set(), counts = new Map();
  let closed = false, allocated = 0, peakBytes = 0, peakReaders = 0, peakPrincipal = 0;
  const deny = reason => failure(auth.instance, reason);
  function open(kind, peer, proof) {
    const browser = kind === BROWSER;
    const format = (body, status) => browser ? httpResult(body, status) : body;
    const s = auth.identity(peer, kind), owner = s?.peer.principalId;
    const count = counts.get(owner) ?? 0;
    const deferred = Promise.withResolvers();
    const prefix = Buffer.alloc(4);
    let prefixUsed = 0, body = null, used = 0, timer = null, done = false;
    let lastMono = clock.mono(), deadline = lastMono + 3000;

    function detach() {
      done = true;
      clock.clearTimer(timer);
      if (body) allocated -= body.length;
      body = null;
      if (readers.delete(cancel)) {
        const left = counts.get(owner) - 1;
        if (left) counts.set(owner, left); else counts.delete(owner);
      }
    }
    function reject(reason, status) {
      if (!done) { detach(); deferred.resolve(format(deny(reason), status)); }
    }
    function cancel() { reject('EXPIRED'); }
    function withinDeadline() {
      const at = clock.mono();
      if (!Number.isFinite(at) || at < lastMono) reject('TIME_UNTRUSTED');
      else if (!done && at >= deadline) reject('BAD_REQUEST', 408);
      lastMono = at;
      return !done;
    }
    function arm() {
      clock.clearTimer(timer);
      timer = clock.setTimer(() => {
        if (withinDeadline()) arm();
      }, Math.max(0, Math.ceil(deadline - clock.mono())));
    }
    function begin(length) {
      if (length > BODY_LIMIT) return reject('BAD_REQUEST', 413);
      if (!Number.isInteger(length) || length < 1) return reject('BAD_REQUEST', 400);
      body = Buffer.alloc(length);
      allocated += length;
      peakBytes = Math.max(peakBytes, allocated);
      deadline = clock.mono() + 5000;
      arm();
    }
    function headers(meta) {
      if (!withinDeadline()) return;
      if (body) return reject('BAD_REQUEST', 400);
      const h = browserHead(meta);
      if (h.reason) return reject(h.reason, h.status);
      proof = h.proof;
      begin(h.length);
    }
    function write(chunk) {
      if (!withinDeadline()) return;
      if (!(chunk instanceof Uint8Array)) return reject('BAD_REQUEST', 400);
      if (!body && !browser) {
        const n = Math.min(4 - prefixUsed, chunk.length);
        prefix.set(chunk.subarray(0, n), prefixUsed);
        prefixUsed += n;
        if (prefixUsed < 4) return;
        begin(prefix.readUInt32BE());
        if (done) return;
        chunk = chunk.subarray(n);
      }
      if (!body || chunk.length > body.length - used) return reject('BAD_REQUEST', 400);
      body.set(chunk, used);
      used += chunk.length;
    }
    function end() {
      if (!withinDeadline()) return deferred.promise;
      if (!body || used !== body.length) {
        reject('BAD_REQUEST', 400);
        return deferred.promise;
      }
      let req;
      try { req = parseRequest(body); }
      catch (err) {
        reject(err.message === 'UNKNOWN_ACTION' ? 'UNKNOWN_ACTION' : 'BAD_REQUEST', 400);
        return deferred.promise;
      }
      detach(); // no raw body retained while waiting for admission
      const call = auth.transport(kind, peer, proof, req);
      if (call.reason) deferred.resolve(format(deny(call.reason)));
      else Promise.resolve(admission.submit(call)).then(
        value => deferred.resolve(format(admission.atDelivery(call, value))),
        () => deferred.resolve(format(deny('BUSY'))),
      );
      return deferred.promise;
    }
    if (closed) cancel();
    else if (!Number.isFinite(lastMono)) reject('TIME_UNTRUSTED');
    else if (!browser && !s) reject('NO_IDENTITY'); // an untrusted native server gets no frame
    else if (!browser && (typeof proof !== 'string' || proof.length > 128)) reject('OUT_OF_SCOPE');
    else if (s && s.role !== 'OPERATOR') reject('OUT_OF_SCOPE');
    else if (readers.size >= 32 || count >= 4) reject('BUSY');
    else {
      readers.add(cancel);
      counts.set(owner, count + 1);
      peakReaders = Math.max(peakReaders, readers.size);
      peakPrincipal = Math.max(peakPrincipal, count + 1);
      arm();
    }
    const frame = { write, end, result: deferred.promise };
    if (browser) frame.headers = headers;
    return Object.freeze(frame);
  }

  return {
    browser: Object.freeze({ open: peer => open(BROWSER, peer), challenge: (peer, req) => auth.challenge(BROWSER, peer, req) }),
    native: Object.freeze({ open: (peer, proof) => open(NATIVE, peer, proof), challenge: (peer, req) => auth.challenge(NATIVE, peer, req) }),
    stats: () => ({ readers: readers.size, allocated, peakReaders, peakPrincipal, peakBytes }),
    close() { closed = true; for (const cancel of readers) cancel(); },
  };
}
