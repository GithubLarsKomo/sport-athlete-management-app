# Athlete Intelligence — G0 analytics foundation

Status: candidate, 2027-01-02. Delivery tracker: [#78](https://github.com/GithubLarsKomo/sport-athlete-management-app/issues/78).
Benchmark: [Sport Performance interoperability evidence](https://github.com/GithubLarsKomo/sport-performance-second-brain/blob/main/docs/project-memory/knowledge/rp3-garmin-intervals-icu-coaching-integration-2026.md).
Independent in-flight RP3 work [#40](https://github.com/GithubLarsKomo/sport-athlete-management-app/issues/40) / [PR #76](https://github.com/GithubLarsKomo/sport-athlete-management-app/pull/76) is not part of this branch.

## Existing capability and gaps

| Capability | Evidence / boundary |
|---|---|
| Source ingestion and grouping | Existing journal + mcp/analytics.mjs; conservative Berlin-day grouping, not a universal proof of session identity |
| Planned vs completed | Existing week comparison, plan import and revision contracts |
| Wellness and recovery | Existing wellness analytics and Autonomic Balance descriptive session aggregates; no standalone readiness inference |
| Performance diagnostics | Existing performance test summaries; continuous pace/power curves not verified |
| Subjective load | Athlete-entered RPE in journal finalization; current MCP activity projection omits RPE, no sRPE calculation in G0 |
| Adaptation | Skillz canonical adaptation engine; existing adaptation history and specialist contracts; current live decision-generation completeness unverified |
| Workout publication | Explicitly deferred; Garmin Personal API is read-only, Intervals.icu provider rights must be qualified |

## G0 implementation

`mcp/training-volume.mjs` exposes a pure function `summarizeTrainingVolume(rows, { from, through })`. It reuses existing analytic grouping instead of introducing a second deduplication rule. Input is the same already-authorized raw projected activity shape as the existing read port; the function itself has no authority to fetch, disclose or mutate data.

- Inclusive Berlin dates, max 28 days and 400 input rows.
- Retained, grouped-away, observed-day and unobserved-day counts.
- Known duration sums, per-day coverage, and distance only within an activity type.
- Null for absent observations and missing metric values, not imputed zero; days without rows are not confirmed rest days.
- Known unresolved rowing overlap suppresses the top-level observed-duration total. The retained-row diagnostic sums may still include duplicates and are not unique totals. Other overlapping activity types or upstream missing rows may remain undetected.
- No RPE, TSS, CTL/ATL/TSB, health/readiness score or automatic recommendation is fabricated.

No new tools, route, schema, database migration, provider call or runtime flag. G0 adds code and synthetic regressions only. It is not a production feature until G1 integration and acceptance. The existing MCP still exposes 15 tools at the verified status check.

## G1 next vertical increment

Expose bounded compact volume analytics via the existing source-authorized read port and a strict catalog schema. Validate all source rows before grouping, reject truncation rather than presenting a full total, preserve source policy and existing scopes. Compare source-authorized outputs with existing sessions view and source parity tests. Extend actual completed-session projection for sRPE only if athlete-authored RPE and a compatible positive duration are available, using explicit units (RPE × minutes) and coverage. Keep modeled load separate from recorded volume; no inferred intensity from activity type. Qualify capability negotiation, fixed tool counts, tunnel discovery and current client compatibility. No external data or live plan writes.

## G2–G3 boundaries

Use the canonical [Skillz adaptation skill](https://github.com/GithubLarsKomo/skillz/blob/main/skills/sport-training-adaptation-engine/SKILL.md), existing planning/revision and specialist artifact stores. Distinguish proposed, accepted, applied and published decisions; explicit human acceptance before mutation. Publication is a separate provider-authorized operation with readback, not a side effect of review. No automatic health clearance or isolated wearable-score rule. Maintain one canonical producer and no parallel data store.
