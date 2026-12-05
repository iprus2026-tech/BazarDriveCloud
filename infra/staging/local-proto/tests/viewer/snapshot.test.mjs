import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { once } from 'node:events';
import { attachFixture } from '../../viewer/feed.mjs';
import { MAX_SNAPSHOT_BYTES, SnapshotRegister, TTL_MS } from '../../viewer/snapshot.mjs';
import { observation, START } from './fixture-publisher.mjs';

function rig() {
  let wall = START;
  let elapsed = 0;
  const clock = { now: () => wall, mono: () => elapsed };
  const input = new PassThrough();
  const read = attachFixture(input, clock);
  const write = frame => input.write(JSON.stringify(frame) + '\n');
  return {
    input, read, write, clock,
    advance(ms) { wall += ms; elapsed += ms; },
    setWall(ms) { wall = ms; },
  };
}

function assertUnknown(view) {
  assert.deepEqual([view.freshness, view.serviceStatus, view.lastKnownStatus, view.age, view.observedAt, view.releaseRef],
    ['UNKNOWN', 'UNKNOWN', null, null, null, null]);
}

test('O2 | missing -> fresh -> exact TTL -> historical only (GET/replay does not renew age)', () => {
  const r = rig();
  assertUnknown(r.read());
  assert.equal(r.read().generation, null);
  const frame = observation({ observedAt: new Date(START - 10_000).toISOString() });
  r.write(frame);
  assert.deepEqual(r.read(), { ...frame, age: 10_000, freshness: 'FRESH', lastKnownStatus: null });
  r.advance(TTL_MS - 10_001);
  assert.equal(r.read().age, TTL_MS - 1);
  r.write(frame);
  r.advance(1);
  assert.deepEqual(r.read(), { ...frame, age: TTL_MS, freshness: 'STALE', serviceStatus: 'UNKNOWN', lastKnownStatus: 'HEALTHY' });
  r.setWall(START - 99_000);
  r.advance(10);
  assert.equal(r.read().age, TTL_MS + 10);
  assert.equal(r.read().serviceStatus, 'UNKNOWN');
});

test('O2 | service health and observation confidence are independent', () => {
  const r = rig();
  for (const [i, serviceStatus] of ['DOWN', 'UNKNOWN', 'DEGRADED'].entries()) {
    r.write(observation({ generation: i + 1, serviceStatus, releaseRef: null }));
    assert.equal(r.read().freshness, 'FRESH');
    assert.equal(r.read().serviceStatus, serviceStatus);
  }
  r.advance(TTL_MS + 1);
  assert.equal(r.read().lastKnownStatus, 'DEGRADED');
});

test('O2 | older generation, delayed acquisition, invalidation and retired instance', async () => {
  const r = rig();
  // Allocate version at acquisition start, not at completion.
  const slow = Promise.withResolvers();
  const first = slow.promise.then(() => r.write(observation({ generation: 2 })));
  r.write(observation({ generation: 1 }));
  r.write(observation({ generation: 3, serviceStatus: 'DOWN' }));
  slow.resolve();
  await first;
  assert.equal(r.read().generation, 3);
  assert.equal(r.read().serviceStatus, 'DOWN');

  const pending = Promise.withResolvers();
  const beforeCut = pending.promise.then(() => r.write(observation({ generation: 4 })));
  r.write(observation({ generation: 5, serviceStatus: null, releaseRef: null }));
  pending.resolve();
  await beforeCut;
  r.write(observation({ generation: 5 }));
  assertUnknown(r.read());
  assert.equal(r.read().generation, 5);

  r.write(observation({ sourceInstance: 2, generation: 1, serviceStatus: 'DEGRADED', releaseRef: 'fixture-r2' }));
  r.advance(10);
  r.write(observation({ sourceInstance: 1, generation: 100, observedAt: new Date(START + 10).toISOString() }));
  assert.deepEqual([r.read().sourceInstance, r.read().generation, r.read().serviceStatus], [2, 1, 'DEGRADED']);
});

