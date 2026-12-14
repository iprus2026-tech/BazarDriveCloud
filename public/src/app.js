// BD-TG-MINIAPP-01 M1 (#1126) — MUST stay the first import: it captures the Telegram launch
// params from the hash before router.js is evaluated and before start() reads location.hash.
import './telegram_launch.js';
import { register, start, go, setPendingAction, consumePendingAction, setAdmissionGuard, isCurrentDevDocsRoute, setScreenChromeMount, getRenderedRoute, onRouteRendered } from './router.js';
import { getTelegramLaunch } from './telegram_launch.js';
import { applyTheme } from './theme.js';
import { initTelegramBridge } from './telegram_bridge.js';
import { isDriverMode } from './ride_actions.js';
import {
  user, projectSessionName, clearNameDraft, hideRetainedLocalData,
  prepareLocalData, resumeLocalData, discardRetiredNameDraft, localDataAvailable,
} from './state.js';
import { initSwUpdate } from './sw-update.js';
import { initFavoriteRoutes } from './favorite_routes.js';
import { initGlobalErrorOverlay } from './app_error_overlay.js';
import { initAppConnectionStatus } from './app_connection_status.js';
import { getSmokeRole, resolveRole, clearSmokeRole } from './smoke_role.js';
import { getSessionToken, isBackendEnabled } from './api_config.js';
import { createAuthSessionBootstrap, sessionRouteAdmission } from './auth_session_bootstrap.js';
import {
  AUTH_STORAGE_KEY, CONFIRMED_KEY, getAuthToken, getAuthUserId, isAuthTabRejected, adoptConfirmedAuth, authOwnerAfterStorageEvent,
  DATA_OWNER_KEY,
} from './auth_token.js';
import { setLocalLogoutObserver, resetLocalSession, recoverLocalLogout, replaceLocalAccountData, AUTH_CLEAR_FOREIGN } from './mock_auth.js';
import { createAuthLogout } from './auth_logout.js';
import { putSessionActiveRole } from './api_client.js';
import { roleCorrectedRoute } from './role_gate.js';
import { mountDriverRideReturn } from './driver_ride_return.js';

import welcome    from './screens/welcome.js';
import feed       from './screens/feed.js';
import map        from './screens/map.js';
import locationPermission from './screens/location_permission.js';
import routePicker from './screens/route_picker.js';
import routePreview from './screens/route_preview.js';
import orderMapDraft from './screens/order_map_draft.js';
import rules      from './screens/rules.js';
import profile    from './screens/profile.js';
import onboarding from './screens/onboarding.js';
import composer   from './screens/composer.js';
import respond    from './screens/respond.js';
import chat       from './screens/chat.js';
import activeRide from './screens/active_ride.js';
import responses  from './screens/responses.js';
import tripConfirmation from './screens/trip_confirmation.js';
import postDetail from './screens/post_detail.js';
import inbox      from './screens/inbox.js';
import dailyCommunication from './screens/daily_communication.js';
import driverMap  from './screens/driver_map.js';
import tripReceipt from './screens/trip_receipt.js';
import orderDetail from './screens/order_detail.js';
import settings    from './screens/settings.js';
import opsScreens  from './screens/ops_screens.js';

// BD-THEME-01 — paint the stored device theme before the first screen mounts.
applyTheme();

