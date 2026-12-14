import { getApiBase, getSessionToken, isBackendEnabled } from './api_config.js';
import { getAuthUserId, getAuthOwnerVersion, localDataOwner, previousAccountSubject,
  storedBackendAddress, writeDataOwner } from './auth_token.js';

const KEY = 'bazardrive.user.v1';
const NAME_DRAFT_KEY = 'bazardrive.profile_name_draft.v1';
const unnamed = Object.freeze({ firstName: null, lastName: null, displayName: null });
let sessionName = null;
let memoryNameDraft = null; // fallback if a tab cannot persist the draft
let dataHidden = false;
let admittedOwner = null;
let inspectedLegacyStorage = null;

// One origin-wide slot for local profile/ride data. Its generation outlives
// credential rotation but not logout. This record never authenticates anyone.
export function suspendLocalData() {
  dataHidden = true;
  admittedOwner = null;
  user.resetCacheOnly();
}

// Migrate attribution before OTP can replace the only historical subject.
// The v442 draft records the original endpoint even after its PUT got 401.
// A completed account without endpoint evidence stays sealed, not guessed.
export function hideRetainedLocalData({ requireDurable = false } = {}) {
  try {
    const owner = localDataOwner();
    if (!owner) {
      // Upgrade the data found at first use, not a later foreign record
      // delivered to a running Guest tab. Recheck before replacing a bearer.
      if (!requireDurable && inspectedLegacyStorage === localStorage) return false;
      const subject = previousAccountSubject();
      const profile = JSON.parse(localStorage.getItem(KEY));
      if (!profile?.onboarded || profile.role === 'guest') {
        inspectedLegacyStorage = localStorage;
        return false;
      }
      const rawDraft = sessionStorage.getItem(NAME_DRAFT_KEY);
      let draft;
      try { draft = JSON.parse(rawDraft); } catch { /* malformed is not endpoint evidence */ }
      const draftBase = !draft?.generation && typeof draft?.userId === 'string' && storedBackendAddress(draft.base);
      if (!subject && !draftBase) {
        inspectedLegacyStorage = localStorage;
        return false;
      }
      const confirmed = subject?.confirmed === true;
      const base = subject?.base || (confirmed && draft?.userId === subject.userId && draftBase) || '';
      // Another still-open v442 tab may have the matching draft. A cold tab
      // without it must not prevent that attribution. Seal durably no later
      // than the OTP boundary, before the historical record can be replaced.
      if (!base && !requireDurable) {
        suspendLocalData();
        return true;
      }
      writeDataOwner({ base, userId: confirmed ? subject.userId : null,
        legacyDraft: confirmed, unverified: !confirmed });
    } else if (!owner.userId && !owner.cleanupPending && !owner.unverified) return false;
  } catch (error) {
    suspendLocalData();
    if (requireDurable) throw error; // don't overwrite the historical credential on a failed migration
    return true;
  }
  suspendLocalData();
  return true;
}

// Called only for a fresh, matching session GET, BEFORE candidate confirmation
// is broadcast. Product projection remains hidden until AUTHENTICATED.
export function prepareLocalData(userId, { login, replace }) {
  const base = getApiBase();
  const previous = localDataOwner();
  if (previous?.unverified || (!previous?.cleanupPending && previous?.userId === userId && !previous.base)) {
    throw Object.assign(new Error('Legacy account endpoint not proven'), { code: 'LOCAL_DATA_ORIGIN_UNKNOWN' });
  }
  if (!previous?.cleanupPending && previous?.userId === userId && previous.base === base) {
    return { sameOwner: true, changed: false };
  }
  const changed = !!previous?.userId;
  if (previous) replace(changed); // includes an explicitly retired slot; verify it is clean before reuse
  writeDataOwner({ base, userId, legacyDraft: !previous && !login });
  return { sameOwner: false, changed };
}

export function resumeLocalData(userId) {
  const owner = localDataOwner();
  const token = getSessionToken();
  if (!token || getAuthUserId() !== userId || owner?.base !== getApiBase() || owner.userId !== userId || owner.cleanupPending) return false;
  if (dataHidden || (admittedOwner && admittedOwner.generation !== owner.generation)) cache = null;
  admittedOwner = { ...owner, token }; // memory-only admission, never written back
  dataHidden = false;
  return true;
}

export function retireLocalData() {
  if (localDataOwner()) writeDataOwner({ base: '', userId: null });
  admittedOwner = null;
  dataHidden = false;
}

// Unlike the demo store, the backend name is memory-only and bound to the
// confirmed actor. A tab with an absent/replaced bearer cannot read its projection.
export function projectSessionName(owner, name) {
  const token = getSessionToken();
  if (token && owner?.userId && owner.userId === getAuthUserId()) {
    sessionName = { userId: owner.userId, sessionId: owner.sessionId, base: getApiBase(), token, name: name ?? unnamed };
  }
}

function currentSessionName() {
  if (!sessionName || sessionName.base !== getApiBase() || sessionName.userId !== getAuthUserId()
      || sessionName.token !== getSessionToken()) return null;
  return sessionName;
}

export function ownsProfileName(owner) {
  if (!localDataAvailable()) return false;
  const current = currentSessionName();
  return !!current && current.userId === owner?.userId && current.sessionId === owner.sessionId;
}

export function readNameDraft(userId) {
  try {
    const saved = memoryNameDraft ?? JSON.parse(sessionStorage.getItem(NAME_DRAFT_KEY));
    const owner = localDataOwner();
    if (saved && !draftMatchesOwner(saved, owner)) { discardRetiredNameDraft(); return null; }
    if (localDataAvailable() && currentSessionName() && admittedOwner?.generation === owner?.generation
        && userId === getAuthUserId() && saved?.userId === userId && storedBackendAddress(saved.base) === getApiBase()
        && typeof saved.firstName === 'string' && typeof saved.lastName === 'string') {
      if (!saved.generation) keepNameDraft(userId, saved); // attach an eligible legacy draft to this tenure
      return { firstName: saved.firstName, lastName: saved.lastName };
    }
  } catch { /* The mounted form also holds the draft when storage is unavailable. */ }
  return null;
}

function draftMatchesOwner(saved, owner) {
  if (!owner) return !saved.generation;
  return !owner.cleanupPending && owner.userId === saved.userId && owner.base === storedBackendAddress(saved.base)
    && (owner.generation === saved.generation || (owner.legacyDraft && !saved.generation));
}

