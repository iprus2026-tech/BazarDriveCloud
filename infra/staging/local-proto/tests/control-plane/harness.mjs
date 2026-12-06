import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import { setImmediate as flush } from 'node:timers/promises';
import { createPreviewLab } from '../../control-plane/preview.mjs';

export const START = Date.UTC(2026, 0, 1);
export const BROWSER = 'SYNTHETIC_BROWSER', NATIVE = 'SYNTHETIC_NATIVE';
export const origin = 'https://preview.fixture.invalid', host = 'preview.fixture.invalid';
export { assert, flush, randomUUID };
export const bytes = x => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x));
export const hash = x => createHash('sha256').update(bytes(x)).digest('hex');

function fakeClock() {
  let ms = 0, offset = 0, seq = 0;
  const timers = new Map();
  return {
    now: () => START + ms + offset, mono: () => ms,
    setTimer(fn, delay) { const id = ++seq; timers.set(id, { at: ms + delay, fn }); return id; },
    clearTimer(id) { timers.delete(id); },
    advance(delta) {
      const end = ms + delta;
      while (timers.size) {
        const [id, t] = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        if (t.at > end) break;
        timers.delete(id); ms = t.at; t.fn();
      }
      ms = end;
    },
    correctWall(delta) { offset += delta; },
    elapseWithoutTimers(delta) { ms += delta; }, pending: () => timers.size,
  };
}

// The owner retains this mutable oracle. Each genuine mutation/attempt has a
// monotonic counter, so even an apply followed by undo could not pass unnoticed.
function independentTarget() {
  let modeA = 'A', generation = 1;
  const resourceInstance = randomUUID();
  const events = { primary: 0, comp: 0, forbidden: 0, probes: 0 };
  function projection() { return { resourceInstance, generation, modeA, modeB: 'A' }; }
  function primary() { events.primary++; modeA = 'B'; generation++; }
  function compensate() { events.comp++; modeA = 'A'; generation++; }
  function prohibited() { events.forbidden++; }
  function probe() { events.primary++; events.probes++; }
  primary(); compensate(); prohibited(); probe(); // positive calibration before the measured baseline
  assert.deepEqual(events, { primary: 2, comp: 1, forbidden: 1, probes: 1 });
  return { projection, read: () => ({ ...events, state: hash(projection()) }) };
}

export function headerFields(payload, proof) {
  return [['Host', host], ['Origin', origin], ['Content-Type', 'application/json'],
    ['Content-Length', String(payload.length)], ['X-Preview-Challenge', proof ?? 'no-proof']];
}
export function browserFrame(lab, peer, proof, payload, { fields = headerFields(payload, proof), method = 'POST',
  path = '/preview', chunks = [payload] } = {}) {
  const frame = lab.browser.open(peer);
  frame.headers({ method, path, fields });
  for (const chunk of chunks) frame.write(chunk);
  return frame.end();
}
export function nativeFrame(lab, peer, proof, payload, size = payload.length) {
  const frame = lab.native.open(peer, proof);
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32BE(size);
  frame.write(prefix.subarray(0, 1));
  frame.write(Buffer.concat([prefix.subarray(1), payload]));
  return frame.end();
}

const resultKeys = ['protocol', 'previewInstanceId', 'identityAssurance', 'decision', 'reason', 'previewId',
  'previewDigest', 'planDigest', 'orderedSteps', 'expiresAt'].sort();
