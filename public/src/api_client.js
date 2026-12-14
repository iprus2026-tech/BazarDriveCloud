// public/src/api_client.js — BD-API-CLIENT-01 / R12 of #784 (cross-device cutover).
//
// Thin, token-attaching JSON fetch wrapper over the in-repo backend (/server, ADR
// BD-DOCS-041). Product callers use the guarded seam; apiFetch throws before
// making a network call while the backend is OFF.
//
// On a non-2xx it rejects with ApiError carrying the server's UNIFORM problem shape
// ({ error, code, retryable } — see server/src/plugins/error-handler.js). A thrown
// ApiError is caught by the existing data_layer.js loadResource and raises the
// server_error overlay (BD-ERROR-02A) — graceful degradation, no new error plumbing.
// NOTE: today loadResource gates the «Повторить» button on whether the CALLER passes
// `onRetry`, NOT on err.retryable; wiring `retryable` -> a conditional retry is a cutover
// concern (a later epic-#784 PR), not automatic here.
//
// NO Web-Storage access — the token comes from api_config.getSessionToken() (null until R17).

import { getApiBase, getSessionToken, API_VERSION_PREFIX } from './api_config.js';

// A failed API call. `status` is the HTTP status (0 = never sent: disabled / network /
// abort), `code` mirrors the server's machine code, `retryable` whether a retry may help.
export class ApiError extends Error {
  constructor({ status = 0, code = 'UNKNOWN', retryable = false, message, retryAfterSeconds = null } = {}) {
    super(message || code);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
    // A limit refusal's wait (BD-AUTH-HARDEN-01 #824: 429 bodies carry retryAfterSeconds); null otherwise.
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

// Perform a JSON request against `<apiBase>/api/v1<path>`. ALWAYS resolves to the parsed
// JSON body on 2xx, or REJECTS with ApiError (never returns a non-2xx). While the backend
// is OFF this throws BACKEND_DISABLED before any fetch is attempted.
async function apiFetchCore(path, {
  method = 'GET', body, headers, signal, expectedStatus, sessionToken,
} = {}) {
  const base = getApiBase();
  if (!base) {
    throw new ApiError({
      status: 0,
      code: 'BACKEND_DISABLED',
      retryable: false,
      message: 'backend is disabled (no API base configured)',
    });
  }

  // Normalize so a caller passing 'auth/session' (no leading slash) can't yield
  // '/api/v1auth/session'.
  const rel = path.startsWith('/') ? path : '/' + path;
  const url = base + API_VERSION_PREFIX + rel;
  const token = sessionToken === undefined ? getSessionToken(base) : sessionToken;
  const finalHeaders = {
    Accept: 'application/json',
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : null),
    ...(token ? { Authorization: `Bearer ${token}` } : null),
    ...headers,
  };

  let res;
  try {
    res = await fetch(url, {
      method,
      headers: finalHeaders,
      credentials: 'include',
      cache: 'no-store',
      redirect: 'error', // neither send a bearer nor accept an OTP credential across a backend redirect
      signal,
      ...(body !== undefined ? { body: JSON.stringify(body) } : null),
    });
  } catch (err) {
    // An intentional abort (AbortController) is terminal, not a retryable failure — keep it
    // distinct from a genuine network error.
    if (err && err.name === 'AbortError') {
      throw new ApiError({ status: 0, code: 'ABORTED', retryable: false, message: 'request aborted' });
    }
    // Network failure — request never completed.
    throw new ApiError({ status: 0, code: 'NETWORK', retryable: true, message: err && err.message });
  }

  if (!res.ok) {
    // The status (especially a definitive 401) survives loss of the error body.
    const payload = await readBody(res).catch(() => null);
    throw new ApiError({
      status: res.status,
      code: (payload && payload.code) || `HTTP_${res.status}`,
      retryable: !!(payload && payload.retryable),
      message: (payload && payload.error) || `request failed (${res.status})`,
      retryAfterSeconds: payload && Number.isInteger(payload.retryAfterSeconds) && payload.retryAfterSeconds > 0
        ? payload.retryAfterSeconds : null,
    });
  }
  if (expectedStatus !== undefined && res.status !== expectedStatus) {
    throw new ApiError({ status: res.status, code: 'SESSION_PROTOCOL', retryable: true });
  }
  return readBody(res);
}

// Public product requests never accept a caller-supplied bearer override.
// The explicit-token path below is reserved for cleanup of a just-minted,
// never-installed OTP session.
export function apiFetch(path, { method = 'GET', body, headers, signal, expectedStatus } = {}) {
  return apiFetchCore(path, { method, body, headers, signal, expectedStatus });
}

// Parse a JSON body; empty (204) -> null; a non-JSON body is surfaced as { error: <text> }
// rather than throwing, so error mapping above stays robust.
async function readBody(res) {
  const text = await res.text();
  if (!text) return null;
  try { return JSON.parse(text); } catch { return { error: text }; }
}

// Typed session read: GET /api/v1/auth/session -> { user }
// (null when anonymous). The canonical example of how product reads get added later: one
// small helper per resource, all funnelled through apiFetch.
export function getSession({ signal } = {}) {
  return apiFetch('/auth/session', { signal });
}

// Copy only display data. Neither a session read nor a name acknowledgement may
// smuggle account/authority fields into the user store.
export function readProfileName(value) {
  if (!value || !['firstName', 'lastName', 'displayName'].every(key =>
    value[key] === null || typeof value[key] === 'string')) return null;
  return Object.freeze({ firstName: value.firstName, lastName: value.lastName, displayName: value.displayName });
}

export async function putProfileName({ firstName, lastName }, owner) {
  const payload = await apiFetch('/auth/session/profile-name', {
    method: 'PUT', body: { firstName, lastName }, expectedStatus: 200, signal: AbortSignal.timeout(10000),
  });
  const name = readProfileName(payload?.profileName);
  const normalized = value => value.normalize('NFC').trim().replace(/\s+/gu, ' ');
  if (payload?.userId !== owner.userId || payload?.sessionId !== owner.sessionId
      || !name?.firstName || name.firstName !== normalized(firstName)
      || name.lastName !== (normalized(lastName) || null)
      || name.displayName !== [name.firstName, name.lastName].filter(Boolean).join(' ')) {
    throw new ApiError({ code: 'PROFILE_PROTOCOL', retryable: true });
  }
  return name;
}

function validateLogoutSuccess(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)
      || payload.ok !== true) {
    throw new ApiError({ code: 'SESSION_PROTOCOL', retryable: true });
  }
  return payload;
}

