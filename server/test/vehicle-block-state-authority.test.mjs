import assert from 'node:assert/strict';
import test from 'node:test';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/server.js';
import { createAssignment } from '../src/repositories/vehicle_driver_assignments.js';
import { lockVehicleById } from '../src/repositories/vehicles.js';
import { applyVehicleBlock, liftVehicleBlock, resolveVehicleBlockState } from '../src/services/vehicle-block-state-authority/index.js';

const connectionString = process.env.DATABASE_URL;
const dbTest = { skip: !connectionString && 'DATABASE_URL not set' };
const safety = (_client, scope) => scope.blockReason === 'SAFETY_HOLD' ? { serviceId: 'test-safety' } : null;
const regulator = (_client, scope) => scope.blockReason === 'REGULATORY_HOLD' ? { serviceId: 'test-regulator' } : null;

async function fixture(t) {
  const app = await buildApp({ config: loadConfig({ NODE_ENV: 'test', DATABASE_URL: connectionString }) });
  const db = app.db;
  let driverId;
  t.after(async () => {
    try {
      if (driverId) await db.tx(async client => {
        await client.query('DELETE FROM driver_shift WHERE driver_id=$1', [driverId]);
        await client.query('DELETE FROM driver_active_vehicle WHERE driver_id=$1', [driverId]);
        await client.query('DELETE FROM vehicle_operational_block WHERE vehicle_id IN (SELECT id FROM vehicles WHERE owner_user_id=$1)', [driverId]);
        await client.query('DELETE FROM vehicle_driver_assignments WHERE driver_id=$1', [driverId]);
        await client.query('DELETE FROM vehicles WHERE owner_user_id=$1', [driverId]);
        await client.query('DELETE FROM users WHERE id=$1', [driverId]);
      });
    } finally { await app.close(); }
  });
  return db.tx(async client => {
    const { rows: [driver] } = await client.query(
      "INSERT INTO users (roles, active_role) VALUES (ARRAY['driver'], 'driver') RETURNING id");
    driverId = driver.id;
    const { rows: [vehicle] } = await client.query(
      "INSERT INTO vehicles (owner_user_id, model) VALUES ($1,'Test vehicle') RETURNING id", [driverId]);
    const assignment = await createAssignment(client, {
      vehicleId: vehicle.id, driverId, assignedByUserId: driverId, assignmentType: 'OWNER', startsAt: new Date(0),
    });
    return { db, driverId, vehicleId: vehicle.id, assignmentId: assignment.id };
  });
}

function readState(db, vehicleId) {
  return db.tx(async client => {
    await lockVehicleById(client, vehicleId);
    return resolveVehicleBlockState(vehicleId, client);
  });
}

test('resolver: only literal booleans from the transaction query are authoritative', async () => {
  for (const [result, expected] of [[true, 'BLOCKED'], [false, 'UNBLOCKED'], ['false', 'UNKNOWN'], [null, 'UNKNOWN']]) {
    assert.equal(await resolveVehicleBlockState('v', { query: async () => ({ rows: [{ blocked: result }] }) }), expected);
  }
  assert.equal(await resolveVehicleBlockState('v', { query: async () => ({ rows: [] }) }), 'UNKNOWN');
  assert.equal(await resolveVehicleBlockState('v', { query: async () => { throw Error('unavailable'); } }), 'UNKNOWN');
  assert.equal(await resolveVehicleBlockState(null, null), 'UNKNOWN');
});

test('independent holds: concurrent applies, duplicate, domain-scoped lift and re-block by new id', dbTest, async t => {
  const { db, vehicleId, driverId } = await fixture(t);
  const hold = { vehicleId, blockReason: 'SAFETY_HOLD', appliedByUserId: driverId };
  assert.equal(await readState(db, vehicleId), 'UNBLOCKED');
  assert.equal((await applyVehicleBlock(db, hold)).code, 'BLOCK_AUTHORITY_REQUIRED');
  assert.equal((await applyVehicleBlock(db, hold, regulator)).code, 'BLOCK_AUTHORITY_REQUIRED');
  assert.equal((await applyVehicleBlock(db, hold, () => ({ userId: driverId, serviceId: 'both' }))).code, 'BLOCK_AUTHORITY_REQUIRED');
  assert.equal(await readState(db, vehicleId), 'UNBLOCKED');

  const [a, b, other] = await Promise.all([
    applyVehicleBlock(db, hold, safety), applyVehicleBlock(db, hold, safety),
    applyVehicleBlock(db, { vehicleId, blockReason: 'REGULATORY_HOLD' }, regulator),
  ]);
  assert.deepEqual([a.code, b.code].sort(), ['ALREADY_BLOCKED_FOR_REASON', 'APPLIED']);
  const first = a.blockId ?? b.blockId;
  assert.equal(other.code, 'APPLIED');
  assert.equal(await readState(db, vehicleId), 'BLOCKED');
  const lift = { blockId: other.blockId, blockReason: 'SAFETY_HOLD', liftedByUserId: driverId };
  assert.equal((await liftVehicleBlock(db, lift)).code, 'BLOCK_AUTHORITY_REQUIRED');
  assert.equal((await liftVehicleBlock(db, lift, safety)).code, 'BLOCK_AUTHORITY_REQUIRED');
  assert.equal((await liftVehicleBlock(db, { blockId: first }, safety)).code, 'LIFTED');
  assert.equal((await liftVehicleBlock(db, { blockId: first }, safety)).code, 'ALREADY_LIFTED_OR_ABSENT');
  assert.equal(await readState(db, vehicleId), 'BLOCKED');
  assert.equal((await liftVehicleBlock(db, lift, regulator)).code, 'LIFTED');
  assert.equal(await readState(db, vehicleId), 'UNBLOCKED');
  const reapplied = await applyVehicleBlock(db, hold, safety);
  assert.equal(reapplied.code, 'APPLIED');
  assert.notEqual(reapplied.blockId, first);
  const { rows } = await db.query(
    'SELECT status, applied_by_user_id, applied_by_service_id FROM vehicle_operational_block WHERE vehicle_id=$1', [vehicleId]);
  assert.equal(rows.length, 3);
  assert.equal(rows.filter(row => row.status === 'ACTIVE').length, 1);
  assert.ok(rows.every(row => row.applied_by_user_id === null && row.applied_by_service_id));
});