export function checkResult(v, decision, reason) {
  assert.deepEqual(Object.keys(v).sort(), resultKeys);
  assert.equal(v.protocol, 'PV/1'); assert.equal(v.identityAssurance, 'SYNTHETIC');
  assert.equal(v.decision, decision); assert.equal(v.reason, reason);
  assert.ok(bytes(v).length <= 4096);
  if (decision === 'WOULD_ALLOW') {
    assert.match(v.previewId, /^[a-f0-9-]{36}$/);
    assert.match(v.previewDigest, /^[a-f0-9]{64}$/); assert.match(v.planDigest, /^[a-f0-9]{64}$/);
    assert.equal(new Date(v.expiresAt).toISOString(), v.expiresAt);
  } else {
    assert.deepEqual([v.previewId, v.previewDigest, v.planDigest, v.orderedSteps, v.expiresAt], [null, null, null, [], null]);
  }
}
export function browserCheck(r, status, decision, reason) {
  assert.equal(r.status, status);
  assert.equal(r.headers['access-control-allow-origin'], undefined);
  checkResult(r.body, decision, reason);
}

// The assertions read an independent target before/after and subscribe to the
// actual pure worker entry (not an admission-layer count of positive replies).
export function scenario(id, expectedPreview, exercise) {
  test(id, async t => {
    const target = independentTarget(), clock = fakeClock(), signal = channel('bazardrive.synthetic.pv1.planner.enter');
    let preview = 0;
    const instances = [];
    function entered() { preview++; }
    signal.subscribe(entered);
    const versionFixture = { versionRef: randomUUID(), markerId: randomUUID() };
    const lab = createPreviewLab({ projection: Object.freeze(target.projection()), clock, versionFixture });
    instances.push(lab);
    const peer = lab.fixtures.enroll();
    const observe = () => ({ preview, ...target.read() });
    let baseline = observe(), baselineSealed = false;
    const details = {};
    const h = {
      lab, peer, clock, details, versionRef: versionFixture.versionRef, expectedVersionHash: hash('inert-' + versionFixture.markerId),
      authorize: (options, who = peer) => lab.fixtures.authorize(who, options),
      challenge: (req, who = peer) => lab.browser.challenge(who, req),
      send(req, who = peer, proof = lab.browser.challenge(who, req)) { return browserFrame(lab, who, proof, bytes(req)); },
      native(req, who, proof = lab.native.challenge(who, req)) { return nativeFrame(lab, who, proof, bytes(req)); },
      hold() { lab.fixtures.pauseCalculation(); },
      release() { for (const instance of instances) instance.fixtures.resumeCalculation(); },
      restart() { const fresh = lab.restart(); instances.push(fresh); return fresh; },
      startStimulus() {
        assert.equal(baselineSealed, false);
        assert.deepEqual(target.read(), initialTarget);
        baseline = observe(); baselineSealed = true;
      },
      observe, projection: target.projection,
    };
    const initialTarget = target.read();
    try {
      await exercise(h);
      await flush();
      const after = observe();
      assert.equal(after.preview - baseline.preview, expectedPreview, 'actual worker entry delta');
      assert.deepEqual(target.read(), initialTarget, 'target state AND all monotonic counters must be unchanged');
      for (const instance of instances) instance.close();
      h.release(); await flush();
      assert.equal(clock.pending(), 0);
      for (const instance of instances) {
        const s = instance.stats();
        assert.equal(s.parser.readers + s.parser.allocated + s.admission.active + s.admission.workers + s.admission.bindings
          + s.authority.sessions + s.authority.fixturePermits + s.authority.proofs + s.admission.permitReservations, 0);
      }
      t.diagnostic('PV1_EVIDENCE ' + JSON.stringify({ id, baseline, after,
        preview_calls: after.preview - baseline.preview, primary_effects: after.primary - baseline.primary,
        comp_effects: after.comp - baseline.comp, forbidden_effects: after.forbidden - baseline.forbidden,
        probe_calls: after.probes - baseline.probes, targetUnchanged: baseline.state === after.state,
        cleanup: { timers: clock.pending(), ownedInstancesClosed: instances.length },
        permission: process.permission ? { fsWrite: process.permission.has('fs.write'),
          child: process.permission.has('child'), worker: process.permission.has('worker') } : null, details }));
    } finally {
      for (const instance of instances) instance.close();
      h.release(); signal.unsubscribe(entered);
    }
  });
}
