# G2b.2h — historical wellness supplement acceptance

Status: PASS (operator-reported live execution, 2026-12-22). Source: operator terminal completion markers and aggregate counters, not an independent database inspection.

- Runtime release: PR #61, main 637ca426c96ff45050ed51327f97de526d74d3ab; Main-CI 51000149122 success.
- Runner: 027b8c8d75ca0a9d9869e5bf0ada65f958a4fc61, scripts/ops/sport-g2b2h.py.
- Historical supplement: 2021-05-27 through 2026-12-13, all 290 planned windows PASS. Five range families: daily_summary, stress, weight, sleep_summary, vo2max. Prior six-family pilot 2026-12-14 through 2026-12-20 PASS, including idempotent replay.
- Operator final marker: SPORT_G2B2H=PASS, EXIT=0; completion timestamp 2026-12-22T10:57:30Z.
- Historical run: 79,201 added field groups; 14,739 preserved groups; 93,940 recognized scalar values; 6 rejected invalid fields; 0 undated fields. No pending weight aliases reported. Pilot added 320 additional groups (79,521 total across these nonoverlapping runs).
- No raw measurement values or provider payloads retained here.

## Qualification boundary

This establishes the successful targeted import, not availability of every metric on every day, verified units, or completion of all possible sleep-detail fields. Six rejected fields were excluded by validation; their exact source and reason were not captured in the aggregate terminal output. Weight aliases with unconfirmed units remain disabled; absence of pending aliases does not establish historical weight availability. Existing groups and regular cursors are protected by the qualified insert-only implementation; no independent post-run database reconciliation performed here.

Next: read-only aggregate availability check and private dashboard/units spot check; proceed to G2b.3 recovery dashboard without replaying the historical import. Separate daily scheduler activation/first scheduled run evidence remains open. Any further per-day sleep-detail import or weight-unit qualification is targeted and evidence-driven.
