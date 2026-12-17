# A0 — Sport Performance Cockpit: data & capability wayfinding

Status: repository inventory verified; live evidence pending; proposed analytics specification, not approved replacement of SPEC.md.
Date: 2026-12-17
Baseline: main @ 4ec08af48027661d41484453f4d3494b38468b93; CI push run 50090506667 success.
Scope: sport.ratzeburg-ai.de; personal Garmin-bound athlete pilot first; existing athlete/assigned-coach model retained. No production mutation or sync activation in A0.

## 1. Evidence and authority

PRODUCT.md, DESIGN.md, SPEC.md, contracts/PROVENANCE.md and migrations/postgresql/001–012 define the product and storage boundaries. Source code is stronger evidence of implemented capability than dated README or project-memory status. Relevant code: src/app.mjs, src/auth.mjs, src/persistence/{repository,activity-repository,performance-test-repository,db}.mjs, src/domain/{activity-import,performance-tests,athlete-snapshot,specialist-producer,planning,data-export}.mjs; docs/{activity-journal-ingestion,journal-plan-vs-actual,garmin-health-baselines,garmin-history-batch}.md. Existing accepted palette/layout in DESIGN.md and site/app/styles.css remain binding. Skillz owns science, contracts and decisions; app owns authorized persistence and presentation. Read skills frontend-design-director/shaping, large-work-wayfinder, sport-athlete-management, sport-daily-athlete-monitoring, sport-adaptation-analysis, sport-performance-diagnostics, sport-training-adaptation-engine; use their existing artifacts, do not implement competing scientific rules.

Evidence labels: CODE = implemented at baseline, not proof of deployed revision or data presence; LIVE = readback from selected production target, pending; PROPOSED = new capability; CONDITIONAL = prerequisites not yet met; OUT = deliberately excluded.

## 2. Source-of-truth inventory

12 additive PostgreSQL migrations, 26 domain tables + schema_migrations ledger (27 expected public tables). Runtime Node 22 + postgres.js, PostgreSQL 18, Authentik trusted proxy. Do not query another project's DB or use superuser.

| Owner/table | Grain and key | Data | Analytics use | Code status |
|---|---|---|---|---|
| athletes / athlete_profiles | athlete / profile version | timezone, sport, training context, versioned JSON | context, local calendar, comparable series | CODE |
| goals / competitions | target / event | target value/unit/date, priority | target progress, season context | CODE |
| seasons / mesocycles / microcycles | versioned plan hierarchy | date range, objectives, payload | block/season filters | CODE |
| planned_sessions | session ID, athlete, date, current version | objective, planned duration/RPE/status, items/intensity in JSON | planned load/volume, adherence | CODE |
| training_plan_imports / training_plan_revisions | immutable import / explicit revision | bundle, hash, producer, prior/new version, revision and decision reference | original vs revised plan, historical reconstruction subject to evidence | CODE |
| daily_checkins | athlete/local date | sleep, fatigue, soreness, stress, motivation, pain/symptoms; optional objective_metrics/body_measurements JSON under Skillz contract | self-reported recovery and conditional biometric trends | CODE for capture, no dedicated passive health adapter |
| completed_sessions | completion ID | actual duration, sRPE, session_load, status, plan link, JSON/authorship | finalized training and internal load | CODE |
| activities | canonical activity ID | time, type, duration/distance, canonical summary, match state, optional plan/completion links | physical training history | CODE |
| activity_sources | source ID, provider external ID/hash | provider summary, interval/sample arrays, raw_payload_json, cloud ID | evidence, details, metric provenance and coverage | CODE |
| activity_journal_entries / coach_session_notes | activity / coach note per completion | finalized RPE, expectation, pain, deviations, author, separate coach note | tolerance and workflow, no author mixing | CODE |
| activity_import_cursors / garmin_personal_bindings | athlete/provider/key / bound athlete | contiguous history window, state, pseudonymous fingerprint | completeness and operational freshness; never expose binding fingerprint | CODE |
| performance_test_protocols / performance_tests | athlete/protocol version / test ID | scheduled/performed/status, protocol snapshot, targets, results/classifications, interpretation refs, retest | fixed efforts, stages, comparisons | CODE |
| specialist_artifacts / specialist_reasoning_runs | athlete/type/version / run | canonical artifact, producer and provenance | explainable specialist views; not proof of sufficient history | CODE |
| adaptation_decisions | decision ID | input snapshot, action, rationale, confidence, safety, apply metadata | decision history | CODE |
| app_principals / coach_athlete_assignments / audit_log | actor, assignment, audited event | access control and audit | authorization only, not athlete scores | CODE |
| schema_migrations | name/hash | exact applied migrations | drift gate | CODE |

