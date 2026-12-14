import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/server.js';
import { createAssignment, revokeAssignment } from '../src/repositories/vehicle_driver_assignments.js';
import { readSelection } from '../src/repositories/driver_active_vehicle.js';
import { findOpenShiftForDriver } from '../src/repositories/driver_shifts.js';
import { lockVehicleById } from '../src/repositories/vehicles.js';
import { applyVehicleBlock, liftVehicleBlock, resolveVehicleBlockState } from '../src/services/vehicle-block-state-authority/index.js';
import { setDriverSelection } from '../src/services/driver-vehicle-assignment-authority/index.js';
import { openDriverShift } from '../src/services/driver-shift-authority/index.js';

const connectionString = process.env.DATABASE_URL;
const dbTest = { skip: !connectionString && 'DATABASE_URL not set' };
const safety = (_client, scope) => scope.blockReason === 'SAFETY_HOLD' ? { serviceId: 'test-safety' } : null;
const regulator = (_client, scope) => scope.blockReason === 'REGULATORY_HOLD' ? { serviceId: 'test-regulator' } : null;

async function grantOwnerVehicle(client, driverId, { archived = false, startsAt = new Date(0), endsAt = null } = {}) {
  const { rows: [vehicle] } = await client.query(
    "INSERT INTO vehicles (owner_user_id, model, archived) VALUES ($1,'Test vehicle',$2) RETURNING id", [driverId, archived]);
  const assignment = await createAssignment(client, {
    vehicleId: vehicle.id, driverId, assignedByUserId: driverId, assignmentType: 'OWNER', startsAt, endsAt,
  });
  return { vehicleId: vehicle.id, assignmentId: assignment.id };
}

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
    return { db, driverId, ...await grantOwnerVehicle(client, driverId) };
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
  assert.ok(a.blockId);
  assert.equal(a.blockId, b.blockId);
  const first = a.blockId;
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

test('lost apply reply: only an authorized retry recovers the ID without rewriting the hold', dbTest, async t => {
  const { db, vehicleId } = await fixture(t);
  const cmd = { vehicleId, blockReason: 'SAFETY_HOLD', reasonNote: 'initial' };
  await applyVehicleBlock(db, cmd, safety); // the caller did not retain this reply
  const rows = async () => (await db.query('SELECT * FROM vehicle_operational_block WHERE vehicle_id=$1', [vehicleId])).rows;
  const before = await rows();
  assert.equal(before.length, 1);
  assert.deepEqual(await applyVehicleBlock(db, cmd, regulator), { ok: false, code: 'BLOCK_AUTHORITY_REQUIRED' });
  const retry = await applyVehicleBlock(db, { ...cmd, reasonNote: 'retry' }, safety);
  assert.deepEqual(retry, { ok: true, code: 'ALREADY_BLOCKED_FOR_REASON', blockId: before[0].id });
  assert.deepEqual(await rows(), before);
  assert.equal((await liftVehicleBlock(db, { blockId: retry.blockId }, safety)).code, 'LIFTED');
  assert.equal((await rows())[0].status, 'LIFTED');
});

