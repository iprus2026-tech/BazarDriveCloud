import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { createPolling, POLL_MS, TIMEOUT_MS } from '../../viewer/polling.mjs';
import { TTL_MS } from '../../viewer/snapshot.mjs';
import { observation, START } from './fixture-publisher.mjs';

function fresh(changes = {}) {
  return { ...observation(), age: 0, freshness: 'FRESH', lastKnownStatus: null, ...changes };
}

function harness(t) {
  let ms = 0, wallOffset = 0, id = 0, outstanding = 0, peak = 0;
  let timer = null;
  let view, notice;
  const calls = [];
  const control = createPolling({
    clock: { now: () => START + ms + wallOffset, mono: () => ms },
    setTimer(fn, delay) {
      assert.equal(timer, null, 'second parallel timer');
      timer = { id: ++id, at: ms + delay, fn };
      return id;
    },
    clearTimer(key) {
      assert.equal(timer?.id, key);
      timer = null;
    },
    load(signal) {
      const deferred = Promise.withResolvers();
      calls.push({ at: ms, signal, ...deferred });
      peak = Math.max(peak, ++outstanding);
      assert.equal(outstanding, 1, 'overlapping transport');
      return deferred.promise.finally(() => outstanding--);
    },
    render(value, reason) { view = value; notice = reason; },
  });
  t.after(() => {
    control.setVisible(false);
    assert.equal(timer, null);
    t.diagnostic('GET times (ms): ' + calls.map(call => call.at).join(', ') + '; requests=' + calls.length + '; max in flight=' + peak);
  });
  return {
    ...control, calls, view: () => view, notice: () => notice, timer: () => timer,
    advance(delta) {
      const end = ms + delta;
      while (timer && timer.at <= end) {
        const { fn, at } = timer;
        timer = null;
        ms = at;
        fn();
      }
      ms = end;
    },
    correctWall(delta) { wallOffset += delta; },
    suspendEventLoop(delta) { ms += delta; }, // elapsed, but no timer callbacks dispatched
    async resolve(index, value) { calls[index].resolve(value); await flush(); },
    async reject(index) { calls[index].reject(new Error('synthetic read failure')); await flush(); },
  };
}

test('O1 / QA-02 | 30 s, repeated start, busy manual, hide, single immediate resume', async t => {
  const h = harness(t);
  h.setVisible(false);
  await h.refresh();
  assert.equal(h.calls.length, 0);
  h.setVisible(true);
  h.setVisible(true);
  await h.refresh();
  assert.equal(h.calls.length, 1);
  await h.resolve(0, fresh());
  h.advance(29_999);
  assert.equal(h.calls.length, 1);
  h.advance(1);
  assert.equal(h.calls.length, 2);
  await h.resolve(1, fresh());
  h.setVisible(false);
  assert.equal(h.timer(), null);
  h.advance(120_000);
  await h.refresh();
  assert.equal(h.calls.length, 2);
  h.setVisible(true);
  h.setVisible(true);
  assert.equal(h.calls.length, 3);
  assert.equal(h.view().serviceStatus, 'UNKNOWN');
  await h.resolve(2, fresh()); // snapshot from before the tab was hidden
  assert.equal(h.view().freshness, 'STALE');
  assert.equal(h.view().age, 150_000);
  assert.deepEqual(h.calls.map(x => x.at), [0, POLL_MS, 150_000]);
});

test('O1 | hidden in-flight response is disqualified; rapid visibility changes coalesce', async t => {
  const h = harness(t);
  h.setVisible(true);
  h.setVisible(false);
  assert.ok(h.calls[0].signal.aborted);
  h.setVisible(true);
  h.setVisible(false);
  h.setVisible(true);
  await h.refresh();
  assert.equal(h.calls.length, 1);
  await h.resolve(0, fresh({ generation: 100 })); // transport ignored abort
  assert.equal(h.calls.length, 2);
  assert.equal(h.view().generation, null);
  await h.resolve(1, fresh({ generation: 2, serviceStatus: 'DOWN' }));
  assert.equal(h.view().serviceStatus, 'DOWN');
  void h.refresh();
  assert.equal(h.calls.length, 3);
  await h.resolve(2, fresh({ generation: 1 }));
  assert.equal(h.view().serviceStatus, 'DOWN');
  assert.equal(h.view().generation, 2);
});

test('O1/O2 | timeout while busy, no overlap across a tick; late success cannot restore health', async t => {
  const h = harness(t);
  h.setVisible(true);
  await h.resolve(0, fresh());
  void h.refresh();
  h.advance(TIMEOUT_MS);
  assert.equal(h.notice(), 'timeout');
  assert.ok(h.calls[1].signal.aborted);
  assert.equal(h.view().serviceStatus, 'UNKNOWN');
  h.advance(POLL_MS - TIMEOUT_MS);
  await h.refresh();
  assert.equal(h.calls.length, 2);
  await h.resolve(1, fresh({ generation: 99 }));
  assert.equal(h.view().serviceStatus, 'UNKNOWN');
  void h.refresh();
  await h.reject(2);
  assert.equal(h.notice(), 'error');
  assert.equal(h.view().freshness, 'UNKNOWN');
  void h.refresh();
  await h.resolve(3, fresh());
  assert.equal(h.view().serviceStatus, 'HEALTHY'); // new successful read of unchanged unexpired observation
});

