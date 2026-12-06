import { scenario, assert, flush, randomUUID, bytes, headerFields, browserFrame, nativeFrame,
  browserCheck, checkResult, NATIVE } from './harness.mjs';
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
