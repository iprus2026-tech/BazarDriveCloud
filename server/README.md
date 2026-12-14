# `/server` — BazarDrive backend (Phase 1)

> Per ADR **BD-DOCS-041** (`docs-site/docs/decisions/backend-home-and-stack.md`), the
> self-hosted Node service lives here. It contains the ordered PostgreSQL schema,
> repository layer and Fastify application. Several Phase-1 routes are implemented
> and database-backed, but the system is **pilot-blocked**: it is not a production
> deployment and live server routes do not imply that the PWA may activate them.
> Current authority and activation tracking live in **BD-BACKEND-BASELINE-01 (#821)**
> under **Epic #820**.

## Running the server

```bash
cd server
nvm use                 # Node 22 (server's own .nvmrc; the repo root .nvmrc pins 22 too)
cp .env.example .env    # set DATABASE_URL (Postgres 16); ALLOWED_ORIGIN in prod
                        # RECEIPT_COMMISSION_PERCENT: receipt commission, decimal 0..100 (unset = 12)
                        # DRIVER_ENROLLMENT_AUTO_APPROVE: true|false (unset = false) — local stand
                        #   only; approves driver applications at once; forbidden in production
npm ci
npm run migrate         # apply migrations/*.sql in order
npm run seed            # dev seed (stub — per-entity seeders land with their module PRs)
npm run dev             # node --watch; or `npm start` / `docker compose up`
npm test                # node:test — enum-parity + route smokes
```

Driver applications are decided by an operator with `npm run ops:driver`, which uses the
same `DATABASE_URL` (BD-AUTH-POLICY-01B-A, `docs/driver-role-grant-contract.md` §1). It
prints the account id and a masked phone, never a token. Exit codes: 0 ok, 1 refused
(nothing written), 2 usage, 3 runtime error.

```bash
npm run ops:driver -- list                                   # pending applications
npm run ops:driver -- approve +79000001004 --reason "docs checked" [--by alice]
npm run ops:driver -- reject  <phone|userId> [--reason "..."]
npm run ops:driver -- revoke  <phone|userId> [--reason "..."]  # removes the driver grant
```

The decision logic lives in `src/services/driver-enrollment/decisions.js`
(`decideDriverEnrollment`). The command is only its CLI adapter, so a later bot or admin
route can call the same function.

The @BazarDriveBot webhook is registered by the owner with `npm run ops:telegram`
(BD-TG-BOT-01, #1128), and `set` only once a public tunnel is up. A token has exactly one
update receiver, so run `info` first. It reads `TELEGRAM_BOT_TOKEN` and
`TELEGRAM_WEBHOOK_SECRET` from `.env` and prints neither. Exit codes: 0 ok, 2 usage,
3 configuration or Telegram error.

```bash
npm run ops:telegram -- info                          # current webhook, pending updates, last error
npm run ops:telegram -- set https://<public base URL> # <base>/api/v1/webhooks/telegram, message updates only
npm run ops:telegram -- delete                        # remove the webhook (pending updates are kept)
```

## Current route baseline

`LIVE` means registered and implemented, with database I/O where the route contract
requires it; the liveness route intentionally performs no I/O. `DARK` means the seam is
present but intentionally not implemented; `PILOT-BLOCKED` means code exists but an authorization,
delivery, operations or activation gap still prevents pilot use.

| Module / route | State | Boundary that matters before pilot |
|---|---|---|
| `GET /api/v1/health`, `GET /api/v1/readyz` | LIVE | Readiness checks database connectivity and migration state. |
| `/api/v1/auth/*` | LIVE / PILOT-BLOCKED | Session and OTP request/verify exist. `GET /session` returns the account's current `roles`. `PUT /session/active-role` switches the current session to a granted role and seeds the next login. Verify revokes a presented live bearer of the same account in the login transaction, or fails with 503 (`docs/driver-role-grant-contract.md` §2). OTP limits are on (BD-AUTH-HARDEN-01 #824): codes of `OTP_LENGTH` digits (default 6), with `codeLength` in the request response; per hour, a resend pause and a cap per phone, a cap per source address, and a cap on failed checks per phone across codes; a refusal is 429 `OTP_RATE_LIMITED` / `OTP_LOCKED` with `Retry-After`; codes older than a day are swept. `POST /telegram` signs in with Telegram Mini App initData (BD-AUTH-TELEGRAM-01, ADR BD-DOCS-052): HMAC with `TELEGRAM_BOT_TOKEN`, `auth_date` at most `TELEGRAM_INITDATA_MAX_AGE_SECONDS` old (default 600, 10 minutes), a one-time exchange, 30 attempts per hour per address and 10 per Telegram id; only an identity linked by a contact shared in the bot signs in (`PHONE_REQUIRED` otherwise); the session is `auth_method = telegram` with a TTL of `TELEGRAM_SESSION_TTL_SECONDS` (default 604800, 7 days), and replacement is same-account and same-method. Without the token it answers 503 `TELEGRAM_DISABLED`. OTP delivery and final session policy remain. |
| `/api/v1/orders` | LIVE | The created-order feed requires a session (401 without one, BD-ORDERS-PUBLIC-PROJECTION-01 #1125). The owner sees an order in full. Everyone else sees the street without the house, or no address when it cannot be parsed, with no coordinates and no comment. The point schema is strict. A passenger may have at most 5 open orders (409 `ORDER_LIMIT`). A point may name a catalog place (`placeId`, #1160): everyone else then sees the catalog name and pickup point; an unknown `placeId` is 400 `UNKNOWN_PLACE`. Create requires a live authenticated session; `phone_verified` and passenger-role enforcement remain pilot gates. The owner may change an open order in place (`PATCH /:orderId`, #1188): the price, the time and the comment, never the route; once a driver is selected, or the order is canceled, the answer is 409 `ORDER_NOT_EDITABLE`. A price change rejects the open offers (drivers offer again); a time or comment change keeps them, marked `previousTermsAt`. A new price sent without a label gets a label for that price, and a new comment replaces the passenger snapshot's copy too. The owner may also withdraw an order that has no driver (`POST /:orderId/cancel`, #1049; 409 `ORDER_NOT_CANCELABLE` otherwise). |
| `/api/v1/matching` | LIVE / PILOT-BLOCKED | Owner/self-offer checks exist. Offer creation requires a live session of a granted, active driver with a verified phone (403 otherwise); line readiness (documents, shift, vehicle — #830) is not enforced yet. An offer price, when given, is above zero (400 otherwise): a zero bid would become a ride whose receipt cannot be written. There is one offer per order and driver: a repeated `POST /offers` gives a still-open offer the details it carries, so a revised bid replaces the first; details it omits and the original expiry are kept, and once the passenger has selected the answer is 409 `ORDER_NOT_OPEN`. An offer rejected because the passenger changed the order's price (#1188) may be sent again: that is a new bid, with the price and message of the new request and a fresh expiry; every other rejection is final. |
| `/api/v1/ride-state` | LIVE | Participant-only; terminal freeze and append-only events are authoritative. `GET /active` lists the caller's own unfinished rides as `{ tripId, status, role }` (newest first, at most 5; `?role=driver|passenger` narrows to that side before the limit) so a participant who lost the trip id can find the ride; the ride body is still served only by the gated `GET /rides/:tripId`. |
| `/api/v1/realtime/poll` | LIVE | Participant-only cursor polling; WebSocket/SSE push remains dark. |
| `/api/v1/history` | LIVE | Authenticated reads; completed-ride receipt write is driver-only and write-once, with server-derived amounts (interim fare basis = the price fixed at `/select`, commission from `RECEIPT_COMMISSION_PERCENT`, tip 0; client amounts ignored — `docs/ride-state-receipt-authority-contract.md` §3). |
| `/api/v1/drivers/enrollment` | LIVE / PILOT-BLOCKED | Driver application: a live session with a verified phone applies (`POST`) and reads its status (`GET`). Approval, rejection and revocation are operator decisions (`npm run ops:driver`), which add or remove the `driver` grant in the same transaction. The approved grant is not line readiness (documents, shift and vehicle remain #830). See `docs/driver-role-grant-contract.md` §1. |
| `/api/v1/chat` | LIVE | Authorized by ride participation (BD-CHAT-AUTH-01 #825). Only the `trip-<tripId>` thread of a real ride is served, to its passenger and driver. The sender role comes from the session, not the request. No session gets 401; another person's or an unknown thread gets the same 404 `CHAT_NOT_FOUND`. Writing is closed with 409 `CHAT_CLOSED` once the ride is terminal; a re-send of a message stored before that (same `clientMsgId`) still returns the stored message. A message needs at least one non-whitespace character (400 otherwise). Senders are limited to 30 messages a minute per thread (429 `CHAT_RATE_LIMITED` with `Retry-After`). |
| `POST /api/v1/webhooks/telegram` | LIVE / PILOT-BLOCKED | The @BazarDriveBot webhook (BD-TG-BOT-01 #1128). No session: a wrong or missing `X-Telegram-Bot-Api-Secret-Token` is 401 `WEBHOOK_UNAUTHORIZED`; with the right one every update is 200, so Telegram does not redeliver it. Only a private-chat message from a person is answered. `/start` without a confirmed number sends the consent text (ADR BD-DOCS-052 R9, link to `/#/rules` until #1154) with the «Поделиться номером» contact keyboard; with a number it removes the keyboard, then shows the Mini App button. The sender's own contact, after the consent text, goes to the M4 intake `linkTelegramContact`. Replayed `update_id`s and the consent marks are kept in memory, bounded; after a restart a contact gets «Нажмите /start ещё раз.» and is not stored. Until `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` and `TELEGRAM_MINIAPP_URL` are all set it answers 503 `TELEGRAM_BOT_DISABLED`. The webhook is not registered until the public tunnel exists. |
| Availability, route price, notifications, safety | DARK | No pilot contract or activation. |
| Metrics | DARK | Observability policy is not frozen. |

Current contract notes:

- `GET /api/v1/auth/session` resolves identity from a live bearer session and reads current grants and the owner's name from its account row.
- OTP verification reads the latest live OTP and commits the attempt increment before the success transaction. On a correct code, one transaction consumes the OTP, upserts/verifies the user and inserts the session; the separately committed attempt count persists on failed verification.
- Order and offer creation require a live authenticated session. They expose `phoneVerified` but do not enforce it yet.
- Product-route errors use `{ error, code, retryable }`. `GET /api/v1/readyz` is an operational exception: failure is HTTP 503 `{ status: 'degraded', db }` without a machine code.
- The fallback preserves Fastify `err.code` for non-validation 4xx failures, including `FST_ERR_CTP_EMPTY_JSON_BODY` and `FST_ERR_CTP_INVALID_JSON_BODY`.

The detailed current-state matrix, PWA seams, error-code policy and delivery dependencies
are governed by
`docs-site/docs/processes/backend-spine-inspector.md`.

## Own profile name (#1262)

### Client ownership at upgrade and logout (R3)

The Backend remains the authority for identity, profile and orders. A bearer
may travel only to the Backend address (including its path) recorded when it
was minted. A pre-binding bearer is **not** tried against the current
configuration, even when a local user ID matches. Use fresh sign-in instead.
The client does not follow API redirects or reuse HTTP-cached session reads.

| Transition | Local effects |
|---|---|
| UNBOUND/UNVERIFIED → HIDDEN_PENDING_REAUTH | Quarantine a completed pre-R2 account before a wizard write or replacement credential. The last confirmed credential's subject and its matching prior tab draft can attribute the *data* to an endpoint; neither authorizes a request. A 401 or missing endpoint binding does not erase the slot. |
| SAME_OWNER_RESTORE → VERIFIED_OWNER | Fresh authenticated session GET must match the candidate and the retained endpoint and subject. Only then expose the profile, favorites, garage/documents and drafts; project the server name. Missing historical endpoint evidence is not a match: keep ambiguous data hidden rather than silently disclosing or destroying it. |
| OTHER_OWNER_ISOLATE | Only after fresh confirmation, verify removal of the preceding owner's data before relabelling the slot. Credential rotation alone is not a logout. |
| Pending order/publication | Capture Backend, credential, owner and slot generation at dispatch. A superseded response cannot write an order mirror, clear a successor draft, or report success for its screen. This does not undo a write already accepted by the server. |
| CLEANUP_PENDING → VERIFIED_CLEARED | After confirmed logout, fence the slot, remove the owned credential, verify local stores, tab name draft and reset profile before retiring the generation. A partial failure stays hidden, including in backend-OFF mode; retry local cleanup without reviving or re-revoking a session. |
| Worker activation | Only public app assets belong in Cache Storage. Session/profile and all API paths, including same-origin prefixed paths, bypass worker cache. Activation does not clear Web Storage. |

### Client data ownership and reauthentication (R2)

The R3 rules above supersede the original upgrade and explicit-logout cases below.

R1 detached a rejected credential correctly, but used the resulting missing
credential ID as evidence that the disk belonged to a different person. It
reset the account before the confirming GET, ignored a 401 after editor disposal,
and compared delayed logout events only with the latest credential.

The backend identity is the configured API base (including its path, without
trailing slashes). A **confirmed owner** is that base plus the user ID from a
fresh, matching bearer session read. The server owns names, identity, roles
and verification. The local profile, car/documents, favourites, order and
publication drafts and other user-scoped stores occupy one origin-wide cache
slot. Its durable owner stamp contains the non-secret API address, user ID, a
random data generation and a legacy-draft compatibility flag. No credentials,
query strings or fragments in the address. This is a label for preserving or
erasing data, **never admission**.

| Transition | Authority, local contents and name draft |
|---|---|
| Current write gets 401, including after navigation | Check the captured backend, bearer, user, session and credential write version. Reject the matching tab session, cancel stale confirmations, hide the profile and block protected routes. Retain the stamped disk contents and that owner's tab draft. Only a still-mounted editor drives its own OTP UI; a different credential/backend is untouched. |
| OTP pending, denied, failed session GET or reload during recovery | No protected projection; no owner change or disk reset on the strength of a local ID or OTP candidate. Temporary login UI must not overwrite the retained profile. |
| Fresh GET confirms same backend and owner, same data generation | Restore the existing local profile and stores; project the current server name. A completed profile returns to its editor/profile, not full registration. An incomplete wizard still needs its normal completion. Retrying a name write requires explicit consent. Credential rotation alone is not logout. |
| Fresh GET confirms another owner/backend | Before product admission or a confirmed-credential broadcast, clear the former owner's user-scoped stores and tab draft, start a new generation and project only the new account. Unowned legacy/demo data retains the existing clean-first-login boundary. |
| Confirmed explicit owned logout/full reset | End the data generation, clear account stores and the local tab draft. A stale/foreign tab may detach itself, not erase the replacement account. Device/global preferences are not account data. |
| Other tab handles a late or duplicate boundary event | Compare the tab draft's base, owner and generation with **current durable data ownership**, also on draft read. Remove the physical stale sessionStorage key; never remove a matching post-login draft just because an old event arrived. No OTP, phone, bearer or session secret in the owner/generation record. |
| Worker activation | Only versioned Cache Storage is replaced. Web Storage belongs to the account lifecycle, not the worker. On upgrade, establish a legacy profile's binding only after checking its session; do not infer server name from a cache. |

These are application/UI isolation boundaries, not encryption against scripts
already executing with same-origin storage access. No server API or schema change.
Closing a tab discards its sessionStorage draft; reload alone does not. A
confirmed, pre-R2 profile can attach its matching legacy draft on first upgrade.
After a boundary, a draft without the current generation cannot be restored.
Backend OFF remains a local demo for an unbound slot; it cannot open a retained
server account as a demo profile when its backend is unavailable.

Rollback is client-only and requires a separately approved release: keep local
data and its ownership fence, use a forward SW cache version, and recheck
session recovery before reopening the flow. R1 alone lacks the generation and
same-owner recovery guarantees. Do not repair a rollback by wiping Web Storage
or changing the database.

### Wire contract

Passenger and Driver share one name per account, not per role, device, phone input or
session. The existing `users.first_name`, `last_name` and `display_name` columns are
nullable text. No insert, migration or backfill is needed. OTP proves identity; it
does not accept profile fields. Telegram's existing fill-if-empty rule is unchanged.

- Read: `GET /api/v1/auth/session` adds `user.profileName: {firstName, lastName, displayName}`
  for the bearer owner only. A component can be null. Existing first/last names are
  displayed together; a legacy display-only name is preserved. An entirely unnamed
  account gets a neutral UI label, never its phone. A display-only name is shown as
  such in the editor, not split or copied into the input fields. Leaving the pair
  unchanged closes/continues without validation or a PUT. Anonymous reads still return `{user:null}`.
- Write: `PUT /api/v1/auth/session/profile-name`, JSON object containing **exactly**
  `firstName` and `lastName` strings, no query parameters. Reject control characters
  and unpaired surrogates, normalize to NFC, trim and collapse whitespace. Limits
  after normalization: first name 1–64 Unicode code points; surname 0–64 (empty
  stores NULL). The server derives display name; it never accepts an owner, display
  label, role, grant, phone or verification flag from the client.
- The transaction locks the account then rechecks its live session. Both must have a
  verified phone. The last serialized explicit save wins as a whole; repeating the
  normalized pair is a no-op. Success: 200 `{userId, sessionId, profileName}`.
  Invalid request: 400 (body over 4 KiB: 413); absent/expired/revoked session: 401; unverified: 403;
  DB failure: retryable 503. Session and name responses are not HTTP-cacheable.
- Backend ON: a session read supplies the confirmed name. Typing prepares a draft;
  a DOM-only change (e.g. autofill) discovered on Continue is a **proposal**, not
  consent to upload it. Show the proposed pair and offer Save or Keep unchanged.
  Confirm only a matching 200 acknowledgement for the same account, backend and
  session. A lost response or invalid acknowledgement leaves the outcome unknown;
  no automatic retry. A manual retry is a new last-write-wins request.
- A 401 for the current attempt invalidates this tab's session confirmation and
  onboarding handoff. Neither Skip, Back nor Finish can complete an authenticated
  wizard on the old snapshot. Require a fresh login; keep the draft for the same
  backend/account. A 403 denies the edit, not the session. A 404 indicates an
  incompatible endpoint; 400 requires correcting the fields, 413 a smaller raw
  request. Only temporary failures (including network/503) or an unconfirmed save
  offer an unchanged manual retry.
- The draft is tab-local. A confirmed external logout or different account removes
  the receiving tab's draft from sessionStorage; a same-owner credential rotation or
  transient failure does not. A different backend cannot restore it. Neither skip,
  login, nor a legacy device cache uploads a name. Backend OFF retains local editing.
  Rollback is code-only: older clients ignore the additive read fields; rolling back
  the endpoint leaves saved names intact and new clients must not report a local save.

## Public places catalog (BD-ORDERS-PUBLIC-PLACES-01, #1160)

`src/domain/public-places.js` is the server catalog of public places, served by `GET /api/v1/places` (no session):
- Sheremetyevo terminals B, C and D;
- the Moscow railway stations.

Each entry has an id, a name, a kind and a `pickup` point. The pickup point is **where a passenger gets into a taxi**, not the centre of the building. The entry also has `pickupConfirmed` and the OSM `building` it is known by. The owner confirms airports and pickup points (2026-10-26: SVO B/C/D, stations). Vnukovo, Domodedovo and Zhukovsky are added by a later PR once confirmed. The catalog changes only by PR.

Coordinates: © OpenStreetMap contributors, ODbL (<https://www.openstreetmap.org/copyright>). Each entry names its OSM object, for example SVO B is `relation/10727419`.

## Public profile — `PUBLIC_EXPOSURE=true` (BD-STAND-PUBLIC-01, #1124)

Use it for a stand reachable from the internet, for example through a tunnel. Every
`NODE_ENV=production` guard above keys off `NODE_ENV` only. This profile adds guards for a
development stand that is exposed. The flag is strictly `true` / `false`; unset means `false`,
and development is unchanged.

- **Startup is refused** on any of these: `OTP_DEV_MODE=true`, `DRIVER_ENROLLMENT_AUTO_APPROVE=true`,
  `SESSION_TTL_SECONDS` equal to `0` or unset, or a non-loopback `HOST`.
- **Safe defaults:** `HOST=127.0.0.1` and `OTP_DEV_MODE=false`. A tunnel daemon and the stand proxy
  reach the server locally.
- **OTP is off.** `POST /auth/otp/request` and `/auth/otp/verify` answer
  `403 { code: 'OTP_DISABLED', error: 'Вход через Telegram' }`. This happens before any body
  parsing or DB access. Sign-in there goes through Telegram (#1127).
- **Client IP.** `X-Forwarded-For` is trusted from loopback peers only (`trustProxy: 'loopback'`):
  - for the chain cloudflared → stand proxy → this server, `req.ip` is the client;
  - a forwarded header from any non-loopback peer is ignored.

**In every profile:**
- the request body is capped at 64 KiB; the largest legitimate bodies are about 17 KB
  (chat message) and 14 KB (order);
- `POST /webhooks/whatsapp` keeps its own 1 MiB limit, because Meta sizes that payload;
- CORS allows `PUT` (`/auth/session/active-role`).

## Pilot safety boundaries

- A client cutover stays guarded until its module-specific exit conditions are met.
- PostgreSQL/server domain rules own order, offer, assignment and ride state after activation.
- Matching selection is transactional; terminal rides are frozen; `ride_events` is append-only.
- Chat sender identity and ride participation are session-derived (BD-CHAT-AUTH-01 #825); only a real ride's thread is served.
- OTP delivery, driver role/readiness, deploy/rollback and observability are pilot gates (OTP rate limits are on since BD-AUTH-HARDEN-01, #824).
- API responses remain outside the service-worker cache.

## Origins and CI gates

The PWA stays on GitHub Pages; `/server` deploys to a separate origin (for example,
`https://api.bazardrive.<domain>`). CORS (`@fastify/cors`) and the client CSP
`connect-src` allow-list exactly that origin through a later reviewed activation
change, never a wildcard. The service worker excludes cross-origin `/api`.

Client and server gates remain independent:

- `node scripts/check.mjs` and `node scripts/dispatcher.mjs` for the client/docs boundary;
- `cd server && npm test` for server enum parity and route behavior;
- `server-ci.yml` against `postgres:16`: ordered/idempotent migrations plus object asserts,
  then `npm ci`, production dependency audit, migration and Node 22 tests, plus the
  non-publishing container contract/liveness smoke.

The governed 01A container contract and future 01B staging/rollback procedure are in
[`BD-DOCS-043`](../docs-site/docs/processes/backend-staging-container-runbook.md).
Staging is not deployed and rollback is not rehearsed yet; Issue #823 remains open.

## Layout (ADR BD-DOCS-041 §`/server` layout)

```text
src/
  server.js / index.js / config.js   buildApp() (testable, no listen) + entrypoint + env
  infra/    db(ACTIVE) cache storage bus(dark) logger
  plugins/  error-handler cors helmet auth(session seam) realtime(polling live; push dark)
  domain/   ride-status.js (VERBATIM mirror of ride_state.js) + entities.js (JSDoc)
  services/ auth/session/OTP, orders, matching, ride-state, history and chat implemented
            availability, route-price, notifications and safety dark
  repositories/ the ONLY SQL seam
  routes/   health/readiness live; metrics dark
scripts/    migrate.mjs        test/  node:test (enum-parity gate + route smokes)
```

# Phase-1 Schema Overview — `/server/migrations/0001_phase1_init.sql`

SQL realization of **BD-DOCS-031** (data-layer contract) on the stack fixed by **BD-DOCS-041** (PostgreSQL 16, thin repository layer, ordered SQL migrations). It is a faithful 1:1 mapping of the field shapes the client persists **today**, so the cutover behind `public/src/data_layer.js` introduces **no contract change**. Persisted literals the client depends on are preserved verbatim.

## Table ↔ localStorage-key ↔ BD-DOCS-031 entity

| Table | localStorage key | BD-DOCS-031 entity | Source file (shape) |
|---|---|---|---|
| `users` (stub) | `bazardrive.user.v1` | users (kind **C** — stub FK anchor only) | `state.js` |
| `vehicles` | *(driver profile: `driverGarage.vehicles[]` + `activeVehicleId` + legacy `vehicle*`)* | vehicles | `state.js` / `garage.js` |
| `posts` | `bazardrive.posts.v1` + `bazardrive.myposts.v1` | posts (marketplace/feed) | `mock_api.js` / `composer.js` |
| `orders` | `bazardrive.ride_orders.v1` | orders | `mock_api.js` |
| `responses` | `bazardrive.responses.v1` (+ `respond.v1` draft, not modeled) | responses | `respond.js` / `responses.js` / `chat.js` |
| `offers` | `bazardrive.driver_offers.v1` | offers | `driver_offer_store.js` |
| `assignment` | `bazardrive.order_overlay.v1` | assignment | `driver_offer_store.js` |
| `rides` | `bazardrive.active_ride.v1` | rides | `ride_state.js` |
| `ride_events` (append-only) | `bazardrive.trip_confirmation.v1` + `bazardrive.driver_handoff_snapshot.v1` | ride_events | `chat.js` / `trip_confirmation_handoff.js` / `driver_handoff_snapshot.js` |
| `messages` | `bazardrive.chat.v1` | messages | `chat.js` |
| `receipts` | `bazardrive.driver_receipts.v1` | receipts | `mock_api.js` |
| `ride_history` (**VIEW**) | `bazardrive.ride_history.v1` | ride history (derivable read model) | `ride_history.js` |

Tables are created in FK-dependency order: `users` → `vehicles`/`posts` → `orders` → `responses`/`offers`/`assignment` → `rides` → `ride_events`/`messages`/`receipts` → `ride_history` VIEW.

## Status / terminal model

- **`rides.status`** = `TEXT + CHECK` over the **exact 12 RIDE_STATUS literals** from `public/src/ride_state.js`: `NEW_ORDER, CONFIRMATION_PENDING, CONFIRMED, CHAT_STARTED, ACCEPTED, DRIVER_EN_ROUTE, DRIVER_APPROACHING_PICKUP, WAITING_PASSENGER, IN_PROGRESS, COMPLETED, CANCELED, NO_SHOW`. TEXT+CHECK (not a PG enum) so adding a literal is an ordered migration, not an `ALTER TYPE`.
- **Terminal freeze** = `trg_rides_freeze_terminal` (BEFORE UPDATE). The frozen set `{CANCELED, NO_SHOW, COMPLETED}` (ride_state.js `TERMINAL_RIDE_STATUSES`) cannot transition OUT to a different status; an idempotent re-save of the **same** terminal status (a field patch) passes, mirroring the client's `status !== existing.status` guard.
- **Ordinary cancellation metadata** = the existing `PATCH /api/v1/ride-state/rides/:tripId/status` remains the single chokepoint. For `CANCELED`, the server derives `cancel_by` from the authenticated participant, validates the role-specific reason code, persists optional `other` free text in `cancel_comment`, and stamps `canceled_at` in the same transaction. Driver cancellation requires a reason; retries return the first committed terminal metadata and cannot overwrite it.
- **`ride_events` append-only** = `trg_ride_events_no_mutation` blocks any `UPDATE`/`DELETE`. The client overwrites `map[tripId]` per write; the server keeps every emission and the `ride_history` view picks the latest.
- **Other status enums preserved verbatim**: `orders.status` (`CREATED/ACCEPTED/CANCELED`, distinct from RIDE_STATUS), `assignment.status` (`ACCEPTED/CANCELED` + actor invariant CHECKs), `offers.status` (full Model B set `sent/withdrawn/accepted/rejected/expired`, `UNIQUE(order_id, driver_id)` idempotency), `responses.kind` (`passenger_response`/`marketplace_message` — load-bearing, `/responses` filters on it), `responses.canonical` (only `'ride_order'`), `receipts.payment_mode` (`cash/noncash`) and `status='completed'`.

## Faithfulness notes

- **IDs**: server-generated time-ordered UUID (v7-style) PKs; `gen_random_uuid()` DEFAULT is only a fallback — the `pg` repository layer emits the v7 value on INSERT. Client string ids (`order_1001`, `resp_<post.id>`, `offer_<o>_<d>`, `trip_<orderId>`) are kept as `legacy_id` / `trip_id` business keys so existing string linkages (responses↔orders, chat↔ride) survive cutover.
- **Display strings kept as TEXT** (`'4,86'`, `'1 480 ₽'`, `'12 ₽ / км'`) — the client persists these unparsed and history re-reads them as strings; flattening to numbers would break readers.
- **`receipts.net` is a plain stored INTEGER, not GENERATED** — the no-recompute invariant (BD-RIDE-HISTORY-D-01); `commission` is stored already SIGNED negative (CHECK `<= 0`).
- **JSONB** for nested objects the client stores as-is (`orders.pickup/dropoff/passenger_snapshot`, `*.tags`, `responses.driver_snapshot`, `ride_events.payload`) so handoff reads stay verbatim.
- **Monotonic `updated_at`** on `offers`/`assignment` is domain-supplied (`bumpedIso`) — those tables intentionally have **no** `set_updated_at` trigger; mutable tables that own their timestamp (`users`, `vehicles`, `orders`, `rides`, `receipts`) do.

## Deferred (out of Phase-1 scope)

- **Full identity / auth / compliance model** on `users` — owned by **BD-DOCS-032 (#585)**, which will `ALTER` this stub (avoiding a parallel id space). Driver-doc/readiness/profile fields are deliberately omitted.
- **Geo / PostGIS** — no `CREATE EXTENSION postgis`; typed lng/lat live as `JSONB`/`DOUBLE PRECISION` placeholders until Phase-3 nearby-drivers (**BD-DOCS-035**).
- **Redis / presence / caching** — **BD-DOCS-033** (#2 Presence).
- **Materialized `ride_history`** — Phase-1 ships a plain VIEW; promote to MATERIALIZED (UNIQUE `(ride_id, role)` + REFRESH on completion) under #8 if the read gets hot.
- **`respond.v1` draft, demo/seed fixtures** (`DEMO_DRIVER_RECEIPT` tripId `48-321`, demo rides) — client-only UI state, not inserted as rows.
