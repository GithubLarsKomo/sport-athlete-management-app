---
id: EVT-20261218-analytics-jsonb-shared-adapter
type: project-event
project: rowing-sport-os-journal
stage: qualification
status: partial
date: 2026-12-18
repository: GithubLarsKomo/sport-athlete-management-app
adapter_candidate_sha: fd6afa7bc7e5535e6f14a244342dfade76abfb02
pr: 54
previous_event: EVT-20261218-analytics-jsonb-executor-rehearsal
---

# A0.2d.2b.0e — shared-cluster target adapter and fresh rollback staging

[Adapter source](https://github.com/GithubLarsKomo/sport-athlete-management-app/blob/fd6afa7bc7e5535e6f14a244342dfade76abfb02/scripts/jsonb-cutover-shared-adapter.py), [fixture](https://github.com/GithubLarsKomo/sport-athlete-management-app/blob/fd6afa7bc7e5535e6f14a244342dfade76abfb02/tests/jsonb-shared-adapter-rehearsal.py), separate ops branch `ops/jsonb-a02d2b0e-20261218`. [Initial CI 50385348645](https://github.com/GithubLarsKomo/sport-athlete-management-app/actions/runs/50385348645) and [exact extended CI 50386393661](https://github.com/GithubLarsKomo/sport-athlete-management-app/actions/runs/50386393661) passed. Actual PG18.6 network-none container with Sport schema 012 and two nonempty neighboring DBs, distinct login roles and sentinel data/sequence/ACL; one neighbor session remained connected throughout. Fixture cleanup removed its isolated cluster. No production execution.

## Qualified shared-cluster contract

- Fixed scope sport_athlete, sport_athlete_rb_stage, sport_athlete_rb_quarantine, postgres administrative connection; explicit full container/image/system identifier/source DB OID pins, dedicated root-owned nonblocking lock and path/inode continuity, roles NOLOGIN/no privileged flags/membership, no target sessions/prepared xacts, no stage/name collision, no cross-access by sibling login or Sport roles, source schema boundary and capacity checks.
- Fresh custom archive and all source row fingerprints use one exported MVCC snapshot under the write fence and lock. Capture/recheck audit sequence and source DB metadata; SHA-256, fsync, private persisted evidence; no overwrite of existing recovery files. 
- Stage created directly under fixed stage name with template0 and ALLOW_CONNECTIONS false; explicit owner and DB ACL configured before opening; restore original archive into only that stage without --create/--clean, preserve owners/object ACL. Verify source-to-stage data/constraints, sequence and metadata; close stage; original source name/OID unchanged throughout prepare. Known narrow PG18 metadata support: UTF8/libc/pg_default, no local DB settings/comments/security labels, exact owner+runtime DB ACL. Unsupported settings HOLD before writes, not silently dropped. Actual production metadata compatibility still unmeasured.
- Durable prepared evidence is root-private and hash-bound. Resume with fresh lease revalidates exact target/manifest/archive and independently classifies 012 vs 013, never assumes serialized phase proves outcome. Sealed stage reverified before migration/rollback.
- Single owner transaction uses previously qualified exact 013 and precommit checks. Failed or missing client COMMIT receipt is independently resolved by ledger/content/sequence/metadata under fence: ABORTED_012, COMMITTED_013 or UNKNOWN_HOLD. No implicit retry; fresh explicit approval required. Rollback allowed only before productive write release, checks stage, atomic canonical/stage/quarantine swap; failed swap retains 013 and stage; successful swap restores 012 under canonical name and original 013 remains fenced. Compare unrelated DB/role/membership/settings catalog hashes; fixture verifies actual neighboring data, sequences, ACLs and uninterrupted existing session.
- ProductionTarget library implements actual fixed Coolify resource/old image/PG identity, canonical lock path, resource monitor, stopped Sport container check, installed Coolify 4.7.12 read-only settings/queue/task/execution checks, immutable deployment pin, exact qualified candidate tree, one-shot root-private prepare/migrate/rollback receipts with evidence binding, ingress/external-writer/no-write-release attestations and offsite recovery evidence reference. Production policy predicates and one-shot receipt consumption tested. They are operator attestations, not independent proof of ingress/offsite. No live CLI/runner is exposed and production binding was not instantiated in CI. A separately approved host entry point, fresh admission, offsite verification and productive fence remain required.
- Prior real archive migration/recovery qualification remains snapshot-specific; this new direct stage path is synthetic multi-DB qualified, not run on the real shared cluster. No shared DB global config, sibling data or role mutation by the adapter. Sibling data comparisons are fixture evidence only; real neighboring data may legitimately change concurrently.

## Main advance during qualification — release pin HOLD

At final GitHub readback main advanced from 0a6e55d4b938dba007dd46da0f9efbe19288009c to 93739a0341c08ecccaa63349c461d1d385ddf5bf; [main CI 50386309998](https://github.com/GithubLarsKomo/sport-athlete-management-app/actions/runs/50386309998) passed. Seven changes introduce Garmin Wellness capability (docs, script, domain/client, read-only persistence capability, tests); no migrations changed. The new persistence capability explicitly starts READ ONLY and takes the Garmin operation lock; this is static review, not combined CI. PR #54 still draft, head d99fe43f7dbef4b0064f377f6c7bf33ddb313b47, auto-merge false. Do not equate previous qualified main/deployment image with current live deployment; auto-deploy was on at last actual read-only inventory. Adapter intentionally retains old reviewed target/candidate pins; do not broaden them on inference. Re-read actual deployed image, synchronize PR with new main and exact CI/rebind adapter pins before execution. No merge or deployment performed in this gate.

## Next gate

A0.2d.2b.1a: refresh actual read-only admission (live revision/image, PG system id/DB OID, database metadata support, Coolify configuration/queue/scheduler, external workers and capacity), reconcile new main and exact combined candidate/adapter pins; prepare phase-bound operator entry point and explicit cutover approvals. Only then authorize productive fence, canonical fresh backup/stage, independent encrypted offsite evidence and migration. No automatic backup restore after writes, no automatic Garmin reactivation or clearing HOLD, no cluster-wide restore. No raw personal data or secrets promoted.

Status: PASS_SHARED_CLUSTER_FIXTURE / HOLD_CURRENT_RELEASE_PIN_AND_LIVE_BINDING.
