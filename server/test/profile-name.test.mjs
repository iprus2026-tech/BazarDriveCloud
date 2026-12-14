import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { buildApp } from '../src/server.js';
import { submitDriverEnrollment, decideDriverEnrollment } from '../src/services/driver-enrollment/decisions.js';
import { lockLiveSessionById } from '../src/repositories/sessions.js';

const sessionRoute = '/api/v1/auth/session';
const nameRoute = sessionRoute + '/profile-name';
const name = { firstName: 'Марина', lastName: '' };
const bearer = token => ({ authorization: 'Bearer ' + token });
const config = {
  nodeEnv: 'test', isProd: false, logLevel: 'silent', allowedOrigin: '', databaseUrl: '',
  otp: { ttlSeconds: 300, length: 4, maxAttempts: 3, devMode: true }, session: { ttlSeconds: 0 },
  redisUrl: '', s3: {},
};

test('own name: strict JSON and target, anonymous/lookup failure never write', async t => {
  const app = await buildApp({ config });
  t.after(() => app.close());
  let queries = 0;
  app.db.query = async () => { queries++; throw Error('fixture outage'); };
  for (const payload of [null, [], {}, { firstName: 'A' }, { lastName: '' },
    { ...name, firstName: 7 }, { ...name, lastName: null }, { ...name, firstName: '  ' },
    { ...name, firstName: 'Я'.repeat(65) }, { ...name, lastName: 'Я'.repeat(65) },
    { ...name, firstName: 'А\u0000Б' }, { ...name, lastName: '\uD800' },
    ...['userId', 'sessionId', 'displayName', 'phone', 'phoneVerified', 'role', 'roles', 'activeRole']
      .map(key => ({ ...name, [key]: 'not accepted' })),
  ]) {
    const res = await app.inject({ method: 'PUT', url: nameRoute, headers: { 'content-type': 'application/json' },
      payload: JSON.stringify(payload) });
    assert.equal(res.statusCode, 400);
  }
  assert.equal((await app.inject({ method: 'PUT', url: nameRoute + '?userId=other', payload: name })).statusCode, 400);
  assert.equal((await app.inject({ method: 'PUT', url: nameRoute, payload: name })).statusCode, 401);
  assert.equal(queries, 0);
  const failure = await app.inject({ method: 'PUT', url: nameRoute, payload: name, headers: bearer('fixture') });
  assert.equal(failure.statusCode, 503);
  assert.equal(failure.json().retryable, true);
});

