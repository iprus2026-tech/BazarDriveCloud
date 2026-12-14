// BD-AUTH-BOUNDARY-01 — Local storage boundary for user-scoped data.
//
// There is no real backend / auth in this prototype. Multiple "users"
// (guest, passenger, driver, future authenticated identity) all share the
// same browser localStorage. Without a boundary, completed rides, active
// trip state, in-flight chat threads and user-authored posts would leak
// across identities when a profile is reset or a local logout happens.
//
// This module owns the authoritative audit of user-scoped keys and the
// single clear-on-boundary entry point. Once real authentication is in
// place we can revisit this and switch to per-identity scoped storage
// (e.g. `bazardrive.<userId>.ride_history.v1`) instead of wiping on
// boundary crossings — until then, the safer default is to drop the
// state.
//
// Audited keys (writers live in their owning module; only `clearXxx`
// helpers are imported here so this file does not have to know each
// storage layout):
//
//   bazardrive.auth.v1              → auth_token.js (clearAuth() — the bearer-token session, R17)
//   bazardrive.profile_name_draft.v1 → state.js, tab-only manual retry for the same server/account;
//                                      stale generations are removed even on delayed logout delivery.
//   bazardrive.local_data_owner.v1 → shared data ownership/generation, not a credential;
//                                    full reset replaces it with an ownerless generation.
//
// Not cleared here, documented: bazardrive.auth.confirmed.v1 → auth_token.js — the ownerVersion
// of the last server-confirmed auth record (new-tab continuity). A pointer only: no token, no
// identity; a later login writes a new ownerVersion that a stale pointer cannot match.
//
//   bazardrive.ride_history.v1      → ride_history.js
//   bazardrive.favorite_routes.v1   → favorite_routes.js (clearFavoriteRoutes()
//                                     also clears
//                                     bazardrive.favorite_route_notice.v1)
//   bazardrive.active_ride.v1       → ride_state.js
//   bazardrive.chat.v1              → screens/chat.js (also written by
//                                     screens/active_ride.js) and
//                                     daily_communication_store.js under
//                                     __daily_communication_threads__
//   bazardrive.responses.v1         → screens/respond.js, screens/chat.js, response_store.js (#1188 order-edit reconcile)
//   bazardrive.respond.v1           → screens/respond.js
//   bazardrive.trip_confirmation.v1 → screens/trip_confirmation.js,
//                                     screens/chat.js
//   bazardrive.driver_handoff_snapshot.v1
//                                   → screens/driver_handoff_snapshot.js
//                                     (driver-side confirmed handoff
//                                     pin written by trip_confirmation
//                                     before /active-ride?role=driver)
//   bazardrive.draft.v2             → screens/composer.js (may contain
//                                     trip post draft: from/to/when/price)
//   bazardrive.repeat_route.v1      → repeat_route.js (one-time prefill of a
//                                     prior ride's route into the composer)
//   bazardrive.route_draft.v1       → screens/route_picker.js (passenger
//                                     pickup/dropoff draft for /route-picker)
//   bazardrive.order_form.v1        → screens/order_map_draft.js (BD-MAP-05
//                                     pending OrderMapDraft form: mode,
//                                     date, time, price, comment, fingerprint)
//   bazardrive.ride_orders.v1       → mock_api.js (BD-MAP-05 locally
//                                     published mock passenger orders)
//   bazardrive.driver_receipts.v1   → mock_api.js (BD-RIDE-HISTORY-D-01
//                                     canonical driver completed-ride
//                                     receipts read by history / payouts /
//                                     the /receipt screen)
//   bazardrive.driver_offers.v1     → driver_offer_store.js
//                                     (BD-ORDER-DETAIL-01D-1 local
//                                     DriverOffer store: status 'sent' or
//                                     'withdrawn', keyed by orderId +
//                                     driverId). clearDriverOfferStore() also
//                                     clears bazardrive.order_overlay.v1 (the
//                                     Order Detail 01D-2A passenger-selection
//                                     overlay).
//   bazardrive.myposts.v1           → mock_api.js
//   bazardrive.inbox_read.v1        → mock_api.js (ids of opened Inbox items)
//   profileTripDemo                 → passenger Profile demo override
//
// Intentionally NOT cleared (not user-scoped):
//   bazardrive.user.v1     — owned by state.js; handled by user.reset()
//                            from the calling auth flow.
//   bazardrive.posts.v1    — global mock feed cache shared by all local
//                            identities; clearing it would also drop
//                            seeded sample posts.
//   bazardrive.map_prefs.v1 — device-level map preferences, identity
//                             agnostic.
//   bazardrive.theme.v1     — device-level colour theme (theme.js),
//                             identity agnostic.
//
// Intentionally NOT cleared (dev/test artefacts, not user data):
//   bazardrive.debug.publish — dev-only publish debug-trail toggle
//                              (screens/order_map_draft.js), opt-in via
//                              localStorage; never carries user data.
//   bazardrive.smoke_role.v1 — per-tab role test override in sessionStorage
//                              (smoke_role.js); ephemeral, not localStorage.
//
// Reset by the auth flow, not by this function (per-tab sessionStorage):
//   bazardrive.tg_init_data.v1 — the raw Telegram Mini App initData of this tab
//                                (telegram_launch.js, BD-TG-MINIAPP-01 #1126); removed
//                                by resetLocalSession() → clearTelegramInitData() on
//                                every logout / local reset; never in localStorage.