register('/welcome',     welcome);
register('/feed',        feed);
register('/map',         map);
register('/location-permission', locationPermission);
register('/driver-map',  driverMap);
register('/route-picker', routePicker);
register('/route-preview', routePreview);
register('/order-map-draft', orderMapDraft);
register('/rules',       rules);
register('/profile', context => profile(context, {
  logout: options => authLogout.logout(options),
  switchRole: (role, options) => switchProfileRole(context, role, options),
  syncRole: () => syncProfileRole(context),
}));
let onboardingHandoffOwner = null;
// BD-AUTH-POLICY-01C-2 — the profile whose server role switch is in flight (see switchProfileRole).
let profileSwitchOwner = null;
let pendingRecoveryTransfer = false;
register('/onboarding', (context) => {
  const recoveredLogin = pendingRecoveryTransfer
    ? bootSession.rebindRecoveryOwner(() => context.isCurrent())
    : null;
  pendingRecoveryTransfer = false;
  if (recoveredLogin) {
    onboardingHandoffOwner = context;
  } else if (bootSession.getSnapshot().state === 'AUTHENTICATED'
      && user.get().onboarded !== true
      && !bootSession.hasUncommittedLogin()
      && bootSession.retainAuthenticatedCleanupOwner(() => context.isCurrent())) {
    // Reload loses the volatile handoff, but the authenticated incomplete actor
    // still needs an explicit Back/Guest cleanup owner. With the switch transport the
    // onboarding screen can also resume it through the server (#1177, resumableLogin).
    onboardingHandoffOwner = context;
  }
  return onboarding(context, {
  beginLogin(options) {
    onboardingHandoffOwner = context;
    // BD-AUTH-POLICY-01C-1 (K4): the server-side active-role switch transport for a granted but
    // inactive chosen role, and for adoptRole() below. The bootstrap itself stays transport-free.
    return bootSession.beginLogin({ ...options, switchRole: role => putSessionActiveRole(role) });
  },
  resumeLogin: () => bootSession.resumeLogin(),
  currentUser: () => bootSession.getSnapshot().user,
  rejectCurrentSession(credential, keepEditor) {
    // The operation owns the credential verdict even after its form is gone.
    // Only the still-mounted caller owns the inline OTP transition.
    const previous = onboardingHandoffOwner;
    onboardingHandoffOwner = keepEditor && context.isCurrent() ? context : null;
    if (bootSession.rejectCurrentSession(credential)) return true;
    onboardingHandoffOwner = previous;
    return false;
  },
  adoptRole: role => bootSession.adoptRole(role),
  roleConfirmed: role => bootSession.roleConfirmed(role),
  passengerConfirmed: () => bootSession.passengerConfirmed(),
  finishLogin: () => bootSession.finishLogin(),
  markLoginStale: () => bootSession.markLoginStale(),
  detach(options) {
    onboardingHandoffOwner = context;
    return onboardingDetach.logout(options);
  },
  hasUncommittedLogin: () => bootSession.hasUncommittedLogin(),
  resumableLogin: () => bootSession.resumableLogin(),
  recoveredLogin,
  });
});
// BD-AUTH-POLICY-01C-2 — the profile role switch (backend-ON). The server decides: PUT the active
// role, then re-read the session. Only a session read that shows the new role for the same account
// changes the local role (and clears the per-tab smokeRole), and this function then re-renders the
// profile itself. While it runs, the snapshot listener leaves the profile mounted, so a refusal
// stays on the screen that asked. 403 ROLE_NOT_GRANTED reaches the profile, which opens the
// driver application. A session that no longer confirms this account hands over to admission.
// #1140: `landing` picks where a confirmed switch goes — '/profile' (default) or '/feed' (the
// driver's «Перейти в режим пассажира»). Anything else falls back to '/profile'.
async function switchProfileRole(context, role, { landing = '/profile' } = {}) {
  const before = bootSession.getSnapshot();
  if (!isBackendEnabled() || profileSwitchOwner || !context.isCurrent() || bootSession.hasUncommittedLogin()
      || before.state !== 'AUTHENTICATED' || !before.user) return { ok: false, code: 'AUTH_STALE' };
  const userId = before.user.userId;
  profileSwitchOwner = context;
  let outcome;
  try {
    outcome = await runProfileRoleSwitch(role, userId);
  } finally {
    profileSwitchOwner = null;
  }
  if (outcome.ok) {
    clearSmokeRole();
    user.set({ role });
    if (context.isCurrent()) go(landing === '/feed' ? '/feed' : '/profile');
  } else if (outcome.handover && context.isCurrent()) {
    go((location.hash || '#/welcome').slice(1));
  }
  return { ok: outcome.ok, code: outcome.code };
}