export async function logoutSession({ signal } = {}) {
  return validateLogoutSuccess(
    await apiFetch('/auth/logout', { method: 'POST', signal, expectedStatus: 200 }),
  );
}

// B2-B2 R1: revoke a successful OTP session that arrived after its onboarding
// attempt lost UI ownership. The bearer is used only for this bodyless logout;
// it is never installed into the local auth record.
export async function revokeUnacceptedSession(token, { signal } = {}) {
  const sessionToken = typeof token === 'string' ? token.trim() : '';
  if (!sessionToken) {
    throw new ApiError({ code: 'SESSION_PROTOCOL', retryable: false });
  }
  return validateLogoutSuccess(
    await apiFetchCore('/auth/logout', {
      method: 'POST',
      signal,
      expectedStatus: 200,
      sessionToken,
    }),
  );
}

// BD-AUTH-POLICY-01C-1: switch the CURRENT session to one of the account's grants
// (PUT /auth/session/active-role, BD-AUTH-POLICY-01B-B). The server re-checks the grant; a
// malformed or mismatched reply is never read as a confirmed switch. Callers still confirm the
// switch through a session read before granting any UI authority.
export async function putSessionActiveRole(role, { signal } = {}) {
  const payload = await apiFetch('/auth/session/active-role', {
    method: 'PUT', body: { activeRole: role }, signal, expectedStatus: 200,
  });
  const u = payload?.user;
  if (!u || typeof u !== 'object' || Array.isArray(u) || u.activeRole !== role
      || typeof u.userId !== 'string' || !u.userId.trim()
      || !Array.isArray(u.roles) || u.roles.some(r => typeof r !== 'string')) {
    throw new ApiError({ code: 'SESSION_PROTOCOL', retryable: true });
  }
  return Object.freeze({ userId: u.userId, activeRole: u.activeRole, roles: Object.freeze(u.roles.slice()) });
}
