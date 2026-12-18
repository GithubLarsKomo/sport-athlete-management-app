---
id: EVT-20261218-analytics-jsonb-host-runner
type: project-event
project: rowing-sport-os-journal
stage: qualification
status: partial
date: 2026-12-18
repository: GithubLarsKomo/sport-athlete-management-app
runner_candidate_sha: 2344851390e6a55c34dcd8fc5fe3f53c827293b5
pr: 54
previous_event: EVT-20261218-analytics-jsonb-shared-adapter
---

# A0.2d.2b.1a — renewed candidate and host runner

Two-parent merge of current main 93739a0341c08ecccaa63349c461d1d385ddf5bf into draft repair PR #54 head fbe5fb7e90368f08bb9357b2e9b89e8ba1c8718a; exact combined tree 059b72ebd9d7b401a2dee783df3da68239585c68. Seven Garmin Wellness changes disjoint from repair; 252 combined blobs verified, migrations 001–013 byte-identical. [CI 50388301644](https://github.com/GithubLarsKomo/sport-athlete-management-app/actions/runs/50388301644) passed both paths: 168 unit tests each, 45 upgrade integrations and 44 applicable fresh integrations plus one legacy-only skip, JSONB negative/semantic/ledger checks and fresh ACL PASS. Final main/PR readback agrees; PR draft, auto-merge false. No merge to main.

[Runner source](https://github.com/GithubLarsKomo/sport-athlete-management-app/blob/2344851390e6a55c34dcd8fc5fe3f53c827293b5/scripts/jsonb-cutover-host-runner.py) on ops/jsonb-a02d2b1a-20261218, not a deployment branch. [Exact runner CI 50388813715](https://github.com/GithubLarsKomo/sport-athlete-management-app/actions/runs/50388813715) passed: real disposable multi-DB PG18 shared adapter, late fault and commit-loss simulation, restart evidence, stage recovery, sibling data/ACL/catalog and uninterrupted session, production receipt policy, runner dispatch prepare/classify/rollback, admission/confirmation/evidence predicate tests. Underlying migration adapter tested; actual live ProductionTarget not instantiated. New source candidate/tree pins; live allowlist precisely previously reviewed 0a6e55d4b938 and 93739a0341c0. New actual old-image digest must be observed at host, not inferred. Read-only inventory establishes source metadata support, exact 012, real runtime identity and safe Garmin flags; emits only aggregate data and private local admission receipt/hash. Production runner requires per-phase confirmation and independent one-shot approval receipts, evidence hashes, canonical lock and writer fence. No self-issued approval, merge/deploy, upload or automatic release. Actual Coolify, external workers, ingress and offsite recovery remain operational checks. The host runner is fixture-qualified, not live-qualified. See [runbook](../../wayfinding/jsonb-a02d2b1a-host-runner-20261218.md).

Next operator action **inventory only**, pinned runner. Do not prepare/migrate/rollback, change auto-deploy/tasks, stop containers or alter roles until explicit later approval. Actual live revision/image and metadata not yet observed since main advance. No raw personal data or secrets promoted. Status PASS_COMBINED_CI_AND_RUNNER_FIXTURE / HOLD_LIVE_ADMISSION.