// A storage event is a wake-up, not an ordered command. A late logout sees
// the same durable generation as a reload; it cannot erase a newer draft.
export function discardRetiredNameDraft() {
  try {
    const owner = localDataOwner();
    const saved = JSON.parse(sessionStorage.getItem(NAME_DRAFT_KEY));
    if (saved && !draftMatchesOwner(saved, owner)) sessionStorage.removeItem(NAME_DRAFT_KEY);
    if (memoryNameDraft && !draftMatchesOwner(memoryNameDraft, owner)) memoryNameDraft = null;
  } catch { /* An unreadable owner cannot authorize a draft read. */ }
}

export function keepNameDraft(userId, { firstName, lastName }) {
  if (!userId || userId !== getAuthUserId() || !localDataAvailable()) return;
  const owner = admittedOwner;
  if (!owner || owner.userId !== userId || owner.base !== getApiBase()) return;
  const record = { userId, base: owner.base, generation: owner.generation, firstName, lastName };
  try {
    sessionStorage.setItem(NAME_DRAFT_KEY, JSON.stringify(record));
    memoryNameDraft = null;
  } catch { memoryNameDraft = record; }
}

export function clearNameDraft({ exceptUserId } = {}) {
  const keep = saved => exceptUserId && saved?.userId === exceptUserId && storedBackendAddress(saved.base) === getApiBase()
    && draftMatchesOwner(saved, localDataOwner());
  try {
    if (!keep(memoryNameDraft)) memoryNameDraft = null;
    if (typeof sessionStorage === 'undefined') return true;
    if (exceptUserId && keep(JSON.parse(sessionStorage.getItem(NAME_DRAFT_KEY)))) return true;
    sessionStorage.removeItem(NAME_DRAFT_KEY);
    return sessionStorage.getItem(NAME_DRAFT_KEY) === null;
  } catch { return false; }
}

// Driver document readiness model (BD-PROFILE-DOCS-01 / BD-DRIVER-DOCS-01).
//
// The onboarding UI marks only three documents as обязательные (dl / osago /
// permit) — the rest are optional "загружу позже" items. The readiness model
// honours that split so a driver who completes onboarding with the three
// required docs is NOT reported as documentsReady:false just because the
// shift-only documents (путевой лист / медосмотр) are still pending.
//
//   REGISTRATION_DOCS — base documents needed to finish registration. Drives
//                       documentsReady (a.k.a. registration readiness).
//   SHIFT_DOCS        — extra documents needed to actually go online for a
//                       shift, on top of the registration docs.
//   REQUIRED_DOCS     — canonical full document set (registration + shift).
//                       Single source of truth for the Documents tab shape,
//                       normalize(), and the line-blocking attention counts.
export const REGISTRATION_DOCS = ['driverLicense', 'taxiOsago', 'taxiRegistry'];
export const SHIFT_DOCS = ['waybill', 'medicalCheck'];
export const REQUIRED_DOCS = [...REGISTRATION_DOCS, ...SHIFT_DOCS];

// Allowed statuses for a single document. Used by setDocumentStatus() to
// reject typos and by normalize() to fall back to defaults if persisted
// state somehow contains an unknown value.
export const DOC_STATUSES = ['uploaded', 'review_required', 'expired', 'missing', 'draft'];

// Allowed statuses: uploaded | review_required | expired | missing | draft
function defaultDocuments() {
  return {
    driverLicense: { status: 'uploaded' },
    taxiOsago:     { status: 'review_required' },
    taxiRegistry:  { status: 'expired' },
    waybill:       { status: 'missing' },
    medicalCheck:  { status: 'missing' },
  };
}

function buildDefaults() {
  return {
    // v1
    welcomeSeen: false,
    onboarded: false,
    displayName: null,
    city: null,
    // v2 — BD-ONBOARDING-01
    role: null,        // 'passenger' | 'driver' | 'guest'
    phone: null,
    firstName: null,
    lastName: null,
    vehicleMake: null,
    vehicleModel: null,
    vehicleYear: null,
    vehiclePlate: null,
    vehicleColor: null,
    vehicleBody: null,
    // v3 — BD-PROFILE-01
    driverOnline: false,
    // BD-PROFILE-01: passenger Profile V2 defaults notifications to ON
    // (план + push enabled out of the box).
    notificationsEnabled: true,
    // v4 — BD-PROFILE-02 Taxi/IP
    shiftOpen: false,
    waybillOpen: false,
    medicalCheckPassed: false,
    parkMode: 'independent',
    // v5 — BD-DRIVER-02 (derived from driverDocuments)
    // documentsReady = registration readiness (REGISTRATION_DOCS only).
    // shiftDocsReady = every document, incl. путевой лист / медосмотр, ready
    // for going online (BD-DRIVER-DOCS-01).
    documentsReady: false,
    shiftDocsReady: false,
    // v6 — BD-PROFILE-READYNESS-01 (derived from driverDocuments.taxiRegistry)
    taxiPermit: false,
    taxiPermitDraft: null,
    // v7 — BD-PROFILE-DOCS-01
    driverDocuments: defaultDocuments(),
    // v8 — BD-PROFILE-PASSENGER-01 Passenger Profile V2
    profileStatus: 'incomplete',     // 'incomplete' | 'ready'
    tripCount: 0,
    savedAddressCount: 0,
    trustedContactsCount: 0,
    paymentLast4: null,              // string | null
    promoCount: 0,
    // v9 — BD-PROFILE-01 phone-verification surface. Default false so the
    // verify banner + ТРЕБУЕТСЯ ДЕЙСТВИЕ card stay reachable from a fresh
    // localStorage. Set to true by the mock "Получить код" / "Подтвердить
    // телефон" handlers (no real SMS provider is wired).
    phoneVerified: false,
    // v10 — BD-PROFILE-D-05D Driver Garage active vehicle selection.
    // v11 — BD-PROFILE-D-05F persisted garage vehicle collection.
    // Profile-local namespace: only the garage section reads or writes
    // this. `activeVehicleId` persists the driver's last "Сделать активной"
    // choice; `vehicles` persists the garage collection itself when an
    // explicit safe save path lands (05G+). 05F only READS this field —
    // the render path never auto-initialises it from legacy fields.
    // Resolver in `public/src/garage.js` falls back to the legacy-derived
    // single-vehicle collection when `vehicles` is empty/missing, and
    // never mutates the persisted shape on its own. Not consumed by the
    // active ride / ride lifecycle / history / receipts.
    driverGarage: { activeVehicleId: null, vehicles: [] },
  };
}

let cache = null;

// ── Document-derived helpers ────────────────────────────────────────────────