Garmin FIT/TCX, Concept2 Logbook and RP3 JSON/CSV/TCX are ingestion paths. Personal Garmin cloud identity, binding, sync state, manual history batch and idempotent window sync exist at baseline. Scheduled activation is NOT assumed. Personal API pilot is not authorization for multi-athlete provider access. Passive Garmin wellness import and dedicated objective_metrics / body_measurements / biometric_baselines / biometric_anomalies tables are not in migrations 001–012; optional check-in JSON is not evidence of actual populated series. Read-only Intervals.icu and Master Diagnostics integration are optional future boundaries, not source-of-truth replacements.

### Critical source findings

- For indoor rowing canonical duration/distance/power/stroke rate prefer Concept2 > RP3 > Garmin > manual; HR prefers Garmin > Concept2 > RP3 > manual. For other sports Garmin is primary. Canonical source is activity-level, not a proven per-metric provenance field. Reconstruct from actual normalized source precedence, including conflicts; never label a mixed-source metric simply as canonical_source.
- Garmin FIT decoder chooses first session, subsamples records to at most 5,000 by stride, retains at most 1,000 laps, and stores raw_payload metadata (session/file ID/lap and record counts), not necessarily the complete FIT bytes. RP3 JSON bounds strokes to 20,000 and intervals to 1,000. TCX/Concept2 formats have different detail. Thus high-fidelity peaks, precise zone duration, multisport segmentation, stroke mechanics and exact power-duration records are conditional. Source record count > stored sample count is explicit truncation/subsampling evidence. A lap is not automatically a comparable interval.
- FIT avgCadence is normalized to stroke_rate_spm even outside rowing; never label cycling/running cadence as strokes or apply rowing formulas across sports. Classify modality, device and cadence semantics first.
- Garmin+ergometer merged evidence is one activity. Review candidates remain separate; count confirmed vs provisional, do not silently resolve. Unlinked actual manual completions are legitimate additional evidence, not automatically duplicate activities. Completion links are not DB-unique; audit multi-links and conflicting athlete scope. Not-started completions excluded from performed volume.
- Existing journal API bounds rows at 200 (default 50), attaches full sources and coach notes per row (N+1), no stable cursor. Performance tests likewise 50/200. Reusing these list APIs to fetch an entire multiyear history is incorrect and inefficient.
- Current date helpers use Europe/Berlin; athlete timezone field exists. New range endpoints must use a validated athlete timezone and half-open local dates converted to UTC; use explicit comparison boundary; tests around DST. Existing today/week routes stay compatible.
- Existing adaptation snapshot is current check-in + latest completion + context + current artifacts; specialist adaptation_analysis input likewise lacks a true time series. A longitudinal claim needs an explicit bounded, versioned evidence snapshot with coverage, not just repeated calls to current reasoning.
- Existing export deliberately excludes samples/intervals/raw payloads; do not broaden privacy export implicitly or write sensitive data to GitHub. Data governance gate remains applicable.

## 3. Analytics capability catalogue

P0 = next vertical delivery (A2 after A1), P1 = subsequent detail/diagnostics, P2 = optional extension. "Ready" below means implementable from current *schema/code* when live evidence is adequate; not already deployed.

