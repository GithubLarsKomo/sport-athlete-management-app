# Project Timeline

- 2026-09-27 14:03 +02:00 — [EVT-20260927-140300-rowing-sport-os-wayfinding](events/EVT-20260927-140300-rowing-sport-os-wayfinding.md) — Existing app confirmed as producer; technical gap audit completed; five product decisions routed to focused Grilling.
- 2026-09-27 15:47 +02:00 — [EVT-20260927-154700-rowing-sport-os-spec](events/EVT-20260927-154700-rowing-sport-os-spec.md) — Grilling closed; Coach v1 and expanded RowErg test catalogue confirmed; SPEC 0.1.0 created and consistency-checked; explicit approval pending.

- 2026-09-27 18:02 +02:00 — [EVT-20260927-180200-rowing-sport-os-spec-approved](events/EVT-20260927-180200-rowing-sport-os-spec-approved.md) — SPEC 0.1.0 explicitly approved; released to vertical issue slicing.

- 2026-09-27 18:10 +02:00 — [EVT-20260927-181000-rowing-sport-os-backlog](events/EVT-20260927-181000-rowing-sport-os-backlog.md) — Approved SPEC sliced into seven vertical GitHub issues (#21–#27); next implementation slice is VI-001/#21.

- 2026-09-27 18:40 +02:00 — [EVT-20260927-184000-vi-001-implemented](events/EVT-20260927-184000-vi-001-implemented.md) — VI-001/#21 implemented on PR #29; Coach assignment/authorship boundary proven with GitHub-hosted PostgreSQL CI; review pending.

- 2026-09-27 18:50 +02:00 — [EVT-20260927-185000-vi-001-hardened](events/EVT-20260927-185000-vi-001-hardened.md) — VI-001 Coach capability/authorship boundary hardened; final code head `e9f6693bc9cc` passed complete GitHub-hosted CI; exact-head review next.

- 2026-09-27 18:55 +02:00 — [EVT-20260927-185500-vi-001-review](events/EVT-20260927-185500-vi-001-review.md) — Exact-head two-axis review of PR #29: requirements PASS, quality/security PASS WITH NOTES, no blocker.
- 2026-09-27 19:00 +02:00 — [EVT-20260927-190000-vi-001-delivered](events/EVT-20260927-190000-vi-001-delivered.md) — PR #29 merged as `a5915db7d7c2`; main CI #36334503326 green; Issue #21 completed; VI-002/#22 becomes active.

- 2026-09-27 20:03 +02:00 — [EVT-20260927-200300-vi-002-delivered](events/EVT-20260927-200300-vi-002-delivered.md) — PR #31 merged as `37e45c8298da`; exact-head review PASS / PASS WITH NOTES, review CI #101 and main CI #102 green; Issue #22 completed; VI-003/#23 becomes active.

- 2026-09-27 22:48 +02:00 — [EVT-20260927-224800-vi-003-delivered](events/EVT-20260927-224800-vi-003-delivered.md) — PR #33 merged as `50acab469685`; exact-head review PASS / PASS WITH NOTES, review CI #116 and main CI #117 green; Issue #23 completed; VI-004/#24 becomes active.

- 2026-09-28 09:37 +02:00 — [EVT-20260928-093759-vi-004-delivered](events/EVT-20260928-093759-vi-004-delivered.md) — PR #35 merged as `c2c206df9b80`; review and main CI green; Issue #24 completed; VI-005/#25 becomes active.

- 2026-09-28 14:07 +02:00 — [EVT-20260928-140703-vi-005-delivered](events/EVT-20260928-140703-vi-005-delivered.md) — PR #37 merged as `1204178245e4`; exact-head review PASS / PASS WITH NOTES; review CI #130 and main CI #131 green; Issue #25 completed; VI-006/#26 becomes active.

- 2026-12-17 — [Analytics A0 static evidence](events/EVT-20261217-analytics-a0-static.md) — verified baseline schema and capability inventory; proposed analytics contracts; read-only live probe prepared; production evidence pending.

- 2026-12-18 — [A0 live JSONB representation finding](events/EVT-20261218-analytics-jsonb-hold.md) — live aggregate capture and sampled decoding verified; repair scope and full data coverage pending.

- 2026-12-18 — [A0.2a full JSONB qualification / A0.2b candidate](events/EVT-20261218-analytics-jsonb-writer-candidate.md) — confirmed driver mechanism; explicit writer casts and regression gate in draft PR #54; no historical migration or live change.

- 2026-12-18 — [A0.2b writer / A0.2c isolated PG18 qualification](events/EVT-20261218-analytics-jsonb-migration-qualified.md) — both CI paths PASS on executable candidate; no production cutover; A0.2d restored-backup rehearsal pending.

- 2026-12-18 — [A0.2d.1 host rehearsal runner](events/EVT-20261218-analytics-jsonb-host-rehearsal-ready.md) — exact migration CI and separate synthetic host rehearsal PASS; real-data operator execution pending.

- 2026-12-18 — [A0.2d.2a combined candidate and cutover](events/EVT-20261218-analytics-jsonb-cutover-prepared.md) — combined CI and isolated transaction/rollback PASS; no production cutover.

- 2026-12-18 — [A0.2d.2b.0 isolated executor](events/EVT-20261218-analytics-jsonb-executor-rehearsal.md) — synthetic postcommit recovery and archive-only resource gate PASS; actual host and production adapter remain gated.

- 2026-12-18 — [A0.2d.2b.0e shared-cluster adapter](events/EVT-20261218-analytics-jsonb-shared-adapter.md) — exact multi-DB CI PASS, main advanced; no live cutover.

- 2026-12-18 — [A0.2d.2b.1a host runner](events/EVT-20261218-analytics-jsonb-host-runner.md) — Wellness integrated, combined CI and runner fixture PASS, no live cutover.

- 2026-12-18 — [A0.2d.2b.1b writer fence](events/EVT-20261218-analytics-jsonb-writer-fence.md) — CI PASS, live fence not executed.