// Hard-blocking attention: documents that prevent the driver from going
// online. expired / missing / draft block the line; review_required is
// considered acceptable (see computeDocumentsReady), so it is NOT counted
// here. Callers that want to surface "ожидает проверки" use
// documentsReviewCount() for a soft, non-blocking signal.
export function documentsAttentionCount(docs) {
  if (!docs) return 0;
  let n = 0;
  for (const key of REQUIRED_DOCS) {
    const s = docs[key]?.status;
    if (s === 'expired' || s === 'missing' || s === 'draft') n++;
  }
  return n;
}

// Soft attention: documents whose review_required status keeps documentsReady
// true. Surfaced as informational, not blocking.
export function documentsReviewCount(docs) {
  if (!docs) return 0;
  let n = 0;
  for (const key of REQUIRED_DOCS) {
    if (docs[key]?.status === 'review_required') n++;
  }
  return n;
}

// taxiPermit is true ⇔ taxiRegistry document is uploaded.
export function computeTaxiPermit(docs) {
  return docs?.taxiRegistry?.status === 'uploaded';
}

// Shared rule: a document counts as "ready" when uploaded or under review;
// expired / missing / draft block readiness.
function docsReadyOver(keys, docs) {
  if (!docs) return false;
  return keys.every((k) => {
    const s = docs[k]?.status;
    return s === 'uploaded' || s === 'review_required';
  });
}

// #1185 — a shift document and its line-readiness mark are one fact: «Путевой лист» is
// `waybillOpen`, «Медосмотр» is `medicalCheckPassed`. The line gate (isDriverLineReady) reads the
// marks, the Documents tab writes the documents, so every writer of a shift document moves the
// mark with it — setDocumentStatus() below, and onboarding's finish through this helper.
const SHIFT_DOC_MARKS = { waybill: 'waybillOpen', medicalCheck: 'medicalCheckPassed' };

export function shiftMarksFromDocuments(docs) {
  const marks = {};
  for (const [key, mark] of Object.entries(SHIFT_DOC_MARKS)) {
    marks[mark] = docsReadyOver([key], docs);
  }
  return marks;
}

// documentsReady = registration readiness: only the REGISTRATION_DOCS (dl /
// osago / permit) must be ready. Mirrors the обязательные set in the
// onboarding UI so finishing onboarding with the three required docs does not
// report documentsReady:false (BD-DRIVER-DOCS-01).
export function computeDocumentsReady(docs) {
  return docsReadyOver(REGISTRATION_DOCS, docs);
}

// shiftDocsReady = full readiness to go online: every document (registration
// docs PLUS путевой лист / медосмотр) must be ready.
export function computeShiftDocsReady(docs) {
  return docsReadyOver(REQUIRED_DOCS, docs);
}

// ── Line-readiness rule (single source of truth) ────────────────────────────
// Promoted here from profile.js so every readiness surface derives from the
// same rule and cannot drift: Profile's status/checklist (BD-PROFILE-02) and
// the DriverMap readiness gate (BD-DRIVER-02) both call these.

// Profile data completeness — phone + vehicle identity all present.
export function canShowReadyStatus(u) {
  if (!u) return false;
  return !!(u.phone && u.vehicleMake && u.vehicleModel && u.vehiclePlate);
}

// A driver is ready to go on line — and to accept orders on /driver-map — only
// when basic profile data is complete AND documents are ready AND the waybill
// is open AND today's medical check has been passed.
export function isDriverLineReady(u) {
  if (!u) return false;
  return canShowReadyStatus(u)
    && u.documentsReady === true
    && u.waybillOpen === true
    && u.medicalCheckPassed === true;
}

function syncDerived(state) {
  const docs = state.driverDocuments;
  if (!docs) return state;
  state.taxiPermit      = computeTaxiPermit(docs);
  state.documentsReady  = computeDocumentsReady(docs);
  state.shiftDocsReady  = computeShiftDocsReady(docs);
  return state;
}

// BD-PROFILE-D-05F — Normalise the `driverGarage` namespace shape on
// every load / set so callers can rely on `{ activeVehicleId, vehicles }`
// existing with the right types, even on records persisted before this
// release. Lenient: a missing or malformed field falls back to the safe
// default (null id, empty vehicles array) without dropping the other
// field. Idempotent — running this on a well-shaped record is a no-op.
function normalizeDriverGarage(state) {
  const dg = (state.driverGarage && typeof state.driverGarage === 'object')
    ? state.driverGarage
    : {};
  const activeVehicleId = (typeof dg.activeVehicleId === 'string' && dg.activeVehicleId.length > 0)
    ? dg.activeVehicleId
    : null;
  const vehicles = Array.isArray(dg.vehicles) ? dg.vehicles : [];
  state.driverGarage = { activeVehicleId, vehicles };
  return state;
}

// Shape normalization only: ensure driverDocuments contains every required
// key with a valid object, then re-derive taxiPermit and documentsReady.
// IMPORTANT: legacy migrations (lifting docs based on persisted taxiPermit /
// documentsReady) are NOT performed here — they are one-shot operations that
// run in load() against raw localStorage, and in set() against an explicit
// patch. Running them on every normalize() would revert legitimate
// downgrades (e.g. setDocumentStatus('taxiRegistry', 'expired')) because
// the derived flags themselves would still be true from a previous cycle.
function normalize(state) {
  const base = defaultDocuments();
  const incoming = (state.driverDocuments && typeof state.driverDocuments === 'object')
    ? state.driverDocuments
    : {};
  const merged = { ...base };
  for (const k of REQUIRED_DOCS) {
    const v = incoming[k];
    if (v && typeof v === 'object' && typeof v.status === 'string'
        && DOC_STATUSES.includes(v.status)) {
      merged[k] = { ...base[k], ...v };
    }
  }
  state.driverDocuments = merged;
  normalizeDriverGarage(state);
  return syncDerived(state);
}

// True when the persisted payload pre-dates v9 phoneVerified AND already
// represents a ready passenger. Back-filling these users to true keeps the
// new verify banner / ТРЕБУЕТСЯ ДЕЙСТВИЕ card from suddenly appearing for
// accounts that were considered fully set up before this release. Fresh
// installs (no parsed payload) keep the false default in buildDefaults().
function needsPhoneVerifiedBackfill(parsed) {
  return !!parsed
      && typeof parsed === 'object'
      && !('phoneVerified' in parsed)
      && parsed.profileStatus === 'ready';
}

