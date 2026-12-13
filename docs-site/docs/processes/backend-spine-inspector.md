---
id: BD-DOCS-042
docType: process
title: Mini Yonder Backend Spine docs build integration
owner: docs-contract-agent
status: current
revision: 2026-12-13
effectiveFrom: 2026-06-19
reviewAfter: 2026-12-19
visibleFor: [developer, dispatcher, product, qa]
sourceOfTruth: docs-site
related:
  routes:
    - /api/v1/webhooks/whatsapp
  files:
    - "docs-site/docs/processes/backend-spine-inspector.md"
    - "docs-site/docs/decisions/whatsapp-business-account-adapter.md"
    - "docs-site/static/img/mini-yonder-backend-spine.svg"
    - "docs-site/sidebars.js"
    - "docs-site/package.json"
    - "docs/screen-contracts.md"
    - "server/README.md"
  issues:
    - 820
    - 821
    - 825
    - 931
    - 947
    - 948
    - 949
  prs:
    - 934
    - 936
    - 938
    - 940
    - 944
    - 981
    - 1151
tags: [process, mini-yonder, backend, database, docs-site]
slug: /processes/mini-yonder-backend-spine
---

# Mini Yonder Backend Spine docs build integration

This page is the governed current-state baseline for the BazarDrive Phase-1 backend and the Mini Yonder Backend Spine & DB Inspector. It records what is live, dark, or pilot-blocked, while keeping this change docs-only.

![Mini Yonder Backend Spine and DB Inspector](/img/mini-yonder-backend-spine.svg)

_Historical concept mock: labels inside this image predate the implemented server and are not current runtime status. The governed matrix below is the current-state source of truth._

## Status vocabulary

| Status | Meaning |
|---|---|
| **LIVE** | The route is registered and implemented. It uses the database where the route contract requires I/O; operational liveness may intentionally perform no I/O. This does not mean the PWA is fully cut over or the feature is production-ready. |
| **DARK** | The route/module seam exists but intentionally returns `501 NOT_IMPLEMENTED`, or its infrastructure adapter is not active. |
| **PILOT-BLOCKED** | The implementation exists, but a documented identity, authorization, delivery, operational, or activation gap prevents pilot use. |

## Live baseline — 30 November 2026

