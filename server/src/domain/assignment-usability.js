// /server/src/domain/assignment-usability.js — the frozen tri-state
// assignmentUsabilityDecision(t) from docs/driver-vehicle-assignment-authority-contract.md
// ("Assignment usability"): confirmed entitlement-negative  >  archived vehicle  >  injected
// block-state resolver (UNBLOCKED / BLOCKED / UNKNOWN), in that exact short-circuit order.
//
// Extracted here by BD-DRIVER-SHIFT-AUTHORITY-01C-A so BOTH authority services compose the
// SAME decision from ONE copy, never a second driftable one:
//   - services/driver-shift-authority/index.js            — shift-open + server-forced reconcile
//   - services/driver-vehicle-assignment-authority/index.js — driver-initiated select / switch
//
// domain/vehicle-assignment.js already anticipated this move: its header says "Composing the
// full tri-state assignmentUsabilityDecision(t) therefore belongs to a later slice, once a
// block-state source exists" — this file is that composition. It still only decides the
// ENTITLEMENT half from the locked assignment and fresh database time; the OPERATIONAL half comes from
// an INJECTED server resolver, never client input.
import { readAssignmentEntitlement } from '../repositories/vehicle_driver_assignments.js';

// resolveVehicleBlockState is an INJECTED, internal server dependency — never client input.
// The fallback for an uncomposed consumer always returns 'UNKNOWN'. The Backend binds
// its authoritative read at composition time; dark-seam tests may supply a resolver for the
// UNBLOCKED / BLOCKED / UNKNOWN paths. Its absence/error must yield an UNKNOWN decision with
// zero durable writes — callers below never let a thrown/rejected resolver escape as an
// uncaught error into a partially-decided state.
export async function defaultResolveVehicleBlockState(_vehicleId, _client) {
  return 'UNKNOWN';
}

// Also used for the idempotent shift-open reply and to explain a guarded write that
// matched no window. An indeterminate read is never a confirmed negative for cleanup.
export async function entitlementRefusal(client, assignment) {
  let state;
  try { state = await readAssignmentEntitlement(client, assignment); } catch { state = 'UNKNOWN'; }
  if (state === 'CURRENT') return null;
  if (['BEFORE_START', 'ELAPSED', 'ENDED', 'REVOKED'].includes(state)) {
    return { ok: false, code: 'ASSIGNMENT_UNUSABLE', reason: state };
  }
  return { ok: false, code: 'ASSIGNMENT_STATE_UNKNOWN' };
}

// The tri-state usability decision, in the frozen short-circuit order: confirmed
// entitlement-negative first (real DB data, already locked) -> archived vehicle (real DB
// data, already locked) -> injected block-state resolver (UNBLOCKED/BLOCKED/UNKNOWN) only
// once the first two are clear. Returns { decision: 'USABLE' | 'UNKNOWN' | 'UNUSABLE', reason }
// — reason is null unless decision === 'UNUSABLE'.
export async function decideAssignmentUsability(client, { assignment, vehicle, resolveVehicleBlockState }) {
  const refused = await entitlementRefusal(client, assignment);
  if (refused?.reason) return { decision: 'UNUSABLE', reason: refused.reason };
  if (vehicle.archived) {
    return { decision: 'UNUSABLE', reason: 'ARCHIVED' };
  }
  if (refused) return { decision: 'UNKNOWN', reason: null };
  let blockState;
  try {
    blockState = await resolveVehicleBlockState(vehicle.id, client);
  } catch {
    blockState = 'UNKNOWN'; // resolver failure fails closed to UNKNOWN, never to USABLE.
  }
  if (blockState === 'BLOCKED') return { decision: 'UNUSABLE', reason: 'BLOCKED' };
  if (blockState !== 'UNBLOCKED') return { decision: 'UNKNOWN', reason: null }; // covers 'UNKNOWN' and any unrecognized value — fail closed.
  return { decision: 'USABLE', reason: null };
}
