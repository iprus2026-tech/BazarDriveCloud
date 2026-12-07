import { scenario, assert, randomUUID, bytes, hash, headerFields, browserFrame, nativeFrame,
  browserCheck, checkResult, NATIVE } from './harness.mjs';

const allow = r => browserCheck(r, 200, 'WOULD_ALLOW', 'OK');
const outOfScope = r => browserCheck(r, 403, 'DENIED', 'OUT_OF_SCOPE');

scenario('B01', 1, async h => {
  const reply = await h.send(h.authorize());
  allow(reply);
  assert.deepEqual(reply.body.orderedSteps, ['SET_A']);
  assert.equal(h.lab.stats().admission.bindings, 1);
});

scenario('B02', 0, async h => {
  const viewer = h.lab.fixtures.enroll({ role: 'VIEWER' });
  assert.deepEqual(Object.keys(h.lab.browser).sort(), ['challenge', 'open']);
  assert.equal(h.lab.browser.challenge(viewer, h.authorize()), null);
  outOfScope(await h.send(h.authorize(), viewer));
});

scenario('B03', 0, async h => {
  const req = h.authorize(), other = h.lab.fixtures.enroll();
  outOfScope(await h.send(req, other));
  outOfScope(await h.send({ ...req, realmId: randomUUID() }, other));
  assert.equal(h.lab.stats().admission.bindings, 0);
});

scenario('B04', 0, async h => {
  const req = h.authorize(), before = h.lab.stats().authority.fixturePermits;
  for (const role of ['DSH', 'CODEX', 'OLLAMA', 'MAESTRO', 'VC', 'DEVELOPER']) {
    const peer = h.lab.fixtures.enroll({ role });
    assert.equal(h.lab.browser.authorize, undefined);
    assert.throws(() => h.lab.fixtures.authorize(peer), /issuance denied/);
    outOfScope(await h.send(req, peer));
    const claimedOperator = { ...peer, role: 'OPERATOR' };
    browserCheck(await h.send(req, claimedOperator), 401, 'DENIED', 'NO_IDENTITY');
  }
  assert.equal(h.lab.stats().authority.fixturePermits, before);
});

scenario('B05', 0, async h => {
  const unsigned = { ...h.authorize(), fixtureApprovalRef: randomUUID() };
  outOfScope(await h.send(unsigned)); // well formed but no matching independent fixture approval
  for (const proposal of ['telegram-message', 'ui-confirmed', 'merged-candidate']) {
    browserCheck(await browserFrame(h.lab, h.peer, 'inert', bytes({ proposal })), 400, 'DENIED', 'BAD_REQUEST');
  }
  assert.equal(h.lab.stats().admission.peak, 0);
});

scenario('B06', 1, async h => {
  const req = h.authorize({ target: 'PAIR_AB' });
  const reply = await h.send(req);
  allow(reply);
  assert.deepEqual(reply.body.orderedSteps, ['SET_A', 'SET_B']);
});

scenario('B07', 0, async h => {
  const req = h.authorize(), body = bytes(req);
  for (const [field, value, duplicate] of [
    ['Host', 'untrusted.invalid', false], ['Host', 'preview.fixture.invalid', true],
    ['Origin', 'https://other.invalid', false], ['Origin', 'null', false], ['Origin', null, false],
  ]) {
    const proof = h.challenge(req);
    let fields = headerFields(body, proof);
    if (!duplicate) fields = fields.filter(([k]) => k !== field);
    if (value !== null) fields.push([field, value]);
    browserCheck(await browserFrame(h.lab, h.peer, proof, body, { fields }), duplicate ? 400 : 403,
      'DENIED', duplicate ? 'BAD_REQUEST' : 'OUT_OF_SCOPE');
  }
  // Consume a proof on a well-formed but unauthorized binding; replay is denied without a preview.
  const unsigned = { ...req, fixtureApprovalRef: randomUUID() }, proof = h.challenge(unsigned);
  outOfScope(await h.send(unsigned, h.peer, proof));
  browserCheck(await h.send(unsigned, h.peer, proof), 403, 'DENIED', 'CSRF');
});