test('Postgres: own name round trip, retries, concurrent updates, grants, expiry and fresh OTP',
  { skip: process.env.DATABASE_URL ? false : 'DATABASE_URL not set' }, async t => {
    const app = await buildApp({ config: { ...config, databaseUrl: process.env.DATABASE_URL } });
    const suffix = randomInt(10000000, 99999999);
    const phones = ['+1701' + suffix, '+1702' + suffix];
    const query = (...args) => app.db.query(...args);
    t.after(async () => {
      try {
        await query('DELETE FROM users WHERE phone = ANY($1)', [phones]);
        await query('DELETE FROM auth_otp WHERE phone = ANY($1)', [phones]);
      } finally { await app.close(); }
    });
    async function login(phone) {
      const request = await app.inject({ method: 'POST', url: '/api/v1/auth/otp/request', payload: { phone } });
      assert.equal(request.statusCode, 200);
      const verify = await app.inject({ method: 'POST', url: '/api/v1/auth/otp/verify',
        payload: { phone, code: request.json().devCode } });
      assert.equal(verify.statusCode, 200);
      return verify.json();
    }
    const save = (actor, payload) => app.inject({ method: 'PUT', url: nameRoute, headers: bearer(actor.token), payload });
    async function read(actor) {
      const response = await app.inject({ method: 'GET', url: sessionRoute, headers: bearer(actor.token) });
      assert.equal(response.statusCode, 200);
      assert.equal(response.headers['cache-control'], 'no-store');
      return response.json().user;
    }
    const passenger = await login(phones[0]);
    const driver = await login(phones[1]);
    const driverId = driver.user.userId;
    await submitDriverEnrollment(app.db, { userId: driverId });
    assert.equal((await decideDriverEnrollment(app.db, { target: { userId: driverId },
      decision: 'approve', decidedBy: 'test:profile-name' })).code, 'APPROVED');
    const switched = await app.inject({ method: 'PUT', url: sessionRoute + '/active-role',
      headers: bearer(driver.token), payload: { activeRole: 'driver' } });
    assert.equal(switched.statusCode, 200);
    const identity = async () => (await query(
      'SELECT id, role, roles, active_role, phone, phone_verified FROM users WHERE phone = ANY($1) ORDER BY phone',
      [phones])).rows;
    const before = await identity();
    assert.equal(before.length, 2);
    assert.deepEqual((await read(driver)).profileName, { firstName: null, lastName: null, displayName: null });
    await query("UPDATE users SET display_name = 'Марина М.' WHERE id = $1", [passenger.user.userId]);
    assert.equal((await read(passenger)).profileName.displayName, 'Марина М.', 'reads a legacy display-only name');

    const input = { firstName: '  Алексе\u0438\u0306 ', lastName: ' Два\u00A0  Слова ' };
    const expected = { firstName: 'Алексей', lastName: 'Два Слова', displayName: 'Алексей Два Слова' };
    const saved = await save(driver, input);
    assert.equal(saved.statusCode, 200);
    assert.equal(saved.headers['cache-control'], 'no-store');
    const sessionId = (await read(driver)).sessionId;
    assert.deepEqual(saved.json(), { userId: driverId, sessionId, profileName: expected });
    const stored = async () => (await query(
      'SELECT first_name, last_name, display_name, xmin::text AS version FROM users WHERE id = $1', [driverId])).rows[0];
    const row = await stored();
    assert.deepEqual([row.first_name, row.last_name, row.display_name], Object.values(expected));
    assert.deepEqual((await save(driver, input)).json(), saved.json());
    assert.deepEqual(await stored(), row, 'identical retry performs no UPDATE');
    const tx = app.db.tx;
    try {
      app.db.tx = write => tx(async client => {
        await write(client);
        throw Error('fixture rollback before commit');
      });
      const failed = await save(driver, name);
      assert.equal(failed.statusCode, 503);
      assert.equal(failed.json().code, 'PROFILE_SAVE_FAILED');
      assert.equal(failed.json().retryable, true);
    } finally { app.db.tx = tx; }
    assert.deepEqual(await stored(), row, 'a failed transaction never confirms or partially changes the name');
    assert.equal((await save(driver, { ...name, userId: passenger.user.userId })).statusCode, 400);
    assert.equal((await read(passenger)).profileName.displayName, 'Марина М.');

    const boundary = { firstName: '𐐀'.repeat(64), lastName: 'Я'.repeat(64) };
    assert.equal((await save(passenger, boundary)).statusCode, 200);
    assert.equal((await read(passenger)).profileName.firstName, boundary.firstName);
    assert.equal((await save(passenger, { ...boundary, firstName: boundary.firstName + 'Я' })).statusCode, 400);
    const concurrent = await Promise.all([save(passenger, name), save(passenger, boundary)]);
    assert.ok(concurrent.every(r => r.statusCode === 200));
    const winner = (await read(passenger)).profileName;
    assert.ok(concurrent.some(r => isDeepStrictEqual(r.json().profileName, winner)), 'one complete pair won, not a mixture');
    await save(passenger, name);
    assert.equal((await read(passenger)).profileName.lastName, null);

    await query('UPDATE users SET phone_verified = false WHERE id = $1', [driverId]);
    assert.equal((await save(driver, name)).statusCode, 403);
    await query('UPDATE users SET phone_verified = true WHERE id = $1', [driverId]);
    // Expiry between transaction start and acquiring the write lock is also terminal.
    await app.db.tx(async client => {
      await client.query('UPDATE auth_session SET expires_at = clock_timestamp() WHERE id = $1', [sessionId]);
      assert.equal(await lockLiveSessionById(client, sessionId), null);
    });
    assert.equal(await read(driver), null);
    assert.equal((await save(driver, name)).statusCode, 401);
    const driverAgain = await login(phones[1]);
    const passengerAgain = await login(phones[0]);
    assert.deepEqual((await read(driverAgain)).profileName, expected);
    assert.equal((await read(passengerAgain)).profileName.displayName, 'Марина');
    assert.equal(driverAgain.user.userId, driverId);
    assert.deepEqual(await identity(), before, 'same rows, same roles, grants, verification and phone');
  });
