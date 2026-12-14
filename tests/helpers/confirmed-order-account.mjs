import assert from 'node:assert/strict';
import { createAuthSessionBootstrap } from '../../public/src/auth_session_bootstrap.js';
import { AUTH_STORAGE_KEY } from '../../public/src/auth_token.js';
import { prepareLocalData, resumeLocalData } from '../../public/src/state.js';

// Each order-seam test starts with its own in-memory Web Storage and server
// stub. Admit its synthetic passenger through GET before exercising the mirror.
export async function confirmOrderAccount() {
  const base = 'https://api.fixture.invalid';
  globalThis.__BD_API_BASE__ = base;
  const user = { userId: 'fixture-passenger', activeRole: 'passenger', sessionId: 'fixture-session', phoneVerified: true };
  localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({ base, userId: user.userId, token: 'fixture-session' }));
  const boot = createAuthSessionBootstrap({
    requestSession: async () => ({ user }),
    prepareConfirmedData: (id, context) => prepareLocalData(id, { ...context, replace: assert.fail }),
    activateConfirmedData: resumeLocalData,
  });
  assert.equal((await boot.reconcile()).state, 'AUTHENTICATED');
}