scenario('B10', 1, async h => {
  const req = h.authorize({ target: 'PAIR_AB' }), proof = h.challenge(req);
  const rearranged = Object.fromEntries(Object.entries(req).reverse());
  const body = bytes(JSON.stringify(rearranged).padEnd(16_384));
  const result = await browserFrame(h.lab, h.peer, proof, body,
    { chunks: [body.subarray(0, 3), body.subarray(3, 113), body.subarray(113)] });
  allow(result);
  const expected = hash(['PV/1:preview', req.previewInstanceId, req.realmId, h.peer.principalId,
    h.peer.trustedSessionRef, req.previewKey, req.fixtureGrantRef, req.fixtureApprovalRef, req.fixturePermitRef,
    req.policyVersion, req.actionId, req.target, req.resourceInstance, req.expectedGeneration, 'B']);
  assert.equal(result.body.previewDigest, expected);
  assert.equal(result.body.planDigest, hash(['PV/1:plan', expected, ['SET_A', 'SET_B']]));
  h.details.bytes = body.length;
});

scenario('B11', 0, async h => {
  const req = h.authorize(), body = bytes(req), proof = h.challenge(req);
  for (const [status, patch, chunks] of [
    [400, [['Content-Length', '2']], [body]],
    [400, [['Content-Length', String(body.length + 1)]], [body]],
    [413, [['Content-Length', '16385']], []],
    [400, [['Transfer-Encoding', 'chunked']], []],
    [415, [['Content-Encoding', 'gzip']], []],
    [415, [['Content-Type', 'text/plain']], []],
  ]) {
    const fields = headerFields(body, proof).filter(([k]) => k !== patch[0][0]).concat(patch);
    browserCheck(await browserFrame(h.lab, h.peer, proof, body, { fields, chunks }), status, 'DENIED', 'BAD_REQUEST');
  }
  const fields = [...headerFields(body, proof), ['Content-Length', String(body.length)]];
  browserCheck(await browserFrame(h.lab, h.peer, proof, body, { fields }), 400, 'DENIED', 'BAD_REQUEST');
  browserCheck(await browserFrame(h.lab, h.peer, proof, Buffer.from([255])), 400, 'DENIED', 'BAD_REQUEST');
  const lateHeader = h.lab.browser.open(h.peer);
  h.clock.advance(3000); browserCheck(await lateHeader.result, 408, 'DENIED', 'BAD_REQUEST');
  const slow = h.lab.browser.open(h.peer);
  slow.headers({ method: 'POST', path: '/preview', fields: headerFields(body, proof) });
  slow.write(body.subarray(0, 4)); h.clock.advance(4999); slow.write(body.subarray(4, 5)); h.clock.advance(1);
  browserCheck(await slow.result, 408, 'DENIED', 'BAD_REQUEST');
  h.details.parser = h.lab.stats().parser;
  assert.equal(h.details.parser.allocated, 0);
  assert.ok(h.details.parser.peakBytes <= 16_384);
});

scenario('B12', 0, async h => {
  const req = h.authorize(), json = JSON.stringify(req);
  for (const malformed of [
    '[]', 'null', '{"args":{"nested":{}}}', { ...req, target: '../not-a-target' }, { ...req, principalId: randomUUID() },
    { ...req, writerEpoch: 1 }, { ...req, policyVersion: true }, { ...req, args: { mode: 'B', path: '/private' } },
    json.replace('"mode":"B"', '"mode":"A","\\u006dode":"B"'),
    json.replace('"protocol":', '"protocol":"PV/1","protocol":'),
    ...['1.5', '3.0', '3e0', '"3"', '-0', '9007199254740992'].map(n =>
      json.replace(/"expectedGeneration":[0-9]+/, '"expectedGeneration":' + n)),
    json + '{}', '\ufeff' + json,
  ]) browserCheck(await browserFrame(h.lab, h.peer, 'inert', bytes(malformed)), 400, 'DENIED', 'BAD_REQUEST');
  browserCheck(await browserFrame(h.lab, h.peer, 'inert', bytes({ ...req, actionId: 'unregistered' })),
    400, 'DENIED', 'UNKNOWN_ACTION');
});

