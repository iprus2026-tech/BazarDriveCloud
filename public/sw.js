// v370 (BD-AUTH-SESSION-01-829-A2 R6): make versioned auth records tab-owned and clear prior account caches before explicit foreign-detach re-login.
// v369 (BD-AUTH-SESSION-01-829-A2 R5): bind rejected-tab fresh login to an opaque per-write owner version and commit that ownership only after server-confirmed handoff.
// v368 (BD-AUTH-SESSION-01-829-A2 R4): persist rejected tab detachment across reload and stop race-prone shared credential deletion.
// v367 (BD-AUTH-SESSION-01-829-A2 R3): retain tab-local rejection across reload, retry bearer removal, and preserve same-user replacement credentials.
// v366 (BD-AUTH-SESSION-01-829-A2): rejected server session clears the owned bearer and tab-local authenticated projection.
// v365 (BD-POST-BACKEND-CONTACT-TRUTH-01A): hide canonical order contacts without a supplied phone.
// v364 (BD-FEED-BACKEND-AUTHOR-LABEL-01A): derive ride-order author labels from current ownership.
// v362 (BD-PASSENGER-AUTHORITY-04B-B-R21): preserve same-actor profiles and verify failed-auth-write cleanup.
// v361 (BD-PASSENGER-AUTHORITY-04B-B-R20A): precache sync after auth storage-key/static-gate alignment.
// v360 (BD-PASSENGER-AUTHORITY-04B-B-R20): retain verified roleless identity and reconcile cross-tab auth storage changes before shared-cache exposure.
// v359 (BD-PASSENGER-AUTHORITY-04B-B-R19): retain rollback cleanup ownership, recreate reload cleanup ownership, and stop foreign replacement writes.
// v358 (BD-PASSENGER-AUTHORITY-04B-B-R18C): pin the initial boot actor once so retry cannot rebind after cross-tab replacement.
// v357 (BD-PASSENGER-AUTHORITY-04B-B-R18B): keep foreign Guest state tab-local and transfer recovered authority into onboarding.
// v356 (BD-PASSENGER-AUTHORITY-04B-B-R18A): pin anonymous boot tabs and support explicit recovered-handoff UI transfer.
// v355 (BD-PASSENGER-AUTHORITY-04B-B-R17): preserve foreign-tab credentials and pin the initial boot actor before reconciliation.
// v354 (BD-PASSENGER-AUTHORITY-04B-B-R16): retain handoff ownership when terminal reconciliation cannot remove its credential.
// v353 (BD-PASSENGER-AUTHORITY-04B-B-R15): preserve local-demo logout authority and retain verify-only handoff through profile rebuild.
// v352 (BD-PASSENGER-AUTHORITY-04B-B-R14): retryable detach, logout snapshot, legacy draft boundary, recovery phone, cross-tab actor pin.
// v351 (BD-PASSENGER-AUTHORITY-04B-B-R13): persisted incomplete gate, reset propagation, retained recovery ownership.
// v350 (BD-PASSENGER-AUTHORITY-04B-B-R12): fail-closed credential removal and verified-abandon local reset.
// v349 (BD-PASSENGER-AUTHORITY-04B-B-R11): pin uncommitted handoffs to onboarding and order recovery ownership.
// v348 (BD-PASSENGER-AUTHORITY-04B-B-R10): detached-incomplete recovery and stale-attempt verification guards.
// v347 (BD-PASSENGER-AUTHORITY-04B-B-R9): replacement rejection and authenticated-incomplete reload guards.
// v346 (BD-PASSENGER-AUTHORITY-04B-B-R8): terminal-handoff exit and account-switch draft isolation.
// v345 (BD-PASSENGER-AUTHORITY-04B-B-R7): replacement-handoff ownership, cross-tab abandon, Guest snapshot fixes.
// v344 (BD-PASSENGER-AUTHORITY-04B-B-R6): preserve pre-existing session when onboarding edit is canceled.
// v343 (BD-PASSENGER-AUTHORITY-04B-B-R5): abandon auth on onboarding exit and clear Guest account state.
// v342 (BD-PASSENGER-AUTHORITY-04B-B-R4): preserve baseline Guest profile flags after auth abandon.
// v341 (BD-PASSENGER-AUTHORITY-04B-B-R3): preserve anonymous Guest while abandoning authenticated handoffs.
// v340 (BD-PASSENGER-AUTHORITY-04B-B-R2): account-switch and Guest auth-boundary review fixes.
// v339 (BD-PASSENGER-AUTHORITY-04B-B-R1): role-aware auth handoff and recovery review fixes.
// v337 (BD-DRIVER-ACTIVE-RETURN-01-R1): resume passenger-selected server rides without local accept markers.
// v336 (BD-DRIVER-ACTIVE-RETURN-01): restore the driver's active order from menus and profile.
// v335 (BD-FEED-RESPONSIVE-01-R1): make the sole create action early in keyboard order and clarify its accessible name.
// v334 (BD-FEED-RESPONSIVE-01): responsive feed layout and one guarded creation CTA.
// v333 (BD-MAP-DUAL-EXPERIENCE-02): shared bounded geo/provenance seam and carrier preservation.
// v332 (BD-MAP-DUAL-EXPERIENCE-01B): source-only real ride routes and empty ETA presentation.
// v249 (R06 of #784): the precached ./src/ride_state.js changed (additive STATUS_TIMESTAMP_FIELD
// export), so installed clients must refresh it (Codex #792). R06 merges before R13's reserved tail,
// so it takes the next monotonic version; R14/R15/R16 re-sequence to v250/v251/v252.
// v253 (CUT-4 of #784): precached respond.js / responses.js / mock_api.js changed (offer→select seam).
// v254 (CUT-5 of #784): precached active_ride.js / active_ride_passenger.js / mock_api.js changed
// (ride-state READ + status WRITE + realtime POLL seam).
// v255 (CUT-6 of #784): precached mock_api.js / trip_receipt.js / profile.js changed
// (receipt/history READ + receipt WRITE seam, R08).
// v256 (driver handoff of #784): precached respond.js / mock_api.js changed (driver offer→accepted
// active-ride handoff — the /respond success overlay polls trip_<orderId> and hands off to active-ride).
// v257 (BD-OPS R2): precached ./src/ops/templates/audit_recipe_template.js changed (added the #784
// backend-seam / dark-cutover audit dimension) — bump so /ops/screens refreshes it (Codex #806).
// v258 (BD-OPS R1+R5): precached ops_registry.js + audit_recipe_template.js changed (per-screen
// backend-cutover map: backendState/backendContract, woven data-driven into the audit dimension).
// v259 (BD-MAP-FOUND-01 #805): precached mapbox_config.js + mapbox_loader.js changed (real dark Mapbox
// token surface + lazy vendored-SDK loader; inert until a token is set). The vendored lib is NOT precached.
// v260 (BD-MAP-RENDER-MAP #805): precached map.js changed (DEFAULT state hydrates a real Mapbox map over
// the placeholder when a token is set; dark/no-token path unchanged).
// v261 (BD-MAP-ACTIVATE #805): precached index.html changed — committed the URL-restricted bd-mapbox-token
// meta, flipping the Mapbox seam ON in prod (/map renders a real map). Installed clients must refresh.
// v262 (BD-CLOUD-DESIGN-LOADING-02A #866): precached responses.js + cloud.css changed (persistent
// Responses shell, four guarded read states, deterministic fixtures, and structural skeleton).
// v263 (BD-CLOUD-DESIGN-LOADING-02B #868): precached driver_map.js + cloud.css changed (stable
// Driver Map shell, four guarded nearby-order read states, fixtures, and structural skeleton).
// v264 (BD-CLOUD-DESIGN-LOADING-02B repair #869): precached driver_map.js changed (effective-role
// settlement/accept guard and bounded nearby-order read timeout).
// v265 (BD-CLOUD-DESIGN-LOADING-02B cancellation repair #869): precached driver_map.js +
// mock_api.js changed (operation-scoped abort, teardown/epoch/retry cleanup, signal propagation).
// v266 (BD-CLOUD-DESIGN-LOADING-02C #870): precached chat.js + cloud.css changed (honest
// message read states, deterministic fixtures, bounded cancellation, and bubble skeleton).
// v267 (BD-CLOUD-DESIGN-LOADING-02D #872): precached active_ride_passenger.js,
// mock_api.js + cloud.css changed (passenger ride read states, fixture isolation and cancellable poll).
// v268 (BD-CLOUD-DESIGN-LOADING-02D review repair #873): precached active_ride.js +
// active_ride_passenger.js changed (outer fixture gate, local fallback, empty/safety fixture isolation).
// v269 (BD-CLOUD-DESIGN-LOADING-02D second review repair #873): precached active_ride_passenger.js
// changed (non-blocking local refresh, recovery loop, unavailable-map isolation, fixture retry, scoped busy state).
// v270 (BD-CLOUD-DESIGN-LOADING-02D third review repair #873): precached active_ride_passenger.js
// changed (bounded poll, honest 404 empty, retryable recovery filter, stable loading announcement).
// v271 (BD-CLOUD-DESIGN-LOADING-02D fourth review repair #873): precached active_ride_passenger.js
// changed (retryable read/write intent separation and built-in demo 404 fallback).
// v272 (BD-CLOUD-DESIGN-LOADING-02D fifth review repair #873): precached active_ride_passenger.js
// changed (auth mutation gate and focus-safe background recovery settlement).
// v273 (BD-CLOUD-DESIGN-LOADING-02D sixth review repair #873): precached active_ride_passenger.js
// changed (deferred forward-status replay and permanent read-failure mutation gate).
// v274 (BD-CLOUD-DESIGN-LOADING-02D seventh review repair #873): precached active_ride_passenger.js
// changed (ownership settlement gate and focus-safe in-place recovery field refresh).
// v275 (BD-CLOUD-DESIGN-LOADING-02D eighth review repair #873): precached active_ride_passenger.js
// changed (recovery settlement refreshes the existing map from authoritative ride/route data).
// v276 (BD-CLOUD-DESIGN-LOADING-02D ninth review repair #873): precached active_ride_passenger.js
// changed (deferred terminal cancel gate and monotonic locally-ahead recovery status merge).
// v277 (BD-CLOUD-DESIGN-LOADING-02D tenth review repair #873): precached active_ride_passenger.js +
// active_ride_passenger_sheets.js changed (terminal cancel reconciliation + HTTP transient recovery classification).
// v278 (passenger-flow repair for #874): precached passenger-flow assets changed:
// composer.js, feed.js, map.js, route_picker.js, order_map_draft.js, cloud.css,
// order_map_draft.css and new helper passenger_order_utils.js.
// v279 (BD-CLOUD-DESIGN-LOADING-02E #876): precached active_ride.js changed
// (Driver Active Ride honest initial read states, fixtures and bounded realtime refresh).
// v280 (BD-CLOUD-DESIGN-LOADING-02F #878): precached inbox.js changed
// (Inbox hub honest list read states, deterministic fixtures and non-destructive refresh).
// v281 (BD-CLOUD-DESIGN-LOADING-02F visual P2 repair #878): precached inbox.js, index.html
// and inbox_02f.css changed (stable unread-badge footprint and representative message fixture metadata).
// v282 (BD-CLOUD-DESIGN-LOADING-02F fresh-audit repair #878): precached inbox.js +
// inbox_02f.css changed (error-side auxiliary composition, original unread semantics and focus-safe refresh).
// v283 (BD-CLOUD-DESIGN-LOADING-02F final-audit repair #878): precached inbox.js +
// inbox_02f.css changed (list-only request state, stable prompt host and exact prompt-focus identity).
// v284 (BD-RIDE-P-06 stage-honest cancel-sheet copy #885): precached
// active_ride_passenger_sheets.js changed (status-dependent warning/confirm copy, conditional «ещё далеко» note).
// v285 (BD-RIDE-P-LOCAL-SYNC-01 #886): precached app.js changed and new
// passenger_local_ride_sync.js wires LOCAL_ONLY cross-tab ride-store reconciliation for Passenger Active Ride.
// v286 (BD-RIDE-P-LOCAL-SYNC-01 #887 repair): passenger_local_ride_sync.js removed —
// LOCAL_ONLY reconciliation folded into active_ride_passenger.js's existing
// maybeReMount/deferred-terminal pipeline (mounted-trip-identity + queued-click-abort
// fixes). Precached app.js changed (import/init call removed) and
// active_ride_passenger.js changed; passenger_local_ride_sync.js dropped from PRECACHE.
// v287 (#888): precached cloud.css changed (driver active-ride empty-state layout fix).
// v288 (driver cancel-sheet audit repair): precached active_ride_driver_sheets.js changed
// (cancel sheet's persistent header no longer asks a question after the ride is canceled).
// v289 (driver sheet layering repair): precached cloud.css changed (.active-ride-driver-sheet
// now paints above .active-ride__notice so a lingering toast can't overlap a sheet's controls).
// v290 (chat false-accepted-fallback repair #891): precached chat.js changed (no-real-ride
// fallback branches no longer claim status 'Принят' / render the "Заказ принят" system pill).
// v291 (BD-RIDE-D-NOSHOW-ACK-01, V2-04C2): precached active_ride.js + active_ride_driver_noshow.js
// changed (ACK-first driver NO_SHOW: exactly one patchRideStatus PATCH, submitting/failure UI states,
// double-submit guard; local-only backendRide=false path unchanged).
// v292 (BD-RIDE-D-NOSHOW-ACK-01 P1, V2-04C2): precached active_ride.js changed (a TERMINAL status
// now takes sheet ownership back from an open no-show sub-flow in both refetchRideAndRender() and
// the regular pollRideOnce() poll, instead of the sub-flow's failure/retry view staying stuck after
// a failed ACK that actually succeeded server-side or was terminalized elsewhere).
// v293 (BD-RIDE-AUTHORITY-01B): precached responses.js, trip_confirmation_handoff.js and respond.js
// changed content (a confirmed /trip-confirmation handoff for a real order/response now seeds real
// data instead of the MOCK_* demo identity, and a canonical ride-order response now records
// trip_<orderId> so the seeder can find it) — no PRECACHE list change, cache-bust only.
// v294 (BD-RIDE-AUTHORITY-01C): precached responses.js and trip_confirmation_handoff.js changed again
// (canonical passenger Ride construction extracted into the new precached ./src/ride_seed.js — a pure,
// screen-import-free leaf module — with responses.js and trip_confirmation_handoff.js as thin
// orchestration wrappers; the confirmation-handoff path also now accepts a still-CREATED order before
// persisting a DRIVER_EN_ROUTE ride, mirroring responses.js's own accept-if-CREATED step). New
// PRECACHE entry: ./src/ride_seed.js.
// v295 (BD-RIDE-AUTHORITY-01D): precached responses.js and trip_confirmation_handoff.js changed
// again (response resolution extracted into the new precached ./src/response_store.js — exact-key
// lookup only — and request/driver context shaping into the new precached ./src/ride_context.js —
// pure, zero imports; trip_confirmation_handoff.js no longer imports anything from responses.js).
// New PRECACHE entries: ./src/response_store.js, ./src/ride_context.js.
// v296 (BD-RIDE-WAITING-01E): precached ride_actions.js, ride_seed.js and active_ride_passenger.js
// changed (remove demo waiting leakage from real rides).
// v297 (BD-RIDE-WAITING-01E Codex P2 repair): precached trip_confirmation_handoff.js and
// active_ride_passenger.js changed again (non-persisting legacy waiting normalization in
// loadCanonicalActiveRide; unknown wait progress no longer reports a false pct=100).
// v298 — preserve canonical waiting normalization through passenger hydration.
// v299 — shared Ride waiting normalization (ride_state.js) + marketplace seed +
// driver paid-start derivation.
// v300 — legacy feed waiting migration + intentional demo paid-start fallback.
// v301 — driver transient feed-sim distinction + backend-confirmed passenger waiting cleanup.
// v302 — explicit local simulation provenance for waiting migration.
// v303 — driver backend-confirmed waiting reconciliation parity.
// v304 — persist server-confirmed driver waiting repair.
// v305 — passenger server-confirmed waiting persistence and boarding real-Ride seed parity.
// v306 (#910) — precached driver_handoff_snapshot.js and trip_confirmation.js changed
// (applyDriverHandoffSnapshotToRide now stamps ride.acceptedSource only for a snapshot with
// explicit confirmed_handoff provenance — set by trip_confirmation.js's role-agnostic
// isConfirmedHandoffRecord() check — so a genuine driver-handoff accept is recognized as real by
// the shared waiting-leak normalizer, while the documented SIM_AUDIT deep-link path still gets
// localProvenance='sim_audit' and keeps its intentional demo waiting literals).
// v307 — preserve lifecycle timestamps on repeated ride-status updates.
// v308 (#917, BD-ROUTER-LIFECYCLE-01A) — precached router.js changed: render() now stamps a
// monotonically increasing generation per navigation and discards a stale loader result (no
// mount, no tab-active/chrome sync) once a newer render has started, so an overlapping slow
// route can no longer land its view after a faster route already owns #app.
// v309 (BD-ROUTER-LIFECYCLE-01A P2, PR #918 review) — precached respond.js changed: a stale,
// still-in-flight renderRespond (initial load or retry) that resumes after the user has
// navigated elsewhere no longer fires go('/chat?...') — the router's own generation guard has
// no visibility into a loader's side effects, so respond.js now captures the hash it started
// under and bails out once the load resolves if it no longer matches.
// v310 (BD-ROUTER-LIFECYCLE-01A P2 ABA fix, PR #918 review) — precached router.js + respond.js
// changed: the v309 hash-equality staleness check broke on an A→B→A navigation (the hash matches
// again once the user returns, even though a whole new render/generation happened in between).
// router.js now hands every loader a frozen renderContext ({ isCurrent }) bound to the exact
// generation it was minted for, and its own post-await mount check reuses the same isCurrent()
// instead of comparing the generation counter directly; respond.js takes that renderContext as an
// optional argument and derives isCurrent from it instead of from window.location.hash.
// v311 (BD-ROUTER-LIFECYCLE-01A P2 hashchange fix, PR #918 review) — precached
// router.js changed: different-hash go() now invalidates the active render generation before
// assigning location.hash, closing the real-browser task gap before the asynchronous hashchange
// event starts the destination render. A loader settling in that gap can no longer mount under
// the destination URL or fire generation-gated side effects as the previous owner.
// v312 (BD-SCREEN-LIFECYCLE-01A, Issue #919) — precached router.js + map.js changed: router.js
// adds an optional loader result { view, dispose } (bare-node loaders unchanged) — the router owns
// invoking the previously mounted screen's disposer exactly once, at the start of the next
// render(), before any guard check; a stale loader result's own disposer (if any) is invoked
// immediately, exactly once, without ever becoming the current disposer. map.js's mapScreen() pilot
// adopts this: dispose() frees the mapboxgl.Map instance and the defensive 2s poll immediately on
// navigation instead of waiting up to 2s for the poll to notice; the poll itself stays as an
// idempotent backstop, and a disposed-guard stops late Mapbox-SDK hydration from creating a new GL
// resource for an already-disposed screen.
// v313 (BD-RIDE-WAITING-POLICY-01A, Issue #912) — new precached ./src/ride_waiting_policy.js (pure
// leaf module: DEFAULT_FREE_WAIT_LIMIT/DEFAULT_PAID_RATE_LABEL); precached ride_state.js, ride_seed.js,
// ride_actions.js, active_ride.js and active_ride_passenger.js changed to import these shared
// constants instead of each independently hard-coding the same '3:00'/'8 ₽ за каждую минуту'
// literals. Purely mechanical — no behavior change.
// v314 (BD-RIDE-PASSENGER-WAIT-COUNTDOWN-01A, Issue #911) — precached active_ride_passenger.js
// changed: waitingInfo() now derives a live free-wait countdown/paid-start clock from
// timestamps.arrivedAt + freeLimit + the local clock (mirroring active_ride.js's
// waitDeadlineMs()/paidStartLabel(), no shared module); the existing passenger poll interval
// (still the only setInterval on this screen) now also ticks for LOCAL_ONLY WAITING_PASSENGER
// rides to refresh that countdown in place, issuing zero extra network calls when there is no
// backend. Presentation-only — no new persisted field, no backend/API change, no state-machine
// change, no cache-strategy change.
// v315 (BD-RIDE-PASSENGER-WAIT-COUNTDOWN-01A, Issue #911, code-review fix) — precached
// active_ride_passenger.js changed again: runInitialRead()'s `!srv` fallback branch (local-only
// settlement after a server read comes back empty) now also starts the passenger poll, matching
// the success and DEFERRED branches, so a WAITING_PASSENGER countdown rendered on that path keeps
// ticking instead of freezing after one snapshot. No new persisted field, no backend/API change,
// no state-machine change, no cache-strategy change.
// v316 (BD-RIDE-PASSENGER-WAIT-COUNTDOWN-01A, Issue #911, final code-review fix) — precached
// active_ride_passenger.js changed again: deriveWaitCountdown()'s pct is now the exact bounded
// percentage (not pre-rounded) so the progress-bar step, still Math.round(pct / 10) at both render
// sites, matches active_ride.js's single-pass driver formula exactly, fixing a double-rounding
// mismatch; the two aria-valuenow sites are unchanged and continue to expose that raw pct as-is.
// No new persisted field, no backend/API change, no state-machine change, no cache-strategy change.
// v317 (BD-RIDE-WAITING-PAID-01A) — precached active_ride_passenger.js changed: passenger
// WAITING_PASSENGER now derives a presentation-only FREE_WAIT / PAID_WAIT boundary and paid elapsed
// time from timestamps.arrivedAt + freeLimit + the local clock. No persisted field, backend/API or
// Ride state-machine change; no payment accrual implementation and no cache-strategy change.
// v318 (BD-RIDE-ACCEPT-RESPONSE-01) — precached ride_actions.js, screens/responses.js and
// screens/trip_confirmation_handoff.js changed: the duplicated accept-if-CREATED + build + persist
// tail from responses.js::buildPassengerActiveRide and trip_confirmation_handoff.js::
// seedRealActiveRideFromHandoff is now a single shared acceptDriverResponse command in
// ride_actions.js; ride_seed.js changed only its header comment to describe the new caller. No
// storage schema, backend/API, response-store mutation, or cache-strategy change.
// v319 (BD-RIDE-SELECTED-RESPONSE-IDENTITY-01B) — precached screens/responses.js changed: the
// select-click identity gate now requires exactly one board candidate matching both DOM driverId
// and responseId (no more selected/first-driver fallback), local real-response mode additionally
// requires resolveResponseById + an exact orderId match, an ordinary canonical order with zero
// real responses returns an empty board instead of MOCK_DRIVERS (the canonical Inbox demo-order
// still gets MOCK_DRIVERS), and buildPassengerActiveRide's existing-ride reuse now requires an
// exact selectedDriver.responseId pin match. No storage schema, backend/API, or cache-strategy
// change.
// v320 (BD-RIDE-SELECT-ACK-AUTHORITY-01B-A) — precached screens/active_ride_passenger.js changed:
// while backend is enabled, no local or terminal Ride paints before the participant GET settles;
// a settled GET alone picks the normal vs. terminal (CANCELED/NO_SHOW/COMPLETED) renderer, and a
// server-confirmed ride's vehicle.color/plate, payment and chat neutralize to null/hidden instead
// of the legacy demo fallbacks (driver.car still maps to the vehicle model). No storage schema,
// backend/API, or cache-strategy change.
// v321 (BD-CLOUD-DESIGN-LOADING-02F-R1 #880) — precached screens/inbox.js and
// inbox_02f.css changed (instance-scoped stale-read guard, button-owned Retry
// progress, inert loaded fixtures and restored read-body spacing). No PRECACHE
// membership, backend/domain contract, or cache-strategy change.
// BD-PROFILE-EXPERIENCE-01B-R2: trip-card identity correction.
// 01B-A: boot session reconciliation; no cache-policy change.
// v328 (BD-MAPBOX-CONTAINER-HEIGHT-01A-R1): refresh precached cloud.css for the Mapbox host sizing fix.
// v329 (BD-MAP-MARFINO-STYLE-01A-R2): refresh precached mapbox_config.js for Marfino style/center.
// v330 (BD-MAP-REALITY-COPY-01A-R1): refresh precached map.js after production Mapbox reality-copy cleanup.
// v331 (BD-OFFLINE-BANNER-LAYOUT-01A-R1): refresh cloud.css so connection banners reserve header space.
// v371: B2-A server-first explicit logout and its precached coordinator.
// v373: server-first Guest and actual onboarding abandon for installed sessions.
// v374 (BD-AUTH-SESSION-01-829-B2-B2-R1): refresh precached auth/onboarding runtime for late OTP cleanup.
// v375: wait for server-confirmed driver cancellation and reconcile uncertain outcomes.
// v378 (#1059): refresh precached driver completion runtime — server-derived receipt amounts.
// v379 (#1043): refresh precached auth bootstrap — authenticated /onboarding skips the welcome guard.
// v380 (BD-AUTH-POLICY-01C-1): login role handling + driver enrollment card (new driver_enrollment.js).
// v381 (BD-AUTH-POLICY-01C-2): profile server role switch + driver application sheet.
// v382 (BD-AUTH-POLICY-01B-C K3-2): readable role-gate refusals (new role_gate.js).
// v383 (#1085, #1048): order-map-draft in-form clicks; the earnings sheet navigates once.
// v384 (#1086, #1088): the profile adopts the server session role on mount; no passenger-mode row ON.
// v393 (BD-TG-MINIAPP-01 M1, #1126): new telegram_launch.js — Telegram launch capture before the router.
// v394 (BD-TG-MINIAPP-01 M2, #1126): new telegram_bridge.js + router rendered-route seam + .bd-telegram shell height.
// v395 (#1136): refresh precached screens/map.js — the map follows its container (ResizeObserver → map.resize()).
// v396 (#1143): refresh precached api_client.js + screens/onboarding.js — OTP code length from codeLength, 429 wait texts.
// v397 (#1139): refresh precached styles/cloud.css — one 760px column for every screen with the tab bar.
// v399 (#825 R7): refresh precached screens/chat.js + screens/respond.js — on a live backend only a ride's thread is a server chat; a response chat is locked «Чат откроется после выбора».
// v400 (#1140): refresh precached app.js + screens/composer.js + screens/profile.js — role-scoped composer draft; «Перейти в режим пассажира» is a real role switch to the feed.
// v401 (#1125): refresh precached mock_api.js + screens/feed.js + screens/post_detail.js + screens/driver_map.js + styles/cloud.css — a Guest on a live backend gets «Войдите» instead of the order feed; a hidden public point reads «Адрес скрыт».
// v402 (#1160): precache public_places.js; refresh passenger_order_utils.js + screens/route_picker.js + screens/map.js + styles/cloud.css — public places (airports, stations) as quick buttons in /route-picker and pins on /map.
// v437 (BD-MAP-MAPLIBRE-M2, BD-DOCS-053): precache map_renderer.js + maplibre_config.js + maplibre_loader.js; refresh screens/map.js + styles/cloud.css — provider-neutral map seam (MapLibre when a style is configured, else Mapbox). The vendored maplibre-gl bundle is NOT precached.
// v438 (BD-WELCOME-INTEGRATION-01C): refresh precached styles/cloud.css for Welcome visual fixes.
// v439 (BD-WELCOME-NOTIFICATION-PREFERENCE-01, BD-WELCOME-TIMER-OWNERSHIP-01 R3): refresh precached src/screens/welcome.js for preference deferral and navigation ownership.
const VERSION    = 'v444';
const CACHE_NAME = `bazardrive-${VERSION}`;

const PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './styles/cloud.css',
  './styles/inbox_02f.css',
  './styles/map_shell_foundation.css',
  './styles/driver_sheets.css',
  './styles/route_picker.css',
  './styles/route_picker_layout_fix.css',
  './styles/route_preview.css',
  './styles/order_map_draft.css',
  './styles/daily_communication.css',
  './src/app.js',
  './src/telegram_launch.js',
  './src/telegram_bridge.js',
  './src/theme.js',
  './src/app_error_overlay.js',
  './src/app_connection_status.js',
  './src/app_error_triggers.js',
  './src/data_layer.js',
  './src/router.js',
  './src/state.js',
  './src/smoke_role.js',
  './src/util.js',
  './src/overlay.js',
  './src/storage_boundary.js',
  './src/passenger_order_utils.js',
  './src/public_places.js',
  './src/geo_point.js',
  './src/mock_auth.js',
  './src/api_config.js',
  './src/api_client.js',
  './src/auth_token.js',
  './src/auth_session_bootstrap.js',
  './src/auth_logout.js',
  './src/driver_enrollment.js',
  './src/role_gate.js',
  './src/mock_api.js',
  './src/sw-update.js',
  './src/daily_communication_store.js',
  './src/screens/welcome.js',
  './src/screens/feed.js',
  './src/screens/map.js',
  './src/screens/location_permission.js',
  './src/screens/driver_map.js',
  './src/screens/route_picker.js',
  './src/screens/route_preview.js',
  './src/screens/order_map_draft.js',
  './src/screens/rules.js',
  './src/screens/profile.js',
  './src/profile_passenger_data.js',
  './src/driver_current_trip.js',
  './src/driver_ride_return.js',
  './src/screens/onboarding.js',
  './src/screens/composer.js',
  './src/screens/respond.js',
  './src/screens/chat.js',
  './src/screens/active_ride.js',
  './src/screens/active_ride_driver_sheets.js',
  './src/screens/active_ride_driver_noshow.js',
  './src/screens/active_ride_passenger.js',
  './src/screens/active_ride_passenger_sheets.js',
  './src/screens/responses.js',
  './src/screens/trip_confirmation.js',
  './src/screens/trip_confirmation_handoff.js',
  './src/screens/driver_handoff_snapshot.js',
  './src/screens/post_detail.js',
  './src/screens/inbox.js',
  './src/screens/daily_communication.js',
  './src/screens/trip_receipt.js',
  './src/screens/order_detail.js',
  './src/screens/settings.js',
  './src/screens/ops_screens.js',
  './src/ops/ops_registry.js',
  './src/ops/ops_mel_store.js',
  './src/ops/blast_radius.js',
  './src/ops/templates/cloud_design_prompt_template.js',
  './src/ops/templates/github_issue_template.js',
  './src/ops/templates/claude_code_prompt_template.js',
  './src/ops/templates/screen_mel_card_template.js',
  './src/ops/templates/audit_recipe_template.js',
  './src/ops/templates/port_plan_template.js',
  './src/ops/templates/mel_export_template.js',
  './src/ops/templates/variant_focus.js',
  './src/ops/connectors/repo_connector.js',
  './src/ops/connectors/screen_contracts_connector.js',
  './src/ops/connectors/cloud_design_connector.js',
  './src/ops/connectors/github_issue_connector.js',
  './src/ops/connectors/claude_code_connector.js',
  './src/ops/connectors/checks_connector.js',
  './src/ops/connectors/audit_recipe_connector.js',
  './src/ops/connectors/port_plan_connector.js',
  './src/ops/connectors/mel_export_connector.js',
  './src/ride_state.js',
  './src/ride_seed.js',
  './src/ride_waiting_policy.js',
  './src/ride_context.js',
  './src/response_store.js',
  './src/driver_offer_store.js',
  './src/ride_actions.js',
  './src/garage.js',
  './src/ride_history.js',
  './src/repeat_route.js',
  './src/favorite_routes.js',
  './src/mapbox/map_shell.js',
  './src/mapbox/foundation_utils.js',
  './src/mapbox/mapbox_config.js',
  './src/mapbox/mapbox_loader.js',
  './src/mapbox/mapbox_state.js',
  './src/mapbox/geolocation_service.js',
  './src/mapbox/route_service.js',
  './src/mapbox/price_estimator.js',
  './src/mapbox/driver_markers.js',
  './src/mapbox/trip_status_layer.js',
  './src/mapbox/map_renderer.js',
  './src/mapbox/maplibre_config.js',
  './src/mapbox/maplibre_loader.js',
  './icons/icon.svg',
  './icons/maskable-192.png',
  './icons/maskable-512.png',
  './assets/icon-192.png',
  './assets/icon-512.png',
];

