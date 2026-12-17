---
id: EVT-20261217-analytics-a0-static
type: project-event
project: rowing-sport-os-journal
stage: wayfinding
status: partial
date: 2026-12-17
source_skill: large-work-wayfinder
repository: GithubLarsKomo/sport-athlete-management-app
baseline_sha: 4ec08af48027661d41484453f4d3494b38468b93
branch: docs/analytics-a0-inventory-20261217
previous_event: EVT-20260928-140703-vi-005-delivered
tags:
  - project-memory
  - stage/wayfinding
  - analytics
---

# Sport Performance Cockpit A0

Static evidence freeze: main at `4ec08af48027661d41484453f4d3494b38468b93`, baseline CI run 50090506667 success. The schema contains 12 migrations and 27 expected public tables including ledger. The [wayfinding brief](../../wayfinding/sport-analytics-a0-20261217.md) inventories sources, capabilities, gaps, proposed data models and APIs, dependencies and measurable acceptance criteria. The [machine-readable handoff](../../wayfinding/sport-analytics-a0-handoff.json) captures gates and the next executable action.

The [operator probe](../../../scripts/analytics-a0-inventory.mjs) is on the isolated review branch. JS parse and six mocked runtime scenarios passed: success, wrong target, wrong ledger, ambiguous athlete, integrity hold, redacted query failure. This is not SQL execution or production acceptance. Live evidence and authenticated UI review are pending. No production code, data, provider sync or deployment changed.

## Durable project findings

- Source-level deduplication and completion linkage need separate reconciliation in aggregate metrics; historical source rows are not sessions.
- FIT samples are bounded/subsampled, so stream fidelity and derived peak/zone metrics are conditional.
- Current specialist snapshot is not a longitudinal series.
- Data and permission coverage must be verified before claims of actual availability. Existing Skillz and product/design boundaries remain authoritative.

Promotion: project-only, on review branch; no raw athlete data or speculative result promoted. A0 proposals are draft, not approved changes to SPEC.md. The previous global project-memory status predates current Garmin/export code; stale-review lint finding, preserve existing delivery entries until separate reconciliation.

## Next action

Run the read-only aggregate probe against the explicitly selected production application container, evaluate actual data coverage, and freeze the A2 contract. Do not loosen a failed preflight or activate scheduled sync.