// One-shot legacy migrations applied at load(). Inspects the raw persisted
// payload (not the merged state) so each migration only fires once per
// upgrade window. After load() persists the migrated payload back, these
// branches become no-ops on subsequent loads.
function migrateLegacy(state, parsed) {
  if (!parsed || typeof parsed !== 'object') return state;
  let next = state;
  // v9 — phoneVerified backfill. Runs independently of driverDocuments
  // because it must also catch payloads written between v7 and v9 (which
  // already contain driverDocuments).
  if (needsPhoneVerifiedBackfill(parsed)) {
    next = { ...next, phoneVerified: true };
  }
  // Pre-v7 driverDocuments migrations — only relevant when the persisted
  // payload pre-dates driverDocuments entirely.
  if ('driverDocuments' in parsed) return next;
  if (parsed.taxiPermit === true && next.driverDocuments.taxiRegistry.status !== 'uploaded') {
    next = {
      ...next,
      driverDocuments: {
        ...next.driverDocuments,
        taxiRegistry: { ...next.driverDocuments.taxiRegistry, status: 'uploaded' },
      },
    };
  }
  if (parsed.documentsReady === true) {
    next = liftRequiredDocsToUploaded(next);
  }
  return next;
}

function load() {
  if (cache) return cache;
  const defaults = buildDefaults();
  let parsed = null;
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  cache = parsed ? { ...defaults, ...parsed } : defaults;
  cache = migrateLegacy(cache, parsed);
  cache = normalize(cache);
  // Persist migrated payload so the legacy fields don't trigger again on
  // the next load (and so other tabs / restarts see the upgraded shape).
  const migrated = parsed
    && (!('driverDocuments' in parsed) || needsPhoneVerifiedBackfill(parsed));
  if (migrated) persist();
  return cache;
}

function writeCache(verify = false) {
  try {
    const raw = JSON.stringify(cache);
    localStorage.setItem(KEY, raw);
    return !verify || localStorage.getItem(KEY) === raw;
  } catch {
    return false;
  }
}

function persist() {
  if (localDataAvailable()) writeCache();
}

// Lift every required document into `uploaded` status. Used by
// migrateLegacy() for pre-v7 storage and by user.set() when a caller
// explicitly patches documentsReady=true without touching driverDocuments.
function liftRequiredDocsToUploaded(state) {
  const base = state.driverDocuments || defaultDocuments();
  const next = { ...base };
  for (const key of REQUIRED_DOCS) {
    const prev = next[key];
    if (!prev || prev.status !== 'uploaded') {
      next[key] = { ...(prev || {}), status: 'uploaded' };
    }
  }
  return { ...state, driverDocuments: next };
}

export function localDataAvailable() {
  if (dataHidden) return false;
  try {
    const owner = localDataOwner();
    if (!owner && !admittedOwner && hideRetainedLocalData()) return false;
    if (owner?.cleanupPending || owner?.unverified) suspendLocalData();
    else if (owner?.userId || admittedOwner) {
      if (owner?.generation !== admittedOwner?.generation || owner?.base !== getApiBase()
          || admittedOwner?.token !== getSessionToken()) suspendLocalData();
    }
  } catch {
    suspendLocalData();
  }
  return !dataHidden;
}

// Capture the tenure *before* dispatch. Reading only the current owner on
// completion would authorize a late result to mutate a successor's slot.
export function captureAccountEffect() {
  if (!localDataAvailable()) return () => false;
  const base = getApiBase();
  const owner = localDataOwner();
  const token = getSessionToken();
  const version = getAuthOwnerVersion();
  const userId = getAuthUserId();
  if (base && (!admittedOwner || !token || !userId)) return () => false;
  return () => {
    try {
      return localDataAvailable() && base === getApiBase() && owner?.generation === localDataOwner()?.generation
        && token === getSessionToken() && version === getAuthOwnerVersion() && userId === getAuthUserId();
    } catch { return false; }
  };
}

export const user = {
  get() {
    localDataAvailable();
    const account = { ...load() };
    if (isBackendEnabled()) {
      Object.assign(account, currentSessionName()?.name ?? unnamed);
      delete account.name; // legacy alias used by older order/offer display fallbacks
    }
    return account;
  },
  set(patch) {
    load();
    let merged = { ...cache, ...patch };
    // Explicit legacy shim for documentsReady=true. Only fires when the
    // caller (e.g. onboarding finish) sends the flag without also sending
    // driverDocuments — i.e. they speak v6 semantics. We deliberately do
    // NOT shim the `false` case: wiping driverDocuments would destroy
    // statuses uploaded via the Documents tab in later sessions (onboarding
    // re-edit can flip the flag back to false without the user intending
    // to discard real uploads). Modern callers downgrade per-document via
    // setDocumentStatus(key, 'expired'|'missing'|...), which survives
    // normalize() and accurately drives the derived flag.
    if (patch && patch.documentsReady === true && !('driverDocuments' in patch)) {
      merged = liftRequiredDocsToUploaded(merged);
    }
    cache = normalize(merged);
    persist();
  },
  reset({ verify = false } = {}) {
    dataHidden = false;
    admittedOwner = null;
    sessionName = null;
    cache = normalize(buildDefaults());
    return writeCache(verify); // intentional full cleanup, not a transient wizard write
  },
  // Cross-tab detach: reset only this tab's in-memory projection. The foreign
  // replacement actor owns the shared persisted profile and must not be wiped.
  resetCacheOnly() {
    sessionName = null;
    cache = normalize(buildDefaults());
  },
  setCacheOnly(patch) {
    load();
    cache = normalize({ ...cache, ...patch });
  },
};

// #1185 — cross-tab view of the «На линии» toggle. `user.get()` is THIS tab's cached projection
// (only the auth key is synced on `storage` events), so a toggle switched off in another tab is
// invisible to it. The order gates call this first: it reads the persisted record and, when that
// says the line is off, lowers this tab's cached flag too. Downgrade only — an «on» written by
// another tab is never adopted (the driver goes online here explicitly), so a foreign or stale
// record can only close the gate, never open it. Returns true when the persisted flag is off.
export function refreshDriverLineOff() {
  let persistedOff = false;
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    persistedOff = !!parsed && typeof parsed === 'object' && parsed.driverOnline === false;
  } catch {
    persistedOff = false;
  }
  if (persistedOff && cache && cache.driverOnline === true) cache = { ...cache, driverOnline: false };
  return persistedOff;
}

