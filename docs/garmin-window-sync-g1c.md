# G1c — bound, replayable historical Garmin windows

Predecessor: G1b live isolated PASS and successful CI. This gate adds an explicit single-account historical import CLI. It does not deploy, migrate a production database, enable a schedule, or import wellness records.

## Identity and scope

- Verify the local active athlete and a recent Garmin Connect activity ID visible in the operator's own account. The anchor must be in the first 20 results; if a Garmin cloud source is already linked locally, use one of those linked recent activities. A matching list item is corroboration, not automatic proof of legal ownership.
- The authenticated daily summary endpoint GET /usersummary-service/usersummary/daily?calendarDate=YYYY-MM-DD provides the provider profile identifier (userProfileId); only a domain-separated SHA-256 fingerprint is retained, no daily wellness values, name, key, or token. Verify returned calendar date and positive numeric identifier; fail closed if absent. This response shape is based on the published API schema and requires live acceptance. The fingerprint is pseudonymous personal data, not anonymous or a secret. The binding is globally unique and cannot silently be reassigned. Credential rotation is intended to work if the authenticated profile remains identical; key rotation itself is not live-tested here.
- Migration 011 adds a dedicated account binding row, cascaded on athlete deletion. The existing G1b single-import command refuses database writes for a bound athlete, so it cannot bypass this check.
- Only a manually approved explicit date window, inclusive, 1–7 days, ending at least two UTC days before today, max 20 activities. Start with the earliest desired date; subsequent windows may overlap or extend forward contiguously, but may not skip days or move the initial start backwards. For sparse history an empty provider window can be committed explicitly; the isolated live acceptance requires nonempty.
- GET listing uses startDate/endDate and offset pages of ten. Reject missing local dates, out-of-window rows, duplicate IDs across pages, excess records and changed lists between two enumerations. No automatic retry or fallback; split large windows. The provider has no snapshot isolation guarantee; the marker means both observed lists agreed and all returned FIT records persisted, not proof of complete or immutable remote history.
- Stage all downloads sequentially in memory before one transaction. Reuse G1b identity and source conflict logic. Re-check local account binding under athlete lock; write all records and date checkpoint together. Preview deliberately rolls back all writes. Resume by rerunning the same window; duplicate import is safe. Old windows may be replayed, and the checkpoint does not move backwards. A revision conflict stops the whole window and requires review. No automatic deletion or overwrite if a provider entry disappears. No original ZIP/FIT archive on disk; existing bounded normalized streams in PostgreSQL.
- No automatic training plan change or subjective finalization. A scheduled job and production acceptance require a separate release gate, credential storage, backoff, overlap/reconciliation, monitoring, retention and backup/restore review.

## Isolated acceptance on Hetzner

From the reviewed checkout:

```bash
bash scripts/garmin-g1c-isolated-acceptance.sh
```

The script creates an isolated Docker network and disposable PostgreSQL 18.6 database with random test credentials, no published DB port, no production configuration, no backup integration and no container logging. It runs synthetic G1b/G1c PostgreSQL and API tests, asks for a real nonempty closed date window, a daily summary date, a recent reference activity and the key once (hidden input), binds a disposable athlete, previews, commits, verifies counts and checkpoint, then replays the same window and verifies zero new records. Only sanitized counts/status are output. It removes its test database container, volume and network before reporting success. Ordinary Docker volume deletion is not forensic erasure; on uncatchable host interruption inspect and remove only the named sam-garmin-g1c-* resources. Run only on a trusted host; never send API keys or identifiers in chat. Do not execute if provider data-use terms have not been accepted.

Expected evidence: GARMIN_G1C_SYNTHETIC=PASS, GARMIN_G1C_BINDING=PASS, GARMIN_G1C_ROLLBACK=PASS, GARMIN_G1C_CHECKPOINT=PASS, GARMIN_G1C_REPLAY=PASS, GARMIN_G1C_ISOLATED=PASS.

## Manual CLI contract (not yet for production)

Key via stdin; apply and bind require GARMIN_MANUAL_IMPORT_ENABLED=true and --confirm matching the exact --athlete value.

- Bind: node scripts/garmin-window-sync.mjs --athlete=... --profile-date=... --bind --reference=... --confirm=...
- Preview: node scripts/garmin-window-sync.mjs --athlete=... --profile-date=... --from=... --to=...
- Apply: same plus --apply --confirm=...

References: official Garmin Python client https://github.com/garmin/connect-personal-api-python ; official Personal API endpoint inventory https://developer.garmin.com/gc-developer-program/personal/swagger-docs/ ; derived schema reference https://github.com/jpinho/garmin-skills/blob/main/skills/garmin-connect/references/endpoints.md . Verify current vendor terms before production.
