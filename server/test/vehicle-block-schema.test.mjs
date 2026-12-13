import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/server.js';

const connectionString = process.env.DATABASE_URL;
const dbTest = { skip: !connectionString && 'DATABASE_URL not set' };
const schemaProbe = await readFile(new URL('../src/infra/vehicle-block-schema.sql', import.meta.url), 'utf8');

test('readyz uses the effective role: schema usage, both read columns, no RLS or write grants', dbTest, async t => {
  // Like the migration-replay tests, use a unique disposable database. No grant, default
  // privilege or RLS change is made on the shared suite tables or on any existing role.
  const suffix = randomUUID().replaceAll('-', '');
  const database = 'bd_block_read_' + suffix;
  const role = 'bd_block_reader_' + suffix;
  const admin = new pg.Client({ connectionString });
  await admin.connect();
  let adminDb, app;
  t.after(async () => {
    try {
      if (app) await app.close();
      if (adminDb) await adminDb.end();
      await admin.query(`DROP DATABASE IF EXISTS ${database}`);
      await admin.query(`DROP ROLE IF EXISTS ${role}`);
    } finally { await admin.end(); }
  });
  await admin.query(`CREATE DATABASE ${database} TEMPLATE template0`);
  await admin.query(`CREATE ROLE ${role} NOLOGIN`);
  const url = new URL(connectionString);
  url.pathname = '/' + database;
  adminDb = new pg.Client({ connectionString: url.toString() });
  await adminDb.connect();
  const dir = new URL('../migrations/', import.meta.url);
  for (const file of (await readdir(dir)).filter(f => f.endsWith('.sql')).sort()) {
    await adminDb.query(await readFile(new URL(file, dir), 'utf8'));
  }
  url.searchParams.set('options', '-c role=' + role);
  app = await buildApp({ config: loadConfig({ NODE_ENV: 'test', DATABASE_URL: url.toString() }) });
  assert.equal((await app.db.query('SELECT current_user')).rows[0].current_user, role);
  async function expectReady(ready) {
    const response = await app.inject({ method: 'GET', url: '/api/v1/readyz' });
    assert.equal(response.statusCode, ready ? 200 : 503);
    assert.deepEqual(response.json(), ready ? { status: 'ready', db: 'up' } : { status: 'degraded', db: 'schema-incomplete' });
  }
  const table = 'public.vehicle_operational_block';
  const read = () => app.db.query(`SELECT EXISTS (SELECT FROM ${table} WHERE vehicle_id=$1 AND status='ACTIVE') AS blocked`, [randomUUID()]);
  await adminDb.query('REVOKE USAGE ON SCHEMA public FROM PUBLIC');
  await expectReady(false);
  await adminDb.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
  // Existing 0009 readiness reads this column's default via information_schema.columns.
  await adminDb.query(`GRANT SELECT (status) ON public.merchants TO ${role}`);
  await expectReady(false);
  await assert.rejects(read, { code: '42501' });
  await adminDb.query(`GRANT SELECT (vehicle_id) ON ${table} TO ${role}`);
  await expectReady(false);
  await adminDb.query(`GRANT SELECT (status) ON ${table} TO ${role}`);
  await expectReady(true);
  assert.equal((await read()).rows[0].blocked, false);
  const { rows: [permissions] } = await app.db.query(
    `SELECT has_table_privilege(current_user, $1, 'INSERT,UPDATE,DELETE') AS writes,
            has_column_privilege(current_user, $1, 'applied_reason_note', 'SELECT') AS notes`, [table]);
  assert.deepEqual(permissions, { writes: false, notes: false });
  await adminDb.query(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
  assert.equal((await app.db.query('SELECT row_security_active($1::regclass) AS filtered', [table])).rows[0].filtered, true);
  await expectReady(false);
});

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
