import { randomUUID } from 'node:crypto';
import { failure, success } from './protocol.mjs';

export function makeAdmission(auth, clock, planner) {
  const keys = new Map(), permits = new Map(), live = new Set(), queue = [];
  let running = null, closed = false, peak = 0, peakPrincipal = 0;
  const deny = reason => failure(auth.instance, reason);
  const denied = reason => ({ kind: 'denied', result: deny(reason) });
  const read = () => closed ? null : clock.read();
  const unavailable = () => clock.untrusted ? 'TIME_UNTRUSTED' : 'EXPIRED';

  function check(entry, sample, call = entry.call) {
    if (!sample) return { reason: unavailable() };
    const binding = entry.denial ? { reason: entry.denial } : auth.check(call, sample.time);
    const expires = Math.min(binding.expires ?? Infinity, entry.expires ?? Infinity);
    const reason = binding.reason ?? (sample.time >= expires ? 'EXPIRED' : null);
    return { ...sample, expires, reason };
  }

  function freshReason(frame, sample, liveReason) {
    if (!sample || (liveReason && liveReason !== 'EXPIRED')) return liveReason;
    if (sample.mono < Math.min(frame.expiresMono, frame.deadline)) return liveReason;
    return frame.expiresMono <= frame.deadline ? 'EXPIRED' : 'BUSY';
  }

  function retire(entry, reason) {
    clock.clearTimer(entry.alarm);
    entry.alarm = null;
    entry.denial = reason;
    entry.call = null;
    entry.result = null; // keep ownership/key/permit reservations; never recycle within this instance
  }

  function ageResult(entry, status = check(entry, read())) {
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
    for (const resolve of job.waiters.values()) resolve(result);
    job.waiters.clear();
  }

  // One calculation, but each caller may reach a different boundary. Only stop
  // the job when no admitted caller can still use it (or authority is lost).
  function checkFlight(job, sample) {
    const status = check(job.entry, sample);
    let stopReason = status.reason;
    for (const [frame, resolve] of job.waiters) {
      const reason = freshReason(frame, sample, status.reason);
      if (reason) {
        job.waiters.delete(frame);
        resolve(deny(reason));
        stopReason ??= reason;
      }
    }
    if (job.waiters.size) return status;
    settle(job, deny(stopReason));
    return { reason: stopReason };
  }

  function arm(job, sample, expires) {
    let remaining = Math.min(job.deadline - sample.mono, expires - sample.time);
    for (const frame of job.waiters.keys()) remaining = Math.min(remaining, frame.expiresMono - sample.mono);
    clock.clearTimer(job.timer);
    job.timer = clock.setTimer(() => {
      if (job.done) return;
      const now = read(), status = checkFlight(job, now);
      if (!status.reason) arm(job, now, status.expires);
    }, Math.max(0, Math.ceil(remaining)));
  }

  function join(job, sample, expires) {
    const { promise, resolve } = Promise.withResolvers();
    // Use exactly the sample that authorized this frame. Never translate expiry at delivery.
    const frame = Object.freeze({ kind: 'fresh', deadline: job.deadline,
      expiresMono: sample.mono + (expires - sample.time), result: promise });
    job.waiters.set(frame, resolve);
    arm(job, sample, expires);
    return frame;
  }

  async function calculate(job) {
    const entry = job.entry;
    try {
      if (checkFlight(job, read()).reason) return;
      const { req } = entry.call;
      const steps = await planner.calculate(req.actionId, req.target, req.args.mode ?? req.args.check, auth.state(), job.abort.signal);
      if (job.done) return;
      const final = checkFlight(job, read());
      if (final.reason) return;
      entry.expires = Math.min(final.expires, final.time + 60_000);
      entry.result = success(auth.instance, randomUUID(), entry.digest, steps, entry.expires);
      const value = entry.result;
      ageResult(entry, final);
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
    if (closed || clock.untrusted || running || !queue.length) return;
    running = queue.shift();
    void calculate(running);
  }

  function atDelivery(call, delivery, result) {
    // Last synchronous guard before resolving this caller's frame (including pending denials).
    const sample = read();
    if (!sample) return deny(unavailable());
    if (result.decision !== 'WOULD_ALLOW') {
      // A temporal refusal can also wait for publication. Never resurrect it,
      // and never substitute another waiter's boundary or a quota denial's cause.
      if (delivery.kind !== 'fresh' || (result.reason !== 'EXPIRED' && result.reason !== 'BUSY')) return result;
      const current = auth.check(call, sample.time);
      return deny(freshReason(delivery, sample, current.reason) ?? result.reason);
    }
    const entry = keys.get(call.req.previewKey);
    if (!entry || entry.peer !== call.peer || entry.digest !== call.digest) return deny('OUT_OF_SCOPE');
    const final = check(entry, sample, call);
    if (final.reason) retire(entry, final.reason); // shared invalidation, not a frame timeout
    const reason = delivery.kind === 'fresh' ? freshReason(delivery, sample, final.reason) : final.reason;
    return reason ? deny(reason) : result;
  }

  function submit(call) {
    const sample = read();
    if (!sample) return denied(unavailable());
    const { req, peer, digest } = call;
    const existing = keys.get(req.previewKey) ?? permits.get(req.fixturePermitRef);
    if (existing) {
      if (existing.peer !== peer) return denied('OUT_OF_SCOPE');
      const job = existing.flight;
      const status = job ? checkFlight(job, sample) : check(existing, sample);
      if (status.reason) {
        if (!job) retire(existing, status.reason);
        return denied(status.reason);
      }
      if (existing.digest !== digest) return denied('KEY_CONFLICT');
      if (existing.result) return { kind: 'replay', result: existing.result };
      const followerCount = job.waiters.size - Number(job.waiters.has(job.original));
      if (followerCount >= 4) return denied('BUSY');
      const binding = auth.check(call, sample.time);
      if (binding.reason) return denied(binding.reason);
      return join(job, sample, binding.expires);
    }

    const status = auth.check(call, sample.time);
    if (status.reason) return denied(status.reason);
    const perPrincipal = [...live].filter(j => j.entry.peer.principalId === peer.principalId).length;
    if (keys.size >= 256 || live.size >= 32 || perPrincipal >= 4) return denied('BUSY');
    const entry = { call, peer, digest, expires: null, denial: null, result: null, flight: null, alarm: null };
    const job = { entry, waiters: new Map(), abort: new AbortController(), deadline: sample.mono + 15_000,
      original: null, done: false, timer: null };
    // No await between ownership check and reservation of BOTH indices.
    keys.set(req.previewKey, entry);
    permits.set(req.fixturePermitRef, entry);
    entry.flight = job;
    live.add(job);
    peak = Math.max(peak, live.size);
    peakPrincipal = Math.max(peakPrincipal, perPrincipal + 1);
    queue.push(job);
    job.original = join(job, sample, status.expires);
    drain();
    return job.original;
  }

  function sweep() {
    for (const entry of keys.values()) {
      const job = entry.flight;
      if (job) {
        checkFlight(job, read());
      } else if (entry.result) {
        const status = check(entry, read());
        if (status.reason) retire(entry, status.reason);
      }
    }
  }
  function cancelAll(reason) {
    for (const entry of keys.values()) {
      if (entry.flight) settle(entry.flight, deny(reason));
      else retire(entry, reason);
    }
  }
  clock.onFault(() => cancelAll('TIME_UNTRUSTED'));
  auth.onChange(sweep);
  return {
    submit, atDelivery,
    stats: () => ({ bindings: keys.size, permitReservations: permits.size, active: live.size, waiting: queue.length,
      peak, peakPrincipal, workers: Number(running !== null) }),
    close() {
      closed = true;
      cancelAll(unavailable());
      keys.clear();
      permits.clear();
    },
  };
}