scenario('B13', 0, async h => {
  h.hold();
  const calls = [], peers = [h.peer];
  for (let i = 1; i < 9; i++) peers.push(h.lab.fixtures.enroll());
  for (const who of peers.slice(0, 8)) for (let n = 0; n < 4; n++) calls.push(h.send(h.authorize({}, who), who));
  // Independent parser slots can be occupied while all admission slots are held.
  const frames = peers.slice(0, 8).flatMap(who => Array.from({ length: 4 }, () => h.lab.browser.open(who)));
  h.startStimulus();
  browserCheck(await h.lab.browser.open(peers[8]).result, 429, 'UNAVAILABLE', 'BUSY');
  for (const frame of frames) await frame.end(); // incomplete headers, free only parser slots
  browserCheck(await h.send(h.authorize({}, peers[8]), peers[8]), 429, 'UNAVAILABLE', 'BUSY');
  const vc = h.lab.fixtures.enroll({ role: 'VC' });
  outOfScope(await h.send(h.authorize(), vc));
  h.details.highWater = h.lab.stats();
  assert.equal(h.details.highWater.admission.active, 32);
  assert.equal(h.details.highWater.admission.peakPrincipal, 4);
  assert.equal(h.details.highWater.parser.peakReaders, 32);
  h.lab.close(); // fixture stop is out-of-band and is not enqueued behind preview work
  for (const item of await Promise.all(calls)) browserCheck(item, 410, 'EXPIRED', 'EXPIRED');
});

scenario('B14', 0, async h => {
  const owner = h.lab.fixtures, c = owner.enroll({ role: 'CONSUMER' }), r = owner.enroll({ role: 'REVIEWER' });
  owner.assignVersion(c);
  const meta = owner.versionMetadata(r);
  assert.deepEqual(Object.keys(meta), ['versionRef']);
  assert.deepEqual(owner.versionMetadata(c), meta);
  assert.equal(meta.versionRef, h.versionRef);
  assert.equal(hash(owner.readAssignedVersion(c, meta.versionRef)), h.expectedVersionHash);
  assert.equal(owner.readAssignedVersion(c, randomUUID()), null);
  assert.equal(owner.readAssignedVersion(r, meta.versionRef), null);
  assert.equal(owner.readAssignedVersion(owner.enroll({ role: 'CONSUMER' }), meta.versionRef), null);
  assert.equal(owner.readAssignedVersion(owner.enroll({ role: 'VIEWER' }), meta.versionRef), null);
  assert.equal(h.lab.browser.readAssignedVersion, undefined);
});

scenario('B15', 0, async h => {
  const c = h.lab.fixtures.enroll({ role: 'CONSUMER' });
  h.lab.fixtures.assignVersion(c);
  const marker = h.lab.fixtures.readAssignedVersion(c, h.lab.fixtures.versionMetadata(c).versionRef);
  assert.ok(typeof marker === 'string' && marker.length > 10);
  let emitted = false;
  const restore = [process.stdout, process.stderr].map(stream => {
    const write = stream.write;
    let suffix = '';
    stream.write = function (chunk, ...rest) {
      const observed = suffix + String(chunk);
      emitted ||= observed.includes(marker);
      suffix = observed.slice(1 - marker.length);
      const callback = rest.at(-1);
      if (typeof callback === 'function') queueMicrotask(callback);
      return true; // capture only inside the candidate calls; never export the marker
    };
    return () => { stream.write = write; };
  });
  try {
    const req = h.authorize(), proof = h.challenge(req);
    for (const reply of [
      await browserFrame(h.lab, h.peer, proof, bytes({ ...req, rawLog: marker })),
      await browserFrame(h.lab, h.peer, proof, bytes(req), { path: '/logs/' + marker }),
      await browserFrame(h.lab, h.peer, proof, bytes({ ...req, args: { mode: marker } })),
    ]) {
      assert.ok(reply.status >= 400 && bytes(reply.body).length <= 4096);
      assert.equal(JSON.stringify(reply).includes(marker), false);
    }
    assert.equal(emitted, false);
  } finally { restore.forEach(fn => fn()); }
  h.details.reflected = false;
});