// #1086 — the profile adopts the server's active role on mount (backend-ON). The local role is a
// cache of the session's role: another tab, a revoke or a switch elsewhere can move the session, and
// a role-gate refusal then sent the user to a profile that offered the wrong switch. The session is
// re-read with the profile kept mounted (as in switchProfileRole). A session that no longer confirms
// this account hands over to admission. A failed read changes nothing.
async function syncProfileRole(context) {
  const before = bootSession.getSnapshot();
  if (!isBackendEnabled() || profileSwitchOwner || !context.isCurrent() || bootSession.hasUncommittedLogin()
      || before.state !== 'AUTHENTICATED' || !before.user) return { ok: false, code: 'AUTH_STALE' };
  const userId = before.user.userId;
  profileSwitchOwner = context;
  let snapshot;
  const oldName = user.get().displayName;
  try {
    snapshot = await bootSession.reconcile();
  } finally {
    profileSwitchOwner = null;
  }
  if (!context.isCurrent()) return { ok: false, code: 'AUTH_STALE' };
  if (snapshot.state === 'SESSION_UNKNOWN' || snapshot.state === 'SESSION_RECONCILING') {
    return { ok: false, code: snapshot.error?.code || 'SESSION_UNKNOWN' };
  }
  if (snapshot.state !== 'AUTHENTICATED' || snapshot.user?.userId !== userId) {
    go((location.hash || '#/welcome').slice(1));
    return { ok: false, code: 'SESSION_CHANGED' };
  }
  const role = snapshot.user.activeRole;
  if (role !== 'passenger' && role !== 'driver') return { ok: true, changed: false };
  // The persisted role and the per-tab override are checked separately: a matching override must
  // not hide a stale persisted role (other tabs and the next visit read user.v1).
  const override = getSmokeRole();
  const shown = override || user.get().role;
  const nameChanged = oldName !== user.get().displayName;
  if (user.get().role === role && (!override || override === role)) {
    if (nameChanged) go((location.hash || '#/profile').slice(1));
    return { ok: true, changed: nameChanged };
  }
  clearSmokeRole();
  user.set({ role });
  if (shown !== role || nameChanged) go('/profile');
  return { ok: true, changed: true };
}

async function runProfileRoleSwitch(role, userId) {
  let reply;
  try {
    reply = await putSessionActiveRole(role);
  } catch (err) {
    if (err?.status === 401) {
      await bootSession.reconcile();
      return { ok: false, code: 'UNAUTHENTICATED', handover: true };
    }
    const code = ['ROLE_NOT_GRANTED', 'PHONE_NOT_VERIFIED', 'NETWORK'].includes(err?.code) ? err.code : 'ROLE_SWITCH_FAILED';
    return { ok: false, code };
  }
  if (reply.userId !== userId) {
    // The bearer no longer represents the account on screen: re-read it and let admission decide.
    await bootSession.reconcile();
    return { ok: false, code: 'ROLE_SWITCH_FAILED', handover: true };
  }
  const snapshot = await bootSession.reconcile();
  if (snapshot.state !== 'AUTHENTICATED' || snapshot.user?.userId !== userId) {
    return { ok: false, code: 'ROLE_SWITCH_FAILED', handover: true };
  }
  if (snapshot.user.activeRole !== role) return { ok: false, code: 'ROLE_SWITCH_FAILED' };
  return { ok: true, code: null };
}

