---
id: EVT-20261218-analytics-jsonb-executor-rehearsal
type: project-event
project: rowing-sport-os-journal
stage: qualification
status: partial
date: 2026-12-18
repository: GithubLarsKomo/sport-athlete-management-app
combined_candidate_sha: d99fe43f7dbef4b0064f377f6c7bf33ddb313b47
executor_candidate_sha: 9cde350d4bfa1f466fe9093b59a8ec38736841d2
pr: 54
previous_event: EVT-20261218-analytics-jsonb-cutover-prepared
---

# A0.2d.2b.0 — isolated executor and post-COMMIT recovery

[Exact ops CI 50371674409](https://github.com/GithubLarsKomo/sport-athlete-management-app/actions/runs/50371674409) passed on 9cde350d4bfa1f466fe9093b59a8ec38736841d2. The operations branch is `ops/jsonb-a02d2b0-20261218`, not a deployment branch. Combined PR #54 head remains d99fe43f7dbef4b0064f377f6c7bf33ddb313b47, main 0a6e55d4b938dba007dd46da0f9efbe19288009c; PR draft and auto-merge false at readback. No production merge/deployment.

[Isolated executor](https://github.com/GithubLarsKomo/sport-athlete-management-app/blob/9cde350d4bfa1f466fe9093b59a8ec38736841d2/scripts/jsonb-cutover-isolated-executor.py) verifies the retained root-only archive and source evidence, creates the exact PG18 image on a network-none fresh volume, restores the baseline, prepares a staged archive via a rename/dump/rename-back operation **inside the isolated clone only**, restores staging, verifies row fingerprints, ACL, sequence and database metadata, fences staging, runs the previously qualified precommit transaction and independent postflight, then tests a fault between database renames and an atomic postcommit swap. The canonical name returns to exact schema 012; schema 013 remains intact in a database with connections disabled. Runtime/owner stay NOLOGIN. Archive SHA reverified, resource gate and synthetic cleanup passed. Prior negative runtime fence, changed baseline and late precommit rollback tests also passed. Synthetic resource peak 138792960 bytes with 1610612736-byte limit, no OOM; this is not representative of the real archive.

[Read-only host inventory](https://github.com/GithubLarsKomo/sport-athlete-management-app/blob/9cde350d4bfa1f466fe9093b59a8ec38736841d2/scripts/jsonb-cutover-readonly-inventory.py) captures live image/flags, exact 012 ledger, actual runtime DB identity, owner/login/session/claim and stage-name collision checks, Coolify app settings, deployment status counts and scoped scheduled-task inventory without emitting secrets or changing state. The actual Coolify schema/UI, queue, external triggers and settings have not yet been observed; inventory is capture-only and does not establish operational admission. Browser access unavailable in this chat. Operator must run the pinned inventory and confirm relevant UI settings.

The new executor has **no production execution mode**; full workflow has passed with synthetic fixtures only. Next operator step is archive-only real-data rehearsal using the already verified retained A0.2d.1 dump, no fresh production SQL capture for that rehearsal. Before a live adapter is approved, qualify a separately fenced fresh rollback capture including source database-level settings and sequence, stage import into the actual target context without renaming live DB during preparation, target/backup-lock binding, shared cluster/sibling safeguards, unknown COMMIT recovery, and explicit release authorization. No automatic snapshot restore after any productive write, no cluster-wide restore, no deletion of quarantined data without retention approval. No personal data promoted.

Status: PASS_SYNTHETIC_ISOLATED_EXECUTOR; HOLD_ACTUAL_COOLIFY_AND_REAL_ARCHIVE; production cutover not approved.