test('composed Backend: selection, switch and shift-open consume the locked vehicle, never a supplied verdict', dbTest, async t => {
  const { db, driverId, vehicleId, assignmentId } = await fixture(t);
  const second = await db.tx(c => grantOwnerVehicle(c, driverId));
  const selected = await setDriverSelection(db, driverId, { assignmentId });
  assert.equal(selected.code, 'SELECTED');
  const before = await readSelection(db, driverId);
  assert.equal(before.assignment_id, assignmentId);
  assert.equal((await setDriverSelection(db, driverId, { assignmentId })).code, 'ALREADY_SELECTED');
  assert.deepEqual(await readSelection(db, driverId), before);

  await applyVehicleBlock(db, { vehicleId: second.vehicleId, blockReason: 'SAFETY_HOLD' }, safety);
  const spoof = { vehicleId, blockState: 'UNBLOCKED', resolveVehicleBlockState: () => 'UNBLOCKED' };
  const refused = { ok: false, code: 'ASSIGNMENT_UNUSABLE', reason: 'BLOCKED' };
  assert.deepEqual(await setDriverSelection(db, driverId, { ...spoof, assignmentId: second.assignmentId }, spoof), refused);
  assert.deepEqual(await readSelection(db, driverId), before);
  const hold = await applyVehicleBlock(db, { vehicleId, blockReason: 'SAFETY_HOLD' }, safety);
  assert.deepEqual(await openDriverShift(db, driverId, spoof), refused);
  assert.equal(await findOpenShiftForDriver(db, driverId), null);
  await liftVehicleBlock(db, { blockId: hold.blockId }, safety);
  const opened = await openDriverShift(db, driverId);
  assert.equal(opened.code, 'OPENED');
  assert.equal(opened.shift.vehicle_id, vehicleId);
  assert.equal(opened.shift.assignment_id, assignmentId);
  assert.equal((await openDriverShift(db, driverId)).shift.id, opened.shift.id);
  assert.equal((await setDriverSelection(db, driverId, second)).code, 'DRIVER_SHIFT_OPEN');
  assert.deepEqual(await readSelection(db, driverId), before);
});

test('foreign, revoked, elapsed and archived targets cannot replace a valid selection', dbTest, async t => {
  const { db, driverId, vehicleId, assignmentId } = await fixture(t);
  const foreign = await fixture(t);
  assert.equal((await setDriverSelection(db, driverId, { assignmentId })).code, 'SELECTED');
  const before = await readSelection(db, driverId);
  assert.equal((await setDriverSelection(db, driverId, foreign)).code, 'ASSIGNMENT_DRIVER_MISMATCH');
  const revoked = await db.tx(c => grantOwnerVehicle(c, driverId));
  await revokeAssignment(db, revoked.assignmentId);
  const expired = await db.tx(c => grantOwnerVehicle(c, driverId, { endsAt: new Date(1000) }));
  const archived = await db.tx(c => grantOwnerVehicle(c, driverId, { archived: true }));
  const future = await db.tx(c => grantOwnerVehicle(c, driverId, { startsAt: 'tomorrow' }));
  for (const [target, reason] of [[revoked, 'REVOKED'], [expired, 'ELAPSED'], [future, 'BEFORE_START'], [archived, 'ARCHIVED']]) {
    assert.deepEqual(await setDriverSelection(db, driverId, target), { ok: false, code: 'ASSIGNMENT_UNUSABLE', reason });
  }
  await db.query('UPDATE vehicles SET archived=true WHERE id=$1', [vehicleId]);
  assert.deepEqual(await openDriverShift(db, driverId), { ok: false, code: 'ASSIGNMENT_UNUSABLE', reason: 'ARCHIVED' });
  assert.deepEqual(await readSelection(db, driverId), before);
  assert.equal(await findOpenShiftForDriver(db, driverId), null);
});

// Keep the real composed read authority, but control the transaction lifetime/lock timeout
// in these integration tests. No test resolver, synthetic verdict or direct selection write.
function within(db, client) {
  return { ...db, tx: fn => fn(client) };
}

test('a transaction-wide snapshot cannot authorize a switch or shift after a later committed block', dbTest, async t => {
  const { db, driverId, vehicleId, assignmentId } = await fixture(t);
  const other = await db.tx(c => grantOwnerVehicle(c, driverId));
  assert.equal((await setDriverSelection(db, driverId, { assignmentId })).code, 'SELECTED');
  const before = await readSelection(db, driverId);
  await db.tx(async client => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await readSelection(client, driverId); // establish the snapshot before either apply
    for (const id of [vehicleId, other.vehicleId]) {
      assert.equal((await applyVehicleBlock(db, { vehicleId: id, blockReason: 'SAFETY_HOLD' }, safety)).code, 'APPLIED');
    }
    const snapshot = within(db, client);
    const unknown = { ok: false, code: 'ASSIGNMENT_STATE_UNKNOWN' };
    assert.deepEqual(await setDriverSelection(snapshot, driverId, other), unknown);
    assert.deepEqual(await openDriverShift(snapshot, driverId), unknown);
  });
  assert.equal(await readState(db, vehicleId), 'BLOCKED');
  assert.equal(await readState(db, other.vehicleId), 'BLOCKED');
  assert.deepEqual(await readSelection(db, driverId), before);
  assert.equal(await findOpenShiftForDriver(db, driverId), null);
});

