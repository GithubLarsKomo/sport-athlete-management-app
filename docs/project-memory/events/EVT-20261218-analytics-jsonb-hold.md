---
id: EVT-20261218-analytics-jsonb-hold
type: project-event
project: rowing-sport-os-journal
stage: wayfinding
status: partial
date: 2026-12-18
source_skill: large-work-wayfinder
repository: GithubLarsKomo/sport-athlete-management-app
baseline_sha: c30cdf2b3ce3e79b51b59a82b7964f68da6cde6d
previous_event: EVT-20261217-analytics-a0-static
---

# A0 live and representation defect

A0 read-only aggregate capture and structural checks passed on prior live baseline. Subsequent A01B read-only sampling passed on current main/live image c30cdf2; six sampled JSONB fields store strings instead of their logical objects/arrays. One decode recovered valid summary and stream data, so prior direct JSONB absence counts are not reliable. Full coverage, driver mechanism and safe repair remain pending. No claim of data loss or causal relation to Garmin HOLD.

See the pinned [repair wayfinding and probe contract](https://github.com/GithubLarsKomo/sport-athlete-management-app/blob/71d83dba032139174cf325f5cedbe9cdf0dab1f2/docs/wayfinding/jsonb-persistence-a02-20261218.md) and [operator probe](https://github.com/GithubLarsKomo/sport-athlete-management-app/blob/71d83dba032139174cf325f5cedbe9cdf0dab1f2/scripts/analytics-a02a-jsonb-inventory.mjs) on separate defect branch based on current main. No production writes, sync activation or merge. Raw personal aggregate report stays out of project memory.

Next action: run A0.2a against the verified current deployment; evaluate all scoped JSONB shapes, synthetic driver reproduction and decoded metric/stream coverage before designing a writer fix or data migration.