test('O2 | equivocation, time regression and recovery require new admissible evidence', () => {
  const r = rig();
  r.write(observation());
  r.write(observation({ serviceStatus: 'DOWN' }));
  assertUnknown(r.read());
  r.write(observation());
  assertUnknown(r.read());
  r.advance(2);
  r.write(observation({ generation: 2, observedAt: new Date(START + 2).toISOString() }));
  assert.equal(r.read().freshness, 'FRESH');
  r.write(observation({ generation: 3 }));
  assertUnknown(r.read());
  r.write(observation({ generation: 2, observedAt: new Date(START + 2).toISOString() }));
  assertUnknown(r.read());
  r.write(observation({ sourceInstance: 2, generation: 1 }));
  assertUnknown(r.read());
});

test('O2 | source EOF, error and close discard confirmation, not the watermark', async () => {
  for (const cause of ['end', 'error', 'close']) {
    const r = rig();
    r.write(observation());
    if (cause === 'end') {
      const ended = once(r.input, 'end');
      r.input.end(JSON.stringify(observation({ generation: 2 }))); // incomplete
      await ended;
    } else {
      r.input.emit(cause, new Error('synthetic fault'));
      r.write(observation({ generation: 2 }));
    }
    assertUnknown(r.read());
    assert.equal(r.read().generation, 1);
    r.input.destroy();
  }
});

test('strict types, calendar, bounds, enums and fields; no raw values in projection', () => {
  const canary = 'fixture-only-DO-NOT-PROJECT';
  const base = observation();
  const bad = [
    null, [], {}, { ...base, schemaVersion: '1' }, { ...base, source: canary }, { ...base, extra: canary },
    { ...base, age: 0 }, { ...base, freshness: 'FRESH' }, { ...base, serviceStatus: canary },
    { ...base, serviceStatus: null }, { ...base, releaseRef: canary }, { ...base, releaseRef: {} },
    ...[true, null, '1', 0, -1, 1.5, 2 ** 31].flatMap(value =>
      [{ ...base, generation: value }, { ...base, sourceInstance: value }]),
    ...['2024-02-31T00:00:00.000Z', '2026-01-01', '2000-01-01T00:00:00+00:00', null, 0,
      new Date(START + 1).toISOString(), '1999-12-31T23:59:59.999Z'].map(observedAt => ({ ...base, observedAt })),
    ...Object.keys(base).map(key => Object.fromEntries(Object.entries(base).filter(([name]) => name !== key))),
  ];
  for (const value of bad) {
    const r = rig();
    r.write(base);
    r.write(value);
    assertUnknown(r.read());
    assert.ok(!JSON.stringify(r.read()).includes(canary));
    r.write(observation({ generation: 2 })); // acquired before the unversioned fault
    assertUnknown(r.read());
    r.advance(1);
    r.write(observation({ generation: 3, observedAt: new Date(START + 1).toISOString() }));
    assert.equal(r.read().serviceStatus, 'HEALTHY');
  }
});

test('bounded stream frames, fragmented CRLF, duplicate keys, invalid UTF-8 and oversized unterminated line', () => {
  const r = rig();
  const json = JSON.stringify(observation());
  r.input.write(json.slice(0, 17));
  assertUnknown(r.read());
  r.input.write(json.slice(17) + '\r\n');
  assert.equal(r.read().freshness, 'FRESH');
  const malformed = ['{\n', json.replace('"generation":1', '"generation":9,"generation":1') + '\n',
    ' ' + json + '\n', Buffer.from([255, 10]), '\ufeff' + json + '\n'];
  for (const bytes of malformed) {
    r.input.write(bytes);
    assertUnknown(r.read());
  }
  for (let i = 0; i < 16; i++) r.input.write('x'.repeat(MAX_SNAPSHOT_BYTES));
  assertUnknown(r.read());
  r.advance(1);
  const valid = observation({ generation: 2, observedAt: new Date(START + 1).toISOString() });
  r.input.write(JSON.stringify(valid) + '\n'); // still part of rejected line
  assertUnknown(r.read());
  r.write(valid);
  assert.equal(r.read().generation, 2);
  assert.equal(r.read().freshness, 'FRESH');
});