test('real block-table read timeout: both operations return UNKNOWN, with no durable changes; retry succeeds', dbTest, async t => {
  const { db, driverId, assignmentId } = await fixture(t);
  const second = await db.tx(c => grantOwnerVehicle(c, driverId));
  assert.equal((await setDriverSelection(db, driverId, { assignmentId })).code, 'SELECTED');
  const before = await readSelection(db, driverId);
  const timed = fn => db.tx(async client => {
    await client.query("SET LOCAL lock_timeout = '150ms'");
    return fn(within(db, client));
  });
  await db.tx(async holder => {
    await holder.query('LOCK TABLE vehicle_operational_block IN ACCESS EXCLUSIVE MODE');
    const refused = { ok: false, code: 'ASSIGNMENT_STATE_UNKNOWN' };
    assert.deepEqual(await timed(reader => setDriverSelection(reader, driverId, second)), refused);
    assert.deepEqual(await timed(reader => openDriverShift(reader, driverId)), refused);
  });
  assert.deepEqual(await readSelection(db, driverId), before);
  assert.equal(await findOpenShiftForDriver(db, driverId), null);
  assert.equal((await openDriverShift(db, driverId)).code, 'OPENED');
});

test('apply and lift: vehicle row is the first lock; lift locks only the targeted hold next', dbTest, async t => {
  const { db, vehicleId } = await fixture(t);
  const locks = [];
  const traced = { tx: fn => db.tx(client => fn({ query(sql, params) {
    if (/FOR UPDATE/i.test(sql)) locks.push(sql.match(/FROM\s+(?:public\.)?(\w+)/i)[1]);
    return client.query(sql, params);
  } })) };
  const hold = await applyVehicleBlock(traced, { vehicleId, blockReason: 'SAFETY_HOLD' }, safety);
  assert.deepEqual(locks, ['vehicles']);
  locks.length = 0;
  assert.equal((await liftVehicleBlock(traced, { blockId: hold.blockId }, safety)).code, 'LIFTED');
  assert.deepEqual(locks, ['vehicles', 'vehicle_operational_block']);
});

// Two real PG sessions. The waiter starts its transaction BEFORE the winner, exercising
// the old-now() case in #973 R1. Observe the actual lock dependency, not just a pending
// Promise after a sleep. Release the winner even when the observation/assertion fails.
async function orderedRace(db, winner, waiter, whileWaiting) {
  const a = new pg.Client({ connectionString });
  const b = new pg.Client({ connectionString });
  try {
    await a.connect();
    await b.connect();
    await b.query('BEGIN');
    await b.query("SET LOCAL lock_timeout = '12s'");
    await a.query('BEGIN');
    await a.query("SET LOCAL lock_timeout = '8s'");
    const first = await winner(within(db, a));
    const pending = Promise.allSettled([waiter(within(db, b))]);
    try {
      const deadline = Date.now() + 8000;
      for (;;) {
        const { rows: [row] } = await db.query('SELECT $1::int = ANY(pg_blocking_pids($2::int)) AS waiting', [a.processID, b.processID]);
        if (row.waiting) break;
        assert.ok(Date.now() < deadline, 'second operation did not block on the first transaction');
        await delay(20);
      }
      if (whileWaiting) await whileWaiting(a);
    } finally { await a.query('COMMIT'); }
    const [second] = await pending;
    if (second.status === 'rejected') throw second.reason;
    await b.query('COMMIT');
    return [first, second.value];
  } finally {
    // Closing a session also rolls back a transaction left open by a failed assertion.
    await Promise.all([a.end(), b.end()]);
  }
}

