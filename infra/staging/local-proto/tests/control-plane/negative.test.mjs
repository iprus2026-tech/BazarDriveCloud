import { scenario, assert, flush, randomUUID, bytes, headerFields, browserFrame, nativeFrame,
  browserCheck, checkResult, BROWSER, NATIVE } from './harness.mjs';
import { createPreviewLab } from '../../control-plane/preview.mjs';
import { parseRequest, previewDigest, hashTuple } from '../../control-plane/protocol.mjs';

scenario('X01-expiry-during-calculation', 1, async h => {
  const req = h.authorize({ permitMs: 20 });
  h.hold();
  const original = h.send(req), follower = h.send(req);
  h.clock.elapseWithoutTimers(20); // no timer callback to save the completion path
  h.release();
  for (const r of await Promise.all([original, follower])) browserCheck(r, 410, 'EXPIRED', 'EXPIRED');
  browserCheck(await h.send(req), 410, 'EXPIRED', 'EXPIRED');
});

scenario('X02-revoke-during-calculation', 1, async h => {
  const req = h.authorize(); h.hold();
  const original = h.send(req), follower = h.send(req);
  h.lab.fixtures.revoke(req.fixtureApprovalRef);
  for (const r of await Promise.all([original, follower])) browserCheck(r, 403, 'DENIED', 'REVOKED');
  browserCheck(await h.send(req), 403, 'DENIED', 'REVOKED');
  assert.equal(h.lab.stats().admission.permitReservations, 1);
});

scenario('X03-clock-fault-during-calculation', 1, async h => {
  const req = h.authorize(); h.hold();
  const result = h.send(req);
  h.clock.correctWall(-2000); h.release();
  browserCheck(await result, 403, 'DENIED', 'TIME_UNTRUSTED');
});

scenario('X04-binding-cap-and-tombstones', 256, async h => {
  let first, last, lastResult;
  for (let i = 0; i < 256; i++) {
    last = h.authorize({ permitMs: i === 0 ? 1 : 60_000 });
    first ??= last;
    lastResult = await h.send(last);
    browserCheck(lastResult, 200, 'WOULD_ALLOW', 'OK');
  }
  h.clock.advance(1);
  browserCheck(await h.send(first), 410, 'EXPIRED', 'EXPIRED');
  browserCheck(await h.send(h.authorize()), 429, 'UNAVAILABLE', 'BUSY');
  browserCheck(await h.send({ ...first, previewKey: randomUUID() }), 410, 'EXPIRED', 'EXPIRED');
  assert.deepEqual(bytes((await h.send(last)).body), bytes(lastResult.body));
  const stats = h.lab.stats().admission;
  assert.equal(stats.bindings, 256); assert.equal(stats.permitReservations, 256);
  h.details.occupied = stats.bindings; h.details.retiredNotEvicted = true;
});

scenario('X05-logout-and-reauth', 2, async h => {
  const req = h.authorize(), staleProof = h.challenge(req); h.hold();
  const active = h.send(req);
  h.lab.fixtures.logout(h.peer);
  browserCheck(await active, 403, 'DENIED', 'REVOKED');
  browserCheck(await h.send(req, h.peer, staleProof), 403, 'DENIED', 'REVOKED');
  const next = h.lab.fixtures.enroll({ principalId: h.peer.principalId });
  assert.notEqual(next.trustedSessionRef, h.peer.trustedSessionRef);
  browserCheck(await h.send(req, next), 403, 'DENIED', 'OUT_OF_SCOPE');
  h.release(); await flush();
  browserCheck(await h.send(h.authorize({}, next), next), 200, 'WOULD_ALLOW', 'OK');
});

scenario('X06-shared-principal-queue-and-deadline', 1, async h => {
  const native = h.lab.fixtures.enroll({ channel: NATIVE, principalId: h.peer.principalId }); h.hold();
  const active = h.send(h.authorize()), queued = [];
  for (let i = 0; i < 3; i++) queued.push(h.native(h.authorize({}, native), native));
  browserCheck(await h.send(h.authorize()), 429, 'UNAVAILABLE', 'BUSY');
  assert.equal(h.lab.stats().admission.active, 4);
  h.clock.advance(15_000);
  browserCheck(await active, 429, 'UNAVAILABLE', 'BUSY');
  for (const v of await Promise.all(queued)) checkResult(v, 'UNAVAILABLE', 'BUSY');
});

