import { readSessionAccount, updateUserName } from '../../repositories/users.js';
import { lockLiveSessionById } from '../../repositories/sessions.js';

const nullableText = { type: ['string', 'null'] };
export const profileNameSchema = {
  type: 'object',
  required: ['firstName', 'lastName', 'displayName'],
  properties: { firstName: nullableText, lastName: nullableText, displayName: nullableText },
};

export function profileNameOf(row) {
  const firstName = row.first_name?.trim() || null;
  const lastName = row.last_name?.trim() || null;
  const displayName = [firstName, lastName].filter(Boolean).join(' ') || row.display_name?.trim() || null;
  return { firstName, lastName, displayName };
}

function normalizedPart(text) {
  if (/[\p{Cc}\p{Cs}]/u.test(text)) return null;
  const value = text.normalize('NFC').trim().replace(/\s+/gu, ' ');
  return [...value].length <= 64 ? value : null;
}

export function registerProfileName(app, problem) {
  app.put('/session/profile-name', {
    bodyLimit: 4096,
    schema: {
      querystring: { type: 'object', additionalProperties: false, properties: {} },
      body: {
        type: 'object', additionalProperties: false, required: ['firstName', 'lastName'],
        properties: { firstName: { type: 'string' }, lastName: { type: 'string' } },
      },
      response: {
        200: {
          type: 'object', required: ['userId', 'sessionId', 'profileName'],
          properties: { userId: { type: 'string' }, sessionId: { type: 'string' }, profileName: profileNameSchema },
        },
      },
    },
  }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const first = normalizedPart(req.body.firstName);
    const surname = normalizedPart(req.body.lastName);
    if (!first || surname === null) return problem(reply, 400, 'INVALID_PROFILE_NAME', 'invalid profile name');
    const last = surname || null;
    const display = last ? first + ' ' + last : first;

    const viewer = await req.resolveUser();
    if (req.authError) return problem(reply, 503, 'SESSION_LOOKUP_FAILED', 'session lookup failed', true);
    if (!viewer) return problem(reply, 401, 'UNAUTHENTICATED', 'authentication required');
    try {
      // Same lock order as login/role changes; a concurrent logout must not authorize a write.
      const result = await app.db.tx(async client => {
        const account = await readSessionAccount(client, viewer.userId, { forUpdate: true });
        const session = await lockLiveSessionById(client, viewer.sessionId);
        if (!account || !session || session.user_id !== account.id) return { status: 401 };
        if (!account.phone_verified || !session.phone_verified) return { status: 403 };
        const same = account.first_name === first && account.last_name === last && account.display_name === display;
        const row = same ? account : await updateUserName(client, account.id, first, last, display);
        return { profileName: profileNameOf(row) };
      });
      if (result.status === 401) return problem(reply, 401, 'UNAUTHENTICATED', 'authentication required');
      if (result.status === 403) return problem(reply, 403, 'PHONE_NOT_VERIFIED', 'a verified phone is required');
      return { userId: viewer.userId, sessionId: viewer.sessionId, profileName: result.profileName };
    } catch {
      return problem(reply, 503, 'PROFILE_SAVE_FAILED', 'profile name not confirmed', true);
    }
  });
}