for (const action of ['APPLY', 'LIFT']) {
  test(`human ${action} FK is compatible with a waiting shift-open by the same user`, dbTest, async t => {
    const { db, driverId, vehicleId, assignmentId } = await fixture(t);
    const command = { vehicleId, blockReason: 'SAFETY_HOLD' };
    const authorize = (_client, scope) => scope.action === action && scope.vehicleId === vehicleId &&
      scope.blockReason === command.blockReason ? { userId: driverId } : null;
    assert.equal((await setDriverSelection(db, driverId, { assignmentId })).code, 'SELECTED');
    const before = await readSelection(db, driverId);
    const seed = action === 'LIFT' ? await applyVehicleBlock(db, command, safety) : null;
    let write;
    const [, opened] = await orderedRace(db, writer => writer.tx(c => lockVehicleById(c, vehicleId)),
      reader => openDriverShift(reader, driverId), async c => {
        // Observed wait on vehicle: the reader already holds driver authority. The
        // actual INSERT/UPDATE must be able to reference that very user's key now.
        write = action === 'APPLY' ? await applyVehicleBlock(within(db, c), command, authorize)
          : await liftVehicleBlock(within(db, c), { blockId: seed.blockId }, authorize);
      });
    const { rows: [row] } = await db.query('SELECT * FROM vehicle_operational_block WHERE id=$1', [write.blockId]);
    if (action === 'APPLY') {
      assert.equal(write.code, 'APPLIED');
      assert.equal(row.applied_by_user_id, driverId);
      assert.equal(row.status, 'ACTIVE');
      assert.deepEqual(opened, { ok: false, code: 'ASSIGNMENT_UNUSABLE', reason: 'BLOCKED' });
      assert.equal(await findOpenShiftForDriver(db, driverId), null);
    } else {
      assert.equal(write.code, 'LIFTED');
      assert.equal(row.lifted_by_user_id, driverId);
      assert.equal(row.status, 'LIFTED');
      assert.equal(opened.code, 'OPENED');
      assert.equal((await findOpenShiftForDriver(db, driverId)).assignment_id, assignmentId);
    }
    assert.deepEqual(await readSelection(db, driverId), before);
  });
}

