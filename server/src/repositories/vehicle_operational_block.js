// #973: SQL only. Mutations are called under the subject vehicle lock in the same transaction.
export async function existsActiveBlockForVehicle(client, vehicleId) {
  // A vehicle row lock orders writers but cannot refresh a REPEATABLE READ / SERIALIZABLE
  // snapshot. Only statement snapshots can prove absence. PG treats READ UNCOMMITTED as
  // READ COMMITTED; a role whose view is filtered cannot prove absence at either level.
  const { rows } = await client.query(
    `SELECT EXISTS (SELECT FROM public.vehicle_operational_block WHERE vehicle_id = $1 AND status = 'ACTIVE') AS blocked
      WHERE current_setting('transaction_isolation') IN ('read committed', 'read uncommitted')
        AND NOT row_security_active('public.vehicle_operational_block'::regclass)`, [vehicleId]);
  // Only an authoritative boolean false is evidence of absence; a filtered/missing result is not.
  return rows[0]?.blocked;
}

export async function insertActiveBlock(client, { vehicleId, blockReason, reasonNote, actor }) {
  const { rows } = await client.query(
    `INSERT INTO public.vehicle_operational_block
       (vehicle_id, block_reason, applied_reason_note, applied_by_user_id, applied_by_service_id)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (vehicle_id, block_reason) WHERE status = 'ACTIVE' DO NOTHING
     RETURNING id`, [vehicleId, blockReason, reasonNote, actor.userId, actor.serviceId]);
  return rows[0] ?? null;
}

// Used only after an authorized same-reason INSERT did nothing. The vehicle lock
// still excludes another apply/lift; no dummy UPDATE of the existing audit row.
export async function findActiveBlockIdForReason(client, vehicleId, blockReason) {
  const { rows } = await client.query(
    `SELECT id FROM public.vehicle_operational_block
      WHERE vehicle_id = $1 AND block_reason = $2 AND status = 'ACTIVE'`, [vehicleId, blockReason]);
  return rows[0]?.id ?? null;
}

// Unlocked discovery only. The block identity, vehicle and reason are immutable.
export async function findBlockIdentity(client, blockId) {
  const { rows } = await client.query(
    'SELECT id, vehicle_id, block_reason FROM public.vehicle_operational_block WHERE id = $1', [blockId]);
  return rows[0] ?? null;
}

export async function lockActiveBlockRow(client, blockId) {
  const { rows } = await client.query(
    `SELECT id, vehicle_id, block_reason FROM public.vehicle_operational_block
      WHERE id = $1 AND status = 'ACTIVE' FOR UPDATE`, [blockId]);
  return rows[0] ?? null;
}

export async function liftBlockById(client, { blockId, reasonNote, actor }) {
  // The transaction may have started before the apply committed. Stamp the actual lift
  // statement (after acquiring the vehicle lock), not the start of that older transaction.
  const { rows } = await client.query(
    `UPDATE public.vehicle_operational_block
        SET status = 'LIFTED', lifted_at = statement_timestamp(), lift_reason_note = $2,
            lifted_by_user_id = $3, lifted_by_service_id = $4
      WHERE id = $1 AND status = 'ACTIVE' RETURNING id`, [blockId, reasonNote, actor.userId, actor.serviceId]);
  return rows[0] ?? null;
}