scenario('X07-native-length-and-deadline', 0, async h => {
  const who = h.lab.fixtures.enroll({ channel: NATIVE }), req = h.authorize({}, who);
  const proof = h.lab.native.challenge(who, req), body = bytes(req);
  for (const size of [0, body.length + 1, body.length - 1, 16_385]) {
    checkResult(await nativeFrame(h.lab, who, proof, body, size), 'DENIED', 'BAD_REQUEST');
  }
  const short = h.lab.native.open(who, proof);
  short.write(Buffer.from([0, 0])); h.clock.advance(3000);
  checkResult(await short.result, 'DENIED', 'BAD_REQUEST');
  const slow = h.lab.native.open(who, proof);
  slow.write(Buffer.from([0, 0, 0, 2, 123])); h.clock.advance(5000);
  checkResult(await slow.result, 'DENIED', 'BAD_REQUEST');
});

scenario('X08-plan-catalog-and-read-projection', 4, async h => {
  const req = h.authorize({ target: 'PAIR_AB', args: { mode: 'A' } });
  const nop = await h.send(req); browserCheck(nop, 200, 'WOULD_ALLOW', 'OK'); assert.deepEqual(nop.body.orderedSteps, []);
  const copy = { ...h.projection(), generation: req.expectedGeneration + 1, modeA: 'B' };
  h.lab.fixtures.publishFixture(copy);
  copy.modeB = 'B'; // the source object is not retained by reference
  for (const [target, expected] of [['UNIT_A', []], ['UNIT_B', ['SET_B']], ['PAIR_AB', ['SET_B']]]) {
    const r = await h.send(h.authorize({ target })); browserCheck(r, 200, 'WOULD_ALLOW', 'OK');
    assert.deepEqual(r.body.orderedSteps, expected);
  }
  browserCheck(await h.send(req), 409, 'DENIED', 'GENERATION_MISMATCH');
});

scenario('X09-cache-delivery-race', 1, async h => {
  const req = h.authorize(), initial = await h.send(req); browserCheck(initial, 200, 'WOULD_ALLOW', 'OK');
  const replay = h.send(req);
  // Admission saw a live cache entry. Revoke before the adapter publishes the result.
  h.lab.fixtures.revoke(req.fixtureGrantRef);
  browserCheck(await replay, 403, 'DENIED', 'REVOKED');
});

scenario('X10-fixed-digest-vector', 0, async () => {
  const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
  const r = parseRequest(bytes({ protocol: 'PV/1', previewInstanceId: id(1), realmId: id(2), previewKey: id(5),
    fixtureGrantRef: id(6), fixtureApprovalRef: id(7), fixturePermitRef: id(8), policyVersion: 9,
    actionId: 'fixture.set_mode', target: 'PAIR_AB', resourceInstance: id(10), expectedGeneration: 11, args: { mode: 'B' } }));
  const digest = previewDigest(r, id(3), id(4));
  assert.equal(digest, 'd066078a1dcc10dde6577ad776c20fb533455816f7a810d7c5044e7f78687ff8');
  assert.equal(hashTuple(['PV/1:plan', digest, ['SET_A', 'SET_B']]), '418f2476c484f6b92aa3f5f15ee59bf5f2f880ee7d8e8bb932374c1c855b49f4');
  assert.notEqual(previewDigest(r, id(3), id(12)), digest);
});

scenario('X11-grant-approval-session-expiry', 0, async h => {
  const short = h.lab.fixtures.enroll({ sessionMs: 12 });
  const a = h.authorize({ grantMs: 12 }), b = h.authorize({ approvalMs: 12 }), c = h.authorize({}, short);
  const p = [[a, h.peer], [b, h.peer], [c, short]].map(([r, who]) => h.challenge(r, who));
  h.clock.advance(12);
  for (const [i, [r, who]] of [[a, h.peer], [b, h.peer], [c, short]].entries()) {
    browserCheck(await h.send(r, who, p[i]), 410, 'EXPIRED', 'EXPIRED');
  }
});

scenario('X12-browser-framing-and-proof-domain', 0, async h => {
  const req = h.authorize(), raw = bytes(req), proof = h.challenge(req);
  for (const [opts, code] of [[{ method: 'GET' }, 405], [{ path: '/api/action' }, 404],
    [{ fields: [...headerFields(raw, proof), ['X-Test', 'a'.repeat(8192)]] }, 400],
    [{ fields: [...headerFields(raw, proof), ['Authorization', 'inert-wrong-profile']] }, 400]]) {
    browserCheck(await browserFrame(h.lab, h.peer, proof, raw, opts), code, 'DENIED', 'BAD_REQUEST');
  }
  browserCheck(await h.send({ ...req, target: 'UNIT_B' }, h.peer, proof), 403, 'DENIED', 'CSRF');
  browserCheck(await h.send(req, h.peer, proof), 403, 'DENIED', 'CSRF'); // spent on mismatched digest
  const p = h.challenge(req);
  h.clock.advance(60_000);
  browserCheck(await h.send(req, h.peer, p), 403, 'DENIED', 'CSRF');
});