| ID | View / computation | Evidence needed / method | Priority / readiness |
|---|---|---|---|
| V01 | Today + week, planned/actual, actions | existing today/context/week comparison/check-in/decision reads | P0 ready; existing API |
| V02 | Volume calendar, daily/weekly/monthly/yearly, by sport | reconciled activities + unlinked actual completions; counts/duration; separate distance by modality; known/missing denominators | P0 ready |
| V03 | Training continuity, active days, rest/unknown days | local date buckets + sync coverage; missing is not rest | P0 ready conditional completeness |
| V04 | Plan execution (counts, minutes, RPE, deviation) | planned/completed links and immutable revisions; expose actual plan basis | P0 ready; historical as-prescribed conditional |
| V05 | Session-RPE load | completed duration_min × authored session_rpe; exclude not_started; report observed AU + coverage, not imputed Garmin load | P0 ready |
| V06 | External workload | duration, distance, power, work by sport; work = measured integral or compatible avg W × seconds /1000 estimated kJ | P0 conditional metric coverage |
| V07 | Weekly rolling windows, season/year comparison | local calendar; equal elapsed comparison, partial periods labelled | P0 ready |
| V08 | Data health | provider rows vs canonical activities, import dates, checkpoint, review/unlinked, missing metrics | P0 ready |
| V09 | Journal filters and detail | stable keyset, bounded interval/sample detail on demand | P0/P1 ready |
| V10 | HR/pace/power/stroke rate timelines | source-specific samples, units, gaps, modality; separate curves unless sync alignment validated | P1 conditional |
| V11 | Intervals/laps, repeat consistency | compatible laps and actual structured prescriptions; no fabricated interval alignment | P1 conditional |
| V12 | Intensity distribution, time in zones | effective HR/power thresholds and valid time-weighted samples; unknown time bucket; no zone duration from avg HR | P1 conditional |
| V13 | Standardized aerobic response | same modality, device/method, matched submaximal work/pace/duration/context; show HR and RPE, sample counts | P1 conditional |
| V14 | HR drift / decoupling | stable sustained segment, aligned HR + external output, pauses excluded; compare defined first/second halves; formula version and uncertainty | P1 conditional |
| V15 | Power-duration curve / best efforts | contiguous validated power stream, time weighting, fixed candidate durations, sampling resolution; call sampled estimates not exact PRs | P1 conditional |
| V16 | Rowing mechanics | rowing-specific distance/stroke, work/stroke only with compatible strokes and work; RP3/C2 separate methods; no uncalibrated force curve | P1 conditional |
| V17 | Fixed test history 500/1k/2k/5k/30min | performed tests with protocol/version, measured time/distance/power, context; compare like with like | P1 ready conditional data |
| V18 | Laktat curves, LT1/LT2, ranges, zones | staged measured values + Skillz sport-diagnostics artifact with protocol/model/confidence; no threshold invention | P1 conditional producer |
| V19 | Power/pace test profile + goals | performed compatible tests and target values; estimates separate | P1 conditional |
| V20 | Morning-check trends | subjective time series, stable scale, missing days labelled | P0/P1 ready |
| V21 | Passive biometrics / personal baselines | classified compatible observations, enough data; no passive adapter in baseline | P2 conditional new ingest/store |
| V22 | Body / Energy | method-specific body observations, no BIA/DXA merge; clinical boundaries | P2 conditional |
| V23 | 5-domain adaptation & decisions | longitudinal evidence package + Skillz validated artifact; status, responsible signals, confidence, human confirmation | P2 conditional |
| V24 | Coach view | explicit assigned athlete; same authorized read models, separate note/authorship; no roster-wide health export | P1 ready conditional role tests |

No opaque readiness, health, compliance, biological-age, injury-risk or longevity score. No ACWR causal threshold; optional descriptive training-load windows only. No imputed pain/RPE/HRV. No autonomous plan change or medical clearance. Safety routing remains authoritative.

