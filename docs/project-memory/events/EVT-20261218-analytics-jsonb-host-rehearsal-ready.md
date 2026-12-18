---
id: EVT-20261218-analytics-jsonb-host-rehearsal-ready
type: project-event
project: rowing-sport-os-journal
stage: qualification
status: partial
date: 2026-12-18
repository: GithubLarsKomo/sport-athlete-management-app
migration_candidate_sha: b3ab161d6448a4a85992fab8260be3c2a838c3b3
ops_candidate_sha: 2df13e23a72dd8020edcf2ec43adf7bd473c5e25
pr: 54
previous_event: EVT-20261218-analytics-jsonb-migration-qualified
---

# A0.2d.1 — host rehearsal prepared and synthetic workflow qualified

The exact migration candidate's rerun 50302751068 succeeded. Separate operations branch `ops/jsonb-a02d1-rehearsal-20261218` does not change application code, migrations or deployment contracts. [Pinned host rehearsal](https://github.com/GithubLarsKomo/sport-athlete-management-app/blob/2df13e23a72dd8020edcf2ec43adf7bd473c5e25/scripts/jsonb-a02d1-host-rehearsal.py); [synthetic workflow run 50309547380](https://github.com/GithubLarsKomo/sport-athlete-management-app/actions/runs/50309547380) passed on exact ops head.

Contract: read-only production target/app identity and exact ledger 012 checks; same exported MVCC snapshot for full 26-domain-table source row fingerprints and scoped custom-format pg_dump; fsync and SHA-256; private local retention under /var/backups; separate PG18 container using exact installed image, network none, fresh volume, no ports, 1 CPU / 1.5 GiB RAM / no swap / 128 PIDs. Restore with original owner/ACL; recreated isolated roles are NOLOGIN. Owner-scoped transaction under migration advisory lock, ledger 013, verify normalized per-row fingerprints (including SQL NULL vs JSON null) and 33 constraints, original ACLs/identity/hashes/TEXT cursors/global audit/binding and audit sequence, runtime readback and replay. Resource checks: host admission 2.5 GiB available RAM and 6 GiB + 6 × database size disk reserve; during execution emergency abort at 512 MiB/4 GiB; isolated peak <90% of limit, no OOM, migration <=300 s. Timings and private evidence retained. Cleanup only verified isolated container/anonymous volume.

Synthetic qualification exposed an expected PG18 logical restore deparser difference in 17 named VARCHAR enum CHECK definitions (array-level text[] cast becomes identical per-element text casts). The comparator allows only that exact transformation with every literal, other expression text, name and validation flag unchanged; negative mutation selftest rejects a changed literal. Existing restored constraint definitions must be byte-identical across migration/replay. All source/restore row fingerprints and ACLs remain strict. Final harness used synthetic data only and passed capture, restore, owner migration, semantic equivalence, runtime ACL/read, replay and resource gate. Not evidence of production scale.

Operator execution is still required on the actual host, using pinned operations head; no production backup, live migration, merge, offsite upload or Garmin state change was performed by the assistant. The scope is a local backup of sport_athlete; the independent offsite success and fresh cutover rollback point remain later gates. No personal report or data committed.

Next action: run host script with --selftest then --capture-and-rehearse, provide only aggregate markers/timings; HOLD if exact live deployment has changed. A0.2d.2 requires separate approval after operator PASS.

## Current exact operator candidate (supersedes earlier ops pin)
Main advanced to `a7623bb4d93107e7a21f39ec513baf159ae94240` via Garmin archive PR #55; compared against c30cdf2, only Garmin domain/archive/TCX, dependencies, tests and docs changed, not persistence or migrations. Main CI 50307502310 succeeded. The runner admits exactly these two reviewed 012 app image revisions and still verifies the actual app-to-PG identity and all 12 hashes. Final ops pin `a37adf2dfe9d3f378cfba38fcdcadfb66c300e8a`, [CI 50309970626](https://github.com/GithubLarsKomo/sport-athlete-management-app/actions/runs/50309970626) PASS. Use the final pin, not the earlier one. Migration PR #54 must synchronize and requalify against current main before any merge/cutover. No evidence of actual current deployment or real-data backup yet.

## Operator admission HOLD and revised pin (2026-12-18)
Operator source and static tests passed; the live revision guard stopped at PREFLIGHT before backup or clone creation. The actual rejected image tag was not printed. Main `0a6e55d4b938dba007dd46da0f9efbe19288009c` differs from the previous reviewed main only in `src/domain/garmin-tcx.mjs`, its test and Garmin history documentation; main CI 50325304733 passed. The new ops pin `c7f9b11f09e8088dc46ce549807d75ebdd7fb0e9` admits this reviewed SHA alongside the two earlier reviewed SHAs and prints the validated candidate tag before rejecting an unknown revision. All ledger/target/safety guards remain unchanged. [Host runner CI 50353129249](https://github.com/GithubLarsKomo/sport-athlete-management-app/actions/runs/50353129249) passed on exact ops head. Actual deployment still to be verified; do not broaden admission or merge PR #54 merely because main moved.

## Real production snapshot and restore accepted; normalized baseline HOLD (2026-12-18)
Operator run on reviewed live revision 0a6e55d4b938 and PG 18.6 passed target admission, local scoped MVCC backup integrity, fresh network-none restore and full source/restore fingerprint comparison (17 approved enum-cast equivalences); isolated cleanup passed. The normalized baseline query failed after 180.922 s, consistent with the existing 180 s SQL statement budget; exact local error classification pending. Migration 013 was never started. Backup remains local in protected operator storage, no raw personal data or archive contents promoted. No production mutation. The revised runner `e06830167038f0eb9ce508e5e5d9e8dece916ffb` adds a strictly private root-owned archive reuse mode with expected SHA, manifest, original source fingerprints and captured PG image/mount identity verification; it performs no live SQL and uses a fresh isolated clone. Clone-only verification gets 600 s per statement and 1800 s per snapshot, and one direct cast replaces double parsing of a legacy JSON string (malformed values fail closed). Production capture time limits, migration 013, its 300 s acceptance budget, comparison coverage and resource limits unchanged. [CI 50356598374](https://github.com/GithubLarsKomo/sport-athlete-management-app/actions/runs/50356598374) passed on exact head, including archive reuse, wrong-hash rejection and full isolated semantic/ACL/replay/resource checks on synthetic fixtures. Next: classify original private SQL error without exposing details, then reuse the existing verified archive. A fresh rollback point remains required for eventual cutover.