register('/new',         composer);
register('/respond',     respond);
register('/chat',        chat);
register('/active-ride', activeRide);
register('/responses',   responses);
register('/trip-confirmation', tripConfirmation);
register('/post',        postDetail);
register('/inbox',       inbox);
// BD-DAILY-COMM-01 — operational daily communication hub. UI/store slice only:
// no ride/order status mutation, no backend runtime.
register('/daily-communication', dailyCommunication);
register('/receipt',     tripReceipt);
// BD-ORDER-DETAIL-01C — /order is the exact-registration anchor; the
// router resolves /order/<id> (any id) to this loader and the screen
// reads the id off location.hash itself.
register('/order',       orderDetail);
// BD-SETTINGS-01 — passenger #pfp-settings-btn + driver #pf2-gear open this.
register('/settings', context => settings(context, { logout: options => authLogout.logout(options) }));
// BD-OPS-03 — ScreenOps dev/docs dashboard. Intentionally NOT in the tabbar
// (no #tabbar button); reached by typing /ops/screens or from the docs manual.
register('/ops/screens', opsScreens);

export function requireOnboarding(after) {
  if (user.get().onboarded) {
    after?.();
    return;
  }
  setPendingAction(after ?? null);
  go('/onboarding');
}

function getMapEntryRoute() {
  // A retained smoke preview cannot turn anonymous Guest navigation into driver mode.
  if (bootSession.getSnapshot().state === 'ANONYMOUS' && user.get().role === 'guest') return '/map';
  // BD-SMOKE-ROLE-01 — honour the per-tab role override so a passenger tab's
  // Карта tab opens /map, not the driver surface, even when the shared user
  // is a driver.
  return resolveRole(user.get()) === 'driver' ? '/driver-map' : '/map';
}

function getCreateEntryRoute() {
  if (bootSession.getSnapshot().state === 'ANONYMOUS' && user.get().role === 'guest') return '/new';
  const role = resolveRole(user.get());
  if (role === 'driver') return '/driver-map';
  // BD-SMOKE-ROLE-01 — a passenger smoke tab's persisted role may be driver,
  // so the composer can't infer passenger intent from user.get(). Carry the
  // intent in the route. Real passengers keep '/new' so an in-progress draft
  // type is not overridden by the ?type= intent.
  if (getSmokeRole() === 'passenger') return '/new?type=passenger_request';
  return '/new';
}

document.getElementById('tabbar').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-route]');
  if (!btn?.dataset.route) return;
  if (btn.dataset.route === '/map') {
    go(getMapEntryRoute());
    return;
  }
  go(btn.dataset.route);
});

document.getElementById('fab').addEventListener('click', () => {
  requireOnboarding(() => go(getCreateEntryRoute()));
});

// One controller owns both boot and post-verify reconciliation.
// Rejected or mismatching candidate/bound ownership invalidates only this tab's
// projection. A matching candidate still waits for server-confirmed admission.
// A fresh tab (a phone relaunch) first takes back a server-confirmed session as a candidate, so
// its profile projection is kept; the session read below still has to confirm it, and a refusal
// resets the projection through onRejectedSession. Without such a record nothing changes.
hideRetainedLocalData();
if (isBackendEnabled() && isAuthTabRejected()) adoptConfirmedAuth();
if (isBackendEnabled() && isAuthTabRejected()
    && user.get().role !== 'guest') user.resetCacheOnly();