## 4. Proposed read model and metric contract

A2 does not require persistent rollup tables or a migration. Build a deterministic, athlete-scoped read model over existing tables, independent of browser and Skillz inference. Use UNION ALL of canonical activities and *unlinked* performed manual completions (no pseudo-activity insertion), explicit link resolution and pending-match status; report count/duration of provisional rows separately. If multiple links, scope mismatches or unresolved review affect totals, mark quality and avoid claiming exact reconciled values. Per sport total distance only for compatible distance modality. Cross-sport total duration and internal load can be described if coverage is shown. Prefer observed duration for linked physical activity; separately display final journal duration and divergence, never add both. Load uses only canonical completed session duration/RPE and status. Exclude canceled sessions from operative planned denominator; historical original plan requires versioned reconstructability; label current-plan basis when unavailable. Separate planned, observed, finalized and unplanned. A planned session with device evidence but no RPE is observed, not finalized. Do not classify incomplete sync days as inactivity.

Each metric returns value or null, unit, metric_id, calculation_version, n_eligible, n_observed, n_missing, coverage numerator/denominator, quality (ok/partial/insufficient/not_applicable/review), source/method/series where applicable, time window, plan basis, as_of timestamp. Distinguish true zero from missing. Count distinct canonical activity IDs, not source rows. Compute averages with appropriate weights and show denominator. No cross-modality aggregate pace or mean of pace ratios; rowing pace = seconds / meters × 500 when distance>0 and compatible erg/rowing; split by equipment. Longitudinal test delta uses paired comparable protocols, classification and direction (time lower better, power higher better), not a universal score. Fixed distance tests are not converted to another test's PR. Derived and estimated values explicitly tagged.

A3 stream adapter: normalize known units and modality per provider format into transient points with source ID, t_elapsed, quality, series and observed vs derived status; reject negative/nonmonotonic timestamps, mark pauses and gaps; time-weight using successive valid deltas under documented gap rules. No extrapolation across gaps or exact max claim from subsampled data. Never deliver coordinates by default. Per-source/point provenance on detail only. No whole-history raw streams in browser.

A4 test read model consumes measured and derived classified values and refs. For Skillz sport-diagnostics results, add an artifact type or separately approved reference contract only if existing registry lacks suitable type; do not confuse P1 adaptation_analysis with diagnostic artifact. No direct join to Master Diagnostics database.

A5 suggested additive tables only after actual ingestion/contract evidence:
- objective_metrics: athlete, measured_at, metric_type, numeric value/unit, provider/source, method/device, metric_class, decision_role, quality_flag, comparable_series_id, provenance reference, dedup key, observed/ingested time; versioned normalizer.
- body_measurements: athlete, measured_at, metric_type, value/unit, method/device/source, quality_class, series/provenance; BIA/DXA distinct.
- biometric_baselines and biometric_anomalies: versioned derived artifact, athlete/series/window, method/algorithm version, N/coverage, ranges, confidence and input refs; immutable provenance, no diagnosis.
- device connection/consent metadata only if needed; credentials external secret store. Separate personal pilot vs authorized multi-athlete flow.
No parallel raw store, new analytics DB or cache initially. Later optional incremental daily rollup keyed by athlete, local day, sport, metric version and input revision only after EXPLAIN and timing evidence; transactionally invalidated on imports/merges/plan revisions/deletion; never authoritative. Include every new store in export/delete/backup/privacy gates.

## 5. Proposed API (all GET, same trusted auth/assignment resolution)

Existing endpoints /api/v1/context, /training/today, /training/week, /training/week-comparison, /checkins/today, /import/status, /journal, /tests, /adaptation/latest/history and specialist artifact endpoints remain compatible. New routes use /api/v1/analytics prefix. No new public health route or database credentials in frontend.