// BD-PROFILE-D-05G — Append a single new vehicle to the persisted garage
// collection. Single safe save path used by the Driver Profile garage's
// "Добавить авто" sheet — every other render/wire path in 05A–05F stays
// strictly read-only against `driverGarage.vehicles`.
//
// Inputs are trimmed and gated:
//   - `model` is REQUIRED (after trim). A blank model refuses to persist
//     and returns null — the caller's sheet should surface a validation
//     error and keep the draft on screen.
//   - `color` / `plate` are optional and trimmed.
//   - `source` is ALWAYS set to `'persisted'` here — never copied from
//     user input. The whitelist guards future smoke source-distinction
//     and prevents a tampered draft from claiming `source: 'legacy'`
//     and earning the legacy-fallback semantics on read.
//
// Output:
//   - Returns the new vehicle's id on success, null on validation
//     refusal. The id is generated as `vehicle-${N}` where N starts at
//     `vehicles.length + 1` and skips past any existing collision —
//     never reusing an id already present on the record.
//
// Active selection:
//   - `options.makeActive === true` patches `driverGarage.activeVehicleId`
//     to the new id (single allowed writer for that field outside the
//     05D make-active handler). Otherwise the existing `activeVehicleId`
//     is preserved verbatim.
//
// Safety:
//   - The existing `vehicles` array is preserved by reference-and-spread:
//     `[...vehicles, newVehicle]`. No other field on the user record is
//     touched — legacy `vehicleMake/Model/Plate/Color` stay intact, and
//     no active-ride / history / receipt / response store is read or
//     written.
//   - `normalize()` runs as part of the existing `user.set` path
//     (via `cache = normalize(...)`) so the post-save shape always
//     satisfies `normalizeDriverGarage`'s invariants.
export function appendGarageVehicle(rawVehicle, options = {}) {
  const model = (rawVehicle && typeof rawVehicle.model === 'string')
    ? rawVehicle.model.trim() : '';
  if (!model) return null;
  const color = (rawVehicle && typeof rawVehicle.color === 'string')
    ? rawVehicle.color.trim() : '';
  const plate = (rawVehicle && typeof rawVehicle.plate === 'string')
    ? rawVehicle.plate.trim() : '';

  load();
  const dg = (cache.driverGarage && typeof cache.driverGarage === 'object')
    ? cache.driverGarage
    : { activeVehicleId: null, vehicles: [] };
  const vehicles = Array.isArray(dg.vehicles) ? dg.vehicles : [];

  // Generate a non-colliding id deterministically. Start past the
  // current array length and walk forward until we find a free slot —
  // this handles records where ids were synthesised earlier (e.g. via
  // garage-N from `normalisePersistedVehicle`) without overwriting them.
  const usedIds = new Set();
  for (const v of vehicles) {
    if (v && typeof v.id === 'string' && v.id.length > 0) usedIds.add(v.id);
  }
  let n = vehicles.length + 1;
  let id = `vehicle-${n}`;
  while (usedIds.has(id)) {
    n++;
    id = `vehicle-${n}`;
  }

  const newVehicle = { id, model, color, plate, source: 'persisted' };

  const nextDriverGarage = {
    activeVehicleId: options && options.makeActive === true
      ? id
      : dg.activeVehicleId,
    vehicles: [...vehicles, newVehicle],
  };

  cache = normalize({ ...cache, driverGarage: nextDriverGarage });
  persist();
  return id;
}

// BD-PROFILE-D-05H — Patch a single existing vehicle in the persisted
// garage collection. Single safe write path for the Driver Profile
// garage's "Редактировать авто" sheet — every other render/wire path
// stays strictly read-only against `driverGarage.vehicles`.
//
// Inputs are trimmed and gated the same way as `appendGarageVehicle`:
//   - `vehicleId` MUST be a non-empty string. A missing or unknown id
//     refuses to persist and returns null — the caller's sheet should
//     fail gracefully (the per-vehicle wiring already gates against
//     legacy-source cards, so this is a defensive belt).
//   - `rawPatch.model` is REQUIRED (after trim). A blank model refuses
//     to persist and returns null.
//   - `rawPatch.color` / `rawPatch.plate` are optional and trimmed.
//
// Field-write contract:
//   - `id` is PRESERVED from the existing record and is never copied
//     from `rawPatch` (caller cannot rename a vehicle via edit).
//   - `source` is PRESERVED when the existing value is in the resolver's
//     known whitelist (`persisted`/`legacy`/`mock`); otherwise it is
//     normalised to `'persisted'`. Never copied from `rawPatch` — the
//     caller cannot promote a vehicle to `'legacy'` semantics via edit.
//   - Unknown / future fields on the existing record are PRESERVED via
//     `...prev` spread before the canonical fields land.
//   - `activeVehicleId` is PRESERVED verbatim — edit never changes the
//     active selection (that stays owned by 05D's make-active handler
//     and 05G's `appendGarageVehicle({ makeActive: true })`).
//   - The vehicles array order is preserved: the patched entry replaces
//     the existing slot at the same index.
//   - Other vehicles in the array are preserved by reference-and-spread
//     in `[...vehicles]` and indexed assignment.
//
// Output: the patched id on success, null on validation refusal.
export function patchGarageVehicle(vehicleId, rawPatch) {
  // Codex P2 follow-up (05H) — normalise the incoming id the same way the
  // resolver does (`normalisePersistedVehicle` trims `raw.id` before
  // rendering), so a raw stored id like ` real-1 ` (with whitespace) is
  // exposed by the render as `real-1`, the edit sheet stamps `real-1`,
  // and the strict lookup below can match the trimmed candidate without
  // missing. The patched entry stores the trimmed `targetId` so the next
  // render hits the strict path on the cleaned id.
  const targetId = typeof vehicleId === 'string' ? vehicleId.trim() : '';
  if (!targetId) return null;
  const model = (rawPatch && typeof rawPatch.model === 'string')
    ? rawPatch.model.trim() : '';
  if (!model) return null;
  const color = (rawPatch && typeof rawPatch.color === 'string')
    ? rawPatch.color.trim() : '';
  const plate = (rawPatch && typeof rawPatch.plate === 'string')
    ? rawPatch.plate.trim() : '';

  load();
  const dg = (cache.driverGarage && typeof cache.driverGarage === 'object')
    ? cache.driverGarage
    : { activeVehicleId: null, vehicles: [] };
  const vehicles = Array.isArray(dg.vehicles) ? dg.vehicles : [];

  // Strict match — trim both sides to mirror the resolver's
  // normalisation. A raw slot stored as `{ id: ' real-1 ' }` resolves to
  // `real-1` on render; saving with `vehicleId === 'real-1'` must land on
  // that same slot.
  let idx = vehicles.findIndex((v) => {
    if (!v) return false;
    const rawId = typeof v.id === 'string' ? v.id.trim() : '';
    return rawId.length > 0 && rawId === targetId;
  });

  // Codex P2 (05H) — synthesised-id fallback. The resolver
  // (`normalisePersistedVehicle` in `public/src/garage.js`) assigns
  // `garage-${rawIndex + 1}` to persisted entries that landed without a
  // usable string id; the render then exposes that synthesised id on the
  // edit button and the sheet's `data-edit-vehicle-id`. Without this
  // branch, saving the edit would call `patchGarageVehicle('garage-1', …)`
  // and the strict match above would miss the raw slot (whose `.id` is
  // missing/blank), refusing the write. Here we parse the synthesised id,
  // verify the targeted raw slot is genuinely id-less, and route the
  // patch to that slot. The save below persists the synthesised id onto
  // the slot's `.id`, so subsequent edits hit the strict path.
  if (idx < 0) {
    const synth = /^garage-(\d+)$/.exec(targetId);
    if (synth) {
      const rawIdx = parseInt(synth[1], 10) - 1;
      if (rawIdx >= 0 && rawIdx < vehicles.length) {
        const candidate = vehicles[rawIdx];
        if (candidate && typeof candidate === 'object') {
          const candidateId = typeof candidate.id === 'string' ? candidate.id.trim() : '';
          if (!candidateId) idx = rawIdx;
        }
      }
    }
  }
  if (idx < 0) return null;

  const prev = vehicles[idx] || {};
  // Source is preserved when the existing value is recognised by the
  // resolver; otherwise normalised to 'persisted'. NEVER copied from
  // `rawPatch` — the resolver fallback chain treats 'legacy' specially
  // and only the legacy-bridge codepath should produce a 'legacy' entry.
  const KNOWN_SOURCES = new Set(['persisted', 'legacy', 'mock']);
  const source = (typeof prev.source === 'string' && KNOWN_SOURCES.has(prev.source))
    ? prev.source
    : 'persisted';

  const patched = {
    ...prev,
    id: targetId,
    model,
    color,
    plate,
    source,
  };

  const nextVehicles = [...vehicles];
  nextVehicles[idx] = patched;

  const nextDriverGarage = {
    activeVehicleId: dg.activeVehicleId,
    vehicles: nextVehicles,
  };

  cache = normalize({ ...cache, driverGarage: nextDriverGarage });
  persist();
  return targetId;
}