scenario('X13-bounded-identical-followers', 1, async h => {
  h.hold(); const req = h.authorize(), first = h.send(req), joined = [];
  for (let i = 0; i < 4; i++) joined.push(h.send(req));
  browserCheck(await h.send(req), 429, 'UNAVAILABLE', 'BUSY');
  assert.equal(h.lab.stats().admission.active, 1);
  h.release(); const original = await first; browserCheck(original, 200, 'WOULD_ALLOW', 'OK');
  for (const r of await Promise.all(joined)) assert.deepEqual(bytes(r.body), bytes(original.body));
});

scenario('X14-policy-and-generation-in-flight', 2, async h => {
  for (const change of ['policy', 'generation']) {
    h.hold(); const req = h.authorize(), pending = h.send(req);
    if (change === 'policy') h.lab.fixtures.changePolicy();
    else h.lab.fixtures.publishFixture({ ...h.projection(), generation: req.expectedGeneration + 1 });
    const v = await pending;
    if (change === 'policy') browserCheck(v, 403, 'DENIED', 'OUT_OF_SCOPE');
    else browserCheck(v, 409, 'DENIED', 'GENERATION_MISMATCH');
    h.release(); await flush();
  }
});

scenario('X15-restart-with-active-work', 2, async h => {
  h.hold(); const req = h.authorize(), active = h.send(req), queued = h.send(h.authorize());
  const oldProof = h.challenge(req), next = h.restart();
  for (const r of await Promise.all([active, queued])) browserCheck(r, 410, 'EXPIRED', 'EXPIRED');
  h.release(); await flush();
  const peer = next.fixtures.enroll({ principalId: h.peer.principalId });
  browserCheck(await browserFrame(next, peer, oldProof, bytes(req)), 410, 'EXPIRED', 'EXPIRED');
  const fresh = next.fixtures.authorize(peer);
  assert.notEqual(fresh.previewKey, req.previewKey);
  const proof = next.browser.challenge(peer, fresh);
  const result = await browserFrame(next, peer, proof, bytes(fresh)); browserCheck(result, 200, 'WOULD_ALLOW', 'OK');
  assert.equal(result.body.previewInstanceId, next.previewInstanceId);
});

const channels = [BROWSER, NATIVE];
const outcomes = {
  OK: [200, 'WOULD_ALLOW'], BUSY: [429, 'UNAVAILABLE'], EXPIRED: [410, 'EXPIRED'],
  TIME_UNTRUSTED: [403, 'DENIED'], REVOKED: [403, 'DENIED'], OUT_OF_SCOPE: [403, 'DENIED'],
  CSRF: [403, 'DENIED'], KEY_CONFLICT: [409, 'CONFLICT'], GENERATION_MISMATCH: [409, 'DENIED'],
  NO_IDENTITY: [401, 'DENIED'], BAD_REQUEST: [400, 'DENIED'],
};

function caller(lab, channel, peer = lab.fixtures.enroll({ channel })) {
  const browser = channel === BROWSER;
  const adapter = browser ? lab.browser : lab.native;
  const proof = req => adapter.challenge(peer, req);
  return {
    peer, proof, issue: options => lab.fixtures.authorize(peer, options),
    open: (token = 'inert') => adapter.open(peer, token),
    send: (req, token = proof(req)) => (browser ? browserFrame : nativeFrame)(lab, peer, token, bytes(req)),
    check(reply, reason) {
      const [status, decision] = outcomes[reason];
      if (browser) { browserCheck(reply, status, decision, reason); return reply.body; }
      checkResult(reply, decision, reason); return reply;
    },
  };
}

// All flight timers are already armed and the planner is paused. Its next timer
// is the calculated result's expiry alarm. Run the stimulus after that save
// but ahead of either adapter's publication callback, without firing a watchdog.
async function freshDelivery(h, pending, stimulus) {
  const schedule = h.clock.setTimer;
  let crossings = 0;
  try {
    h.clock.setTimer = (fn, delay) => {
      h.clock.setTimer = schedule;
      const id = schedule(fn, delay);
      queueMicrotask(() => { crossings++; stimulus(); });
      return id;
    };
    h.release();
    const replies = await Promise.all(pending);
    assert.equal(crossings, 1, 'crossed the cache-save / fresh-delivery boundary');
    return replies;
  } finally { h.clock.setTimer = schedule; }
}