test('O2 | deadline also enforced on completion when a browser timer was delayed', async t => {
  const h = harness(t);
  h.setVisible(true);
  h.suspendEventLoop(TIMEOUT_MS + 1);
  await h.resolve(0, fresh());
  assert.equal(h.notice(), 'timeout');
  assert.equal(h.view().generation, null);
});

test('O2 | TTL expires locally while a passive refresh is outstanding', async t => {
  const h = harness(t);
  h.setVisible(true);
  const old = fresh({ observedAt: new Date(START - TTL_MS + 10).toISOString(), age: TTL_MS - 10 });
  await h.resolve(0, old);
  assert.equal(h.view().freshness, 'FRESH');
  void h.refresh();
  h.advance(10);
  assert.equal(h.calls.length, 2);
  assert.deepEqual([h.view().freshness, h.view().serviceStatus, h.view().lastKnownStatus], ['STALE', 'UNKNOWN', 'HEALTHY']);
  await h.resolve(1, old);
  assert.equal(h.view().freshness, 'STALE');
});

test('O2 | source invalidation, old responses, source restart and same-key conflict', async t => {
  const h = harness(t);
  h.setVisible(true);
  await h.resolve(0, fresh());
  async function manual(value) {
    void h.refresh();
    await h.resolve(h.calls.length - 1, value);
  }
  await manual(fresh({ generation: 2, freshness: 'UNKNOWN', observedAt: null, age: null, serviceStatus: 'UNKNOWN', releaseRef: null }));
  assert.equal(h.view().freshness, 'UNKNOWN');
  await manual(fresh());
  await manual(fresh({ generation: 2 }));
  assert.equal(h.view().serviceStatus, 'UNKNOWN');
  await manual(fresh({ sourceInstance: 2, serviceStatus: 'DEGRADED' }));
  assert.equal(h.view().serviceStatus, 'DEGRADED');
  await manual(fresh({ generation: 100 }));
  assert.equal(h.view().sourceInstance, 2);
  assert.equal(h.view().serviceStatus, 'DEGRADED');
  await manual(fresh({ sourceInstance: 2, serviceStatus: 'HEALTHY' }));
  assert.equal(h.view().freshness, 'UNKNOWN');
});

test('I1B-QA-01B | deferred GET crosses TTL while browser wall advances only one second', async t => {
  const h = harness(t);
  h.correctWall(57_000);
  h.setVisible(true);
  h.advance(4000);
  h.correctWall(-3000);
  await h.resolve(0, fresh({ age: 57_000 }));
  const { age, freshness, serviceStatus, lastKnownStatus } = h.view();
  t.diagnostic(JSON.stringify({ wireAge: 57_000, elapsed: 4000, wallAdvance: 1000, age, freshness, serviceStatus }));
  assert.equal(h.calls[0].signal.aborted, false, 'completed before the 5 s timeout');
  assert.deepEqual([age, freshness, serviceStatus, lastKnownStatus], [61_000, 'STALE', 'UNKNOWN', 'HEALTHY']);
  assert.equal(h.calls.length, 1);
});

test('I1B-QA-01B | a slow read of a recent observation remains FRESH and expires on its adjusted deadline', async t => {
  const h = harness(t);
  h.setVisible(true);
  h.advance(2000);
  // Publisher observed near the END of this request. Full elapsed is a
  // conservative display allowance, not a measured 2 s one-way delay.
  await h.resolve(0, fresh({ observedAt: new Date(START + 2000).toISOString() }));
  assert.deepEqual([h.view().age, h.view().freshness], [2000, 'FRESH']);
  h.advance(POLL_MS - 2000);
  await h.resolve(1, fresh({ observedAt: new Date(START + 2000).toISOString(), age: POLL_MS - 2000 }));
  h.advance(TTL_MS - POLL_MS);
  assert.deepEqual([h.view().age, h.view().freshness, h.view().serviceStatus], [TTL_MS, 'STALE', 'UNKNOWN']);
  await h.resolve(2, fresh({ observedAt: new Date(START + 2000).toISOString(), age: TTL_MS - 2000 }));
  assert.equal(h.view().freshness, 'STALE');
});

test('I1B-QA-01B | an unmeasurable request interval cannot certify HEALTHY', async t => {
  const h = harness(t);
  h.setVisible(true);
  h.suspendEventLoop(-1); // invalid monotonic adapter; UTC and wire envelope remain plausible
  h.correctWall(1);
  await h.resolve(0, fresh());
  assert.deepEqual([h.view().freshness, h.view().serviceStatus], ['UNKNOWN', 'UNKNOWN']);
});
