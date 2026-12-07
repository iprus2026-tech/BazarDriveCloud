import { randomUUID } from 'node:crypto';
import { exact, isGeneration, isId, previewDigest, validateRequest } from './protocol.mjs';
import { snapshot } from './planner.mjs';

export const BROWSER = 'SYNTHETIC_BROWSER';
export const NATIVE = 'SYNTHETIC_NATIVE';
const roles = new Set(['OPERATOR', 'VIEWER', 'CONSUMER', 'REVIEWER', 'DEVELOPER', 'DSH', 'CODEX', 'OLLAMA', 'MAESTRO', 'VC']);

export function fixtureTime(clock, anchor = {}) {
  let untrusted = false;
  const listeners = [];
  function fault() {
    if (!untrusted) {
      untrusted = true; // cancellation may re-enter a guard; never read the failed clock again
      for (const cancel of listeners) cancel();
    }
    return null;
  }
  function read() {
    if (untrusted) return null;
    let wall, mono;
    try { wall = clock.now(); mono = clock.mono(); } catch { return fault(); }
    if (!Number.isSafeInteger(wall) || wall < Date.UTC(2000, 0, 1) || wall >= Date.UTC(2100, 0, 1) - 900_000
        || !Number.isFinite(mono) || mono < 0) return fault();
    const previous = anchor.last;
    const predicted = previous ? previous.upper + (mono - previous.mono) : wall;
    if (previous && (mono < previous.mono || wall < previous.wall || Math.abs(wall - predicted) > 1000)) return fault();
    const upper = Math.max(wall, predicted);
    anchor.last = { wall, mono, upper };
    return { time: Math.ceil(upper), mono };
  }
  if (!read() || !read()) throw new Error('TIME_UNTRUSTED');
  return {
    read, get untrusted() { return untrusted; }, onFault(cancel) { listeners.push(cancel); },
    setTimer: (fn, delay) => clock.setTimer(fn, delay), clearTimer: id => clock.clearTimer(id),
    forRestart() {
      // Check the same source against the last trusted pair, without clearing this latch.
      try { return fixtureTime(clock, anchor); } catch (err) { fault(); throw err; }
    },
  };
}

function ttl(value, limit) {
  if (!Number.isSafeInteger(value) || value <= 0 || value > limit) throw new RangeError('Invalid fixture TTL');
  return value;
}

