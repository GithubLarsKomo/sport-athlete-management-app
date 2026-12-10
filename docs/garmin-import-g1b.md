# G1b — single-activity manual Garmin import

Status: review/pilot only; no scheduler or product API. Predecessor: G1a operator PASS and CI success. Migration 010 adds a nullable cloud ID to existing activity_sources; existing raw evidence is unchanged. The global unique index deliberately treats cloud IDs as unique across this application and rejects an attempt to attach one to a second athlete. It is not proof of account ownership. The operator must independently verify athlete identity and choose a reference activity they can see in their own Garmin account. No account autodiscovery.

## Behavior

- Exactly one explicit Garmin activity ID (must appear in the authenticated first 20 results).
- Active local athlete required; no account creation. Key through stdin only.
- Preview uses the actual transactional write path, then forces rollback; no persisted data, cursor or audit event. It is not a read-only SQL transaction.
- Apply requires GARMIN_MANUAL_IMPORT_ENABLED=true plus matching --confirm=<athlete-id>. No default athlete; no background execution.
- Cloud ID, native FIT ID and SHA-256 checked before import; exact repeats skip source writes. Identical previously uploaded FIT gets an additive cloud-ID reference and audit event. Changed bytes at same identity or conflicting mapping cause rollback, not overwrite.
- Existing journal repository used in the same transaction. New distinct Garmin recordings with ambiguous or overlapping Garmin candidates enter review, not automatic same-provider merge. One complementary Concept2/RP3 candidate may still merge under existing thresholds.
- Last manual pilot marker advances only in the committed transaction. It is NOT a historical sync checkpoint and must not be used to skip other records. Full incremental enumeration, stable account binding, bounded catch-up and retry policy are a later gate before any schedule.
- No RPE, training plan mutation or auto-finalization invented. Existing journal matching may link a pre-existing completion. Existing privacy export includes the cloud reference; deletion removes it with its parent source and removes the marker.
- Key/token, raw files, activity IDs, athlete IDs, SQL parameters and payloads must not be emitted in operator evidence. Existing normalized sample storage remains in PostgreSQL; no separate original FIT archive.

## Isolated acceptance on Hetzner

Use a disposable PostgreSQL 18 instance, dedicated network, no published ports, no production volumes/credentials, no backup or logging integration. Real FIT data may be temporarily persisted inside that test DB only. Remove the container and anonymous volume after the test. Review provider terms before live use.

From repository root, build a local image, run integration tests against the isolated migrated DB, and use the explicit CLI:
```bash
node scripts/garmin-import.mjs --athlete=<verified-athlete-id> --activity=<verified-recent-Garmin-id>
# apply only after preview and explicit approval of the destination:
GARMIN_MANUAL_IMPORT_ENABLED=true node scripts/garmin-import.mjs --athlete=<verified-athlete-id> --activity=<verified-recent-Garmin-id> --apply --confirm=<verified-athlete-id>
```
Both commands read the key from stdin (pipe a non-echoed operator input). Do not use shell history, env or process arguments for the key. CLI output is limited to sanitized result and GARMIN_G1B status. First apply can create, link or review; repeat must be exact_duplicate. Before production, verify migration/backup/restore, identity mapping, source authorization, and no existing conflicting jobs. No scheduler until separately accepted.

Recommended host command from the reviewed checkout: `bash scripts/garmin-g1b-isolated-acceptance.sh`. It creates an isolated disposable Docker database, runs synthetic integration tests, previews one real activity with rollback, commits it, repeats the import and verifies counts. It requires the user to choose a recent activity ID and type the key once. It deletes the test container, anonymous volume and network before reporting `GARMIN_G1B_ISOLATED=PASS`. On uncatchable host interruption, check and remove only the named `sam-garmin-g1b-*` test resources. Normal Docker volume deletion is not forensic secure erasure; run only on a trusted host with appropriate storage protection. Never use a production DB for this script.