| Module / route | State | Auth and role boundary | Database writes / reads | PWA consumer or activation seam | Verification owner |
|---|---|---|---|---|---|
| `GET /api/v1/health` | LIVE | Operational endpoint; no user session | No product tables; no I/O | Deployment liveness probe only | health route smoke |
| `GET /api/v1/readyz` | LIVE | Operational endpoint; no user session | Reads PostgreSQL connectivity and migration state | Deployment readiness probe only | readiness + migration CI |
| `GET /api/v1/auth/session` | LIVE / PILOT-BLOCKED | Resolves an optional bearer session; expiry/revocation policy remains a pilot gate | Reads `auth_session` for the bearer and `users` for the account's current grants and profile name | Login/reload projects the owner's name for Passenger and Driver; backend OFF stays local | auth route/repository and profile-name tests |
| `PUT /api/v1/auth/session/profile-name` | LIVE / PILOT-BLOCKED | Live session and verified account; accepts first and last name only | Atomically updates only the owner's existing name fields; roles, phone and verification are unchanged | Explicit name save in Passenger, Driver and onboarding; skip never writes | Name contract in `server/README.md`; source/producer tests only (#1262), separate deployment and Lab/QA gates |
| `POST /api/v1/auth/logout` | LIVE / PILOT-BLOCKED | Optional bearer; current session is server-resolved. No request body/query; clients cannot select `sessionId`, `userId` or `token` | Live bearer lookup reads `auth_session`; live logout updates only the resolved row's `revoked_at`. No sibling/global revocation | B2-A explicit Profile/Settings and B2-B1 already-owned Guest/actual full-onboarding root abandon use `api_client.logoutSession()` through the shared server-first coordinator. B2-B2 R1 uses `api_client.revokeUnacceptedSession()` only for a client-observed late OTP bearer; lost-response/failed-cleanup guarantees and account switch remain deferred | auth HTTP/repository tests; client logout/API/bootstrap/Profile/Settings smokes |
| `POST /api/v1/auth/otp/request` | LIVE / PILOT-BLOCKED | Public request; per-phone resend pause and hourly caps per phone and per source address (`429 OTP_RATE_LIMITED` + `Retry-After`, BD-AUTH-HARDEN-01 #824 / #1144); on a public stand (`PUBLIC_EXPOSURE=true`, BD-STAND-PUBLIC-01 #1124 / #1134) both OTP routes answer `403 OTP_DISABLED`; still no production delivery provider | Writes hashed codes to `auth_otp` | guarded auth cutover; dev response may include `devCode` only in dev mode | OTP request tests + auth hardening issue owner |
| `POST /api/v1/auth/otp/verify` | LIVE / PILOT-BLOCKED | Public verification; attempt cap enforced; final session lifecycle remains a pilot gate | Reads the latest live `auth_otp` and commits its attempt increment before the success transaction. On a correct code, one transaction consumes the OTP, upserts/verifies `users` and inserts `auth_session`; the separate attempt count therefore persists on failed verification | guarded auth/token cutover | OTP concurrency + session tests |
| `POST /api/v1/auth/telegram` | LIVE / PILOT-BLOCKED | Public Mini App sign-in (#1127, #1163). The JSON body is `{ "initData": "…" }`. Its only field is a required string of 1–4096 characters holding the raw Mini App value. Checks signature, age, replay and per-IP/per-Telegram-ID limits. Only an account already linked through a shared contact can sign in (`403 PHONE_REQUIRED` otherwise) | Records `auth_telegram_attempts`, reads `telegram_identities` and `users`, may fill the account's first name and inserts an `auth_session`. Same-account, same-method replacement can revoke the presented session | Mini App client (#1126). Bot contact intake uses the separately configured Telegram webhook | `server/test/auth-telegram.test.mjs`, `telegram-init-data.test.mjs` |
| `PUT /api/v1/auth/session/active-role` | LIVE | The session and account must both have a verified phone (`403 PHONE_NOT_VERIFIED`). The requested role must be granted (`403 ROLE_NOT_GRANTED`). The bearer stays valid (#1077) | Updates `auth_session.active_role` and `users.active_role` as needed in one transaction | profile role switch (#1080) | auth active-role tests |
| `GET /api/v1/drivers/enrollment` | LIVE | A signed-in applicant needs a verified phone (`403 PHONE_NOT_VERIFIED`) | Reads the applicant's enrollment and current account grants | onboarding driver application (#1079) | `server/test/driver-enrollment-flow.test.mjs` |
| `POST /api/v1/drivers/enrollment` | LIVE | The same verified-phone requirement applies. Accepts an absent body or `{}` and no query parameters. Operator decisions use `npm run ops:driver` (#1074) | May create a `driver_enrollments` row and grant the driver role when auto-approval is configured | onboarding driver application (#1079) | `server/test/driver-enrollment-flow.test.mjs` |
| `GET /api/v1/orders` | LIVE | A signed-in viewer is required (`401 UNAUTHENTICATED` otherwise). Owners see the exact order projection. Other viewers receive the public projection | Reads `orders` | guarded `mock_api.listFeedPosts()` seam; API base off by default | orders route + API client smoke |
| `POST /api/v1/orders` | LIVE / PILOT-BLOCKED | Requires a verified phone and a granted, active passenger role (`403 PASSENGER_ROLE_REQUIRED`). The server checks authority in the insert transaction | Writes `orders` with the authenticated passenger as owner | guarded order-create seam; local fallback remains active while API base is off | orders route/validation tests |
| `PATCH /api/v1/orders/:orderId` | LIVE | Requires a verified phone and a granted, active passenger role (`403 PASSENGER_ROLE_REQUIRED`). Another passenger's order returns `403 FORBIDDEN`. Only an open order: `CREATED` with no assignment, else `409 ORDER_NOT_EDITABLE`. The body may carry the price, the time and the comment (the same limits as create); the route is not editable and naming it is a `400` | Locks `orders`; writes `orders` and `offers` in one transaction. A price change rejects the open offers (`rejected_by = passenger_edit`); a time or comment change keeps them and stamps `offers.previous_terms_at`; a request that changes nothing writes nothing. A new price without a label gets a label for that price; a new comment replaces the snapshot's copy too (#1188, migration `0016`, which `/readyz` requires) | the owner's PWA order form calls `updateOwnOrderTerms()` | order-edit flow tests + terms-change unit tests |
| `POST /api/v1/orders/:orderId/cancel` | LIVE | Requires a verified phone and a granted, active passenger role (`403 PASSENGER_ROLE_REQUIRED`). Another passenger's order returns `403 FORBIDDEN`. An existing assignment returns `409 ORDER_NOT_CANCELABLE`. Repeating this route's own cancellation returns `200`. After assignment, cancellation goes through ride status (#1051) | Locks `orders`; `CREATED -> CANCELED` and the open offers rejected (`rejected_by = passenger_cancel`) in one transaction (#1049) | guarded `cancelOrderOnBackend()` seam on `/responses` | order-lifecycle flow tests |
| `GET /api/v1/places` | LIVE | Public catalog, no session, no DB read (BD-ORDERS-PUBLIC-PLACES-01, #1160 / #1161) | None (static domain list) | route picker quick buttons / map markers | `server/test/public-places.test.mjs` |
| `POST /api/v1/matching/offers` | LIVE / PILOT-BLOCKED | Requires a verified phone and a granted, active driver role (`403 DRIVER_ROLE_REQUIRED`). Self-offers are refused. Line readiness remains a pilot gate (#830) | Locks `orders`; upserts `offers` transactionally. One offer per order and driver: a repeated request gives a still-open offer (`sent`, or `withdrawn` being re-sent) the details it carries — a revised bid replaces the first (#1176); details it omits and the original `expires_at` are kept; a terminal offer is untouched; after `/select` the order is no longer `CREATED`, so a revision is `409 ORDER_NOT_OPEN`. A price, when given, is above zero. One terminal offer may be sent again: one rejected because the passenger changed the order's price (#1188) — a new bid with this request's price and message and a fresh `expires_at`; any re-send clears `previous_terms_at` | guarded driver-offer seam | matching transaction/concurrency tests |
| `GET /api/v1/matching/offers?orderId=…` | LIVE | Order owner with a verified phone and a granted, active passenger role | Reads `orders`, `offers` and recovery linkage for accepted orders | guarded passenger responses seam | matching ownership tests |
| `POST /api/v1/matching/select` | LIVE / PILOT-BLOCKED | Order owner with a verified phone and a granted, active passenger role. The selected driver must still hold the driver grant. Self-selection is refused. Body identity is `{orderId, driverId}` where `driverId` is the server driver UUID returned by the selected offer | Locks/writes `orders`, `offers`, `assignment`, `rides` in one transaction | guarded select/handoff seam; `responseId` / `offer.id` are not select inputs | matching race + ride-bootstrap tests |
| `GET /api/v1/ride-state/active` | LIVE | Authenticated; inherently scoped to the caller | Reads `rides`: the caller's own non-terminal rides as `{ tripId, status, role }`, newest first, at most 5; `?role=driver` or `?role=passenger` narrows to that side before the limit. Discovery only — the ride body stays behind the gated read below | driver resume seam (`driver_current_trip.js`, when the device holds no record of the ride — #1174) | own/other/anonymous, terminal exclusion |
| `GET /api/v1/ride-state/rides/:tripId` | LIVE | Authenticated ride participant only | Reads `rides` | guarded active-ride read seam | ride participant tests + enum parity |
| `PATCH /api/v1/ride-state/rides/:tripId/status` | LIVE | Authenticated ride participant only | On an accepted status change, updates the locked `rides` row and writes one `ride_events` row and one `notification_outbox` row in the same transaction. An idempotent repeat adds neither row | guarded active-ride write seam | terminal-freeze/idempotency + enum parity tests |
| `GET /api/v1/realtime/poll?tripId=…&since=…` | LIVE (polling) | Authenticated ride participant only | Reads `rides`, cursor-ordered `ride_events` | guarded self-clearing poll seam; WebSocket/SSE push remains dark | realtime cursor/participant tests + client smoke |
| `GET /api/v1/history` | LIVE | Authenticated viewer; query is scoped to viewer identity | Reads `ride_history` view | guarded history seam; local history fallback remains while API base is off | history viewer-scope tests |
| `POST /api/v1/history/receipts` | LIVE | Authenticated ride driver only; completed ride only; write-once | Reads `rides`; inserts/reads `receipts` | guarded receipt seam | completed/driver/write-once tests |
| `GET /api/v1/chat/messages?chatId=…` | LIVE | Authenticated ride participant only (BD-CHAT-AUTH-01, #825 / #1151): `chatId` must be `trip-<tripId>` of a real `rides` row; no session → `401`; unknown thread and someone else's thread → the same `404 CHAT_NOT_FOUND` | Reads `rides`, `messages` | PWA chat seam: on a live backend only a ride's thread is a server chat (#1155); `response-…`/`demo` threads stay local | `server/test/chat-flow.test.mjs` + client smoke |
| `POST /api/v1/chat/messages` | LIVE | Authenticated ride participant only; sender role is derived from the session's place in the ride (`senderRole` in the body is accepted and ignored); a terminal ride rejects a new message with `409 CHAT_CLOSED`. Replaying the sender's stored `clientMsgId` in the same thread returns the original message, including on a terminal ride. Limit of 30 new messages/min per sender and thread (`429 CHAT_RATE_LIMITED` + `Retry-After`) | Locks the ride status and the thread-sender pair; inserts/deduplicates `messages` by `clientMsgId` | same seam as the read route | `server/test/chat-flow.test.mjs` (participant, terminal, rate-limit, idempotent re-send) |
| `ALL /api/v1/availability/*` | DARK | No pilot contract | None; catch-all returns `501 NOT_IMPLEMENTED` | no activation | future availability track (outside #820 pilot) |
| `ALL /api/v1/route-price/*` | DARK | No pilot contract | None; catch-all returns `501 NOT_IMPLEMENTED` | no activation | future route-price track (outside #820 pilot) |
| `ALL /api/v1/notifications/*` | DARK | No pilot contract | The HTTP catch-all returns `501 NOT_IMPLEMENTED` and performs no writes. The Ride status transaction supplies the source ledger (`0004_notification_outbox.sql`, #944) | Worker claim, lease and retry are tracked in #948. Inbox projection and delivery remain inactive | `server/test/notification-outbox-flow.test.mjs` |
| `ALL /api/v1/safety/*` | DARK | No pilot contract | None; catch-all returns `501 NOT_IMPLEMENTED` | no activation | future safety track (outside #820 pilot) |
| `GET /metrics` | DARK | Operational policy not frozen | None; returns `501 NOT_IMPLEMENTED` | no activation | observability follow-up |

This matrix reconciles #949 against `main@53d1f7f78236`. Chat access is scoped
to ride participants (#825). The select and recovery server checks shipped in
#934, #936 and #938. The Passenger Ride read shipped in #940. Issue #947 owns
the remaining select-side PWA work. Ride transitions write the notification
outbox (#944). The notifications HTTP surface remains DARK.

Current-session logout returns `200 {"ok":true}` for live, absent, unknown,
expired and already-revoked bearers, including concurrent deletion after resolve.
Zero-byte `application/json` framing is bodyless; actual bodies and query
parameters fail `400 VALIDATION` before auth lookup. Malformed non-empty JSON
retains Fastify's parse error. Lookup/write failures return retryable `503`
`SESSION_LOOKUP_FAILED` / `SESSION_REVOKE_FAILED`, never false success. Retries
preserve the first revocation timestamp; new requests with the revoked bearer
resolve no live session. Already-authorized in-flight requests are not canceled.
Session listing, logout-all, rotation and device management remain deferred.

B2-A explicit logout captures the tab-owned token/user/version and controller
generation, fences pending auth continuations, then waits for a valid logout
success before guarded local detach, anonymous admission and `/welcome`.
Lookup/revoke 503, network, timeout/abort and protocol failures retain the owned
credential and account caches without navigation. Failed local removal after
revoke stays fail-closed with a local storage error and retry; it cannot roll
back the committed revoke. Replacement credentials and stale UI continuations
are fenced, but Web Storage compare/remove operations are not atomic.
Backend-OFF Profile retains local logout; Settings retains its demo toast.
B2-B1 Guest and actual full-onboarding root abandonment revoke the already-owned
stable, installed handoff or recovered incomplete session first. The bootstrap
retains its cleanup lease on revoke uncertainty; post-revoke storage repair does
not repeat the successful revoke. Guest follows durable detach, account cleanup
and ANONYMOUS, then consumes (never executes) pending action and enters Feed.
Actual abandonment retains pending action and enters Welcome. Ordinary step Back
and verify-phone-only Back retain their existing navigation without revoke.
A reload during full onboarding (#1177) keeps a cleanup-only owner; after the
role is chosen again it is confirmed through `PUT /auth/session/active-role`
plus a session read instead of a second OTP (403 `ROLE_NOT_GRANTED` opens the
driver-application card; other failures fall back to phone -> code).
Foreign replacement/same-user rotation cannot be revoked, cleared or overwritten;
an already-foreign Guest detach uses only this tab's cached projection.
Backend-OFF Guest/Back remain unchanged. B2-B2 R1 now revokes a successful,
client-observed late OTP bearer through the existing bodyless logout endpoint
without installing that bearer locally or touching a current/foreign credential.
Malformed late responses invent no revoke authority. A minted session whose
verify response is lost before client observation, or whose cleanup cannot
complete, still needs a later server guarantee. B2-C account switching remains
deferred.

### WhatsApp Business Account webhook — merged on `main` (BD-DOCS-051)

**Status: PR #981 merged at
`main@5633cf61e3633e3f6f0e664f9baf6d09a07ce5aa`: GET LIVE, POST DARK 501.**
LIVE uses this page's repository-state definition: registered and implemented.
The merge does **not** establish server deployment, a Meta webhook subscription,
or production readiness. The design is frozen in ADR BD-DOCS-051
(`/decisions/whatsapp-business-account-adapter`), merged separately through
PR #984 (`579dca7e826c980d2ead25e41511b444802b2d4a`). This documentation
update makes no route, server, schema, activation, or deployment change.

The older `main` and candidate rows below are historical snapshots. References
to "this candidate" in the unchanged future-obligation bullets retain that
historical wording; the same four runtime/test file blobs are now on `main`
through #981. All future POST-activation obligations remain unimplemented.

| Baseline | `GET /api/v1/webhooks/whatsapp` | `POST /api/v1/webhooks/whatsapp` |
|---|---|---|
| **Current repository baseline:** `main@5633cf61e3633e3f6f0e664f9baf6d09a07ce5aa` (merged #981) | **LIVE** — Meta subscription verification | **DARK** — `501 NOT_IMPLEMENTED` |
| Historical `main@7ddb3971f078da93193b5cf22413ddb3aabf40ae` | **not registered** (no route) | **not registered** (no route) |
| Historical pre-merge candidate #981 @ `000f267f2fc494bc93574e246c05e7f7e2be385a` | **LIVE** — Meta subscription verification | **DARK** — `501 NOT_IMPLEMENTED` |

| Field | Current repository baseline @ `5633cf61e3633e3f6f0e664f9baf6d09a07ce5aa` (merged #981) |
|---|---|
| Auth and role boundary | GET is intentionally **unauthenticated** — Meta calls it with no BazarDrive session; it carries no BazarDrive user data. POST is dark. Possessing `WABA_WEBHOOK_VERIFY_TOKEN` grants no merchant, session, or authoritative write access. |
| Database writes / reads | **None.** Neither handler performs any PostgreSQL I/O; no contact, identity, or draft row is created. |
| PWA consumer or activation seam | **None.** No PWA cutover and no client seam; the Meta webhook subscription is not configured in the Developer Console until the intake slice ships. |
| Verification owner | `server/test/whatsapp-webhook.test.mjs` (hermetic, DB-independent) — executed by `server-ci` on Node 22. |

- **GET codes/responses:** `hub.mode != "subscribe"` → `400 INVALID_WEBHOOK_MODE`; `WABA_WEBHOOK_VERIFY_TOKEN` empty **or** the supplied `hub.verify_token` does not match (constant-time SHA-256 digest comparison; a missing or repeated `hub.verify_token` is rejected as a non-string before hashing) → `403 WEBHOOK_VERIFICATION_FAILED`; a match → the raw `hub.challenge` as `text/plain` with `200`. Fastify's automatic request logging is suppressed for this route so the verify token never reaches stdout.
- **POST:** `501 NOT_IMPLEMENTED` (`service: whatsapp-webhook`). Meta retries failed webhooks; the 501 is acceptable while dark because no live webhook subscription is configured. Before promotion to live — design frozen in ADR BD-DOCS-051, **none of this implemented or tested in this candidate**: `WABA_ID` / `WABA_PHONE_NUMBER_ID` / `WABA_APP_SECRET` become mandatory (no namespace built with an empty component); every processed webhook entry/change must have its WABA ID and receiving phone number reconciled against the configured identity before any contact/identity/draft write; **HMAC-SHA256 verification with `WABA_APP_SECRET` runs over the raw pre-parse request bytes**, completes before any domain write, and uses a constant-time digest comparison — accepting unsigned or unreconciled payloads in production is not permitted; and every admitted message must transactionally claim a persistent, database-unique `(WHATSAPP, subject_namespace, provider_message_id)` key before any contact/identity/draft mutation, that claim and mutation committing or rolling back atomically together, so a retried or re-batched redelivery of the same message never duplicates effects (see ADR BD-DOCS-051, *Idempotent processing*).
- **Identity namespace (unchanged):** an inbound WhatsApp message maps to `external_contact_identities` with `channel = WHATSAPP` and `subject_namespace = "waba:{WABA_ID}:phone:{WABA_PHONE_NUMBER_ID}"`; the canonical triple `(channel, subject_namespace, canonical_subject_key)` is the only allowed lookup key. WABA is transport, not merchant identity: `BD-MERCHANT-IDENTITY-CONTACT-AUTHORITY-01A/01B` own **canonical merchant/contact identity, merchant context, and the composed actor gate** — and nothing beyond that. **Quote approval, dispatch, and the delivery lifecycle are governed by separate downstream BazarDrive contracts, not by Identity/Contact Authority** (frozen contract, *Authority invariant 4* — a provider carries messages but does not own quote approval, delivery-order lifecycle, or driver assignment). Inbound context resolution ends at `resolveMerchantContext` (fail-closed on an unknown, ambiguous, conflicting, or revoked identity/binding/merchant, per the frozen contract's *Contact resolution contract*) and is **not** a portable authorization token; an authoritative operation composes `resolveAuthorizedMerchantActor` on its own separate branch, under its own transaction/lock boundary, per that contract's *External channel actor authorization*. Message parsing, contact creation/update, merchant context resolution, and delivery draft intake are each a separate, still-unauthorized slice — the intake follow-up is the established `BD-MERCHANT-WHATSAPP-INTAKE-01A` (not refrozen here). Before promotion to live — **none of this implemented or tested in this candidate**: the authoritative sender for each message is `messages[i].from`, read within its own entry/change — never `contacts[0].wa_id` or any other shared/batch-level field — validated by type/provider-form check → `normalizePhone()` → `isValidPhone()` before any canonical lookup or write (see ADR BD-DOCS-051, *Sender identity is derived per message, then validated*).

## Authority and invariants

- PostgreSQL and the server domain layer own order, offer, assignment and ride status after a feature is activated.
- Matching selection is one transaction: lock the open order, accept one offer,
  reject competing offers, create the assignment, accept the order and attempt
  to bootstrap the ride. A pre-existing `trip_id` is reread; the complete direct
  conflict-Ride invariant below — locked reread through commit, linkage, exact
  status/seed equality, current-acceptance timestamp binding, lifecycle
  consistency, and read-stable accounting for every `serializeRide()` field —
  must land before that ACK path is activated in the PWA.
- Terminal ride states `CANCELED`, `NO_SHOW` and `COMPLETED` cannot transition to a different state; saving the same terminal state is idempotent.
- `ride_events` is append-only. Polling advances by cursor and must not mutate history.
- Driver receipts are created only for completed rides and are write-once.
- PWA calls remain guarded. A live server route is not permission to activate a client cutover before its pilot blocker is closed.
- The service worker must continue to bypass `/api`; API responses are never an offline cache source.

### Matching selection identity

**Status: Current server contract; PWA runtime alignment shipped
(BD-RIDE-SELECTED-RESPONSE-IDENTITY-01A defined the contract, 01B implements
the PWA-side enforcement below — merged in PR #928).** This section does not
change the live route.

- **Request identity:** `POST /api/v1/matching/select` accepts exactly
  `{ orderId, driverId }`. `orderId` is the client-facing order business id and
  resolves the locked `orders.legacy_id` row. `driverId` is the driver's server
  user UUID exposed by `GET /api/v1/matching/offers` as `offer.driverId`.
- **Identifiers that are not inputs:** the server offer projection's `offer.id`
  and the PWA's browser-local/synthetic `responseId` are not accepted as
  substitutes for `driverId`. The server resolves the target live offer by the
  locked order plus the exact driver UUID.
- **Selectability:** the offer must belong to that order, still be `sent`, and
  not be expired. Missing, malformed, foreign, terminal, or expired candidates
  return a non-success response and produce no selection writes.
- **Authority and transaction:** only the authenticated order owner may select.
  One transaction locks the open order, accepts the target offer, rejects
  every other peer offer still in `status='sent'` (including one that is
  expired but not yet processed by the separate future TTL sweep), creates
  the `ACCEPTED` assignment, moves the order `CREATED -> ACCEPTED`, and
  attempts to bootstrap `trip_<orderId>` at `DRIVER_EN_ROUTE`. On a
  pre-existing `trip_id`, the current service rereads that row; the ACK section
  below freezes the complete direct conflict-Ride gate required before PWA
  cutover.
- **Success linkage:** the response returns `{ order, offer, assignment, ride }`.
  `offer.driverId` and `assignment.selectedDriverId` identify the same selected
  driver; `ride.tripId` is `trip_<orderId>`. A client-side response/chat id may
  be retained as local handoff metadata, but it cannot override these server
  identities. These public relations do not expose or prove the Ride row's
  hidden order/driver/passenger foreign-key equality; that remains a pilot gate
  defined below.
- **Conflict semantics:** concurrent selects have exactly one winner. A replay
  after the order is accepted currently returns `409 ORDER_NOT_OPEN`, including
  a replay for the same driver; idempotent success acknowledgement remains a
  future `BD-API-IDEMPOTENCY-01` (#826) concern.
- **PWA alignment (shipped, PR #928):** a click-time DOM/card id is intent
  only. `responses.js` re-resolves the exact current offer/card by requiring
  exactly one board candidate matching both DOM `driverId` and `responseId`
  simultaneously, then requires its canonical `offer.driverId` before any
  backend call, failing closed without an API call, local selection write,
  ride write, or navigation when the identity is stale, missing, foreign, or
  ambiguous (2+ matching candidates). An existing-ride pin-compatibility check
  runs both before the backend select call and again after it settles, closing
  a TOCTOU window where local state could change during the await. A pre-API
  pin mismatch fails closed with zero backend API calls, local order/ride
  writes, and navigation. A post-API pin mismatch fails closed after the
  fact — the server selection may already have succeeded — and prevents all
  subsequent local order/ride writes and navigation. The canonical Inbox
  demo order is excluded from backend authority even when the backend is
  enabled, so it never reaches the backend call at all. An ordinary canonical
  order with zero real local responses reconciles to the actual empty
  read/domain state (for both `state=list` and `state=selected`) instead of a
  stale non-empty board. It never substitutes a selected/first/latest driver.
  Behavioral negative-test coverage lives in
  `scripts/smoke-ride-selected-response-identity.mjs`.

### Matching select ACK handoff authority

**Status (reconciled 2026-11-30, #949): the server-side gates of this contract
are shipped; the Passenger select-consumption follow-up (#947) is the remaining
gap.** BD-RIDE-SELECT-ACK-AUTHORITY-01A (#931) froze the contract; since then:

- #934 shipped the complete direct conflict-Ride coherence gate under the
  conflict-row lock (`domain/select-conflict-ride.js`, rolled back on failure);
- #936 shipped PostgreSQL timestamp-precision preservation for that gate;
- #938 shipped the authoritative recovery acceptance/linkage invariant on every
  recovery path (`domain/select-recovery-linkage.js`);
- #940 shipped the authoritative-first Passenger Ride read/hydration and
  terminal reconciliation;
- #947 (`BD-RIDE-SELECT-ACK-AUTHORITY-01B-B`) remains open: the select-side PWA
  ACK / `409` / `5xx` / transport-ambiguity reconciliation in `responses.js`
  (outcome, revisit, stable negative board).

The paragraphs below are the frozen contract; where they describe a server
gate as "required" or "not implemented", read them as the acceptance criteria
that #934/#936/#938 now satisfy.

- **Exact success envelope:** `POST /api/v1/matching/select` returns
  `{ order, offer, assignment, ride }`. A coherent 2xx ACK requires non-array
  objects and all of these exact relations:
  `order.id === orderId`, `order.status === 'ACCEPTED'`, a non-empty `offer.id`,
  `offer.orderId === orderId`, `offer.driverId === driverId`,
  `offer.status === 'accepted'`, `assignment.orderId === orderId`,
  `assignment.selectedDriverId === driverId`,
  `assignment.status === 'ACCEPTED'`,
  `ride.tripId === 'trip_' + orderId`, and
  `ride.status === 'DRIVER_EN_ROUTE'`. The two `driverId` relations
  (`offer.driverId`, `assignment.selectedDriverId`) canonicalize both sides to
  lowercase before `===`: PostgreSQL's UUID type and this route's validation
  are case-insensitive, but the serializers always emit normalized lowercase.
  Every other relation above stays a raw case-sensitive `===`.
- **Complete direct conflict-Ride gate:** the focused `serializeRide()`
  projection exposes `tripId`, status and participant/display snapshots, but no
  `orderId`, `driverUserId`, or `passengerUserId`. The PWA must not invent or
  require those public Ride fields, but the public ACK matrix is necessary
  rather than sufficient. Before returning the ACK, the server must account for
  both the persisted selection seed and every field `serializeRide()` would
  expose. It must first re-derive the expected seed via the same
  `buildRideSeed(order, acceptedOffer)` the insert path uses and verify the
  persisted conflict row agrees on every selection-owned field: `trip_id`,
  `order_id`, `status === 'DRIVER_EN_ROUTE'`, `role`, `driver_user_id`,
  `passenger_user_id`, `passenger_name`, `passenger_initials`,
  `passenger_phone_masked`, `passenger_note`, `driver_name`, `driver_car`,
  `driver_rating`, `route_pickup_label`, `route_dropoff_label`,
  `order_offer_price`, and `ride_price`. UUID identities (`driver_user_id`,
  `passenger_user_id`) compare lowercased, same as the ACK's `driverId`
  relations above; every other nullable/string/numeric seed field compares by
  the server's canonical representation, matching exactly what
  `bootstrapRide()` persists.
- **Serializer closure:** exact seed equality does not exhaust the public
  projection. The direct gate must also account for `passenger_rating`,
  `driver_initials`, `route_eta_to_pickup`, `route_eta_to_destination`,
  `cancel_by`, `cancel_reason`, and every serialized timestamp. On a fresh
  `DRIVER_EN_ROUTE` insert those six columns are `NULL`. A non-default
  passenger/driver/route value may reach the ACK only when a named server-owned
  source validates it for this exact selection. Otherwise the direct path must
  reject the row, durably remediate it while holding the conflict-row lock and
  revalidate the persisted result, or neutralize it to `NULL`/unavailable
  through one server-owned projection policy shared by the select ACK and every
  later participant Ride read/hydration. An ACK-only neutralized copy is not
  sufficient: `GET /api/v1/ride-state/rides/:tripId` must never serialize the
  unvalidated raw value hidden by the ACK. Cancellation metadata must remain
  `NULL` for this non-canceled status. The post-accept lifecycle columns
  `approaching_at`, `arrived_at`, `started_at`, `completed_at`, and `canceled_at`
  must also remain `NULL`; a populated value contradicts the initial lifecycle
  and cannot become authoritative by being hidden after serialization.
- **Database timestamps:** `created_at`, `accepted_at`, and `updated_at` remain
  excluded from exact equality to `buildRideSeed()` or a client/current-request
  clock. That exclusion does not detach a conflict Ride from the selection being
  acknowledged. Comparing server timestamp instants, the direct gate must
  require `ride.accepted_at === updatedOrder.accepted_at`, where `updatedOrder`
  is returned by `markOrderAccepted()` in this exact select transaction. All
  three Ride timestamps must also be present, parse as server timestamps, and
  satisfy `created_at <= accepted_at <= updated_at`. An internally chronological
  Ride whose `accepted_at` belongs to an earlier acceptance therefore fails.
  Every `serializeRide()` field is seed-proven, bound to the current acceptance,
  lifecycle-consistent, validated by a named server-owned source, or neutralized
  by the read-stable policy above. The transaction and foreign keys do not
  establish these facts for an existing `trip_id`; the current conflict reread
  performs none of this validation. ACK consumption remains blocked until the
  complete gate is separately implemented.
- **Rollback on direct conflict-Ride invariant failure:** after `ON CONFLICT`
  reports an existing `trip_id`, the service must reread that Ride inside the
  select transaction using `SELECT ... FOR UPDATE` or an equivalent exclusive
  row lock and retain the lock through validation, ACK snapshot construction,
  and `COMMIT`. The plain current `findRideByTripId()` read is insufficient: a
  participant status write must serialize after the selection instead of
  advancing the Ride between gate and commit. A conflict Ride that is missing,
  was not read under that lock, has any linkage or seed mismatch, is in any
  status other than `DRIVER_EN_ROUTE`, has an `accepted_at` unequal to the
  current `updatedOrder.accepted_at`, contains a serializer-only value that is
  neither validated nor handled by the read-stable neutralization/remediation
  policy, violates the fresh lifecycle defaults, or lacks chronologically
  coherent database timestamps must throw or otherwise force `ROLLBACK`, not
  return via the ordinary `{ err: ... }` result path that commits. This contract
  does not authorize an unvalidated automatic refresh or overwrite of the
  conflicting row as an alternative to rollback. A future durable remediation
  option must be separately authorized, performed under the held lock,
  revalidated against the complete invariant, and observed by every later
  participant read. DB-gated transaction coverage must prove zero
  durable target-offer acceptance, peer rejection, assignment, order-status, or
  Ride writes after that failure and no authoritative Ride serialization or
  rendering. Focused negative coverage must exercise legacy/imported conflict
  rows whose linkage, seed fields, and `DRIVER_EN_ROUTE` status otherwise match
  but each serializer-only column is stale, each post-accept lifecycle timestamp
  is populated, the core timestamps are missing/non-chronological, or
  `accepted_at` is internally chronological but differs from the current
  `updatedOrder.accepted_at`. Concurrency coverage must hold a participant status
  transition behind the conflict-row lock until the selection transaction ends
  and prove that the transition cannot commit between ACK validation and the
  selection commit. Read-path coverage must
  perform a later participant GET after any permitted neutralized ACK and prove
  the raw stale value cannot reappear. Every stale case left neither validated
  nor safely remediated/neutralized must produce full rollback and no
  authoritative rendering. This in-transaction gate governs
  only the current selection attempt's conflict reread; it must never recognize
  a terminal (`COMPLETED`, `CANCELED`,
  `NO_SHOW`) or otherwise non-`DRIVER_EN_ROUTE` conflict Ride as a coherent
  ACK. Terminal recovery is authorized exclusively through the read-side
  reconciliation below, gated on that path's own independent proof of the
  exact committed selection via authoritative order/offer/assignment/Ride
  linkage and an allowed lifecycle status — never gated on proving the
  acceptance predates the current request, since a correctly linked terminal
  Ride may equally be the product of the very ambiguous request being
  reconciled.
- **ACK authority:** after a coherent ACK, it owns both the selected identity
  and the initial handoff once the complete direct conflict-Ride invariant above
  is enforced. The PWA must
  navigate from `ack.ride.tripId`; it must not run `acceptOrder`,
  `acceptDriverResponse`, `buildPassengerRideSeed`, or a replacement
  `saveActiveRide` as success authority. The acknowledged Ride or the existing
  participant-gated Ride read is the hydration source, but that read is
  authoritative only when it observes a durably remediated/revalidated row or
  applies the same server-owned validated-or-neutral projection as the ACK.
- **Hydration before render:** the acknowledged or reconciled server Ride must
  reach Active Ride before the screen chooses a visible branch. A reconciled
  `COMPLETED`, `CANCELED`, or `NO_SHOW` Ride must be fetched or carried into the
  terminal renderer before its early return; `tripId` plus status navigation is
  not sufficient hydration. A reconciled `ACCEPTED` Ride is held to the same
  hydration and projection-truth rule — the PWA must render or hand it off from
  authoritative data, never a demo or locally fabricated Ride.
- **Truthful projection:** backend-authoritative rendering must never preserve a
  demo or stale local Ride participant, route, fare, vehicle, payment, or chat
  value when that field is absent from the ACK/read and every other explicitly
  named authoritative source. The follow-up must consume authoritative data or
  omit/render the missing section neutrally. A value neutralized in a conflict
  ACK must remain neutralized on every later participant Ride read; a raw
  serializer result cannot restore it. The focused serializer currently
  exposes `driver.car` but no `vehicle`, `payment`, or `chat`; those gaps require
  explicit mapping, another separately authorized authoritative read/projection,
  or neutral UI — never merge-on-demo fallback.
- **Local metadata boundary:** browser-local/synthetic `responseId` may remain
  transient UI linkage only. It cannot replace `offer.driverId`,
  `assignment.selectedDriverId`, `ride.tripId`, Ride status, or a server-owned
  participant identity. No new backend-mode local Ride projection is required
  at the select seam.
- **Local conflict after commit:** a stale or incompatible local
  `trip_<orderId>` mirror cannot veto a coherent ACK. A later runtime slice must
  ignore, evict, or quarantine it before the authoritative handoff; cleanup is
  not a second local success write.
- **Responses revisit:** reopening `/responses` for the same backend order must
  reconcile authoritative accepted or terminal state before showing an
  empty/selectable board. The exact `ack.order` may replace, or the client may
  evict, the transitional cached `CREATED` order as replaceable UI cache only;
  no synthesized `acceptOrder` transition or local Ride is permitted. The
  accepted offer plus a linkage-validated Ride read drive the handoff. Pending,
  failed, malformed, or inconclusive reads render loading/error/uncertain state,
  never an empty board or demo fallback that hides a committed trip.
- **Malformed 2xx / HTTP 5xx / transport ambiguity:** never reconstruct local
  success and never blindly repeat the select mutation. Every HTTP 5xx observed
  after dispatch, including a proxy-generated `502` or `504`, is uncertain; it
  does not prove that the selection transaction failed or rolled back. Reconcile
  all of these outcomes with both owner
  `GET /api/v1/matching/offers?orderId=...` and participant
  `GET /api/v1/ride-state/rides/trip_<orderId>`. Recovery requires exactly one
  accepted offer plus the exact Ride in a valid post-selection lifecycle state
  (`ACCEPTED`, `DRIVER_EN_ROUTE`, `DRIVER_APPROACHING_PICKUP`,
  `WAITING_PASSENGER`, `IN_PROGRESS`, `COMPLETED`, `CANCELED`, or `NO_SHOW`).
  `ACCEPTED` is recoverable only through this read-side path; the direct
  in-transaction ACK gate above still requires the conflict/inserted Ride to
  be exactly `DRIVER_EN_ROUTE`. The offers read proves canonical driver identity; the Ride read alone cannot,
  because its public serializer exposes no driver UUID. Recovery does not
  inherit proof from the direct-ACK gate: `409 ORDER_NOT_OPEN` returns before
  that gate, and legacy/imported accepted orders may predate it. Before recovery
  may navigate, a server-owned check must independently validate that the
  authoritative owner order has `status === 'ACCEPTED'` and that the persisted
  Ride's order/driver/passenger/canonical-trip linkage agrees with that order,
  one accepted offer, the `ACCEPTED` assignment, and the authenticated owner.
  This gate applies to every pre-existing accepted order. An existing recovery
  read/coordinator may enforce it, or a separately authorized validated
  backfill/migration may establish the invariant before cutover; participant
  access and deterministic `tripId` are not proof. Missing proof, any mismatch,
  or any authoritative owner-order status other than `ACCEPTED` stays uncertain
  with no navigation. Focused recovery coverage must reject a partial/imported
  state where the offer and assignment are accepted and the Ride linkage
  otherwise agrees, but the authoritative owner order remains `CREATED`.
  Linkage, order status, and Ride lifecycle proof alone do not authenticate the
  serialized display snapshot. Server-owned recovery validation or a validated
  backfill must prove that persisted passenger, driver, route, and fare values
  agree with the applicable authoritative acceptance-time source. A field that
  cannot be validated must be omitted/null or explicitly projected unavailable
  and rendered neutrally, never used as display authority. Focused recovery
  coverage must include a correctly linked legacy/imported Ride with an allowed
  lifecycle but stale or unrelated passenger/driver/route/fare snapshots and
  prove that none of those unverified values is rendered.
- **Stable-negative proof:** one observation with no accepted offer and a `404`
  Ride is not proof that no commit occurred; both reads can race a select
  transaction that is still able to commit. Only server-coordinated
  stable-negative proof or a separately specified bounded-recheck protocol that
  observes both reads stably negative after the original mutation can no longer
  commit may close the uncertain outcome. Until then, and when bounded rechecks
  are exhausted or inconclusive, there is no success claim, navigation, local
  reconstruction, or repeated select mutation.
- **Conflict semantics:** `409 ORDER_NOT_OPEN` says only that the order is not
  open. It does not prove that another driver won and also occurs on a
  same-driver replay. Use the same read-side reconciliation before describing
  the winner. If the requested driver is the accepted offer and the Ride agrees,
  recover the committed success; if another driver is accepted, do not claim
  the requested selection succeeded, but the read Ride is the authoritative
  existing handoff. Inconclusive or disagreeing reads stay uncertain with no
  automatic mutation replay. Broad idempotent-success semantics remain #826.
- **Backend-off preservation:** the local prototype keeps its exact-response ->
  local order accept -> pure Ride seed -> local Ride persistence chain. This
  contract does not make those stores server authority or remove the fallback.
- **Runtime status at the October #949 review:** the server gates are live (#934, #936,
  #938) and the passenger Ride read is authoritative-first (#940). What is
  still open is the select seam itself (#947): `public/src/screens/responses.js`
  still discards the successful envelope, reconstructs a same-device local Ride,
  and lets a post-API local pin mismatch block navigation. Without that local success
  chain, a later `/responses` visit currently rereads a stale local `CREATED`
  order, filters the accepted server offer out of the selectable board, and has
  no local Ride handoff, so it can render a false empty state. (The
  `active_ride_passenger.js` terminal-renderer-before-read and demo-section
  merge gaps named in the original contract were closed by #940.) These are the
  explicitly recorded gates for the separately authorized
  `BD-RIDE-SELECT-ACK-AUTHORITY-01B — Consume authoritative select ACK in Passenger PWA`;
  01B must also wait for two separately authorized server-side gates: the
  complete direct conflict-Ride invariant (persisted
  order/driver/passenger/trip linkage, exact `DRIVER_EN_ROUTE` status,
  selection-owned equality against the canonical seed, equality of
  `ride.accepted_at` to the current authoritative `updatedOrder.accepted_at`,
  lifecycle-consistent timestamps, and read-stable validated-or-neutral
  accounting for every additional `serializeRide()` field, with a blocking
  conflict-row lock held through selection commit, full transaction rollback,
  and no authoritative rendering on any failure) on the `trip_id` conflict
  reread, and the
  separate recovery acceptance/linkage invariant (authoritative owner-order
  `status === 'ACCEPTED'`, independent linkage proof, and an allowed Ride
  lifecycle status) on every recovery path, including legacy accepted rows.
  Every serialized recovery snapshot must also be validated/backfilled or
  projected complete-or-neutral for unverified fields; this does not impose the
  direct gate's blanket current-seed equality on historical rows. Focused
  coverage must pin the `/responses` revisit, HTTP 5xx reconciliation, the
  pre-commit negative-read race, and both server gates independently. Direct
  negative cases must include legacy/imported conflict rows with matching
  linkage/seed/status but stale non-seed serialized values, invalid timestamp
  presence/order, or an old internally coherent `accepted_at`; concurrency must
  prove a participant transition cannot overtake validation/commit, and a later
  participant GET cannot resurrect a neutralized ACK value. Recovery cases must
  include an authoritative owner order
  still in `CREATED` and coherent linkage/lifecycle with stale
  passenger/driver/route/fare snapshots. Of these, the two server gates and
  their focused coverage are merged (#934, #936, #938); the `/responses`
  revisit, HTTP 5xx reconciliation and pre-commit negative-read race coverage
  belong to #947 and are not yet implemented.

### Ride transition authority - NO_SHOW

This is a contract-only staging-pilot rule. It does not activate the PWA backend seam and does not introduce a new ride status.

- **Canonical status:** `NO_SHOW` remains the existing terminal `RIDE_STATUS`; no `NO_SHOW_PENDING` or parallel lifecycle state is introduced.
- **Endpoint:** `PATCH /api/v1/ride-state/rides/:tripId/status` with `{ "status": "NO_SHOW" }`.
- **Authority:** the authenticated session user must be the assigned ride driver. Client-supplied role or cancel actor fields never grant authority.
- **Allowed transition:** `WAITING_PASSENGER -> NO_SHOW`.
- **Server-derived fields:** `status=NO_SHOW`, `cancel_by=driver`, `cancel_reason=passenger_no_show`, `canceled_at` from server time.
- **Transaction:** lock ride -> validate actor and from-state -> update ride -> append status-change event -> commit.
- **Idempotent replay:** `NO_SHOW -> NO_SHOW` returns the acknowledged ride without re-stamping the terminal timestamp or duplicating the ride event.
- **Wrong actor:** passenger attempt -> `403 FORBIDDEN`.
- **Wrong non-terminal from-state:** driver attempt outside `WAITING_PASSENGER` -> `409 RIDE_TRANSITION_NOT_ALLOWED`.
- **Different terminal state:** existing terminal freeze -> `409 RIDE_TERMINAL`.
- **Ownership:** role/actor enforcement belongs to #830 `BD-AUTH-POLICY-01`; retry/conflict/idempotency belongs to #826 `BD-API-IDEMPOTENCY-01`.
- **Migration:** none for this contract slice; existing rides schema already carries cancel actor/reason and terminal timestamp.
- **Activation:** this docs contract does not authorize server/runtime implementation or client cutover.

## Pilot blockers and delivery slices

| Slice | Depends on | Exit condition |
|---|---|---|
| **BD-BACKEND-BASELINE-01** (#821) | Epic #820 | Live/dark matrix, ownership, envelopes, checks and docs are reconciled. |
| **BD-BACKEND-DEPLOY-01** (#823) | Baseline | Staging API/PostgreSQL 16 deploy and rollback are reproducible. |
| **BD-AUTH-HARDEN-01** (#824) | Baseline + staging | OTP delivery, per-phone/IP throttling and no-code-echo policy are tested. |
| **BD-AUTH-SESSION-01** (#829) | Auth hardening | Session transport, expiry, rotation and revocation are frozen and tested. |
| **BD-AUTH-POLICY-01** (#830) | Session lifecycle | Granted roles and minimum driver readiness are server-enforced. |
| **BD-CHAT-AUTH-01** (#825) — **done** (#1151, #1155) | Session + role policy | Ride participation determines sender identity. Terminal rides reject new messages. Stored retries are idempotent. The rate limit applies per sender and thread. |
| **BD-API-IDEMPOTENCY-01** (#826) | Frozen endpoint contracts | Mutation retries and concurrency preserve exactly-once/write-once invariants. |
| **BD-E2E-MULTIDEVICE-01** (#831) | Auth, policy, chat and idempotency | Two sessions complete the PostgreSQL 16 vertical slice. |
| **BD-OBS-PILOT-01** (#827) | Staging + vertical slice | Redacted logs, metrics, alerts, backup/restore and rollback are rehearsed. |
| **BD-BACKEND-ACTIVATE-01** (#828) | All prior gates | Staging activates first; production pilot is allow-listed and reversible. |

## Pilot envelopes and error codes

The pilot contract preserves each endpoint's current success body; introducing a global success wrapper requires a versioned contract change. Product-route errors cross the API boundary as a stable JSON object:

```json
{
  "error": "Human-readable summary",
  "code": "STABLE_MACHINE_CODE",
  "retryable": false
}
```

Operational exception: `GET /api/v1/readyz` does not use the product problem object. A failed readiness check returns HTTP 503 as `{ status: 'degraded', db: 'down' | 'schema-incomplete' }`; success is `{ status: 'ready', db: 'up' }`. Neither envelope includes `error`, `code` or `retryable`.

The route-owned machine-code inventory below is descriptive of the existing routes. The server fallback also preserves Fastify `err.code` for non-validation 4xx failures, so those framework codes are an explicit part of the current boundary. Changing or normalizing a code requires an explicit contract update rather than a silent PWA translation:

| Boundary | Current success envelope(s) | Current machine codes |
|---|---|---|
| Operational health/readiness | `{ status, service }`, `{ status, db }` (including readiness HTTP 503) | None; `/readyz` failure intentionally bypasses the product problem object |
| Auth/session | `{ user }`, `{ ok, expiresInSeconds, devCode? }`, `{ token, user }`, `{ ok: true }` | `503 SESSION_LOOKUP_FAILED`, `503 SESSION_REVOKE_FAILED`. OTP: `400 INVALID_PHONE`, `401 OTP_INVALID`, `403 OTP_DISABLED` (public stand), `429 OTP_RATE_LIMITED`, `429 OTP_LOCKED`, `503 SESSION_REPLACEMENT_FAILED` (verify). `OTP_RATE_LIMITED` and the hourly failed-check limit for `OTP_LOCKED` include `Retry-After` and `retryAfterSeconds`. The per-code `OTP_LOCKED` has no retry hint. Role switch: `401 UNAUTHENTICATED`, `403 PHONE_NOT_VERIFIED`, `403 ROLE_NOT_GRANTED`, `503 ROLE_SWITCH_FAILED`. Input errors use `VALIDATION` |
| Telegram sign-in | `{ token, user }` | `400 VALIDATION`, `400 TELEGRAM_NO_USER`, `401 TELEGRAM_INVALID`, `401 TELEGRAM_EXPIRED`, `403 PHONE_REQUIRED`, `403 TELEGRAM_REVOKED`, `409 TELEGRAM_REPLAYED`, `429 TELEGRAM_RATE_LIMITED` (with `Retry-After` and `retryAfterSeconds`), `503 TELEGRAM_DISABLED`, `503 SESSION_REPLACEMENT_FAILED` |
| Driver enrollment | `{ enrollment, roles }` | `401 UNAUTHENTICATED`, `403 PHONE_NOT_VERIFIED`, `503 SESSION_LOOKUP_FAILED`. POST also returns `400 VALIDATION` or `409 ENROLLMENT_STATE_CONFLICT` |
| Orders | `{ items }`, `{ order }` | `401 UNAUTHENTICATED`, `503 SESSION_LOOKUP_FAILED`. Writes: `403 PASSENGER_ROLE_REQUIRED`, retryable `503 AUTHORITY_LOOKUP_FAILED` on account-authority read failure. Create: `400 UNKNOWN_PLACE`, `409 ORDER_LIMIT`. Edit/cancel: `404 ORDER_NOT_FOUND`, `403 FORBIDDEN` for another owner's order, `409 ORDER_NOT_EDITABLE` (edit) or `409 ORDER_NOT_CANCELABLE` (cancel). Input errors use `VALIDATION` |
| Matching/offers/select | `{ offer }`, `{ items }`, `{ order, offer, assignment, ride }` | `SESSION_LOOKUP_FAILED`, `UNAUTHENTICATED`, `AUTHORITY_LOOKUP_FAILED` (retryable 503), `ORDER_NOT_FOUND`, `ORDER_NOT_OPEN`, `VALIDATION`. Submit offer: `DRIVER_ROLE_REQUIRED`, `CANNOT_OFFER_OWN_ORDER`, `VEHICLE_PLATE_REQUIRED`, `VEHICLE_PLATE_INVALID`. List/select: `PASSENGER_ROLE_REQUIRED` or `FORBIDDEN`. List: `RIDE_RECOVERY_UNVERIFIED`. Select: `CANNOT_SELECT_SELF`, `OFFER_NOT_FOUND`, `DRIVER_NOT_ELIGIBLE` |
| Ride state | `{ items }` (discovery), `{ ride }` | `SESSION_LOOKUP_FAILED`, `UNAUTHENTICATED`, `RIDE_NOT_FOUND`, `FORBIDDEN`, `RIDE_RECOVERY_UNVERIFIED`, `INVALID_STATUS`, `INVALID_CANCEL_METADATA`, `CANCEL_REASON_REQUIRED`, `INVALID_CANCEL_REASON`, `RIDE_ROLE_FORBIDDEN`, `RIDE_TRANSITION_NOT_ALLOWED`, `RIDE_TERMINAL`, `ORDER_LIFECYCLE_MISMATCH`, `VALIDATION` |
| Realtime poll | `{ tripId, status, events, cursor }` | `SESSION_LOOKUP_FAILED`, `UNAUTHENTICATED`, `RIDE_NOT_FOUND`, `FORBIDDEN`, `VALIDATION` |
| Chat | `{ items }`, `{ message }` | `SESSION_LOOKUP_FAILED`, `UNAUTHENTICATED`, `CHAT_NOT_FOUND`, `CHAT_CLOSED`, `CHAT_RATE_LIMITED` (with `Retry-After`), `INTERNAL`, plus uniform `VALIDATION` |
| History/receipts | `{ items }`, `{ receipt }` | `SESSION_LOOKUP_FAILED`, `UNAUTHENTICATED`, `RIDE_NOT_FOUND`, `FORBIDDEN`, `RIDE_NOT_COMPLETED`, `RECEIPT_FARE_UNKNOWN`, plus uniform `VALIDATION` |
| Dark routes | problem object | `NOT_IMPLEMENTED` |
| Uniform server fallback | problem object | `VALIDATION`, `NOT_FOUND`, `INTERNAL`, `BAD_REQUEST`; other non-validation 4xx preserve Fastify `err.code`, including `FST_ERR_CTP_EMPTY_JSON_BODY` and `FST_ERR_CTP_INVALID_JSON_BODY` |
| Client-only transport | n/a | `BACKEND_DISABLED`, `NETWORK`, `ABORTED`, `HTTP_<status>`, `UNKNOWN` |

A route that currently emits a different code is a baseline mismatch to resolve in its implementation slice, not a reason to silently translate errors in the PWA.

## Purpose of Mini Yonder Backend Spine

Mini Yonder Backend Spine answers one question:

```text
Where is a feature broken across the data chain?

screen → frontend state → API contract → service rule → database table → migration → check → issue
```

It should make backend and database gaps visible before a UI screen grows into a polished but unsafe mock.

## Feature screens

| Screen | Purpose | First data source |
|---|---|---|
| Backend Spine | Module map for Auth, Profiles, Orders, Responses, Rides, Chat, Media, Notifications and Reports. | Static catalog |
| Data Trace | One selected screen traced through state, API, database, smoke and issue. | Screen contract + catalog |
| API Contracts | Endpoint cards with auth, role guard, transaction and DB writes. | API catalog |
| DB Schema | Tables, relations, migrations and missing constraints. | DB catalog |
| Contract Diff | Frontend/API/DB mismatch detector. | Contract catalogs |
| Issue Generator | Generates a scoped backend prompt/issue from detected gaps. | Diff findings |

## Build integration

This slice updates governed docs, not runtime:

```text
docs-site/docs/processes/backend-spine-inspector.md
server/README.md
```

The page must remain governed by the Mini Yonder frontmatter passport and visible from `sidebars.js`. Required repository checks are:

```bash
cd docs-site && npm run check
node scripts/check.mjs
node scripts/dispatcher.mjs
```

## Runtime boundaries

This docs baseline must not touch:

- `public/` runtime PWA files;
- `public/sw.js` or service worker cache lists;
- CSP in `public/index.html`;
- Mapbox loaders, adapters or token policy;
- backend server code;
- database migrations.

The Inspector remains a docs/catalog feature. The server baseline above describes existing runtime; it does not activate or modify it.

## Future catalog shape

A future catalog slice may introduce machine-readable files such as:

```text
public/src/yonder/backend_catalog.js
public/src/yonder/api_catalog.js
public/src/yonder/db_catalog.js
public/src/yonder/contract_diff.js
```

The docs-site equivalent can later mirror those catalogs under `docs-site/governance/` if Mini Yonder needs to validate them as governed docs data.

## Backend contract fields for screen contracts

Each critical screen contract should include:

```text
Backend contract:
- API endpoints
- DB tables
- DTO input
- DTO output
- auth guard
- role guard
- status authority
- transaction required
- migration needed
- smoke needed
```

## Detection rules

Mini Yonder Backend Spine should flag:

1. screen status is missing from the backend enum;
2. critical status can be changed from frontend only;
3. endpoint is live but has no required role guard;
4. endpoint writes several tables but has no transaction requirement;
5. route coordinates exist in UI but have no DB fields;
6. passenger and driver snapshots share a mutable object;
7. ride history mirrors between roles;
8. chat is not authorized against its order or ride;
9. migration exists without smoke coverage;
10. smoke exists but does not pin the authority boundary;
11. a PWA cutover is active while its backend module is dark or pilot-blocked.

## Working issue

This baseline is delivered by **BD-BACKEND-BASELINE-01 (#821)** under **Epic #820**.

In scope:

- reconcile the server README, Backend Spine and data-layer documentation;
- record live, dark and pilot-blocked modules;
- pin auth/role authority, DB ownership, PWA seams and test ownership;
- freeze pilot envelope/error-code expectations;
- leave runtime and migrations unchanged.

## Acceptance checklist

- [x] Current-state matrix names each module as live, dark or pilot-blocked.
- [x] Auth/role guard, DB ownership, PWA seam and verification owner are recorded.
- [x] Pilot envelope and error-code policy is explicit.
- [x] Runtime PWA, backend code, migrations, service worker, CSP and Mapbox are out of scope.
- [ ] `cd docs-site && npm run check` passes.
- [ ] `node scripts/check.mjs` passes.
- [ ] `node scripts/dispatcher.mjs` passes.
