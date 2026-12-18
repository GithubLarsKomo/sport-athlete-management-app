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

## Actual Coolify admission partial capture (2026-12-18)
Operator read-only output: Coolify 4.7.12; reviewed live revision 0a6e55d4b938, one Sport container, exact schema 012 ledger and app-to-PG identity PASS. PG 18.6 primary, correct owner, runtime LOGIN enabled, owner NOLOGIN, zero other client sessions/prepared xacts/running Garmin claims/stage name collisions at capture. APP_STATUS active, personal deployment true, preview false, three Garmin production/scheduling/control flags false. Backup service inactive/success, timer active. Coolify follows main at HEAD, auto-deploy true, previews false, no pre/post hooks, Dockerfile build. These volatile observations are not a write fence. Inventory stopped on deployment queue query, so queue/task state and real archive executor are not yet observed. Exact Coolify v4.7.12 source [queue migration](https://github.com/coollabsio/coolify/blob/v4.7.12/database/migrations/2023_05_24_083426_create_application_deployment_queues_table.php) and [model](https://github.com/coollabsio/coolify/blob/v4.7.12/app/Models/ApplicationDeploymentQueue.php) confirm queue application_id VARCHAR and application id numeric; the previous uncast join is a script defect, likely SQLSTATE 42883 (original diagnostic was suppressed, not directly confirmed). Corrected ops pin dcd68d422edf8e6adddf374922428008393f7ee8 checks actual join types, joins queue ID to application id::text, retains typed scheduled-task joins and emits stage plus SQLSTATE only. Regression fixture exercises real PostgreSQL mixed FK types and unrelated-app exclusion. [CI 50374061129](https://github.com/GithubLarsKomo/sport-athlete-management-app/actions/runs/50374061129) in progress at capture. The already qualified isolated executor is unchanged. No production config writes, merge or deployment. Next verify revised inventory and real archive executor. External writers/UI still need review before any fence.