// BD-PROFILE-D-05I — Archive a single existing vehicle in the persisted
// garage collection. Single safe write path for the Driver Profile
// garage's archive confirm flow. Strictly soft-delete semantics:
//   - The entry stays in `driverGarage.vehicles` (no hard delete, no
//     array splice), keeping ids stable and preserving its data so a
//     future restore-from-archive surface (out of scope for 05I) can
//     reverse the operation by clearing `archived`.
//   - `archived: true` is the only field added to the matched entry;
//     all other fields (model / color / plate / source / unknown
//     future fields) are preserved verbatim via `...prev` spread.
//   - The vehicles array order is preserved.
//   - If the archived id is currently the active selection, the helper
//     clears `activeVehicleId` to null. It does NOT promote another
//     vehicle to active automatically; the render-time resolver may
//     pick the first non-archived candidate for display purposes, but
//     storage stays explicit.
//   - Idempotent: archiving an already-archived id is a no-op write
//     (still clears `activeVehicleId` if it pointed at the now-archived
//     id, as a belt-and-braces against earlier writers that missed
//     this branch).
//
// Lookup safety (mirrors `patchGarageVehicle`):
//   - `vehicleId` is trimmed; whitespace-only id returns null.
//   - Strict match trims both sides so a raw stored id like ` real-1 `
//     can be archived via `real-1`.
//   - Synthesised-id fallback: a `garage-${rawIdx + 1}` id maps back to
//     the raw id-less slot at index N-1, mirroring the resolver
//     contract. Bounded by array length and never hijacks a real id.
//
// Returns the canonical (trimmed) id on success; null on validation
// refusal (empty/unknown id) or missing collection.
export function archiveGarageVehicle(vehicleId) {
  const targetId = typeof vehicleId === 'string' ? vehicleId.trim() : '';
  if (!targetId) return null;

  load();
  const dg = (cache.driverGarage && typeof cache.driverGarage === 'object')
    ? cache.driverGarage
    : { activeVehicleId: null, vehicles: [] };
  const vehicles = Array.isArray(dg.vehicles) ? dg.vehicles : [];

  let idx = vehicles.findIndex((v) => {
    if (!v) return false;
    const rawId = typeof v.id === 'string' ? v.id.trim() : '';
    return rawId.length > 0 && rawId === targetId;
  });
  if (idx < 0) {
    const synth = /^garage-(\d+)$/.exec(targetId);
    if (synth) {
      const rawIdx = parseInt(synth[1], 10) - 1;
      if (rawIdx >= 0 && rawIdx < vehicles.length) {
        const candidate = vehicles[rawIdx];
        if (candidate && typeof candidate === 'object') {
          const candidateId = typeof candidate.id === 'string' ? candidate.id.trim() : '';
          if (!candidateId) idx = rawIdx;
        }
      }
    }
  }
  if (idx < 0) {
    // BD-PROFILE-D-05I Codex P2 — legacy-fallback materialisation.
    // When the user has no persisted vehicles but the resolver
    // synthesised a `legacy-1` card from the legacy `vehicleMake /
    // Model / Color / Plate` user fields, an archive click on that
    // card would otherwise return null and the next render would
    // resurrect the same card from the legacy fields. Materialise the
    // legacy entry into `driverGarage.vehicles` as an archived record
    // so the builder's "is the persisted collection empty?" check
    // suppresses the legacy fallback on subsequent renders. The
    // original legacy `vehicleMake / Model / Color / Plate` fields
    // stay intact — never wiped, never migrated outside the archive
    // entry.
    if (targetId === 'legacy-1') {
      const make = typeof cache.vehicleMake === 'string' ? cache.vehicleMake.trim() : '';
      const model = typeof cache.vehicleModel === 'string' ? cache.vehicleModel.trim() : '';
      const modelLine = (make && model) ? `${make} ${model}` : (make || model);
      if (modelLine) {
        const color = typeof cache.vehicleColor === 'string' ? cache.vehicleColor.trim() : '';
        const plate = typeof cache.vehiclePlate === 'string' ? cache.vehiclePlate.trim() : '';
        const legacyEntry = {
          id: 'legacy-1',
          model: modelLine,
          color,
          plate,
          source: 'legacy',
          archived: true,
        };
        const dgActiveTrim = typeof dg.activeVehicleId === 'string'
          ? dg.activeVehicleId.trim() : '';
        const isActiveTarget = dgActiveTrim === 'legacy-1';
        cache = normalize({ ...cache, driverGarage: {
          activeVehicleId: isActiveTarget ? null : dg.activeVehicleId,
          vehicles: [...vehicles, legacyEntry],
        }});
        persist();
        return targetId;
      }
    }
    return null;
  }

  const prev = vehicles[idx] || {};
  const dgActiveTrim = typeof dg.activeVehicleId === 'string'
    ? dg.activeVehicleId.trim() : '';
  const prevIdTrim = typeof prev.id === 'string' ? prev.id.trim() : '';
  const isActiveTarget = dgActiveTrim.length > 0
    && (dgActiveTrim === targetId || (prevIdTrim && dgActiveTrim === prevIdTrim));

  // Idempotent: already archived → only re-run the active-clear branch.
  if (prev.archived === true) {
    if (isActiveTarget) {
      cache = normalize({ ...cache, driverGarage: {
        ...dg,
        activeVehicleId: null,
      }});
      persist();
    }
    return targetId;
  }

  const archivedEntry = {
    ...prev,
    id: targetId,
    archived: true,
  };

  const nextVehicles = [...vehicles];
  nextVehicles[idx] = archivedEntry;

  cache = normalize({ ...cache, driverGarage: {
    activeVehicleId: isActiveTarget ? null : dg.activeVehicleId,
    vehicles: nextVehicles,
  }});
  persist();
  return targetId;
}

