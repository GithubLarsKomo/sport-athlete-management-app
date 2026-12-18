---
id: EVT-20261218-analytics-jsonb-writer-candidate
type: project-event
project: rowing-sport-os-journal
stage: implementation
status: partial
date: 2026-12-18
source_skill: large-work-wayfinder
repository: GithubLarsKomo/sport-athlete-management-app
baseline_sha: c30cdf2b3ce3e79b51b59a82b7964f68da6cde6d
candidate_sha: 80074c1dc0ba6b838243997491cd2cca1058ccfe
pr: 54
previous_event: EVT-20261218-analytics-jsonb-hold
---

# JSONB A0.2a and A0.2b

A0.2a full scoped read-only probe passed; all inspected populated JSONB values decoded once without malformed JSON or wrong top-level shapes. Relational duration/distance and decoded summary matched. Synthetic driver reproduction confirmed direct serialized-string binding produces JSONB strings while explicit text-to-JSONB casts produce native object/array values and preserve TEXT cursor semantics. This is representation-only evidence, not proof of complete history, full physiological quality or global audit integrity. No personal aggregate payload retained.

A0.2b candidate on [draft PR #54](https://github.com/GithubLarsKomo/sport-athlete-management-app/pull/54) adds 65 explicit casts at reviewed JSONB write sites, preserves TEXT and null semantics, and normalizes nested legacy journal deviations on read. [Candidate design and evidence](https://github.com/GithubLarsKomo/sport-athlete-management-app/blob/80074c1dc0ba6b838243997491cd2cca1058ccfe/docs/wayfinding/jsonb-persistence-a02-20261218.md). Real PostgreSQL integration and 33-column CI readback added, but exact-head CI was not yet observed at handoff. No merge, migration or production mutation. Garmin HOLD remains separate.

Next: inspect exact-head CI and review candidate, then qualify a separately reviewed historical normalization migration on isolated PostgreSQL 18 before authorizing any production change.