for (const channel of channels) {
  for (const offset of [-1, 0, 1]) {
    scenario('X16-fresh-delivery-' + channel + '-' + offset, 1, async h => {
      const c = caller(h.lab, channel), req = c.issue(), start = h.clock.mono();
      const expires = h.clock.now() + 60_000;
      h.hold();
      const original = c.send(req);
      h.clock.elapseWithoutTimers(4000);
      const follower = c.send(req);
      const replies = await freshDelivery(h, [original, follower], () =>
        h.clock.elapseWithoutTimers(start + 15_000 + offset - h.clock.mono()));
      const reason = offset < 0 ? 'OK' : 'BUSY';
      const [first, joined] = replies.map(reply => c.check(reply, reason));
      assert.deepEqual(bytes(joined), bytes(first));
      const replay = c.check(await c.send(req), 'OK');
      const again = c.check(await c.send(req), 'OK');
      assert.equal(Date.parse(replay.expiresAt), expires);
      assert.deepEqual(bytes(again), bytes(replay));
      if (reason === 'OK') assert.deepEqual(bytes(first), bytes(replay));
      assert.equal(h.lab.stats().authority.challengesUsed, 4);
      Object.assign(h.details, { deliveryOffsetMs: offset, freshReason: reason, replay: 'identical' });
    });
  }

  scenario('X16-independent-fresh-callers-' + channel, 1, async h => {
    const c = caller(h.lab, channel), req = c.issue();
    h.hold();
    const first = c.send(req);
    h.clock.elapseWithoutTimers(4000);
    const follower = c.send(req), wall = h.clock.now;
    try {
      const replies = await freshDelivery(h, [first, follower], () => {
        h.clock.elapseWithoutTimers(10_999);
        // Two publication samples: one still at D-1, the next at D.
        let firstSample = true;
        h.clock.now = () => {
          if (!firstSample) { h.clock.now = wall; h.clock.elapseWithoutTimers(1); }
          firstSample = false;
          return wall();
        };
      });
      const saved = c.check(replies[0], 'OK');
      c.check(replies[1], 'BUSY');
      assert.deepEqual(bytes(c.check(await c.send(req), 'OK')), bytes(saved));
    } finally { h.clock.now = wall; }
  });

  for (const elapsed of [15_000, 15_001]) {
    scenario('X17-late-calculation-' + channel + '-' + elapsed, 1, async h => {
      const c = caller(h.lab, channel), req = c.issue(), waiting = c.issue();
      h.hold();
      const calls = [c.send(req), c.send(waiting)];
      assert.equal(h.lab.stats().admission.waiting, 1);
      h.clock.elapseWithoutTimers(elapsed);
      h.release();
      for (const reply of await Promise.all(calls)) c.check(reply, 'BUSY');
      for (const key of [req, waiting]) c.check(await c.send(key), 'BUSY');
      assert.equal(h.lab.stats().admission.permitReservations, 2);
    });
  }

  for (const field of ['sessionMs', 'grantMs', 'approvalMs', 'permitMs']) {
    scenario('X18-binding-order-' + channel + '-' + field, 4, async h => {
      // Binding only; both elapsed, binding first; deadline first; exact tie.
      for (const [ttl, at, reason] of [[14_000, 14_000, 'EXPIRED'], [14_999, 15_001, 'EXPIRED'],
        [15_001, 15_002, 'BUSY'], [15_000, 15_000, 'EXPIRED']]) {
        const session = field === 'sessionMs';
        const peer = h.lab.fixtures.enroll({ channel, sessionMs: session ? ttl : undefined });
        const c = caller(h.lab, channel, peer), req = c.issue(session ? {} : { [field]: ttl });
        const replayProof = c.proof(req);
        h.hold();
        const [fresh] = await freshDelivery(h, [c.send(req)], () => h.clock.elapseWithoutTimers(at));
        c.check(fresh, reason);
        c.check(await c.send(req, replayProof), 'EXPIRED');
      }
    });
  }

  for (const source of ['fresh', 'replay']) {
    for (const change of ['revoke', 'logout', 'policy', 'generation', ...(source === 'replay' ? ['expiry'] : [])]) {
      scenario('X19-at-delivery-' + channel + '-' + source + '-' + change, source === 'fresh' ? 1 : 0, async h => {
        const c = caller(h.lab, channel), req = c.issue({ permitMs: 2000 }), owner = h.lab.fixtures;
        let cached;
        if (source === 'fresh') h.hold();
        else { cached = c.check(await c.send(req), 'OK'); h.startStimulus(); }
        const actions = {
          revoke: ['REVOKED', () => owner.revoke(req.fixturePermitRef)],
          logout: ['REVOKED', () => owner.logout(c.peer)],
          policy: ['OUT_OF_SCOPE', () => owner.changePolicy()],
          generation: ['GENERATION_MISMATCH', () => owner.publishFixture({ ...h.projection(), generation: req.expectedGeneration + 1 })],
          expiry: ['EXPIRED', () => h.clock.elapseWithoutTimers(Date.parse(cached.expiresAt) - h.clock.now())],
        };
        const [reason, invalidate] = actions[change], pending = c.send(req);
        if (source === 'fresh') await freshDelivery(h, [pending], invalidate);
        else invalidate();
        c.check(await pending, reason);
      });
    }
  }

  scenario('X20-replay-ownership-' + channel, 0, async h => {
    const c = caller(h.lab, channel), other = caller(h.lab, channel), req = c.issue(), spent = c.proof(req);
    const saved = c.check(await c.send(req, spent), 'OK');
    h.startStimulus();
    c.check(await c.send(req, spent), channel === BROWSER ? 'CSRF' : 'OUT_OF_SCOPE');
    other.check(await other.send(req), 'OUT_OF_SCOPE');
    c.check(await c.send({ ...req, args: { mode: 'A' } }), 'KEY_CONFLICT');
    assert.deepEqual(bytes(c.check(await c.send(req), 'OK')), bytes(saved));
    assert.equal(h.lab.stats().admission.permitReservations, 1);
  });

  // Both callers were admitted before the correction. The sample at D in the
  // after-D case records that the permit was still live when the deadline passed.
  for (const correction of ['none', 'before-D', 'after-D']) {
    scenario('X26-qa-clock-order-' + channel + '-' + correction, 1, async h => {
      const c = caller(h.lab, channel), req = c.issue({ permitMs: 15_100 });
      const expiresAt = h.clock.now() + 15_100;
      h.hold();
      const original = c.send(req);
      h.clock.elapseWithoutTimers(4000);
      const follower = c.send(req);
      let witness;
      const replies = await freshDelivery(h, [original, follower], () => {
        const before = correction === 'before-D';
        h.clock.elapseWithoutTimers((before ? 14_999 : 15_000) - h.clock.mono());
        if (before) h.clock.correctWall(200);
        witness = c.proof(req); // a trusted sample; no timer or second planner
        h.clock.elapseWithoutTimers(15_001 - h.clock.mono());
        if (correction === 'after-D') h.clock.correctWall(200);
      });
      assert.ok(witness);
      for (const reply of replies) c.check(reply, 'BUSY');
      const replay = await c.send(req);
      if (correction === 'none') {
        const saved = c.check(replay, 'OK');
        assert.equal(Date.parse(saved.expiresAt), expiresAt);
        assert.deepEqual(bytes(c.check(await c.send(req), 'OK')), bytes(saved));
      } else c.check(replay, 'EXPIRED');
      Object.assign(h.details, { correction, deadline: 15_000, frameExpiry: 15_100,
        deliveryMono: h.clock.mono(), fresh: ['BUSY', 'BUSY'], replay: correction === 'none' ? 'OK' : 'EXPIRED' });
    });
  }

  // One shared permit expires at UTC +15100. A correction before the *join*
  // yields E(original)=15100, E(follower)=4000+(15100-4200)=14900.
  for (const stage of ['delivery', 'calculation', 'watchdog']) {
    scenario('X27-distinct-frame-expiries-' + channel + '-' + stage, 1, async h => {
      const c = caller(h.lab, channel), req = c.issue({ permitMs: 15_100 });
      h.hold();
      const original = c.send(req);
      h.clock.elapseWithoutTimers(4000);
      h.clock.correctWall(200);
      const pending = [original, c.send(req)];
      assert.equal(h.lab.stats().admission.active, 1);
      if (stage === 'delivery') {
        await freshDelivery(h, pending, () => h.clock.elapseWithoutTimers(11_001));
      } else if (stage === 'calculation') {
        h.clock.elapseWithoutTimers(11_001);
        h.release(); // no watchdog, late worker completion
      } else {
        h.clock.advance(11_001); // timers cancel the paused worker; no resume before publication
      }
      const [first, joined] = await Promise.all(pending);
      c.check(first, 'BUSY'); c.check(joined, 'EXPIRED');
      c.check(await c.send(req), 'EXPIRED');
      await flush();
      assertDrained(h.lab, h.clock);
      Object.assign(h.details, { stage, deadline: 15_000, frameExpiries: [15_100, 14_900],
        deliveryMono: h.clock.mono(), fresh: ['BUSY', 'EXPIRED'] });
    });
  }

  for (const [at, reason] of [[14_899, 'OK'], [14_900, 'EXPIRED']]) {
    scenario('X28-live-authority-before-frame-expiry-' + channel + '-' + at, 1, async h => {
      const c = caller(h.lab, channel), req = c.issue({ permitMs: 15_100 });
      h.hold();
      const replies = await freshDelivery(h, [c.send(req), c.send(req)], () => {
        h.clock.elapseWithoutTimers(at);
        h.clock.correctWall(200);
      });
      for (const reply of replies) c.check(reply, reason);
      c.check(await c.send(req), reason);
      Object.assign(h.details, { deadline: 15_000, frameExpiry: 15_100, deliveryMono: at,
        correctedUtcOffset: at + 200, fresh: reason });
    });
  }

  for (const late of ['calculation', 'delivery']) {
    scenario('X29-corrected-clock-cache-' + channel + '-' + late, 1, async h => {
      const c = caller(h.lab, channel), req = c.issue(), expiresAt = h.clock.now() + 60_000;
      h.hold();
      const pending = [c.send(req), c.send(req)];
      const crossDeadline = () => { h.clock.elapseWithoutTimers(15_001); h.clock.correctWall(200); };
      if (late === 'calculation') { crossDeadline(); h.release(); }
      else await freshDelivery(h, pending, crossDeadline);
      for (const reply of await Promise.all(pending)) c.check(reply, 'BUSY');
      const replay = await c.send(req);
      if (late === 'calculation') c.check(replay, 'BUSY');
      else {
        const saved = c.check(replay, 'OK'), again = c.check(await c.send(req), 'OK');
        assert.equal(Date.parse(saved.expiresAt), expiresAt);
        assert.equal(again.previewId, saved.previewId);
        assert.deepEqual(bytes(again), bytes(saved));
      }
      Object.assign(h.details, { late, replay: late === 'calculation' ? 'BUSY' : 'OK' });
    });
  }

  scenario('X30-tied-original-and-follower-' + channel, 3, async h => {
    for (const [offset, reason] of [[-1, 'OK'], [0, 'EXPIRED'], [1, 'EXPIRED']]) {
      const c = caller(h.lab, channel), req = c.issue({ permitMs: 15_000 });
      h.hold();
      const first = c.send(req);
      h.clock.elapseWithoutTimers(1000);
      const pending = [first, c.send(req)];
      const replies = await freshDelivery(h, pending, () => {
        h.clock.elapseWithoutTimers(14_000 + offset);
        if (offset > 0) h.clock.correctWall(200);
      });
      for (const reply of replies) c.check(reply, reason);
    }
    h.details.tieOutcomes = ['OK', 'EXPIRED', 'EXPIRED'];
  });
}

