# Synthetic Snapshot v1

One fixture service, one external publisher, one read-only view. This is a local observation contract, not health/readiness for a deployment. No product, slot, log, command or credential data.

## Publication

The fixture publisher owns **stdin**. It emits one compact UTF-8 JSON object per line (LF; CRLF also accepted). At most **1024 bytes** before LF including optional CR; no BOM, duplicate keys, alternate encodings of values, whitespace or extra fields. JSON must round-trip through `JSON.stringify(JSON.parse(line))`; key order is immaterial. Discard an oversized line through LF without buffering it. EOF, stream error or malformed input immediately removes current confirmation; an unterminated final line is not a publication.

| Required field | Exact domain |
|---|---|
| schemaVersion | integer 1 |
| source | literal `synthetic-fixture`; describes one simulated service |
| sourceInstance | integer 1..2147483647, increasing **publisher epoch**, not a random identifier |
| generation | integer 1..2147483647, allocated **before** acquiring a sample or invalidating it |
| observedAt | UTC ISO instant, exactly `YYYY-MM-DDTHH:mm:ss.sssZ`, calendar-valid, no earlier than 2000-01-01 and not in the future |
| serviceStatus | `HEALTHY`, `DEGRADED`, `DOWN`, `UNKNOWN` (the service was observed but its state is indeterminate), or null (an invalidation, not an observation) |
| releaseRef | null, `fixture-r1` or `fixture-r2`; null on invalidation. A fixture label, not a deployable artifact or provenance proof. |

Only the latest validated observation and an ordering watermark live in process RAM. No history, filesystem database, persistent lease or real collector. The HTTP handler is given a read closure, not the input stream or a publisher. HTTP never advances the watermark. The browser has its own disposable display state; it cannot publish.

Within an epoch compare generations numerically. A higher epoch supersedes the old epoch even with a smaller generation; observations may not go backwards in time. Allocate a new, strictly higher epoch on a publisher restart. Do not compare generations alone or infer restart from a timestamp. An identical repeat does not renew age. A different payload at the same key cannot replace it. A lower key, even with a later timestamp, cannot replace a higher one. A versioned invalidation consumes its key; only a strictly higher valid observation can restore service status. A malformed/unversioned input fault retains the watermark and also fences observations captured at or before the time of the fault (a pre-fault acquisition may still be in flight). Persisting epoch authority across viewer/process/host restarts is **not** claimed: start an isolated session with a trusted new pipe. Never reconnect a retired producer to it.

## Read projection

`GET /api/snapshot` always returns one bounded JSON projection, including when there is no observation. Exact same seven fields plus `age`, `freshness`, `lastKnownStatus`. No producer-supplied age or freshness is accepted. Age is the **effective age used for expiry**, in integer milliseconds (0..Number.MAX_SAFE_INTEGER). On first publication the register starts at local UTC minus `observedAt` and ages the observation with the local monotonic clock. For subsequent publications, it keeps whichever estimate is **older**: the age at receipt, or the previous effective age plus elapsed monotonic time minus the advance in `observedAt`. It keeps fractional elapsed time internally, rounding down only for display. GET never re-anchors the clock.

A new generation or source instance orders records; it does not reset this age. The time anchor survives invalidation and an UNKNOWN projection, independently of whether a status can be shown. An unversioned fault also fences captures at or before the later of current UTC and the register's estimated UTC at the fault. Thus a 61 s observation stays expired if UTC rolls back and the same timestamp is republished. A genuinely later timestamp can restore FRESH once it satisfies both the fence and TTL. This policy may expire an observation early during clock corrections; it is not external clock synchronization or proof of time before this synthetic session.

| freshness | serviceStatus (current) | lastKnownStatus | Time and release |
|---|---|---|---|
| FRESH: age < 60000 | observed enum (possibly UNKNOWN) | null | observedAt, age, applicable fixture reference |
| STALE: age >= 60000 | UNKNOWN | previous observed enum, **historical only** | original observedAt, increasing age and historical release reference; UI warns |
| UNKNOWN: missing/invalidated/lost | UNKNOWN | null | observedAt, age, releaseRef all null; retain the last known sourceInstance/generation fence or null/null if none |

The envelope always identifies the synthetic source. UNKNOWN with null age means **no confirmed observation**, not age zero. A transport timeout/error hides prior current health. A subsequent successful read can reconfirm the same immutable, unexpired publication after a transport failure, but cannot undo a source invalidation, decrease age or resurrect an older epoch. Conflicting or malformed read data fails closed.

**Fixture policy only:** 30 s polling; 60 s TTL allows one missed interval without making the read time a heartbeat. Poll frequency is not the publisher cadence. The proposed [D04 S4](../hosting/contracts/observability.md#d04) targets age ≤60 s for ≥99% of expected active minutes over 7 days, with heartbeat/drop coverage. This fixture neither approves an operational TTL nor measures that SLO. No cache/read result is a release gate.

## Browser request lifecycle

Validate the server's age/freshness pair **as sent**. Before displaying it, budget `wire age + ceil(monotonic elapsed from request start through body completion)`, capped at Number.MAX_SAFE_INTEGER, and apply the same age rule as above. The full request interval is a conservative allowance, **not** a measurement of one-way delivery: some of it may have elapsed before the server formed the response. A 57000 ms wire age and a 4000 ms read therefore display as at least 61000 ms (STALE, current UNKNOWN), even if browser UTC advanced just 1000 ms. An invalid interval cannot confirm health. Local TTL expiry keeps running while the next read is pending.

Visible entry/resume reads immediately. Thereafter one poll is due every 30 s while visible; manual refresh uses exactly the same passive GET. Busy ticks/clicks do not queue requests. Hidden cancels the schedule and aborts/disqualifies an in-flight response. On resume, if the cancelled read has not settled, wait for it and start **one** replacement. A 5 s deadline hides current health and aborts the request. Even if a test transport ignores abort, hold its slot until settlement; never overlap or publish its late result. One scheduler handles poll, timeout and local TTL expiry. No local storage, background tab worker or cross-tab coordination.
