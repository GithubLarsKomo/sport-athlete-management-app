---
id: EVT-20261218-analytics-jsonb-migration-qualified
type: project-event
project: rowing-sport-os-journal
stage: qualification
status: partial
date: 2026-12-18
repository: GithubLarsKomo/sport-athlete-management-app
baseline_sha: c30cdf2b3ce3e79b51b59a82b7964f68da6cde6d
qualified_code_sha: fcf961892b42b07a6a7eae8935e24c254cde3d92
candidate_sha: b3ab161d6448a4a85992fab8260be3c2a838c3b3
pr: 54
previous_event: EVT-20261218-analytics-jsonb-writer-candidate
---

# A0.2b writer and A0.2c isolated migration qualification

Writer exact-head CI 50282468645 succeeded. Migration 013 and both isolated PG18 CI paths passed on fcf961892b42b07a6a7eae8935e24c254cde3d92 (run 50302606301). Nonempty 012 -> 013 used full synthetic integration fixtures across 33 columns; 350 legacy strings and one native value, SQL/JSON null coverage, full canonical row-content digests of 26 domain tables unchanged, three adversarial rollback cases passed, old representation rejected, replay applied zero migrations. Fresh 013 full applicable integration suite and isolated owner/runtime ACL provisioning passed. Earlier migrations unchanged. Candidate b3ab161d6448a4a85992fab8260be3c2a838c3b3 differs from tested code only in wayfinding documentation; exact-head rerun 50302751068 observed in progress. No personal data in fixtures or project memory.

[Draft PR #54](https://github.com/GithubLarsKomo/sport-athlete-management-app/pull/54), [qualified migration](https://github.com/GithubLarsKomo/sport-athlete-management-app/blob/fcf961892b42b07a6a7eae8935e24c254cde3d92/migrations/postgresql/013_native_jsonb_shapes.sql), [CI evidence](https://github.com/GithubLarsKomo/sport-athlete-management-app/actions/runs/50302606301).

A0.2c synthetic functional qualification PASS; production-scale restored-backup rehearsal, privileged owner execution route, operational quiescence, cutover/rollback approval and live postflight remain A0.2d. Do not merge/deploy or alter Garmin HOLD. The historical 012 analytics probe remains pinned; update it for 013 only after cutover qualification. Global project delivery state is stale and separate from this workstream.