export function makeAuthority(realmId, initial, clock, versionFixture = { versionRef: randomUUID(), markerId: randomUUID() }) {
  const instance = randomUUID();
  let state = snapshot(initial), policy = 1, closed = false, notify = () => {};
  const sessions = new Map(), proofs = new Map(), permits = new Map(), byRef = new Map();
  let challengesIssued = 0, challengesUsed = 0;
  const { versionRef, markerId } = versionFixture;
  if (!exact(versionFixture, ['versionRef', 'markerId']) || !isId(versionRef) || !isId(markerId)) throw new Error('Invalid inert version fixture');
  const assignedVersion = 'inert-' + markerId;
  let assignedConsumer = null;
  const now = () => closed ? null : (clock.read()?.time ?? null);
  function requireTime() {
    const time = now();
    if (closed || time === null) throw new Error('Fixture authority unavailable');
    return time;
  }
  function enroll({ channel = BROWSER, role = 'OPERATOR', principalId = randomUUID(), sessionMs = 900_000,
    peerConfirmed = true } = {}) {
    const time = requireTime();
    if (![BROWSER, NATIVE].includes(channel) || !roles.has(role) || !isId(principalId)
        || typeof peerConfirmed !== 'boolean' || sessions.size >= 256) throw new Error('Invalid fixture enrollment');
    const peer = Object.freeze({ principalId, trustedSessionRef: randomUUID() });
    sessions.set(peer, { peer, channel, role, peerConfirmed, revoked: false, idleUntil: time + 300_000,
      expires: time + ttl(sessionMs, 900_000) });
    return peer;
  }
  function identity(peer, channel) {
    if (closed || clock.untrusted) return undefined;
    const s = sessions.get(peer);
    return s?.channel === channel && s.peerConfirmed ? s : undefined;
  }
  function sessionReason(session, time) {
    if (closed) return 'EXPIRED';
    if (time === null) return 'TIME_UNTRUSTED';
    if (!session) return 'NO_IDENTITY';
    if (session.revoked) return 'REVOKED';
    if (time >= Math.min(session.expires, session.idleUntil)) return 'EXPIRED';
    if (session.role !== 'OPERATOR') return 'OUT_OF_SCOPE';
    return null;
  }
  function authorize(peer, { actionId = 'fixture.set_mode', target = 'UNIT_A', args = { mode: 'B' },
    grantMs = 900_000, approvalMs = grantMs, permitMs = 60_000 } = {}) {
    const time = requireTime(), s = sessions.get(peer);
    if (sessionReason(s, time) || !s.peerConfirmed || permits.size >= 1024) throw new Error('Fixture issuance denied');
    const request = Object.freeze(validateRequest({ protocol: 'PV/1', previewInstanceId: instance, realmId, previewKey: randomUUID(),
      fixtureGrantRef: randomUUID(), fixtureApprovalRef: randomUUID(), fixturePermitRef: randomUUID(),
      policyVersion: policy, actionId, target, resourceInstance: state.resourceInstance,
      expectedGeneration: state.generation, args: Object.freeze({ ...args }) }));
    const grant = Math.min(s.expires, time + ttl(grantMs, 900_000));
    const approval = Math.min(grant, time + ttl(approvalMs, 900_000));
    const expires = Math.min(approval, time + ttl(permitMs, 60_000));
    const binding = { request, peer, digest: previewDigest(request, peer.principalId, peer.trustedSessionRef),
      grant, approval, expires, revoked: false };
    permits.set(request.fixturePermitRef, binding);
    for (const ref of [request.fixtureGrantRef, request.fixtureApprovalRef, request.fixturePermitRef]) byRef.set(ref, binding);
    return request;
  }

  function challenge(channel, peer, req) {
    const s = identity(peer, channel), time = now();
    if (sessionReason(s, time) || req?.previewInstanceId !== instance || req.realmId !== realmId) return null;
    try { validateRequest(req); } catch { return null; }
    for (const [k, p] of proofs) if (time >= p.expires) proofs.delete(k);
    if (proofs.size >= 1024) return null;
    const token = randomUUID();
    proofs.set(token, { peer, channel, digest: previewDigest(req, peer.principalId, peer.trustedSessionRef),
      expires: Math.min(s.expires, s.idleUntil, time + 60_000) });
    challengesIssued++;
    return token;
  }
  function transport(channel, peer, token, req) {
    const time = now();
    if (clock.untrusted) return { reason: 'TIME_UNTRUSTED' };
    if (req.previewInstanceId !== instance || closed) return { reason: 'EXPIRED' };
    if (req.realmId !== realmId) return { reason: 'OUT_OF_SCOPE' };
    const s = identity(peer, channel), reason = sessionReason(s, time);
    if (reason) return { reason };
    const digest = previewDigest(req, peer.principalId, peer.trustedSessionRef);
    const p = proofs.get(token);
    const invalidProof = channel === BROWSER ? 'CSRF' : 'OUT_OF_SCOPE';
    if (!p || p.peer !== peer || p.channel !== channel) return { reason: invalidProof };
    proofs.delete(token); // a presentation by its bound peer spends the challenge, even for a bad digest
    challengesUsed++;
    if (p.digest !== digest || time >= p.expires) return { reason: invalidProof };
    s.idleUntil = Math.min(s.expires, time + 300_000);
    return { peer, session: s, req, digest };
  }

  function check(call, time = now()) {
    if (clock.untrusted) return { reason: 'TIME_UNTRUSTED' };
    const { session, req, peer, digest } = call;
    const b = permits.get(req.fixturePermitRef);
    const expires = Math.min(b?.expires ?? Infinity, session?.expires ?? Infinity, session?.idleUntil ?? Infinity);
    const reason = sessionReason(session, time);
    if (reason) return { reason, expires };
    if (!b || b.peer !== peer || b.digest !== digest || req.policyVersion !== policy) return { reason: 'OUT_OF_SCOPE' };
    if (b.revoked) return { reason: 'REVOKED' };
    if (time >= expires) return { reason: 'EXPIRED', expires };
    if (req.expectedGeneration !== state.generation || req.resourceInstance !== state.resourceInstance) {
      return { reason: 'GENERATION_MISMATCH' };
    }
    return { time, expires };
  }
  const admin = Object.freeze({
    enroll, authorize,
    revoke(ref) {
      requireTime();
      const b = byRef.get(ref);
      if (b) { b.revoked = true; notify(); }
    },
    logout(peer) {
      requireTime();
      const s = sessions.get(peer);
      if (s) { s.revoked = true; notify(); }
    },
    changePolicy() {
      requireTime();
      if (!isGeneration(policy + 1)) throw new Error('Policy exhausted');
      policy++; notify();
    },
    publishFixture(next) {
      requireTime();
      const copy = snapshot(next);
      if (copy.resourceInstance === state.resourceInstance && copy.generation <= state.generation) {
        throw new Error('Fixture generation must advance');
      }
      state = copy; notify();
    },
    assignVersion(peer) {
      const time = requireTime(), s = sessions.get(peer);
      if (s?.role !== 'CONSUMER' || !s.peerConfirmed || s.revoked || time >= Math.min(s.expires, s.idleUntil)) {
        throw new Error('Invalid synthetic version recipient');
      }
      assignedConsumer = peer; // owner-side fixture setup, never an adapter method
    },
    versionMetadata(peer) {
      const s = sessions.get(peer), time = now();
      if (closed || time === null || !s?.peerConfirmed || s.revoked || time >= Math.min(s.expires, s.idleUntil)
          || !(s.role === 'REVIEWER' || (s.role === 'CONSUMER' && peer === assignedConsumer))) return null;
      return Object.freeze({ versionRef });
    },
    readAssignedVersion(peer, ref) {
      return admin.versionMetadata(peer) && sessions.get(peer).role === 'CONSUMER' && ref === versionRef ? assignedVersion : null;
    },
  });
  return { instance, realmId, admin, identity, challenge, transport, check, state: () => state,
    stats: () => ({ sessions: sessions.size, fixturePermits: permits.size, proofs: proofs.size, challengesIssued, challengesUsed }),
    onChange(fn) { notify = fn; },
    close() { closed = true; assignedConsumer = null; notify(); sessions.clear(); proofs.clear(); permits.clear(); byRef.clear(); },
  };
}