function oneClockRead(clock, reading, value) {
  const normal = clock[reading];
  clock[reading] = () => { clock[reading] = normal; return value; };
}

function assertDrained(lab, clock) {
  const { parser, admission } = lab.stats();
  assert.deepEqual([parser.readers, parser.allocated, admission.waiting, admission.active, admission.workers, clock.pending()],
    [0, 0, 0, 0, 0, 0]);
}

for (const channel of channels) {
  const opposite = channel === BROWSER ? NATIVE : BROWSER;
  for (const [fault, value] of [['regression', 99], ['NaN', NaN], ['positive-infinity', Infinity],
    ['negative-infinity', -Infinity], ['non-number-at-open', '100']]) {
    scenario('X21-transport-fault-' + channel + '-' + fault, 1, async h => {
      const c = caller(h.lab, channel), other = caller(h.lab, opposite);
      const first = c.open(), second = other.open();
      h.clock.elapseWithoutTimers(100);
      const latest = other.open(); // the first frame never saw this high-water mark itself
      const separate = createPreviewLab({ clock: h.clock, projection: h.projection() });
      try {
        oneClockRead(h.clock, 'mono', value);
        if (fault === 'non-number-at-open') c.check(await c.open().result, 'TIME_UNTRUSTED');
        else if (channel === BROWSER) first.headers({});
        else first.write(Buffer.from([0]));
        assert.equal(h.clock.mono(), 100, 'only the detecting transport observed a bad sample');
        c.check(await first.result, 'TIME_UNTRUSTED');
        for (const frame of [second, latest]) other.check(await frame.result, 'TIME_UNTRUSTED');
        for (const client of [c, other]) client.check(await client.open().result, 'TIME_UNTRUSTED');
        assertDrained(h.lab, h.clock);
        assert.equal(h.observe().preview, 0);
        const independent = caller(separate, opposite);
        independent.check(await independent.send(independent.issue()), 'OK');
      } finally { separate.close(); }
      assertDrained(separate, h.clock);
    });
  }

  scenario('X22-cancel-under-load-' + channel, 0, async h => {
    const c = caller(h.lab, channel), other = caller(h.lab, opposite);
    const cached = c.issue(), held = c.issue(), wait = other.issue();
    c.check(await c.send(cached), 'OK');
    h.hold();
    const pending = [[c, c.send(held)], [c, c.send(held)], [other, other.send(wait)], [c, c.send(cached)],
      [c, c.send({ ...cached, args: { mode: 'A' } })]]; // also a denial awaiting adapter publication
    const [web, native] = channel === BROWSER ? [c, other] : [other, c];
    const header = web.open(), prefix = native.open(), webBody = web.open(), nativeBody = native.open();
    prefix.write(Buffer.from([0]));
    webBody.headers({ method: 'POST', path: '/preview', fields: headerFields(Buffer.alloc(8), 'inert') });
    webBody.write(Buffer.from([123]));
    nativeBody.write(Buffer.from([0, 0, 0, 8, 123]));
    pending.push([web, header.result], [native, prefix.result], [web, webBody.result], [native, nativeBody.result]);
    const before = h.lab.stats();
    assert.deepEqual([before.parser.readers, before.parser.allocated, before.admission.workers, before.admission.waiting],
      [4, 16, 1, 1]);
    h.startStimulus();
    assert.equal(h.observe().preview, 2, 'one cached calculation and one paused worker');
    oneClockRead(h.clock, 'mono', NaN);
    pending.push([c, c.open().result]);
    for (const [client, response] of pending) client.check(await response, 'TIME_UNTRUSTED');
    await flush(); // no further chunk, timer callback, end(), or manual planner resume
    assertDrained(h.lab, h.clock);
    assert.equal(h.lab.stats().admission.permitReservations, 3);
    h.details.cancelledResponses = pending.length;
  });

  for (const detector of ['authority', 'admission']) {
    scenario('X23-irreversible-' + channel + '-' + detector, 0, async h => {
      const c = caller(h.lab, channel), other = caller(h.lab, opposite), owner = h.lab.fixtures;
      const req = c.issue(), second = other.issue(), token = c.proof(req), secondToken = other.proof(second);
      const recipient = owner.enroll({ role: 'CONSUMER' });
      owner.assignVersion(recipient);
      assert.equal(owner.versionMetadata(recipient).versionRef, h.versionRef);
      c.check(await c.send(req), 'OK');
      let flight;
      if (detector === 'admission') { h.hold(); flight = c.send(c.issue()); }
      const before = h.lab.stats().authority;
      h.startStimulus();
      h.clock.correctWall(2001);
      if (detector === 'authority') assert.equal(c.proof(req), null);
      else { h.release(); c.check(await flight, 'TIME_UNTRUSTED'); }
      h.clock.correctWall(-2001);
      for (const [client, request, proof] of [[c, req, token], [other, second, secondToken]]) {
        assert.equal(client.proof(request), null);
        client.check(await client.send(request, proof), 'TIME_UNTRUSTED');
      }
      for (const operation of [() => owner.enroll(), () => c.issue(), () => owner.revoke(req.fixtureGrantRef),
        () => owner.logout(c.peer), () => owner.changePolicy(), () => owner.assignVersion(recipient),
        () => owner.publishFixture({ ...h.projection(), generation: req.expectedGeneration + 1 })]) {
        assert.throws(operation, /Fixture authority unavailable/);
      }
      assert.equal(owner.versionMetadata(recipient), null);
      assert.equal(owner.readAssignedVersion(recipient, h.versionRef), null);
      assert.deepEqual(h.lab.stats().authority, before);
      assertDrained(h.lab, h.clock);
    });
  }
}