for (const operation of ['selection', 'shift-open']) {
  test(`expiry while ${operation} waits: a later lift cannot admit the expired assignment`, dbTest, async t => {
    const { db, driverId, vehicleId, assignmentId } = await fixture(t);
    const selected = operation === 'shift-open' ? { assignmentId } : await db.tx(c => grantOwnerVehicle(c, driverId));
    assert.equal((await setDriverSelection(db, driverId, selected)).code, 'SELECTED');
    const before = await readSelection(db, driverId);
    const hold = await applyVehicleBlock(db, { vehicleId, blockReason: 'SAFETY_HOLD' }, safety);
    const [, refused] = await orderedRace(db,
      writer => writer.tx(async c => {
        await lockVehicleById(c, vehicleId);
        // Publish a normal, finite grant while the winner owns only the vehicle lock.
        await db.query("UPDATE vehicle_driver_assignments SET ends_at=clock_timestamp()+interval '4 seconds' WHERE id=$1", [assignmentId]);
      }),
      reader => operation === 'selection' ? setDriverSelection(reader, driverId, { assignmentId }) : openDriverShift(reader, driverId),
      async c => {
        // The helper has observed the actual waiter. Establish it is still entitled, then
        // wait for the *database deadline*, not a guessed client delay, before lifting.
        const { rows: [r] } = await c.query('SELECT entitlement_window @> clock_timestamp() AS valid FROM vehicle_driver_assignments WHERE id=$1', [assignmentId]);
        assert.equal(r.valid, true);
        await c.query('SELECT pg_sleep_until(ends_at) FROM vehicle_driver_assignments WHERE id=$1', [assignmentId]);
        assert.equal((await liftVehicleBlock(within(db, c), { blockId: hold.blockId }, safety)).code, 'LIFTED');
      });
    assert.deepEqual(refused, { ok: false, code: 'ASSIGNMENT_UNUSABLE', reason: 'ELAPSED' });
    assert.equal(await readState(db, vehicleId), 'UNBLOCKED');
    assert.deepEqual(await readSelection(db, driverId), before);
    assert.equal(await findOpenShiftForDriver(db, driverId), null);
  });

  test(`expiry at the final ${operation} write still produces zero mutations`, dbTest, async t => {
    const { db, driverId, assignmentId } = await fixture(t);
    const selected = operation === 'shift-open' ? { assignmentId } : await db.tx(c => grantOwnerVehicle(c, driverId));
    assert.equal((await setDriverSelection(db, driverId, selected)).code, 'SELECTED');
    const before = await readSelection(db, driverId);
    await db.query("UPDATE vehicle_driver_assignments SET ends_at=clock_timestamp()+interval '2 seconds' WHERE id=$1", [assignmentId]);
    let reachedWrite = false;
    const delayed = { ...db, tx: fn => db.tx(c => fn({ async query(sql, params) {
      if (/INSERT INTO (driver_active_vehicle|driver_shift)\b/.test(sql)) {
        reachedWrite = true;
        await c.query('SELECT pg_sleep_until(ends_at) FROM vehicle_driver_assignments WHERE id=$1', [assignmentId]);
      }
      return c.query(sql, params);
    } })) };
    const result = operation === 'selection' ? await setDriverSelection(delayed, driverId, { assignmentId }) : await openDriverShift(delayed, driverId);
    assert.ok(reachedWrite, 'all preceding checks must already have passed');
    assert.deepEqual(result, { ok: false, code: 'ASSIGNMENT_UNUSABLE', reason: 'ELAPSED' });
    assert.deepEqual(await readSelection(db, driverId), before);
    assert.equal(await findOpenShiftForDriver(db, driverId), null);
  });

  test(`apply commits first: waiting ${operation} sees the new hold and writes nothing`, dbTest, async t => {
    const { db, driverId, vehicleId, assignmentId } = await fixture(t);
    if (operation === 'shift-open') assert.equal((await setDriverSelection(db, driverId, { assignmentId })).code, 'SELECTED');
    const before = await readSelection(db, driverId);
    const [hold, refused] = await orderedRace(db,
      writer => applyVehicleBlock(writer, { vehicleId, blockReason: 'SAFETY_HOLD' }, safety),
      reader => operation === 'selection' ? setDriverSelection(reader, driverId, { assignmentId }) : openDriverShift(reader, driverId));
    assert.equal(hold.code, 'APPLIED');
    assert.deepEqual(refused, { ok: false, code: 'ASSIGNMENT_UNUSABLE', reason: 'BLOCKED' });
    assert.equal(await readState(db, vehicleId), 'BLOCKED');
    assert.deepEqual(await readSelection(db, driverId), before);
    assert.equal(await findOpenShiftForDriver(db, driverId), null);
  });

  test(`${operation} checks before lift: refusal leaves no work; only a new request can proceed`, dbTest, async t => {
    const { db, driverId, vehicleId, assignmentId } = await fixture(t);
    if (operation === 'shift-open') assert.equal((await setDriverSelection(db, driverId, { assignmentId })).code, 'SELECTED');
    const before = await readSelection(db, driverId);
    const hold = await applyVehicleBlock(db, { vehicleId, blockReason: 'SAFETY_HOLD' }, safety);
    const admit = reader => operation === 'selection' ? setDriverSelection(reader, driverId, { assignmentId }) : openDriverShift(reader, driverId);
    const [refused, lifted] = await orderedRace(db, admit, writer => liftVehicleBlock(writer, { blockId: hold.blockId }, safety));
    assert.deepEqual(refused, { ok: false, code: 'ASSIGNMENT_UNUSABLE', reason: 'BLOCKED' });
    assert.equal(lifted.blockId, hold.blockId);
    assert.equal(await readState(db, vehicleId), 'UNBLOCKED');
    assert.deepEqual(await readSelection(db, driverId), before);
    assert.equal(await findOpenShiftForDriver(db, driverId), null);
    assert.equal((await admit(db)).code, operation === 'selection' ? 'SELECTED' : 'OPENED');
    assert.equal((await readSelection(db, driverId)).assignment_id, assignmentId);
  });
}