import { clearRideHistory } from './ride_history.js';
import { clearFavoriteRoutes } from './favorite_routes.js';
import { clearActiveRideStore } from './ride_state.js';
import {
  clearChatStore,
  clearChatResponses,
  clearTripConfirmationMap,
} from './screens/chat.js';
import { clearDailyCommunicationStore } from './daily_communication_store.js';
import { clearRespondStore } from './screens/respond.js';
import { clearDriverHandoffSnapshotStore } from './screens/driver_handoff_snapshot.js';
import { clearComposerDraft } from './screens/composer.js';
import { clearRepeatRouteDraft } from './repeat_route.js';
import { clearRouteDraftStore } from './screens/route_picker.js';
import { clearOrderFormDraftStore } from './screens/order_map_draft.js';
import {
  clearMyPostsStore,
  clearInboxReadStore,
  clearRideOrdersStore,
  clearDriverReceiptsStore,
} from './mock_api.js';
import { clearDriverOfferStore } from './driver_offer_store.js';
import { clearAuth, AUTH_CLEAR_FOREIGN } from './auth_token.js';
export { AUTH_CLEAR_FOREIGN };

const TRIP_DEMO_KEY = 'profileTripDemo';

function clearTripDemoMode() {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(TRIP_DEMO_KEY);
  } catch {
    // storage unavailable — fail soft.
  }
}

// Clears every user-scoped local storage artefact in one call. Each
// underlying clearXxx() helper is independently fail-soft (try/catch on
// localStorage access); a confirmed replacement verifies the result before
// admitting another owner to the shared slot.
export function clearUserScopedStorage({ expectedAuth, verifyLogout = false } = {}) {
  // Credential removal is the gate for the whole detach boundary. If the
  // bearer cannot be proven gone, preserve the rest of the account cache and
  // let the caller stay fail-closed instead of pretending logout succeeded.
  const authClear = clearAuth({ expected: expectedAuth, verifyLogout });
  if (authClear === false) return false;
  // A replacement tab owns the origin-wide actor. Preserve all of its shared
  // account-scoped caches instead of letting this stale tab wipe them.
  if (authClear === AUTH_CLEAR_FOREIGN) return AUTH_CLEAR_FOREIGN;
  return clearUserScopedCachesPreservingAuth();
}

// Explicit OTP account takeover reuses the ordinary cache boundary without
// removing the shared credential before this tab installs its verified actor.
export function clearUserScopedCachesPreservingAuth() {
  clearRideHistory();
  clearFavoriteRoutes();
  clearActiveRideStore();
  clearChatStore();
  clearDailyCommunicationStore();
  clearChatResponses();
  clearTripConfirmationMap();
  clearRespondStore();
  clearDriverHandoffSnapshotStore();
  clearComposerDraft();
  clearRepeatRouteDraft();
  clearRouteDraftStore();
  clearOrderFormDraftStore();
  clearRideOrdersStore();
  clearDriverReceiptsStore();
  clearMyPostsStore();
  clearInboxReadStore();
  clearDriverOfferStore();
  clearTripDemoMode();
  return true;
}

// Individual legacy clearers are fail-soft. Before relabelling a shared slot
// for a confirmed replacement, verify the disk itself, not just their return.
// Map/list stores may deliberately persist an empty envelope instead of null.
export function verifyClearedAccountStores() {
  const contents = [
    localStorage.getItem('bazardrive.ride_history.v1'), localStorage.getItem('bazardrive.favorite_routes.v1'),
    localStorage.getItem('bazardrive.favorite_route_notice.v1'), localStorage.getItem('bazardrive.active_ride.v1'),
    localStorage.getItem('bazardrive.chat.v1'), localStorage.getItem('bazardrive.responses.v1'),
    localStorage.getItem('bazardrive.trip_confirmation.v1'), localStorage.getItem('bazardrive.driver_handoff_snapshot.v1'),
    localStorage.getItem('bazardrive.respond.v1'), localStorage.getItem('bazardrive.draft.v2'),
    localStorage.getItem('bazardrive.repeat_route.v1'), localStorage.getItem('bazardrive.route_draft.v1'),
    localStorage.getItem('bazardrive.order_form.v1'), localStorage.getItem('bazardrive.ride_orders.v1'),
    localStorage.getItem('bazardrive.driver_receipts.v1'), localStorage.getItem('bazardrive.driver_offers.v1'),
    localStorage.getItem('bazardrive.order_overlay.v1'), localStorage.getItem('bazardrive.myposts.v1'),
    localStorage.getItem('bazardrive.inbox_read.v1'), localStorage.getItem(TRIP_DEMO_KEY),
  ];
  if (!contents.every(raw => raw === null || raw === '' || raw === '{}' || raw === '[]')) {
    throw new Error('Previous local account has not been cleared');
  }
}
