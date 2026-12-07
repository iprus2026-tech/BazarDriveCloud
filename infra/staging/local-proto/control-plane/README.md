# PV/1 · synthetic admission preview

This local library answers **what would the fixture plan be?** It does not answer whether a hosting operation ran or was authorized. There is no listener, route in the I1b viewer, target setter, probe, command dispatcher, credential provider or disk-backed state. Both transports are in-process byte adapters. `SYNTHETIC` is the maximum identity assurance, including on denials. No proof of Linux or Windows peer identity is claimed.

## Fixture-owner example

Node 22, ES modules, standard library only. From this directory:

```js
import { createPreviewLab } from './preview.mjs';

const lab = createPreviewLab();
try {
  const peer = lab.fixtures.enroll({ channel: 'SYNTHETIC_BROWSER' });
  const request = lab.fixtures.authorize(peer, { target: 'PAIR_AB', args: { mode: 'B' } });
  const wire = Buffer.from(JSON.stringify(request));
  const proof = lab.browser.challenge(peer, request);
  const frame = lab.browser.open(peer);
  frame.headers({ method: 'POST', path: '/preview', fields: [
    ['Host', 'preview.fixture.invalid'], ['Origin', 'https://preview.fixture.invalid'],
    ['Content-Type', 'application/json'], ['Content-Length', String(wire.length)],
    ['X-Preview-Challenge', proof],
  ] });
  frame.write(wire);
  const { status, body } = await frame.end();
  // status 200; body.decision WOULD_ALLOW; orderedSteps ['SET_A', 'SET_B'].
  // This response cannot be submitted as authority. Neither step is applied.
} finally {
  lab.close();
}
```

The example shows the **owner** provisioning synthetic inputs for a caller. In the harness, a caller receives only an enrolled peer and its browser or native adapter, never the owner's fixture controls. A copied object, a role in the body, or a known session UUID is not the enrolled handle. For native, use a separately enrolled SYNTHETIC_NATIVE peer, a native challenge and `native.open(peer, proof)`: write a 4-byte unsigned big-endian length and then exactly that many UTF-8 bytes. The native result is the closed PV/1 object with no HTTP metadata. A native peer that does not match the confirmed fixture channel is refused before a frame is transmitted.

## Contract → candidate

Pinned input: I2A-R1 ZIP SHA-256 `4de82a3e84eb2ad519ba2501492048b17d2236e5a3102ee6582f9d5c71ffb3e2`. This is a new local implementation, not an import of the historical control panel.

| R1 source | Here |
|---|---|
| CONTROL_PLANE_CONTRACT, PV1 and closed action catalog | [Parser and tuples](protocol.mjs) accept only the thirteen request fields, decoded unique keys, depth ≤2, UUIDv4 references, positive safe integers in canonical decimal notation and exact per-action args. Compact JSON UTF-8 tuples are tagged `PV/1:preview` and `PV/1:plan`. Result has ten fields; denial returns null IDs/digests/expiry and no steps. |
| TRUST_BOUNDARIES / AUTHORITY_MATRIX, synthetic session binding | [Fixture authority](fixtures.mjs) registers a handle for one realm, boot instance, principal, session and adapter. The grant, approval and permit are distinct fixture refs for one digest. Revoking any one invalidates the binding. Challenges bind instance/session/channel/digest. No real token, cookie, secret version or OIDC/OS input is accepted. A tiny recipient-bound inert version fixture (other consumers and metadata-only reviewers cannot read its value) is exclusively for the B14/B15 controls; it is not given to the planner. |
| PV1 transport and load limits | [Adapters](transport.mjs) require the literal synthetic origin/Host, POST /preview and one complete uncompressed JSON body. No cross-origin grant or proxy trust. Native length framing is separate; an absent browser Origin is never a native shortcut. Headers ≤8 KiB/3 s, body ≤16 KiB/5 s absolute per stage, not renewed per chunk. Parser slots shared across adapters: 32 global / 4 per principal. Buffer measurements count allocated body bytes, not total process RSS. |
| PV1 repeats, expiry, instance retirement | [Admission](admission.mjs) shares one coordinator and one active pure calculation per instance. Count active + queued against 32/realm and 4/principal. The 15 s deadline starts at key/permit reservation and includes queueing, calculation and fresh delivery. Identical concurrent submissions can join one flight (at most four extra waiters per flight); they share its original deadline. Every submission, including replay, requires a new single-use proof. |
| PV1 plan-only boundary | [Planner](planner.mjs) takes scalar action/argument data and a frozen copy of a closed snapshot. UNIT_A/UNIT_B select only that component; PAIR_AB selects necessary changes in A, B order, possibly none. fixture.audit_check / UNIT_A returns only CHECK_DENIAL. A diagnostics notification with **no payload** marks actual planner entry. The fixture owner can pause/resume at that boundary, not inject an executor. |
| IMPLEMENTATION_PLAN / ACCEPTANCE_MATRIX | [23 mandatory scenarios](../tests/control-plane/acceptance.test.mjs), [supplemental controls](../tests/control-plane/negative.test.mjs) and [oracle](../tests/control-plane/harness.mjs). No changes to the accepted ZIP/matrix. |