const bootSession = createAuthSessionBootstrap({
  // #1177 — lets a reload-reconstructed onboarding owner be confirmed again through the server.
  switchActiveRole: role => putSessionActiveRole(role),
  suspendRetainedData: hideRetainedLocalData,
  prepareConfirmedData: (id, { login }) => prepareLocalData(id, { login, replace(accountSwitch) {
    replaceLocalAccountData();
    if (accountSwitch) consumePendingAction();
  } }),
  activateConfirmedData: resumeLocalData,
  dataAvailable: localDataAvailable,
  recoverLogout: recoverLocalLogout,
  onRejectedSession: () => {
    if (!hideRetainedLocalData() && user.get().role !== 'guest') user.resetCacheOnly();
  },
});
const authLogout = createAuthLogout({
  beginLogout: () => bootSession.beginExplicitLogout(),
  onLocalFailure: lease => bootSession.failExplicitLogout(lease),
});
const onboardingDetach = createAuthLogout({
  retainFailures: true,
  beginLogout: auth => bootSession.beginOnboardingDetach(auth),
  onLocalFailure: lease => bootSession.failExplicitLogout(lease),
  localLogout({ expectedAuth, isCurrent, navigate, controller, intent }) {
    if (!isCurrent()) return false;
    const result = resetLocalSession({ allowForeignDetach: true, expectedAuth });
    if (result === false || !bootSession.commitOnboardingDetach(controller)) return false;
    // Safety cleanup survives disposal. Projection, pending intent and routing do not.
    if (!navigate()) return true;
    if (intent === 'guest') {
      if (result === AUTH_CLEAR_FOREIGN) user.setCacheOnly({ welcomeSeen: true, role: 'guest' });
      else user.set({ welcomeSeen: true, role: 'guest' });
      consumePendingAction();
      go('/feed');
    } else go('/welcome');
    return true;
  },
});
setLocalLogoutObserver(() => !isBackendEnabled()
  || bootSession.adoptAnonymousAfterExternalLogout());
window.addEventListener('storage', (event) => {
  if (![AUTH_STORAGE_KEY, CONFIRMED_KEY, DATA_OWNER_KEY, null].includes(event.key)) return;
  if (event.storageArea && event.storageArea !== localStorage) return;
  discardRetiredNameDraft();
  if (event.key === DATA_OWNER_KEY) {
    if (!localDataAvailable() && !getSessionToken()) {
      onboardingHandoffOwner = null;
      void bootSession.reconcile();
    }
    return;
  }
  const nextOwner = authOwnerAfterStorageEvent(event);
  if (nextOwner !== undefined) clearNameDraft({ exceptUserId: nextOwner });
  if (event.key === CONFIRMED_KEY || (event.key === null && nextOwner !== null)) return;
  // Legacy tabs keep their actor pin; rejected-tab logins also pin the opaque
  // write version. Even same-actor replacement must not adopt another write.
  if ((!getAuthToken() || !getAuthUserId())
      && !(isAuthTabRejected() && user.get().role === 'guest') && !hideRetainedLocalData()) user.resetCacheOnly();
  // A verified wizard may keep its own draft mounted during reconciliation,
  // but must not keep showing it after another tab removes/replaces the actor.
  const before = bootSession.getSnapshot();
  if ((before.state === 'AUTHENTICATED' && before.user.userId !== getAuthUserId())
      || (bootSession.hasUncommittedLogin() && !getAuthUserId())) {
    onboardingHandoffOwner = null;
  }
  void bootSession.reconcile();
});
setScreenChromeMount(mountDriverRideReturn);
let routerStarted = false;
setAdmissionGuard(
  (path, policy) => {
    const snapshot = bootSession.getSnapshot();
    const admission = sessionRouteAdmission(snapshot, path, policy);
    const authenticatedIncomplete = snapshot.state === 'AUTHENTICATED'
      && user.get().onboarded !== true;
    if ((bootSession.hasUncommittedLogin() || authenticatedIncomplete)
        && path !== '/onboarding') return '/onboarding';
    // #1183 — with a real session `?role=` on the ride, confirmation and profile screens must
    // agree with the account's active role (the server's, from the session read). Backend OFF
    // never reaches this: its snapshot is LOCAL_DEMO_BOOT, and `?role=` stays the single-device
    // demo's view switch there.
    if (admission && typeof admission !== 'string' && snapshot.state === 'AUTHENTICATED') {
      const corrected = roleCorrectedRoute((location.hash || '').slice(1), snapshot.user?.activeRole);
      if (corrected) {
        // Replace the mistyped entry instead of stacking the corrected one on top of it:
        // otherwise browser Back lands on the uncorrected URL and is bounced forward again.
        // A throwing replaceState falls back to the router's ordinary navigation.
        try {
          history.replaceState(null, '', `${location.pathname}${location.search}#${corrected}`);
        } catch { /* the router's go() below still navigates */ }
        return corrected;
      }
    }
    return admission;
  },
  () => showBootSession(bootSession.getSnapshot()),
);

