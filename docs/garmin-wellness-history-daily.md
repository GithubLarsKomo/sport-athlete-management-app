# G2a.4i.3–5 — Garmin Wellness history and daily sync

Status: implementation candidate, 2026-12-21. Operator reported three historical read-only capability windows PASS (2021-05-27..06-02, 2023-06-01..07, 2025-12-10..16) after Sport Journal recovery. These establish successful calls, not full metric availability or field units. No real data imported by this change.

## Scope

Migration 014 adds three normalized, athlete/binding-scoped tables: distinct daily scalar observations with family, variant, exact source field, metric code and unit; per-date/family latest response coverage; contiguous history checkpoint and explicit HOLD. A refresh replaces a returned field's distinct scalar values atomically, retains prior observations if a field is omitted, and updates coverage separately. No inferred date, implicit zero, arbitrary payload, device/account identifiers, time-series arrays, raw provider payload, external adaptation, or coach disclosure. Multiple distinct same-day values remain distinct, not averaged or falsely timestamped. Weight only from explicit weightInGrams; no conversion guess from weight. Units/ranges for other selected fields are candidate conventions; verify first live import before analytics. Range endpoints are queried once per window; three day endpoints once per requested day. 7–28 wellness requests/window plus token/identity; max four windows per CLI invocation, one-second pacing, no automatic retries on errors. 204/404 and no recognized dated values are explicit coverage statuses, not proof of missing measurements. The cursor means queried dates, not complete sensor coverage.

The existing shared Garmin lock prevents concurrent activity/manual/control/wellness work. During provider reads no athlete row lock is held; immediately before any write, owner/binding/checkpoint are revalidated under row locks. Concurrent deletion/rebinding prevents persistence. An unexpected provider response commits HOLD without advancing cursor or writing partial data. DB/process interruption rolls the transaction back; next explicit run can replay the uncommitted window. No automatic takeover of existing activity RUNNING/HOLD. Owner-only API /api/v1/wellness and Journal date selector (31 days); privacy export includes observations, coverage and checkpoint for owner only, deletion cascades from binding. First slice is daily scalar history, not time-resolved waveform/sample normalization. Do not infer physiological meaning or treatment from provider scores.

## Qualification and deployment

Run exact-head CI (unit + disposable PG integration + fresh provision + 012 to 013/014 upgrade). Check existing daily encrypted backup is current; no additional recovery architecture. No production changes until reviewed PR merge and operator approval. On existing 013 DB, use exact merged checkout, stop only Sport briefly and keep public auth protection/maintenance during migration. Existing administrator uses offline renderer `node scripts/render-wellness-upgrade.mjs`, pipe its SQL to psql -X -v ON_ERROR_STOP=1 against sport_athlete. The transaction verifies prior ledger, applies 014 as existing NOLOGIN owner via SET LOCAL ROLE, grants only the three new tables, checks exact new ledger and ACL. Runtime LOGIN unchanged, never re-run 013 or restore old data. Deploy pinned merged revision, require READY and owner SSO. Keep Garmin flags/tasks disabled until explicit live qualification. Use existing backup and install procedures.

## Provider compatibility — explicit null calendar dates (2026-12-21)

Operator's first live history window returned HOLD `WELLNESS_DATE_INVALID`. A read-only identity-checked structural inspection located `sleep_detail` HTTP 200 with root `calendarDate:null` and all five inspected sleep-duration fields null. The normalizer must represent this as `NO_DATED_DATA`, not a malformed date or synthetic measurement. Explicit null-only date aliases clear inherited dates; valid non-null aliases can establish a date. Non-null malformed, conflicting or out-of-range dates still HOLD; no timestamp conversion or request-date inference. Synthetic regression includes a following dated sleep response. Actual live import remains a separate acceptance. No schema change.

## Initial history

Set a deliberate first date (not inferred from a historical sample); latest target is UTC today minus two days. Keep existing activity flags false and scheduled task off. Run in exact healthy app container (no key in CLI/env):

```sh
docker exec -e GARMIN_WELLNESS_IMPORT_ENABLED=true "$SPORT" node scripts/garmin-wellness-history.mjs --start=YYYY-MM-DD --through=YYYY-MM-DD --windows=1 --confirm=IMPORT
```

Check aggregate output and owner UI, verify date/units against Garmin Connect privately. Repeat with same start and larger target (up to 4 windows per invocation); checkpoint persists progress, stops on HOLD. Do not paste personal measurements or raw responses into chat/Git. A PASS with zero recognized scalar values is coverage evidence only. No claims of complete history until review. After reviewing a provider HOLD and resolving its cause (including rate limit), explicitly resume with `--resume-hold=EXACT_REASON --confirm=RESUME` under the same import flag and disabled activity scheduler; no provider call on resume.

## Daily activation (not performed here)

Finish/verify both history checkpoints and existing activity arm procedure (no direct state manipulation). Runtime-only GARMIN_WELLNESS_SCHEDULED_SYNC_ENABLED=true in addition to existing GARMIN_SCHEDULED_SYNC_ENABLED=true and GARMIN_PRODUCTION_RELEASE_ENABLED=true, matching GARMIN_PERSONAL_ATHLETE_ID and owner subject, manual/control flags false, wellness import flag false. Replace the existing single disabled Coolify task command with `node scripts/garmin-daily-sync.mjs`. No second task. Retain the reviewed daily schedule (04:15 UTC if installed scheduler is UTC), verify no backup collision, allow enough timeout for sequential bounded activity and wellness requests; do not activate until live manual import and one controlled daily execution pass. No automatic retries. If activity fails, wellness is not called. If activity commits and wellness fails, do not roll back activity; separate checkpoints and HOLD distinguish outcomes. Daily wellness advances bounded catch-up with two-day overlap. Read-only owner view remains usable while a job is paused.

## Evidence boundary

Synthetic provider fixtures and disposable PostgreSQL can demonstrate normalization, constraints, auth scope, lock, replay, migration and deletion. They cannot establish actual metric availability, provider units, historical completeness, daily scheduling or live release.