scenario('X24-controlled-restart-both-transports', 2, async h => {
  const old = [];
  for (const channel of channels) {
    const c = caller(h.lab, channel), req = c.issue();
    const result = c.check(await c.send(req), 'OK');
    old.push({ channel, c, req, token: c.proof(req), result });
  }
  const recipient = h.lab.fixtures.enroll({ role: 'CONSUMER' });
  h.lab.fixtures.assignVersion(recipient);
  h.hold();
  const pending = old.map(({ c }) => c.send(c.issue()));
  h.startStimulus();
  oneClockRead(h.clock, 'mono', NaN);
  const fault = old[0].c.open();
  const next = h.restart(); // the source is healthy again; old responses have not yet been delivered
  assert.notEqual(next.previewInstanceId, h.lab.previewInstanceId); assert.equal(next.realmId, h.lab.realmId);
  const s = next.stats();
  assert.deepEqual([s.authority.sessions, s.authority.fixturePermits, s.authority.proofs, s.admission.bindings,
    s.admission.permitReservations, s.admission.workers, s.admission.waiting, s.parser.readers], Array(8).fill(0));
  assert.equal(next.fixtures.versionMetadata(recipient), null);
  old[0].c.check(await fault.result, 'TIME_UNTRUSTED');
  for (const [i, { channel, c, req, token, result }] of old.entries()) {
    c.check(await pending[i], 'TIME_UNTRUSTED');
    const stale = caller(next, channel, c.peer);
    stale.check(await stale.send(req, token), channel === BROWSER ? 'EXPIRED' : 'NO_IDENTITY');
    const peer = next.fixtures.enroll({ channel, principalId: c.peer.principalId });
    const fresh = caller(next, channel, peer), renewed = fresh.issue();
    assert.notEqual(peer.trustedSessionRef, c.peer.trustedSessionRef);
    for (const key of ['previewKey', 'fixtureGrantRef', 'fixtureApprovalRef', 'fixturePermitRef']) assert.notEqual(renewed[key], req[key]);
    fresh.check(await fresh.send(req, token), 'EXPIRED');
    fresh.check(await fresh.send(renewed, token), channel === BROWSER ? 'CSRF' : 'OUT_OF_SCOPE');
    fresh.check(await fresh.send({ ...renewed, fixturePermitRef: req.fixturePermitRef }), 'OUT_OF_SCOPE');
    fresh.check(await fresh.send(result, token), 'BAD_REQUEST');
    const issued = fresh.check(await fresh.send(renewed), 'OK');
    assert.equal(issued.previewInstanceId, next.previewInstanceId); assert.notEqual(issued.previewId, result.previewId);
    assert.equal(c.proof(req), null);
  }
});

