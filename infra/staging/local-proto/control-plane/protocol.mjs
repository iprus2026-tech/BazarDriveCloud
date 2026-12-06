import { createHash } from 'node:crypto';

export const BODY_LIMIT = 16_384;
export const HOST = 'preview.fixture.invalid';
export const ORIGIN = 'https://' + HOST;
export const isId = value => typeof value === 'string' && value.length === 36
  && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
export const isGeneration = value => Number.isSafeInteger(value) && value > 0;
const refs = ['previewInstanceId', 'realmId', 'previewKey', 'fixtureGrantRef', 'fixtureApprovalRef', 'fixturePermitRef', 'resourceInstance'];
const fields = [...refs, 'protocol', 'policyVersion', 'actionId', 'target', 'expectedGeneration', 'args'];
export const exact = (obj, keys) => obj !== null && typeof obj === 'object' && !Array.isArray(obj)
  && Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));

function bad() { throw new Error('BAD_REQUEST'); }

// This grammar needs only objects, strings and unsigned integers. Inspect each
// decoded name and the original numeric lexeme before JSON can discard either.
export function parseRequest(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 1 || bytes.length > BODY_LIMIT) bad();
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const spaces = /[ \t\r\n]*/y;
  const string = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y;
  const integer = /(?:0|[1-9][0-9]*)/y;
  let pos = 0;
  function token(re) {
    re.lastIndex = pos;
    const match = re.exec(text);
    if (!match) bad();
    pos = re.lastIndex;
    return match[0];
  }
  function take(ch) {
    token(spaces);
    if (text[pos] !== ch) return false;
    pos++;
    return true;
  }
  function object(depth) {
    if (depth > 2 || !take('{')) bad();
    const result = Object.create(null);
    if (take('}')) return result;
    let count = 0;
    do {
      token(spaces);
      const key = JSON.parse(token(string));
      if (++count > fields.length || Object.hasOwn(result, key) || !take(':')) bad();
      token(spaces);
      if (text[pos] === '{') result[key] = object(depth + 1);
      else if (text[pos] === '"') result[key] = JSON.parse(token(string));
      else result[key] = Number(token(integer));
    } while (take(','));
    if (!take('}')) bad();
    return result;
  }
  const req = object(1);
  token(spaces);
  if (pos !== text.length) bad();
  return validateRequest(req);
}

export function validateRequest(req) {
  if (!exact(req, fields) || req.protocol !== 'PV/1' || !refs.every(k => isId(req[k]))
      || !isGeneration(req.policyVersion) || !isGeneration(req.expectedGeneration)) bad();
  if (req.actionId === 'fixture.set_mode') {
    if (!['UNIT_A', 'UNIT_B', 'PAIR_AB'].includes(req.target) || !exact(req.args, ['mode'])
        || !['A', 'B'].includes(req.args.mode)) bad();
  } else if (req.actionId === 'fixture.audit_check') {
    if (req.target !== 'UNIT_A' || !exact(req.args, ['check']) || req.args.check !== 'DENY_DDL') bad();
  } else {
    throw new Error('UNKNOWN_ACTION');
  }
  return req;
}

export const hashTuple = tuple => createHash('sha256').update(JSON.stringify(tuple), 'utf8').digest('hex');
export function previewDigest(r, principalId, trustedSessionRef) {
  return hashTuple(['PV/1:preview', r.previewInstanceId, r.realmId, principalId, trustedSessionRef, r.previewKey,
    r.fixtureGrantRef, r.fixtureApprovalRef, r.fixturePermitRef, r.policyVersion, r.actionId, r.target,
    r.resourceInstance, r.expectedGeneration, r.actionId === 'fixture.set_mode' ? r.args.mode : r.args.check]);
}

const failures = Object.freeze({
  BAD_REQUEST: ['DENIED', 400], UNKNOWN_ACTION: ['DENIED', 400], NO_IDENTITY: ['DENIED', 401],
  OUT_OF_SCOPE: ['DENIED', 403], CSRF: ['DENIED', 403], REVOKED: ['DENIED', 403],
  TIME_UNTRUSTED: ['DENIED', 403], GENERATION_MISMATCH: ['DENIED', 409], EXPIRED: ['EXPIRED', 410],
  KEY_CONFLICT: ['CONFLICT', 409], BUSY: ['UNAVAILABLE', 429],
});
const empty = Object.freeze([]);
export function failure(instance, reason) {
  if (!Object.hasOwn(failures, reason)) throw new Error('Invalid internal decision');
  return Object.freeze({ protocol: 'PV/1', previewInstanceId: instance, identityAssurance: 'SYNTHETIC',
    decision: failures[reason][0], reason, previewId: null, previewDigest: null, planDigest: null,
    orderedSteps: empty, expiresAt: null });
}

export function success(instance, id, digest, steps, expires) {
  return Object.freeze({ protocol: 'PV/1', previewInstanceId: instance, identityAssurance: 'SYNTHETIC',
    decision: 'WOULD_ALLOW', reason: 'OK', previewId: id, previewDigest: digest,
    planDigest: hashTuple(['PV/1:plan', digest, steps]), orderedSteps: steps, expiresAt: new Date(expires).toISOString() });
}

export function httpResult(body, framingStatus) {
  return Object.freeze({ status: framingStatus ?? (body.reason === 'OK' ? 200 : failures[body.reason][1]),
    headers: Object.freeze({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }), body });
}
