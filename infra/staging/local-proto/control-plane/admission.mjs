import { randomUUID } from 'node:crypto';
import { failure, success } from './protocol.mjs';

export function makeAdmission(auth, clock, planner) {
  const keys = new Map(), permits = new Map(), live = new Set(), queue = [];
  let running = null, closed = false, peak = 0, peakPrincipal = 0;
  const deny = reason => failure(auth.instance, reason);

  function check(entry) {
    if (closed) return { reason: 'EXPIRED' };
    if (entry.denial) return { reason: entry.denial };
    const status = auth.check(entry.call);
    if (!status.reason && entry.expires !== null && status.time >= entry.expires) return { reason: 'EXPIRED' };
    return status;
  }

  function retire(entry, reason) {
    clock.clearTimer(entry.alarm);
    entry.alarm = null;
    entry.denial = reason;
    entry.call = null;
    entry.result = null; // keep ownership/key/permit reservations; never recycle within this instance
  }

  function ageResult(entry) {
    const status = check(entry);
    if (status.reason) return retire(entry, status.reason);
    entry.alarm = clock.setTimer(() => ageResult(entry), Math.max(0, Math.ceil(entry.expires - status.time)));
  }

  function settle(job, result) {
    if (job.done) return;
    job.done = true;
    clock.clearTimer(job.timer);
    job.entry.flight = null;
    if (result.decision !== 'WOULD_ALLOW') {
      retire(job.entry, result.reason);
      job.abort.abort();
    }
    const at = queue.indexOf(job);
    if (at >= 0) queue.splice(at, 1);
    if (job !== running) live.delete(job);
    job.resolve(result);
  }

  function guard(job) {
    const status = check(job.entry);
    if (!status.reason && clock.mono() >= job.deadline) return { reason: 'BUSY' };
    return status;
  }

  function watch(job) {
    const s = guard(job);
    if (s.reason) return settle(job, deny(s.reason));
    const remaining = Math.min(job.deadline - clock.mono(), s.expires - s.time);
    job.timer = clock.setTimer(() => watch(job), Math.max(0, Math.ceil(remaining)));
  }

  async function calculate(job) {
    const entry = job.entry;
    try {
      const initial = guard(job);
      if (initial.reason) return settle(job, deny(initial.reason));
      const { req } = entry.call;
      const steps = await planner.calculate(req.actionId, req.target, req.args.mode ?? req.args.check, auth.state(), job.abort.signal);
      if (job.done) return;
      const final = guard(job);
      if (final.reason) return settle(job, deny(final.reason));
      entry.expires = Math.min(final.expires, final.time + 60_000);
      entry.result = success(auth.instance, randomUUID(), entry.digest, steps, entry.expires);
      const value = entry.result;
      ageResult(entry);
      settle(job, value);
    } catch {
      settle(job, deny('BUSY'));
    } finally {
      running = null;
      live.delete(job);
      drain();
    }
  }

  function drain() {
    if (closed || running || !queue.length) return;
    running = queue.shift();
    void calculate(running);
  }

  function atDelivery(call, result) {
    if (result.decision !== 'WOULD_ALLOW') return result;
    // Called synchronously by each adapter immediately before resolving that caller's result.
    if (closed) return deny('EXPIRED');
    const entry = keys.get(call.req.previewKey);
    if (!entry || entry.peer !== call.peer || entry.digest !== call.digest) return deny('OUT_OF_SCOPE');
    const final = check(entry);
    if (final.reason) {
      retire(entry, final.reason);
      return deny(final.reason);
    }
    return result;
  }

  function submit(call) {
    if (closed) return deny('EXPIRED');
    const { req, peer, digest } = call;
    const existing = keys.get(req.previewKey) ?? permits.get(req.fixturePermitRef);
    if (existing) {
      if (existing.peer !== peer) return deny('OUT_OF_SCOPE');
      const status = check(existing);
      if (status.reason) {
        if (existing.flight) settle(existing.flight, deny(status.reason));
        else retire(existing, status.reason);
        return deny(status.reason);
      }
      if (existing.digest !== digest) return deny('KEY_CONFLICT');
      if (existing.result) return existing.result;
      const job = existing.flight;
      if (job.followers >= 4) return deny('BUSY');
      job.followers++;
      return job.promise.finally(() => { job.followers--; });
    }

    const status = auth.check(call);
    if (status.reason) return deny(status.reason);
    const perPrincipal = [...live].filter(j => j.entry.peer.principalId === peer.principalId).length;
    if (keys.size >= 256 || live.size >= 32 || perPrincipal >= 4) return deny('BUSY');
    const entry = { call, peer, digest, expires: null, denial: null, result: null, flight: null, alarm: null };
    const deferred = Promise.withResolvers();
    const job = { entry, promise: deferred.promise, resolve: deferred.resolve, abort: new AbortController(), deadline: clock.mono() + 15_000,
      followers: 0, done: false, timer: null };
    // No await between ownership check and reservation of BOTH indices.
    keys.set(req.previewKey, entry);
    permits.set(req.fixturePermitRef, entry);
    entry.flight = job;
    live.add(job);
    peak = Math.max(peak, live.size);
    peakPrincipal = Math.max(peakPrincipal, perPrincipal + 1);
    queue.push(job);
    watch(job);
    drain();
    return job.promise;
  }

  function sweep() {
    for (const entry of keys.values()) {
      if (entry.flight) {
        const status = guard(entry.flight);
        if (status.reason) settle(entry.flight, deny(status.reason));
      } else if (entry.result) {
        const status = check(entry);
        if (status.reason) retire(entry, status.reason);
      }
    }
  }
  auth.onChange(sweep);
  return {
    submit, atDelivery,
    stats: () => ({ bindings: keys.size, permitReservations: permits.size, active: live.size, waiting: queue.length,
      peak, peakPrincipal, workers: Number(running !== null) }),
    close() {
      closed = true;
      sweep();
      keys.clear();
      permits.clear();
    },
  };
}