| Route suffix | Request | Response |
|---|---|---|
| /capabilities | no target override beyond existing authorized actor/target mechanism | feature status supported/conditional/not_available + bounded metric coverage, source types, freshness and reasons; no secrets/IDs of other athletes |
| /overview | from,to,granularity, sport | summary, buckets, reconciled vs review pending, missing coverage; goal/current context separate |
| /training | same + compare=previous_period/previous_year | time series planned/observed/finalized/unplanned duration and counts, sRPE AU, per-sport external metrics, matched discrepancies, coverage |
| /activities | from,to,sport,limit,cursor | summary-only rows; keyset order started_at DESC,id DESC; cursor validated and bound to athlete/filter/snapshot semantics; max 100 |
| /activities/{id} | source optional, view=summary/intervals/samples, range, max_points | one athlete-owned activity; metric provenance, bounded detail, resolution/truncation flags; no raw payload/GPS by default |
| /tests | from,to,modality,protocol,limit,cursor | classified test history and comparable sets; separate target and actual; paged |
| /recovery | from,to,metric,granularity | check-in trends, later compatible baseline series; missing/insufficient data |
| /adaptation | from,to,limit,cursor | versioned artifacts/decisions with input window, coverage, rationale, responsible signals, confidence, stale flag |
| /data-quality | from,to | source/metric coverage, checkpoint availability, provisional duplicates, finalization gaps, quality reasons |

Range: from inclusive/to exclusive local YYYY-MM-DD in effective athlete timezone, valid calendar date, from<to. Daily max 366 days, weekly/monthly longer bounded (proposed up to 10 years, all history via coarse buckets); custom range limits subject to perf evidence. Default 28 days; align weeks Monday; return exact clipped bucket boundaries and partial indicators. Sport enum normalized server-side. Unrecognized params/invalid dates 400; authorized missing resource 404; unauthorized target denied by existing guard; query budget exceeded return explicit bounded error, not empty success. Headers private,no-store; aggregate responses no raw JSON/PII beyond necessary authorized activity metadata. Request-level snapshot consistency; cursor paging stable ordering, document live inserts/revisions and use explicit as_of/restart semantics rather than claim true immutable snapshot across requests. Server-side pagination, no N+1 full source fetch. Parameterized queries; fixed allowlists; no client-supplied SQL. API contracts versioned; golden fixtures and integration tests.

Example envelope (synthetic, not actual athlete data):
{"schema_version":1,"as_of":"2026-12-17T00:00:00Z","range":{"from":"2026-12-01","to":"2027-01-01","timezone":"Europe/Berlin","granularity":"week"},"metrics":[{"metric_id":"training_duration_min","value":240,"unit":"min","calculation_version":"1","n_eligible":5,"n_observed":4,"n_missing":1,"quality":"partial","coverage":{"numerator":4,"denominator":5}}],"warnings":["one_duration_missing"],"buckets":[]}

## 6. Acceptance matrix and dependencies