// BD-PROFILE-D-05J — Restore a soft-archived vehicle in the persisted
// garage collection. Mirror of `archiveGarageVehicle`: same lookup
// safety (trim-aware strict match + synthesised-id fallback), same
// soft-handling of unknown ids. Strips the `archived` flag and
// preserves every other field via spread; the vehicles array order is
// preserved; `activeVehicleId` is NEVER promoted by a restore.
//
//   - Trim incoming `vehicleId`; whitespace-only id returns null.
//   - Strict match trims both sides so a raw stored id like ` real-1 `
//     can be restored via `real-1`.
//   - Synthesised-id fallback mirrors `archiveGarageVehicle` /
//     `patchGarageVehicle`: `garage-${rawIdx + 1}` maps back to the
//     raw id-less slot at index N-1. Bounded by array length and
//     never hijacks a real id.
//   - When the matched entry's `archived !== true` (already restored
//     or never archived), this is a no-op write — returns the
//     canonical id without persisting (idempotent restore).
//   - When archived, replaces the slot with `{ ...prev, id: targetId }`
//     and drops the `archived` field (every other field — model /
//     color / plate / source / unknown future fields — survives).
//   - `activeVehicleId` is preserved verbatim. Restore does NOT
//     auto-promote the restored vehicle to active; the render-time
//     resolver may still pick a non-archived candidate for display
//     when `activeVehicleId` is null (existing 05D semantic), but
//     this helper itself stays explicit.
//
// Returns the canonical (trimmed) id on success; null on validation
// refusal (empty id) or unknown id.
export function restoreGarageVehicle(vehicleId, options = {}) {
  const targetId = typeof vehicleId === 'string' ? vehicleId.trim() : '';
  if (!targetId) return null;

  load();
  const dg = (cache.driverGarage && typeof cache.driverGarage === 'object')
    ? cache.driverGarage
    : { activeVehicleId: null, vehicles: [] };
  const vehicles = Array.isArray(dg.vehicles) ? dg.vehicles : [];

  let idx = -1;
  const synth = /^garage-(\d+)$/.exec(targetId);

  // 05J Codex P2 #2 (round 3) — explicit raw-slot prefer. The archived
  // list passes the source raw index back through `options.rawIdx` so
  // the helper restores the slot the user actually saw, even when an
  // EARLIER raw entry shares the same id but was dropped from the
  // visible list (e.g., no model → `normalisePersistedVehicle` returns
  // null). Validates: bounds, slot is an object, slot is archived,
  // and either (a) the slot's id matches the target after trimming, or
  // (b) the slot is id-less AND the target is the synth form for that
  // raw index. Wins over the strict-match branches below.
  if (typeof options.rawIdx === 'number'
      && Number.isInteger(options.rawIdx)
      && options.rawIdx >= 0
      && options.rawIdx < vehicles.length) {
    const candidate = vehicles[options.rawIdx];
    if (candidate && typeof candidate === 'object' && candidate.archived === true) {
      const candidateId = typeof candidate.id === 'string' ? candidate.id.trim() : '';
      const synthOk = synth
        && parseInt(synth[1], 10) - 1 === options.rawIdx
        && !candidateId;
      const strictOk = candidateId.length > 0 && candidateId === targetId;
      if (strictOk || synthOk) idx = options.rawIdx;
    }
  }

  // 05J Codex P2 #2 (round 2) — when `targetId` is a synthesised
  // `garage-N` id, the resolver materialised it from a raw id-less
  // slot at index N-1. If THAT slot is archived, restore it first —
  // before any strict id lookup. Otherwise a real entry with the
  // colliding id `garage-N` would shadow the raw slot and trap the
  // intended archived entry in the archive forever.
  if (idx < 0 && synth) {
    const rawIdx = parseInt(synth[1], 10) - 1;
    if (rawIdx >= 0 && rawIdx < vehicles.length) {
      const candidate = vehicles[rawIdx];
      if (candidate && typeof candidate === 'object') {
        const candidateId = typeof candidate.id === 'string' ? candidate.id.trim() : '';
        if (!candidateId && candidate.archived === true) idx = rawIdx;
      }
    }
  }

  // 05J Codex P2 #1 (round 1) — prefer an ARCHIVED match first so a
  // duplicate id collision (one entry restored, a later sibling still
  // archived) doesn't trap the later one in the archive forever.
  if (idx < 0) {
    idx = vehicles.findIndex((v) => {
      if (!v) return false;
      const rawId = typeof v.id === 'string' ? v.id.trim() : '';
      return rawId.length > 0 && rawId === targetId && v.archived === true;
    });
  }
  // Any-match strict (for the idempotent non-archived restore path).
  if (idx < 0) {
    idx = vehicles.findIndex((v) => {
      if (!v) return false;
      const rawId = typeof v.id === 'string' ? v.id.trim() : '';
      return rawId.length > 0 && rawId === targetId;
    });
  }
  // Synthesised-id fallback for restoring an id-less NON-archived raw
  // slot (idempotent — the post-match branch returns canonical id
  // without writing). Only fires when the prefix branch above was a
  // no-match.
  if (idx < 0 && synth) {
    const rawIdx = parseInt(synth[1], 10) - 1;
    if (rawIdx >= 0 && rawIdx < vehicles.length) {
      const candidate = vehicles[rawIdx];
      if (candidate && typeof candidate === 'object') {
        const candidateId = typeof candidate.id === 'string' ? candidate.id.trim() : '';
        if (!candidateId) idx = rawIdx;
      }
    }
  }
  if (idx < 0) return null;

  const prev = vehicles[idx] || {};

  // Idempotent: already not archived → no-op write. Return canonical id.
  if (prev.archived !== true) {
    return targetId;
  }

  // Strip the archived flag; preserve every other field via spread.
  // 05J Codex P2 #1 (round 2) — stamp a `restoredFromArchive: true`
  // marker so the resolver's null-saved fallback can skip the
  // restored entry. Saved-match still wins (the marker is irrelevant
  // when `activeVehicleId` matches), so the marker only blocks the
  // auto-active path. The marker persists until the user explicitly
  // picks a new active selection.
  const restored = { ...prev };
  delete restored.archived;
  restored.id = targetId;
  restored.restoredFromArchive = true;

  const nextVehicles = [...vehicles];
  nextVehicles[idx] = restored;

  cache = normalize({ ...cache, driverGarage: {
    activeVehicleId: dg.activeVehicleId,
    vehicles: nextVehicles,
  }});
  persist();
  return targetId;
}

