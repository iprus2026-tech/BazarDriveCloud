import { SnapshotRegister, TTL_MS } from './snapshot.mjs';

export const POLL_MS = 30_000;
export const TIMEOUT_MS = 5000;

export function createPolling({ load, render, clock = {}, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const local = new SnapshotRegister(clock);
  const mono = clock.mono ?? (() => performance.now());
  let visible = false;
  let active = null;
  let timer = null;
  let nextPoll = Infinity;
  let resumePending = false;
  let notice = 'loading';

  // Schedule the earliest of poll, request deadline and local sample expiry.
  // At most one timer and one transport slot, including during cancellation.
  function displayAndSchedule() {
    if (timer !== null) clearTimer(timer);
    timer = null;
    const view = notice ? local.unavailable() : local.read();
    render(view, notice);
    if (!visible) return;
    const now = mono();
    let due = nextPoll;
    if (active && !active.discarded) due = Math.min(due, active.deadline);
    if (view.freshness === 'FRESH') due = Math.min(due, now + TTL_MS - view.age);
    timer = setTimer(wake, Math.max(0, Math.ceil(due - now)));
  }

  function cancel(reason) {
    notice = reason;
    if (active) {
      active.discarded = true;
      active.controller.abort();
    }
  }

  function wake() {
    timer = null;
    const now = mono();
    if (active && !active.discarded && now >= active.deadline) cancel('timeout');
    if (now >= nextPoll) {
      nextPoll = now + POLL_MS;
      if (!active) {
        void request();
        return;
      }
    }
    displayAndSchedule();
  }

  async function request() {
    if (!visible || active) return;
    const started = mono();
    const call = { controller: new AbortController(), deadline: started + TIMEOUT_MS, discarded: false };
    active = call;
    displayAndSchedule();
    try {
      const value = await load(call.controller.signal);
      if (!call.discarded && visible) {
        if (mono() >= call.deadline) cancel('timeout');
        else {
          const accepted = local.receive(value, started);
          // An older reply neither displaces a newer display nor reconfirms
          // health after a failed read. Only its original age keeps running.
          if (accepted !== null) notice = accepted ? null : 'invalid';
          else if (notice) notice = 'invalid';
        }
      }
    } catch {
      if (!call.discarded) notice = 'error';
    } finally {
      active = null;
      if (visible && resumePending) {
        resumePending = false;
        void request();
      } else {
        displayAndSchedule();
      }
    }
  }

  function setVisible(next) {
    if (visible === next) return;
    visible = next;
    resumePending = false;
    if (!visible) {
      cancel('hidden');
      displayAndSchedule();
      return;
    }
    notice = 'loading';
    nextPoll = mono() + POLL_MS;
    if (active) {
      resumePending = true;
      displayAndSchedule();
    } else {
      void request();
    }
  }

  return { setVisible, refresh: request };
}
