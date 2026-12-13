import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import pg from 'pg';

const connectionString = process.env.DATABASE_URL;
const dbTest = { skip: !connectionString && 'DATABASE_URL not set' };
const schemaProbe = await readFile(new URL('../src/infra/vehicle-block-schema.sql', import.meta.url), 'utf8');

async function transaction(t) {
  const c = new pg.Client({ connectionString });
  await c.connect();
  t.after(async () => { try { await c.query('ROLLBACK'); } finally { await c.end(); } });
  await c.query('BEGIN');
  return c;
}

async function withSavepoint(c, fn) {
  await c.query('SAVEPOINT example');
  try { await fn(); } finally {
    await c.query('ROLLBACK TO example');
    await c.query('RELEASE example');
  }
}

test('0008: replayed PG16 definitions match readiness; weakened same-name objects do not', dbTest, async t => {
  const c = await transaction(t);
  const ready = async () => (await c.query(schemaProbe)).rows[0].exists;
  assert.equal(await ready(), true);
  const prefix = 'ALTER TABLE vehicle_operational_block ';
  for (const [suffix, predicate] of [
    ['status_check', "status IN ('ACTIVE','LIFTED','DISABLED')"],
    ['status_check', "status IN ('ACTIVE','LIFTED') OR true"],
    ['lifecycle_check', 'true'],
    ['applied_reason_note_length_check', 'length(applied_reason_note) <= 513'],
    ['lift_reason_note_length_check', 'length(lift_reason_note) <= 513'],
  ]) {
    await withSavepoint(c, async () => {
      const name = 'vehicle_operational_block_' + suffix;
      await c.query(prefix + `DROP CONSTRAINT ${name}, ADD CONSTRAINT ${name} CHECK (${predicate})`);
      assert.equal(await ready(), false, name);
    });
  }
  // Both FKs still exist, reference users(id) and RESTRICT. Only the column mapping is wrong.
  await c.query(prefix + 'RENAME CONSTRAINT vehicle_operational_block_applied_by_user_id_fkey TO swap_actor_fk');
  await c.query(prefix + 'RENAME CONSTRAINT vehicle_operational_block_lifted_by_user_id_fkey TO vehicle_operational_block_applied_by_user_id_fkey');
  await c.query(prefix + 'RENAME CONSTRAINT swap_actor_fk TO vehicle_operational_block_lifted_by_user_id_fkey');
  assert.equal(await ready(), false);
});

test('0008: status, both actor XORs, lifecycle, note bounds and immutable history', dbTest, async t => {
  const c = await transaction(t);
  const { rows: [user] } = await c.query('INSERT INTO users DEFAULT VALUES RETURNING id');
  const { rows: [vehicle] } = await c.query(
    "INSERT INTO vehicles (owner_user_id, model) VALUES ($1, 'Schema fixture') RETURNING id", [user.id]);
  // Each subcase starts with the same valid ACTIVE row, including exactly 512 Unicode characters.
  const { rows: [block] } = await c.query(
    `INSERT INTO vehicle_operational_block (vehicle_id, block_reason, applied_by_service_id, applied_reason_note)
     VALUES ($1, 'SAFETY_HOLD', 'safety-test', repeat('Я', 512)) RETURNING id`, [vehicle.id]);
  const insert = (extraColumns, extraValues) => c.query(
    `INSERT INTO vehicle_operational_block (vehicle_id, block_reason, applied_by_service_id, ${extraColumns})
     VALUES ($1, 'STOLEN_REPORTED', 'safety-test', ${extraValues})`, [vehicle.id]);
  const reject = (fn, constraint) => withSavepoint(c, () => assert.rejects(fn, { code: '23514', constraint }));
  for (const status of ['PAUSED', 'DISABLED', 'active']) {
    await withSavepoint(c, () => assert.rejects(() => insert('status', `'${status}'`), { code: '23514' }));
  }
  for (const [cols, values] of [
    ['lifted_at', 'now()'], ['lifted_by_user_id', '(SELECT owner_user_id FROM vehicles WHERE id=$1)'],
    ['lifted_by_service_id', "'safety-test'"], ['lift_reason_note', "'note'"],
    ['status, lifted_by_service_id', "'LIFTED', 'safety-test'"],
    ['status, lifted_at', "'LIFTED', now()"],
    ['status, lifted_at, lifted_by_user_id, lifted_by_service_id', "'LIFTED', now(), (SELECT owner_user_id FROM vehicles WHERE id=$1), 'safety-test'"],
    ['status, lifted_at, lifted_by_service_id', "'LIFTED', now() - interval '1 second', 'safety-test'"],
  ]) await reject(() => insert(cols, values), 'vehicle_operational_block_lifecycle_check');
  await reject(() => insert('applied_by_user_id', '(SELECT owner_user_id FROM vehicles WHERE id=$1)'), 'vehicle_operational_block_applied_actor_xor');
  await reject(() => insert('applied_reason_note', "repeat('Я', 513)"), 'vehicle_operational_block_applied_reason_note_length_check');
  await reject(() => insert('status, lifted_at, lifted_by_service_id, lift_reason_note', "'LIFTED', now(), 'safety-test', repeat('Я', 513)"),
    'vehicle_operational_block_lift_reason_note_length_check');
  const update = set => c.query(`UPDATE vehicle_operational_block SET ${set} WHERE id=$1`, [block.id]);
  await withSavepoint(c, () => assert.rejects(() => update("block_reason='REGULATORY_HOLD'"), { code: '23514' }));
  await update("status='LIFTED', lifted_at=now(), lifted_by_service_id='safety-test', lift_reason_note=repeat('Я',512)");
  await withSavepoint(c, () => assert.rejects(() => update("status='ACTIVE', lifted_at=NULL, lifted_by_service_id=NULL, lift_reason_note=NULL"), { code: '23514' }));
  await withSavepoint(c, () => assert.rejects(() => update("lifted_by_service_id='other'"), { code: '23514' }));
  await withSavepoint(c, () => assert.rejects(() => c.query('DELETE FROM vehicles WHERE id=$1', [vehicle.id]),
    { code: '23503', constraint: 'vehicle_operational_block_vehicle_id_fkey' }));
});