const publicAssets = new Set(PRECACHE.map(path => new URL(path, self.location.href).href));
const privateResponse = response => /(?:^|,)\s*(?:private|no-store)\b/i.test(response.headers.get('cache-control') || '');

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await Promise.all([...publicAssets].map(async url => {
      const request = new Request(url, { credentials: 'omit', cache: 'reload', redirect: 'error' });
      const response = await fetch(request);
      if (!response.ok) throw new Error('Public app asset unavailable');
      if (privateResponse(response)) await cache.delete(request);
      else await cache.put(request, response);
    }));
  })());
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  // BD-API-SEAM-01 (R13 of #784) — never cache backend API reads. If the seam is enabled
  // with a same-origin base, an /api GET must hit the network every time, not be served
  // stale from the bazardrive-vNNN cache (which would hide cross-device order/ride changes).
  // Cross-origin API calls already pass through via the origin check above; this covers the
  // same-origin case (the only origin the page CSP allows today).
  if (url.pathname.includes('/api/') || event.request.headers.has('authorization')) return;
  if (url.pathname.includes('/prototypes/')) return;
  const asset = publicAssets.has(url.href);
  if (!asset && event.request.mode !== 'navigate') return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = asset && await cache.match(event.request);
    if (cached && !privateResponse(cached)) return cached;
    try { return await fetch(event.request); }
    catch (error) {
      if (event.request.mode === 'navigate') {
        const shell = await cache.match('./index.html');
        if (shell && !privateResponse(shell)) return shell;
      }
      throw error;
    }
  })());
});
