import { lockVehicleById } from '../../repositories/vehicles.js';
import {
  existsActiveBlockForVehicle, findActiveBlockIdForReason, findBlockIdentity, insertActiveBlock, liftBlockById, lockActiveBlockRow,
} from '../../repositories/vehicle_operational_block.js';

// Called with the vehicle already locked by selection/shift-open. Do not start a transaction
// or acquire a new connection: it would no longer be the consumer's serialized decision.
export async function resolveVehicleBlockState(vehicleId, client) {
  if (!vehicleId) return 'UNKNOWN';
  try {
    const blocked = await existsActiveBlockForVehicle(client, vehicleId);
    if (blocked === true) return 'BLOCKED';
    if (blocked === false) return 'UNBLOCKED';
  } catch {
    // Missing migration, denied SELECT, timeout, etc. are not evidence of an unblocked car.
  }
  return 'UNKNOWN';
}

// The internal writer's dependency must resolve AND authorize a principal for this exact
// action, reason and target. No default Ops grant, no actor/scope fields from the command.
// The Ops identity/permissions implementation and its HTTP surface are not part of this slice.
async function authorizedActor(resolveAuthorizedActor, client, scope) {
  const actor = await resolveAuthorizedActor(client, scope);
  if (!actor || (actor.userId != null) === (actor.serviceId != null)) return null;
  const id = actor.userId ?? actor.serviceId;
  return typeof id === 'string' && id.trim() ? actor : null;
}

export async function applyVehicleBlock(db, { vehicleId, blockReason, reasonNote }, resolveAuthorizedActor) {
  if (typeof resolveAuthorizedActor !== 'function') return { ok: false, code: 'BLOCK_AUTHORITY_REQUIRED' };
  return db.tx(async client => {
    if (!await lockVehicleById(client, vehicleId)) return { ok: false, code: 'VEHICLE_NOT_FOUND' };
    const actor = await authorizedActor(resolveAuthorizedActor, client, { action: 'APPLY', vehicleId, blockReason });
    if (!actor) return { ok: false, code: 'BLOCK_AUTHORITY_REQUIRED' };
    const block = await insertActiveBlock(client, { vehicleId, blockReason, reasonNote, actor });
    if (block) return { ok: true, code: 'APPLIED', blockId: block.id };
    const blockId = await findActiveBlockIdForReason(client, vehicleId, blockReason);
    if (!blockId) return { ok: false, code: 'BLOCK_STATE_UNKNOWN' };
    return { ok: true, code: 'ALREADY_BLOCKED_FOR_REASON', blockId };
  });
}

export async function liftVehicleBlock(db, { blockId, reasonNote }, resolveAuthorizedActor) {
  if (typeof resolveAuthorizedActor !== 'function') return { ok: false, code: 'BLOCK_AUTHORITY_REQUIRED' };
  return db.tx(async client => {
    const seed = await findBlockIdentity(client, blockId);
    if (!seed) return { ok: true, code: 'ALREADY_LIFTED_OR_ABSENT' };
    // Discovery above takes no lock. Writers always lock vehicle first, then the exact hold.
    if (!await lockVehicleById(client, seed.vehicle_id)) return { ok: false, code: 'VEHICLE_NOT_FOUND' };
    const active = await lockActiveBlockRow(client, blockId);
    const target = active ?? seed;
    const actor = await authorizedActor(resolveAuthorizedActor, client, {
      action: 'LIFT', blockId, vehicleId: target.vehicle_id, blockReason: target.block_reason,
    });
    if (!actor) return { ok: false, code: 'BLOCK_AUTHORITY_REQUIRED' };
    if (!active) return { ok: true, code: 'ALREADY_LIFTED_OR_ABSENT' };
    const lifted = await liftBlockById(client, { blockId, reasonNote, actor });
    return lifted ? { ok: true, code: 'LIFTED', blockId: lifted.id } : { ok: true, code: 'ALREADY_LIFTED_OR_ABSENT' };
  });
}