function showBootSession(snapshot) {
  const unknown = snapshot.state === 'SESSION_UNKNOWN';
  const recovered = snapshot.state === 'AUTHENTICATED' && bootSession.recoveryConfirmed();
  const view = document.createElement('section');
  view.className = 'screen screen--ob';
  view.dataset.authBootState = snapshot.state;
  const content = document.createElement('div');
  content.className = 'ob-state';
  content.dataset.obStep = unknown ? 'error' : 'loading';
  const message = document.createElement('p');
  message.className = unknown ? 'ob-retry-state__title' : 'ob-loading-message';
  message.setAttribute('role', 'status');
  message.setAttribute('aria-live', 'polite');
  message.textContent = snapshot.error?.code === 'LOCAL_DATA_BACKEND_REQUIRED'
    ? 'Данные аккаунта сохранены. Для доступа подключите его сервер и повторите проверку.'
    : snapshot.error?.code === 'LOCAL_DATA_ORIGIN_UNKNOWN'
    ? 'Прежний сервер профиля неизвестен. Локальные данные сохранены и скрыты. Можно выйти и очистить их на этом устройстве.'
    : recovered ? 'Вход подтверждён. Можно продолжить.'
    : unknown ? (snapshot.error?.code === 'AUTH_STORAGE_FAILED'
      && [authLogout, onboardingDetach].some(c => c.getSnapshot().phase === 'local-error')
      ? 'Не удалось завершить выход на устройстве' : 'Не удалось проверить вход') : 'Проверяем вход…';
  content.appendChild(message);
  if (unknown) {
    const retry = document.createElement('button');
    retry.id = 'auth-boot-retry';
    retry.type = 'button';
    retry.className = 'bd-btn primary';
    retry.textContent = 'Повторить';
    retry.addEventListener('click', () => {
      if (authLogout.getSnapshot().phase === 'local-error') void authLogout.logout();
      else if (['error', 'local-error'].includes(onboardingDetach.getSnapshot().phase)) {
        void onboardingDetach.logout({ isCurrent: () => false });
      }
      else void bootSession.reconcile();
    });
    content.appendChild(retry);
    if (snapshot.error?.code === 'LOCAL_DATA_ORIGIN_UNKNOWN') {
      const logout = document.createElement('button');
      logout.id = 'auth-discard-legacy';
      logout.className = 'bd-btn';
      logout.textContent = 'Выйти и удалить локальные данные';
      logout.addEventListener('click', async () => {
        if (!window.confirm('Удалить сохранённые на этом устройстве профиль и черновики?')) return;
        logout.disabled = true;
        const result = await authLogout.logout();
        if (!result.ok && view.isConnected) {
          message.textContent = 'Выход не подтверждён. Локальные данные остаются закрыты.';
          logout.disabled = false;
        }
      });
      content.appendChild(logout);
    }
  }
  if (recovered) {
    const proceed = document.createElement('button');
    proceed.id = 'auth-boot-continue';
    proceed.type = 'button';
    proceed.className = 'bd-btn primary';
    proceed.textContent = 'Продолжить';
    proceed.addEventListener('click', () => {
      const incomplete = user.get().onboarded !== true;
      const projection = bootSession.recoveryProjection();
      if (!projection) {
        void bootSession.reconcile();
        return;
      }
      if (incomplete) {
        // Retain recovery ownership until onboarding commits or abandons.
        user.set({
          welcomeSeen: true,
          onboarded: false,
          role: projection.user.activeRole,
          phoneVerified: projection.user.phoneVerified,
          ...(projection.phone ? { phone: projection.phone } : null),
        });
        pendingRecoveryTransfer = true;
        go('/onboarding');
        return;
      }
      if (!bootSession.finishRecovery(({ user: recoveredUser, phone }) => {
        user.set({
          role: recoveredUser.activeRole,
          phoneVerified: recoveredUser.phoneVerified,
          ...(phone ? { phone } : null),
        });
      })) {
        void bootSession.reconcile();
        return;
      }
      go((location.hash || '#/welcome').slice(1));
    });
    content.appendChild(proceed);
  }
  view.appendChild(content);
  document.getElementById('tabbar').hidden = true;
  document.getElementById('fab').hidden = true;
  const shell = document.getElementById('shell');
  shell.classList.toggle('no-chrome', true);
  shell.classList.toggle('has-tabbar', false);
  shell.classList.toggle('has-fab', false);
  document.getElementById('app').replaceChildren(view);
}