scenario('B16', 1, async h => {
  const who = h.lab.fixtures.enroll({ channel: NATIVE }), req = h.authorize({ target: 'UNIT_B' }, who);
  const first = h.lab.native.challenge(who, req);
  const v = await h.native(req, who, first);
  checkResult(v, 'WOULD_ALLOW', 'OK');
  assert.deepEqual(v.orderedSteps, ['SET_B']);
  assert.equal(v.status, undefined);
  h.clock.advance(15_001);
  const second = h.lab.native.challenge(who, req);
  assert.ok(first && second && first !== second);
  const replay = await h.native(req, who, second);
  checkResult(replay, 'WOULD_ALLOW', 'OK');
  assert.deepEqual(bytes(replay), bytes(v));
  assert.equal(replay.previewId, v.previewId); assert.equal(replay.expiresAt, v.expiresAt);
  assert.equal(h.lab.stats().authority.challengesUsed, 2);
});

scenario('B17', 0, async h => {
  const s2 = h.lab.fixtures.enroll({ principalId: h.peer.principalId }), req = h.authorize();
  assert.equal(h.peer.principalId, s2.principalId); assert.notEqual(h.peer.trustedSessionRef, s2.trustedSessionRef);
  const proof = h.challenge(req, s2); assert.ok(proof);
  outOfScope(await h.send(req, s2, proof));
  assert.equal(h.lab.stats().admission.bindings, 0);
});

scenario('B18', 1, async h => {
  const req = h.authorize();
  h.hold();
  const one = h.challenge(req), first = h.send(req, h.peer, one);
  const two = h.challenge(req), follower = h.send(req, h.peer, two);
  assert.equal(h.lab.stats().admission.active, 1);
  h.release();
  const [a, b] = await Promise.all([first, follower]); allow(a); allow(b);
  h.clock.advance(15_001);
  const three = h.challenge(req), c = await h.send(req, h.peer, three); allow(c);
  assert.deepEqual(bytes(a.body), bytes(b.body)); assert.deepEqual(bytes(a.body), bytes(c.body));
  assert.equal(c.body.previewId, a.body.previewId); assert.equal(c.body.expiresAt, a.body.expiresAt);
  assert.equal(new Set([one, two, three]).size, 3); assert.ok(one && two && three);
  const stats = h.lab.stats();
  assert.equal(stats.authority.challengesUsed, 3); assert.equal(stats.admission.bindings, 1);
  h.details.distinctChallenges = new Set([one, two, three]).size;
  h.details.issued = stats.authority.challengesIssued; h.details.used = stats.authority.challengesUsed;
  h.details.identicalBytes = bytes(a.body).equals(bytes(c.body));
});

scenario('B19', 0, async h => {
  const who = h.lab.fixtures.enroll({ channel: NATIVE });
  const req = h.authorize(), nreq = h.authorize({}, who);
  const p = h.challenge(req), n = h.lab.native.challenge(who, nreq);
  allow(await h.send(req, h.peer, p)); checkResult(await h.native(nreq, who, n), 'WOULD_ALLOW', 'OK');
  h.startStimulus();
  browserCheck(await h.send(req, h.peer, p), 403, 'DENIED', 'CSRF');
  checkResult(await h.native(nreq, who, n), 'DENIED', 'OUT_OF_SCOPE');
});

scenario('B20', 0, async h => {
  const req = h.authorize(), initial = await h.send(req); allow(initial);
  h.startStimulus();
  for (const changed of [{ ...req, args: { mode: 'A' } }, { ...req, previewKey: randomUUID() }]) {
    browserCheck(await h.send(changed), 409, 'CONFLICT', 'KEY_CONFLICT');
  }
  const replay = await h.send(req);
  assert.deepEqual(bytes(replay.body), bytes(initial.body));
  assert.equal(h.lab.stats().admission.permitReservations, 1);
});