Queue and dedup are different budgets. The first accepted key/permit pair reserves both RAM indices synchronously. A successful replay before expiry returns identical bytes, previewId and original expiresAt. On a conflict, neither index is rebound. Expiry/revocation drops the usable result, not the ownership tombstone; at 256 reservations new keys are BUSY even if old ones expired. Fixture issuer limits (separate from admission): 256 sessions, 1024 issued reference bundles, 1024 live transport challenges per instance. Queue saturation cannot starve the owner's out-of-band revoke/close control. No session secret/body is logged.

Each fresh frame (original or follower) uses one trusted UTC/monotonic pair at admission, both to validate its binding and to translate its effective UTC expiry into a fixed monotonic boundary: `E = mono + (bindingExpiryUTC - trustedUTC)`. All frames share the original flight deadline `D`; each keeps its own `E`. Once monotonic time reaches the earlier boundary, `E <= D` means EXPIRED (Browser 410, including equality), while `D < E` means UNAVAILABLE/BUSY (Browser 429). Native returns the same PV/1 decision without HTTP fields. A subsequent allowed UTC correction never changes that order. Even before either boundary, an actually expired binding cannot authorize success. Both adapters revalidate at each frame's delivery.

A late calculation does not cache a success. If only delivery was late, a frame timeout does not discard a timely calculation with a still-valid binding: an authorized replay with a new proof returns the original bytes, previewId and expiresAt without another worker. Replay checks expiry, revocation, policy and generation at delivery, not the old flight deadline.

Browser, Native, fixture authority and admission share one time guard per instance. An invalid or regressing monotonic/UTC sample, or a UTC discrepancy >1 s, latches TIME_UNTRUSTED before cancelling readers, active/queued work, followers and cache timers. Pending publication and new frames then return DENIED/TIME_UNTRUSTED (Browser 403; Native PV/1). A restored reading cannot re-enable challenges, fixture issuance/mutation, protected version reads or replay.

Only an owner-side `restart()` can replace the instance. Boot requires two valid samples; restart checks the same source against its last trusted pair as well. A failed check returns no new instance and leaves the old one latched. A successful restart retires the old instance and keeps only the realm, scalar projection and checked clock source. No session, proof, grant/approval/permit, version assignment, key, previewId or cached result transfers. Normal retirement without a clock fault still expires outstanding work.

## Reproduce the local controls

From `infra/staging/local-proto/tests/control-plane/` in this checkout, using Node 22.15+ (the restricted runner needs the test directory as its working directory):

```sh
node --permission --allow-fs-read=. --allow-fs-read=../../control-plane --experimental-test-isolation=none --test --test-reporter=tap acceptance.test.mjs
node --permission --allow-fs-read=. --allow-fs-read=../../control-plane --experimental-test-isolation=none --test --test-reporter=tap negative.test.mjs
```

Each PV1_EVIDENCE record reports measured worker entries and an owner-side, positively calibrated target ledger (primary, compensation, forbidden, probe), pre/post state hash, cleanup and scenario-specific observations. The owner passes only a scalar snapshot to the lab, not its target object. Counts are deltas after the specified baseline. This is a synthetic capability/behavior test, **not** a sandbox for running hostile JavaScript in the same process, an OS authentication test or independent QA sign-off.

B16 (Native) and B18 (Browser) check replay after 15 s; B18 uses **three** distinct challenges for initial request, concurrent duplicate and replay. X16–X20 distinguish calculation, fresh delivery and replay at their time and authority boundaries. X21–X25 cover a single bad reading, cross-adapter cancellation, irreversible denial, and healthy/unhealthy restart. X26–X30 check the +200 ms UTC correction, independent caller boundaries, live binding expiry, cache behavior and ties. B21 keeps **the same active trustedSessionRef** for independently varied permit expiry, revocation and untrusted time. B08/B09 PEER_ASSURANCE and C28 intermediate/final receipt substitution remain NOT_RUN here. No CP/1 journal/receipt, PREPARED, EXECUTING or COMMITTED; no I2C/D, real stand or product runtime integration. G1_LINUX NOT_RUN; QA-03 is separate.