| Gate | Objective evidence / acceptance |
|---|---|
| A0-static | pinned code, exact migration inventory, source and API gaps, CI readback, capability catalogue, proposed contracts; completed for baseline |
| A0-live | run reviewed aggregate probe in explicitly selected running app container; correct DB/role/PG18, read-only snapshot, exact 27 tables + 12 ledger hashes, one active bound personal athlete, coverage and scope integrity; no provider calls, writes, logs of identifiers/secrets or raw records. PASS capture is not data completeness or acceptance of each feature. If mismatch, HOLD/reconcile; no forced migration. |
| A1 | confirmed frontend brief, existing PRODUCT/DESIGN authority, Today-first responsive design; desktop/mobile and complex view render; no new branding without approval |
| A2 | metrics golden fixture: mixed sources one activity; manual-only completion once; linked evidence/completion not double; review pending clearly shown; canceled/not-started excluded as defined; missing vs zero, no RPE invented; load exact within rounding; weighted averages and per-sport distances; date/DST + boundary and prior-year tests; compare API totals to independent SQL fixture. |
| A2 auth/API | athlete A cannot see B, unassigned coach denied, assigned coach restricted and audited per existing policy, revoked assignment denied, malformed cursor/date/range rejected, pagination same filter ordering no duplicate on stable dataset, no raw sample arrays or secret fields in overview, no writes. Existing export and privacy regressions pass. |
| A2 perf | representative synthetic 10-year/20k-activity athlete + 2nd athlete; measure EXPLAIN, query count, p95; proposed target overview p95 <= 500ms warm app/DB (local controlled harness), bounded payload <= 250 KiB, details <= 500 KiB, timeout <= 5s; record environment and actual result, revise targets if justified. No unbounded series, raw dump, N+1. |
| A3 | stream/lap fixtures for each provider, subsampled FIT flagged, gaps/pauses/units/clock mismatches rejected or marked, power/HR/rowing metrics only with valid evidence; detail authorization and max points; independently computed golden results |
| A4 | protocol/version/measurement-class comparison; targets not measured; threshold model/uncertainty from Skillz validated artifact; no inference when data insufficient; approved external diagnostic transfer only |
| A5 | validated personal-only passive adapter and consent/retention, method-aware idempotency, baselines only with qualified coverage, vendor scores context only; no medical claims |
| A6 | versioned bounded longitudinal snapshot includes evidence windows, missingness and input refs; Skillz producer validation and fail-closed; old current-only artifacts marked non-longitudinal; safety supersedes optimization; human applies revision explicitly; no unapproved writes |
| A7 | cumulative CI + integration + security/privacy + visual review after fixes at desktop/mobile/complex surface, controlled live smoke read; no blocking/high visual findings or failed regressions |

Delivery dependency graph: A0-static -> A0-live -> A1/A2-spec; A1 -> A2 implementation; A2 -> A3/A4/A5; A3 and A4 inform A6; A5 optional for A6 if adequate other evidence; A2–A6 accepted scope -> A7. Parallel Garmin history import can continue under its existing qualified operator gate; never couple analytics release to changing sync state. No new chart library or framework selected until A1 visual/technical probe; no code migration required for A0. Existing native JS/CSS preserved by default.

## 7. Live evidence procedure (operator-only)

Use scripts/analytics-a0-inventory.mjs from this reviewed branch, with a pinned migration manifest from checkout. Source accepts manifest argv (no secrets), connects via the running app container's existing DATABASE_URL internally, uses one least-privilege connection, REPEATABLE READ READ ONLY, 10s statement and 2s lock timeout; verifies database/role/ledger/table inventory and scope. No Garmin calls or filesystem data dumps. Output aggregate counts, dates and coverage only, not names, IDs, GPS, health metric values, raw samples, credential/fingerprint or cursor raw JSON. Aggregate counts/dates still personal; don't commit live output to repo. Sample *field* availability is bounded to latest 12 nonempty streams per provider; full source-row coverage is counted separately; absence from sample is not proof of historical absence. Run with outer timeout. A failure is HOLD, not reason to loosen guard. No blind host/container selection; confirm correct app container first.

The report needs follow-up: compare coverage to A2/A3/A4 catalogue, determine historical coverage/review gaps, actual test/check-in populations, and record only reusable evidence-backed project conclusions, not raw aggregate payload. Separate privacy-gated analytics scope from complete cloud history. Live UI inspection remains pending (browser connection unavailable).

## 8. Knowledge promotion / lint

Project-only: durable verified engineering findings above and their provenance belong in this product repository; no raw athlete data or speculative analytics results go into Sport Performance Second Brain or Super Brain. Proposed models/API are draft, not canonical science or approved product change. Project-memory index/state last recorded VI-005 (September) despite later migrations, export and Garmin code: stale-review lint finding, separate reconciliation required; do not silently replace broader project checkpoint while Garmin work is active. No federation routing change. Next action: run A0-live aggregate probe, inspect redacted report, then freeze A2 metric contract and confirm A1 design brief.