test('strict HTTP projection: malformed freshness/status/time or canary never paints current health', () => {
  const server = rig();
  server.write(observation());
  const fresh = server.read();
  const stale = { ...fresh, age: TTL_MS, freshness: 'STALE', lastKnownStatus: 'HEALTHY', serviceStatus: 'UNKNOWN' };
  const empty = new SnapshotRegister().read();
  for (const invalid of [
    { ...fresh, unexpected: 'fixture-only-DO-NOT-PROJECT' }, { ...fresh, source: 'untrusted' }, { ...fresh, age: -1 },
    { ...fresh, age: 1.25 }, { ...fresh, age: TTL_MS }, { ...fresh, freshness: 'UNKNOWN' },
    { ...fresh, lastKnownStatus: 'HEALTHY' }, { ...fresh, observedAt: 'tomorrow' }, { ...stale, serviceStatus: 'HEALTHY' },
    { ...stale, lastKnownStatus: null }, { ...empty, sourceInstance: 1 }, { ...empty, age: 0 },
  ]) {
    const client = new SnapshotRegister(server.clock);
    assert.equal(client.receive(fresh), true);
    assert.equal(client.receive(invalid), false);
    assertUnknown(client.read());
  }
  const client = new SnapshotRegister(server.clock);
  assert.equal(client.receive(stale), true);
  assert.equal(client.receive(fresh), true);
  assert.equal(client.read().freshness, 'STALE'); // same generation cannot rejuvenate
});

test('I1B-QA-01A | restart and timestamped invalidation retain elapsed age; newer observation recovers', () => {
  const r = rig();
  r.setWall(START + 59_000);
  r.write(observation());
  r.advance(2000);
  r.setWall(START + 1000);
  r.write(observation({ sourceInstance: 2 }));
  assert.deepEqual([r.read().age, r.read().freshness, r.read().serviceStatus], [61_000, 'STALE', 'UNKNOWN']);
  const slightlyLater = new Date(START + 500).toISOString();
  r.write(observation({ sourceInstance: 2, generation: 2, observedAt: slightlyLater, serviceStatus: null, releaseRef: null }));
  assertUnknown(r.read());
  r.advance(250);
  r.write(observation({ sourceInstance: 2, generation: 3, observedAt: slightlyLater }));
  assert.deepEqual([r.read().age, r.read().lastKnownStatus, r.read().serviceStatus], [60_750, 'HEALTHY', 'UNKNOWN']);
  r.setWall(START + 61_250);
  r.write(observation({ sourceInstance: 2, generation: 4, observedAt: new Date(START + 61_250).toISOString() }));
  assert.deepEqual([r.read().age, r.read().freshness, r.read().serviceStatus], [0, 'FRESH', 'HEALTHY']);
});

test('I1B-QA-01A | browser UNKNOWN projection does not erase the age fence', () => {
  const r = rig();
  const client = new SnapshotRegister(r.clock);
  r.setWall(START + 59_000);
  r.write(observation());
  client.receive(r.read());
  r.advance(2000);
  const old = client.read();
  assert.equal(old.age, 61_000);
  client.receive({ ...client.unavailable(), generation: 2 });
  assertUnknown(client.read());
  r.setWall(START + 1000);
  client.receive({ ...old, generation: 3, age: 1000, freshness: 'FRESH', serviceStatus: 'HEALTHY', lastKnownStatus: null });
  assert.deepEqual([client.read().age, client.read().freshness, client.read().serviceStatus], [61_000, 'STALE', 'UNKNOWN']);
});

test('I1B-QA-01A | an unversioned fault during rollback fences a delayed pre-fault capture', () => {
  const r = rig();
  r.setWall(START + 59_000);
  r.write(observation());
  r.advance(2000);
  r.setWall(START + 1000);
  r.input.write('{\n');
  r.advance(1);
  r.write(observation({ generation: 2, observedAt: new Date(START + 1001).toISOString() }));
  assertUnknown(r.read());
  r.setWall(START + 61_001);
  r.write(observation({ generation: 3, observedAt: new Date(START + 61_001).toISOString() }));
  assert.deepEqual([r.read().age, r.read().serviceStatus], [0, 'HEALTHY']);
});

test('I1B-QA-01A | fractional monotonic intervals survive repeated immutable replays', () => {
  const r = rig();
  r.setWall(START + TTL_MS - 1);
  r.write(observation());
  for (let i = 0; i < 4; i++) {
    r.advance(0.25);
    r.setWall(START + 1000);
    r.write(observation());
  }
  assert.deepEqual([r.read().age, r.read().freshness, r.read().serviceStatus], [TTL_MS, 'STALE', 'UNKNOWN']);
});