function startRouterOnce() {
  if (routerStarted) return;
  routerStarted = true;
  window.removeEventListener('hashchange', onBootHashChange);
  start();
  // BD-TG-MINIAPP-01 M2 (#1126) — once, after the router has started. Inert unless M1
  // captured a Telegram launch and a Telegram transport exists.
  initTelegramBridge({
    launch: getTelegramLaunch(),
    getRenderedRoute,
    onRouteRendered,
    go,
    roleRoot: () => (isDriverMode(user.get()) ? '/driver-map' : '/feed'),
  });
}

function onBootHashChange() {
  if (isCurrentDevDocsRoute()) startRouterOnce();
}

// Until routing starts, a direct hash navigation can still reach dev/docs.
window.addEventListener('hashchange', onBootHashChange);
bootSession.subscribe((snapshot) => {
  if (snapshot.state === 'AUTHENTICATED') projectSessionName(snapshot.user, snapshot.user.profileName);
  if (snapshot.error?.code === 'LOCAL_DATA_ORIGIN_UNKNOWN') {
    onboardingHandoffOwner = null; // offer an explicit choice, not another OTP or an implicit Back/reset
    showBootSession(snapshot);
    return;
  }
  // Keep the current OTP/profile draft mounted while its owner awaits handoff.
  // A later route generation cannot suppress the normal boot/admission UI.
  if (onboardingHandoffOwner?.isCurrent()) return;
  // The profile can settle a role switch while it owns a credential, but may
  // not keep protected DOM mounted across a terminal session rejection.
  if (profileSwitchOwner?.isCurrent() && getSessionToken()) return;
  if (isCurrentDevDocsRoute()) {
    // Reconciliation continues, without replacing or remounting dev/docs.
    startRouterOnce();
  } else if (snapshot.state === 'AUTHENTICATED' && bootSession.isLoginDetached()) {
    // App-level retry confirms identity only. The disposed onboarding cannot
    // resume navigation; the user explicitly chooses a new route entry.
    showBootSession(snapshot);
  } else if (routerStarted) {
    // Resume a route blocked after leaving dev/docs. The router owns admission,
    // disposal, and the blocked UI callback; start() is never called again.
    go((location.hash || '#/welcome').slice(1));
  } else if (['LOCAL_DEMO_BOOT', 'ANONYMOUS', 'AUTHENTICATED'].includes(snapshot.state)) {
    startRouterOnce();
  } else {
    showBootSession(snapshot);
  }
});
void bootSession.reconcile();
initSwUpdate();
initFavoriteRoutes();
// BD-ERROR-01A — app-shell singleton error/offline overlay. Not a route:
// it mounts above #app and is driven via window.BD.GlobalError.
initGlobalErrorOverlay();
// BD-ERROR-01B — wire browser online/offline events to the overlay. Must run
// after initGlobalErrorOverlay() so window.BD.GlobalError already exists.
initAppConnectionStatus();