scenario('X25-unhealthy-boot-and-restart', 0, async h => {
  const wall = h.clock.now();
  for (const [walls, monos] of [[[wall, wall], [NaN, 0]], [[NaN, wall], [0, 0]], [[wall, wall], [3, 2]],
    [[wall, wall - 1], [0, 0]], [[wall, wall + 1001], [0, 0]], [[0, 0], [0, 0]]]) {
    const clock = { ...h.clock, now: () => walls.shift(), mono: () => monos.shift() };
    assert.throws(() => createPreviewLab({ clock }), /TIME_UNTRUSTED/);
  }
  const c = caller(h.lab, BROWSER), req = c.issue();
  h.clock.elapseWithoutTimers(100);
  const token = c.proof(req), existing = c.open();
  h.clock.elapseWithoutTimers(-1); // locally consistent samples, but both precede the trusted anchor
  assert.throws(() => h.restart(), /TIME_UNTRUSTED/);
  c.check(await existing.result, 'TIME_UNTRUSTED');
  assert.throws(() => h.restart(), /TIME_UNTRUSTED/);
  h.clock.elapseWithoutTimers(3);
  const normal = h.clock.mono;
  let probes = 0;
  h.clock.mono = () => ++probes === 2 ? normal() - 1 : normal();
  try { assert.throws(() => h.restart(), /TIME_UNTRUSTED/); } finally { h.clock.mono = normal; }
  h.clock.elapseWithoutTimers(-1); // the first valid restart probe is now the latest trusted anchor
  assert.throws(() => h.restart(), /TIME_UNTRUSTED/);
  assert.equal(c.proof(req), null);
  c.check(await c.send(req, token), 'TIME_UNTRUSTED');
  assertDrained(h.lab, h.clock);
});
