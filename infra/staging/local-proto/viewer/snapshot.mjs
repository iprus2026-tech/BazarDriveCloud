export const TTL_MS = 60_000;
export const MAX_SNAPSHOT_BYTES = 1024;
export const SOURCE = 'synthetic-fixture';

const statuses = new Set(['HEALTHY', 'DEGRADED', 'DOWN', 'UNKNOWN']);
const releases = new Set([null, 'fixture-r1', 'fixture-r2']);
const frameKeys = ['schemaVersion', 'source', 'sourceInstance', 'generation', 'observedAt', 'serviceStatus', 'releaseRef'];
const viewKeys = [...frameKeys, 'age', 'freshness', 'lastKnownStatus'];
const earliest = Date.UTC(2000, 0, 1);

export function parseCompact(text) {
  const value = JSON.parse(text);
  // All fields are bounded scalars. Round-trip also rejects duplicate names.
  if (JSON.stringify(value) !== text) throw new Error('Invalid snapshot encoding');
  return value;
}

function exactKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function counter(value) {
  return Number.isInteger(value) && value >= 1 && value <= 2_147_483_647;
}

function versioned(value) {
  return counter(value.sourceInstance) && counter(value.generation);
}

function instant(value, now) {
  if (typeof value !== 'string' || value.length !== 24) return NaN;
  const ms = Date.parse(value);
  return ms >= earliest && ms <= now && new Date(ms).toISOString() === value ? ms : NaN;
}

function header(value, keys) {
  return exactKeys(value, keys) && value.schemaVersion === 1 && value.source === SOURCE;
}

function unknown(key) {
  return {
    schemaVersion: 1, source: SOURCE, sourceInstance: key?.sourceInstance ?? null,
    generation: key?.generation ?? null, observedAt: null, age: null, freshness: 'UNKNOWN',
    serviceStatus: 'UNKNOWN', lastKnownStatus: null, releaseRef: null,
  };
}

// A single immutable observation plus a fence. Only read() is passed to HTTP.
// The same ordering/expiry rules protect the browser's local display copy.
export class SnapshotRegister {
  #key = null;
  #sample = null;
  #latestTime = -Infinity;
  #faultTime = -Infinity;
  // Earliest monotonic instant attributed to #latestTime; survives invalidation.
  #observedMono = Infinity;
  #now;
  #mono;

  constructor({ now = Date.now, mono = () => performance.now() } = {}) {
    this.#now = now;
    this.#mono = mono;
  }

  #order(value) {
    if (!this.#key) return 1;
    return value.sourceInstance - this.#key.sourceInstance || value.generation - this.#key.generation;
  }

  invalidate() {
    this.#sample = null;
    const wall = this.#now();
    const priorCut = this.#latestTime + this.#elapsedAge();
    this.#faultTime = Math.max(this.#faultTime, Number.isFinite(wall) ? wall : -Infinity,
      Number.isFinite(priorCut) ? priorCut : this.#latestTime);
    return false;
  }

  unavailable() {
    return unknown(this.#key);
  }

  #elapsedAge() {
    return this.#mono() - this.#observedMono;
  }

  #accept(value, status, ageFloor, receivedMono = this.#mono()) {
    const wall = this.#now();
    const time = instant(value.observedAt, wall);
    if (!Number.isFinite(wall) || !Number.isFinite(receivedMono) || !versioned(value)
        || !Number.isFinite(time) || !releases.has(value.releaseRef)
        || !(statuses.has(status) || (status === null && value.releaseRef === null))) return this.invalidate();

    const order = this.#order(value);
    if (order < 0) return null; // superseded, not a fault in the newer observation
    if (order === 0) {
      // Neither a replay nor a conflicting duplicate may revive a consumed key.
      if (!this.#sample) return false;
      if (this.#sample.observedAt !== value.observedAt || this.#sample.serviceStatus !== status
          || this.#sample.releaseRef !== value.releaseRef) return this.invalidate();
    }

    this.#key = { sourceInstance: value.sourceInstance, generation: value.generation };
    this.#sample = null;
    if (time < this.#latestTime || time <= this.#faultTime) return false;
    // Only the advance of observedAt can move the previous observation forward,
    // even across epochs or a timestamped invalidation. Do not round a replay.
    const inherited = this.#observedMono + (time - this.#latestTime);
    const fromReceipt = receivedMono - Math.max(ageFloor, wall - time);
    this.#observedMono = Math.min(inherited, fromReceipt);
    this.#latestTime = time;
    if (status !== null) {
      this.#sample = { observedAt: value.observedAt, serviceStatus: status, releaseRef: value.releaseRef };
    }
    return true;
  }

  publish(frame) {
    if (!header(frame, frameKeys)) return this.invalidate();
    return this.#accept(frame, frame.serviceStatus, 0);
  }

  receive(view, requestStarted) {
    const received = this.#mono();
    const elapsed = requestStarted === undefined ? 0 : received - requestStarted;
    if (!header(view, viewKeys) || !Number.isFinite(elapsed) || elapsed < 0) return this.invalidate();
    if (view.freshness === 'UNKNOWN') {
      if (view.serviceStatus !== 'UNKNOWN' || view.lastKnownStatus !== null || view.age !== null
          || view.observedAt !== null || view.releaseRef !== null) return this.invalidate();
      if (view.sourceInstance === null && view.generation === null) {
        this.#sample = null;
        return true;
      }
      if (!versioned(view)) return this.invalidate();
      if (this.#order(view) < 0) return null;
      this.#key = { sourceInstance: view.sourceInstance, generation: view.generation };
      this.#sample = null;
      return true;
    }
    if (!Number.isSafeInteger(view.age) || view.age < 0) return this.invalidate();
    const fresh = view.age < TTL_MS;
    if (fresh && (view.freshness !== 'FRESH' || view.lastKnownStatus !== null)) return this.invalidate();
    if (!fresh && (view.freshness !== 'STALE' || view.serviceStatus !== 'UNKNOWN')) return this.invalidate();
    const reported = fresh ? view.serviceStatus : view.lastKnownStatus;
    if (!statuses.has(reported)) return this.invalidate();
    // Validate the wire fields above BEFORE applying the conservative transit budget.
    const budgetedAge = Math.min(Number.MAX_SAFE_INTEGER, view.age + Math.ceil(elapsed));
    return this.#accept(view, reported, budgetedAge, received);
  }

  read() {
    if (!this.#sample) return this.unavailable();
    const elapsed = this.#elapsedAge();
    if (!Number.isFinite(elapsed) || elapsed < 0) return this.unavailable();
    const age = Math.min(Number.MAX_SAFE_INTEGER, Math.floor(elapsed));
    const fresh = age < TTL_MS;
    return {
      schemaVersion: 1, source: SOURCE, ...this.#key, observedAt: this.#sample.observedAt,
      age, freshness: fresh ? 'FRESH' : 'STALE', serviceStatus: fresh ? this.#sample.serviceStatus : 'UNKNOWN',
      lastKnownStatus: fresh ? null : this.#sample.serviceStatus, releaseRef: this.#sample.releaseRef,
    };
  }
}