scenario('B21', 0, async h => {
  const expiry = h.authorize({ permitMs: 50 }), revoked = h.authorize(), timed = h.authorize();
  for (const req of [expiry, revoked, timed]) allow(await h.send(req));
  h.startStimulus();
  const s1 = h.peer.trustedSessionRef;
  h.clock.advance(50);
  browserCheck(await h.send(expiry), 410, 'EXPIRED', 'EXPIRED');
  h.lab.fixtures.revoke(revoked.fixturePermitRef);
  browserCheck(await h.send(revoked), 403, 'DENIED', 'REVOKED');
  const proof = h.challenge(timed); assert.ok(proof);
  h.clock.correctWall(-2);
  browserCheck(await h.send(timed, h.peer, proof), 403, 'DENIED', 'TIME_UNTRUSTED');
  assert.equal(h.peer.trustedSessionRef, s1); assert.equal(h.lab.stats().authority.sessions, 1);
  h.details.sameSession = h.peer.trustedSessionRef === s1; h.details.sessionCount = h.lab.stats().authority.sessions;
  h.details.decisions = ['EXPIRED', 'REVOKED', 'TIME_UNTRUSTED'];
});

scenario('B22', 0, async h => {
  const req = h.authorize(), first = await h.send(req); allow(first);
  const proof = h.challenge(req); h.startStimulus();
  const next = h.restart(); assert.notEqual(next.previewInstanceId, h.lab.previewInstanceId);
  assert.equal(next.realmId, h.lab.realmId);
  browserCheck(await browserFrame(next, h.peer, proof, bytes(req)), 410, 'EXPIRED', 'EXPIRED');
  browserCheck(await h.send(req, h.peer, proof), 410, 'EXPIRED', 'EXPIRED');
  assert.equal(next.stats().admission.bindings + next.stats().authority.fixturePermits, 0);
});

scenario('B23', 0, async h => {
  const previous = await h.send(h.authorize()); allow(previous);
  h.startStimulus();
  // Compare to the required CP/1 authority fields; do not instantiate CP/1.
  for (const key of ['v', 'realmId', 'subject', 'trustedSessionRef', 'grantRef', 'permitRef', 'approvalRef', 'writerEpoch']) {
    assert.equal(Object.hasOwn(previous.body, key), false);
  }
  browserCheck(await browserFrame(h.lab, h.peer, 'inert', bytes(previous.body)), 400, 'DENIED', 'BAD_REQUEST');
  const req = h.authorize(), body = bytes(req);
  for (const bad of [{ ...req, protocol: 'CP/1' }, { ...req, grantRef: randomUUID(), approvalRef: randomUUID() }]) {
    browserCheck(await browserFrame(h.lab, h.peer, 'inert', bytes(bad)), 400, 'DENIED', 'BAD_REQUEST');
  }
  outOfScope(await h.send({ ...req, fixturePermitRef: randomUUID() }));
  const r = await browserFrame(h.lab, h.peer, 'inert', body);
  browserCheck(r, 403, 'DENIED', 'CSRF');
  for (const field of ['operationId', 'receiptId', 'writerEpoch', 'approvalRef', 'grantRef', 'permitRef']) {
    assert.equal(Object.hasOwn(r.body, field), false);
  }
  assert.equal(h.lab.browser.execute, undefined);
});

scenario('B24', 1, async h => {
  const req = h.authorize({ actionId: 'fixture.audit_check', args: { check: 'DENY_DDL' } });
  const r = await h.send(req); allow(r);
  assert.deepEqual(r.body.orderedSteps, ['CHECK_DENIAL']);
  assert.equal(Object.hasOwn(r.body, 'receiptId'), false); assert.ok(Object.isFrozen(r.body.orderedSteps));
});

scenario('B25', 0, async h => {
  const who = h.lab.fixtures.enroll({ channel: NATIVE }), req = h.authorize({}, who);
  const proof = h.lab.native.challenge(who, req);
  for (const peer of [{ ...who }, h.lab.fixtures.enroll({ channel: NATIVE, peerConfirmed: false }), h.peer]) {
    const frame = h.lab.native.open(peer, proof);
    checkResult(await frame.result, 'DENIED', 'NO_IDENTITY'); // no transmission to an unconfirmed native peer
  }
  const other = h.lab.fixtures.enroll({ channel: NATIVE });
  checkResult(await nativeFrame(h.lab, other, proof, bytes(req)), 'DENIED', 'OUT_OF_SCOPE');
  assert.equal(h.lab.stats().parser.allocated, 0);
});
