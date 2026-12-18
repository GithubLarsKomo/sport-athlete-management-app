---
id: EVT-20261218-analytics-jsonb-cutover-prepared
type: project-event
project: rowing-sport-os-journal
stage: qualification
status: partial
date: 2026-12-18
repository: GithubLarsKomo/sport-athlete-management-app
combined_candidate_sha: d99fe43f7dbef4b0064f377f6c7bf33ddb313b47
cutover_preparation_sha: 3aeda39aea11f4ff8de0722d6344f9a962f086d4
pr: 54
previous_event: EVT-20261218-analytics-jsonb-host-rehearsal-ready
---

# A0.2d.2a — combined candidate and cutover preparation

PR #54 synchronized with main 0a6e55d4b938dba007dd46da0f9efbe19288009c via two-parent merge on repair branch only. Eight Garmin changes and 23 repair changes were disjoint; all 246 combined tree entries verified. Migration 013 blob c242c9e2585c94a093c8a5f97588d2c7b2f4312a and historical 001–012 unchanged. Combined tree 3d9629d12af50161c09527eee6bce40d57367829. [Exact combined CI 50359749530](https://github.com/GithubLarsKomo/sport-athlete-management-app/actions/runs/50359749530): both PG18 paths pass, each 160 unit tests, upgrade 44/44 integrations, fresh 43/43 applicable plus one deliberate legacy-only skip, full JSONB/negative rollback/replay and fresh ACL provisioning pass.

[Cutover runbook](https://github.com/GithubLarsKomo/sport-athlete-management-app/blob/3aeda39aea11f4ff8de0722d6344f9a962f086d4/docs/wayfinding/jsonb-a02d2a-cutover-20261218.md) and [transaction generator](https://github.com/GithubLarsKomo/sport-athlete-management-app/blob/3aeda39aea11f4ff8de0722d6344f9a962f086d4/scripts/jsonb-cutover-transaction.py) on separate ops branch, not deployment code. [Exact ops CI 50361084136](https://github.com/GithubLarsKomo/sport-athlete-management-app/actions/runs/50361084136) passed: disposable PG18 owner-scoped single transaction rejects unfenced runtime LOGIN and mismatched source fingerprint; induced failure after all precommit checks rolls data, DDL and ledger back to exact 012 baseline; positive commit and postflight pass. Generator performs no live DB connection. Actual production executor binding the frozen fresh archive, protected evidence, target and backup exclusion lock is not yet qualified. Postcommit scoped restore/swap still requires isolated qualification. Whole transaction wall-clock/peak at production scale not measured. Prior real-data rehearsal remains evidence for unchanged migration, not full production executor.

Critical boundary: server listens independently of readiness, and authenticated GET can write via principal/athlete resolution. Auto-deploy/queue, Sport tasks and external writers must be disabled and verified; ingress and dedicated runtime NOLOGIN/no sessions fence mandatory. Old image/schema 013 incompatible. Keep maintenance until independently validated new image and 013; no authenticated API calls before explicit release. If failure before commit, transaction rollback and raw/ledger verification; if commit uncertain, inspect ledger/content under fence; if committed without writes, forward fix or qualified scoped restore/swap; after any write, no unconditional old-snapshot restore. Coolify deploy is not transactionally atomic with PostgreSQL.

A0.2d.2a preparation PASS, live cutover HOLD. No production mutation, merge to main, scheduler/role/route change or Garmin activation. Next: read-only actual Coolify/host admission and pinned rollback-executor qualification, fresh fenced recovery point, then separate approvals for merge, migration and service release. No personal data promoted.