// BD-PROFILE-D-05J Codex P2 #1 (round 3) — Mark a garage vehicle as the
// active selection AND clear its `restoredFromArchive` marker. This is
// the single state.js helper for the 05D make-active path:
//   - Sets `driverGarage.activeVehicleId` to the trimmed target id (no
//     existence check — preserves the existing 05D semantic where the
//     resolver tolerates a stale saved id).
//   - When the matched vehicle carries `restoredFromArchive: true`,
//     strips the marker via `{ ...prev }` + `delete next.restoredFromArchive`.
//     The marker is now lazily transient: set on restore, cleared on
//     explicit activation. Without this branch, the resolver's
//     `firstEligible` filter would keep skipping the vehicle on
//     subsequent null-saved renders (e.g., after archiving the active
//     and restoring it again later).
//   - All other fields on the matched entry are preserved verbatim via
//     spread; unknown future fields survive.
//   - The vehicles array order is preserved (`[...vehicles]` + indexed
//     assignment).
//
// Lookup uses trim-aware strict match only. Synth-id and archived-
// preferring branches are not needed here — make-active operates on
// the visible active list, where ids are deterministic.
//
// Returns the canonical (trimmed) id on success; null on validation
// refusal (empty / whitespace id).
export function markGarageVehicleActive(vehicleId) {
  const targetId = typeof vehicleId === 'string' ? vehicleId.trim() : '';
  if (!targetId) return null;

  load();
  const dg = (cache.driverGarage && typeof cache.driverGarage === 'object')
    ? cache.driverGarage
    : { activeVehicleId: null, vehicles: [] };
  const vehicles = Array.isArray(dg.vehicles) ? dg.vehicles : [];

  // 05J Codex P2 #1 (round 4) — lookup style mirrors
  // `restoreGarageVehicle` / `archiveGarageVehicle`:
  //   1. Marker-preferring strict — analog of restore's
  //      "archived-preferring strict": when duplicate ids exist and
  //      ONE of them carries the `restoredFromArchive` marker, prefer
  //      that slot so the explicit activation actually clears the
  //      marker. Without this, the strict findIndex would lock onto
  //      the first matching entry (which may not be the marked one)
  //      and the marker would stay on the duplicate forever.
  //   2. Any-match strict — fallback when no marker-bearing entry
  //      exists (the common case: the user just picks an existing
  //      vehicle, no marker drama).
  //   3. Synthesised-id fallback — for the id-less raw slot path,
  //      mirrors restore. Matters when a future caller is given a
  //      `garage-N` synth id from the resolver before the slot has
  //      been stamped with a real id.
  let idx = vehicles.findIndex((v) => {
    if (!v) return false;
    const rawId = typeof v.id === 'string' ? v.id.trim() : '';
    return rawId.length > 0 && rawId === targetId && v.restoredFromArchive === true;
  });
  if (idx < 0) {
    idx = vehicles.findIndex((v) => {
      if (!v) return false;
      const rawId = typeof v.id === 'string' ? v.id.trim() : '';
      return rawId.length > 0 && rawId === targetId;
    });
  }
  if (idx < 0) {
    const synth = /^garage-(\d+)$/.exec(targetId);
    if (synth) {
      const rawIdx = parseInt(synth[1], 10) - 1;
      if (rawIdx >= 0 && rawIdx < vehicles.length) {
        const candidate = vehicles[rawIdx];
        if (candidate && typeof candidate === 'object') {
          const candidateId = typeof candidate.id === 'string' ? candidate.id.trim() : '';
          if (!candidateId) idx = rawIdx;
        }
      }
    }
  }

  let nextVehicles = vehicles;
  if (idx >= 0) {
    const prev = vehicles[idx];
    if (prev && prev.restoredFromArchive === true) {
      const updated = { ...prev };
      delete updated.restoredFromArchive;
      nextVehicles = [...vehicles];
      nextVehicles[idx] = updated;
    }
  }

  cache = normalize({ ...cache, driverGarage: {
    activeVehicleId: targetId,
    vehicles: nextVehicles,
  }});
  persist();
  return targetId;
}

// Convenience helper for Profile → Documents tab.
// Updates a single document's status and re-syncs derived fields. Unknown
// keys or statuses outside the supported enum are rejected so callers can't
// silently corrupt state — typos no longer leave a doc in a status that
// none of the derived helpers can classify.
export function setDocumentStatus(key, status) {
  if (!REQUIRED_DOCS.includes(key)) return;
  if (!DOC_STATUSES.includes(status)) return;
  load();
  const docs = cache.driverDocuments || {};
  const next = { ...docs, [key]: { ...(docs[key] || {}), status } };
  // A shift document carries its readiness mark with it, both ways (#1185).
  const mark = SHIFT_DOC_MARKS[key];
  const marks = mark ? { [mark]: shiftMarksFromDocuments(next)[mark] } : {};
  cache = normalize({ ...cache, ...marks, driverDocuments: next });
  persist();
}