test('selection commits first: later apply preserves the selection but blocks shift admission', dbTest, async t => {
  const { db, driverId, vehicleId, assignmentId } = await fixture(t);
  const [selected, hold] = await orderedRace(db, reader => setDriverSelection(reader, driverId, { assignmentId }),
    writer => applyVehicleBlock(writer, { vehicleId, blockReason: 'SAFETY_HOLD' }, safety));
  assert.equal(selected.code, 'SELECTED');
  assert.equal(hold.code, 'APPLIED');
  assert.equal(await readState(db, vehicleId), 'BLOCKED');
  assert.deepEqual(await readSelection(db, driverId), selected.selection);
  assert.deepEqual(await openDriverShift(db, driverId), { ok: false, code: 'ASSIGNMENT_UNUSABLE', reason: 'BLOCKED' });
  assert.equal(await findOpenShiftForDriver(db, driverId), null);
});

test('lift commits first: waiting selection sees the remaining holds, then the last lift', dbTest, async t => {
  const { db, driverId, vehicleId, assignmentId } = await fixture(t);
  const first = await applyVehicleBlock(db, { vehicleId, blockReason: 'SAFETY_HOLD' }, safety);
  const last = await applyVehicleBlock(db, { vehicleId, blockReason: 'REGULATORY_HOLD' }, regulator);
  const select = reader => setDriverSelection(reader, driverId, { assignmentId });
  const [lifted, refused] = await orderedRace(db, writer => liftVehicleBlock(writer, { blockId: first.blockId }, safety), select);
  assert.equal(lifted.blockId, first.blockId);
  assert.deepEqual(refused, { ok: false, code: 'ASSIGNMENT_UNUSABLE', reason: 'BLOCKED' });
  assert.equal(await readSelection(db, driverId), null);
  const [released, selected] = await orderedRace(db, writer => liftVehicleBlock(writer, { blockId: last.blockId }, regulator), select);
  assert.equal(released.blockId, last.blockId);
  assert.equal(selected.code, 'SELECTED');
  assert.deepEqual(await readSelection(db, driverId), selected.selection);
  assert.equal(await readState(db, vehicleId), 'UNBLOCKED');
  assert.equal(await findOpenShiftForDriver(db, driverId), null);
});

test('open commits first: later apply does not close the shift or reset its selected assignment', dbTest, async t => {
  const { db, driverId, vehicleId, assignmentId } = await fixture(t);
  assert.equal((await setDriverSelection(db, driverId, { assignmentId })).code, 'SELECTED');
  const [opened, hold] = await orderedRace(db, reader => openDriverShift(reader, driverId),
    writer => applyVehicleBlock(writer, { vehicleId, blockReason: 'SAFETY_HOLD' }, safety));
  assert.equal(opened.code, 'OPENED');
  assert.equal(hold.code, 'APPLIED');
  assert.deepEqual(await openDriverShift(db, driverId), { ok: false, code: 'ASSIGNMENT_UNUSABLE', reason: 'BLOCKED' });
  assert.equal((await findOpenShiftForDriver(db, driverId)).id, opened.shift.id);
  assert.equal((await readSelection(db, driverId)).assignment_id, assignmentId);
});
