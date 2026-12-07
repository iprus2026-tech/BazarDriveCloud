import { randomUUID } from 'node:crypto';
import { fixtureTime, makeAuthority } from './fixtures.mjs';
import { makePlanner } from './planner.mjs';
import { makeAdmission } from './admission.mjs';
import { makeTransports } from './transport.mjs';

const systemClock = Object.freeze({ now: Date.now, mono: () => performance.now(), setTimer: setTimeout, clearTimer: clearTimeout });

// Fixture owner entry point. Give callers ONLY their adapter and enrolled peer;
// the fixture-control surface is never reachable from a frame or from I1b.
export function createPreviewLab({
  projection = { resourceInstance: randomUUID(), generation: 1, modeA: 'A', modeB: 'A' },
  clock = systemClock, versionFixture } = {}) {
  return boot(randomUUID(), projection, fixtureTime(clock), versionFixture);
}

function boot(realmId, projection, clock, versionFixture) {
  const auth = makeAuthority(realmId, projection, clock, versionFixture);
  const planner = makePlanner();
  const admission = makeAdmission(auth, clock, planner);
  const transport = makeTransports(auth, admission, clock);
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    transport.close();
    admission.close();
    auth.close();
  }
  return Object.freeze({ realmId, previewInstanceId: auth.instance, browser: transport.browser, native: transport.native,
    fixtures: Object.freeze({ ...auth.admin, pauseCalculation: planner.pause, resumeCalculation: planner.resume }),
    stats: () => ({ authority: auth.stats(), admission: admission.stats(), parser: transport.stats() }), close,
    restart() {
      if (closed) throw new Error('Already closed');
      const nextClock = clock.forRestart();
      const next = auth.state();
      close();
      return boot(realmId, next, nextClock);
    },
  });
}
