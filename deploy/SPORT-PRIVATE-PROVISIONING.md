# G2a.3.2 — fresh private PostgreSQL provisioning, then disabled Coolify deployment

Operator discovery 2026-12-10: no Sport container candidate, sport_athlete / sport_journal DB and sport_athlete_app role absent, shared PG18 primary and existing backup timer PASS. #47 merged at ae388099bf94866db5d5980d97186488e49f5770. Historical sport_journal or external records are not disproved; preserve old backups and resolve whether to restore/migrate or start fresh before any creation. Do not initialize a parallel canonical data store if another active source is discovered.

## Stage A — database only, no credentials or provider

Reviewed exact checkout on trusted Hetzner host, root/operator:
```bash
bash scripts/sport-provision-db.sh
```
Read-only checks: current live discovery, timer, private Coolify network and no externally published PG ports, PG18 DBA, absence of target/legacy objects, no PUBLIC CONNECT on existing non-template application databases. The default postgres maintenance DB and templates are explicitly not part of this sibling application ACL check; their network/HBA policy remains infrastructure-owned. Discovery checks both DB names and all four current/legacy role names. If any collision exists, the wrapper runs 00-collision-review.psql read-only and returns HOLD: role existence/login/privileged flags, membership counts, shared dependency and ownership counts, session counts and sibling CONNECT, plus sibling PUBLIC CONNECT database names. No passwords, query text or data are returned. Counts of zero do not prove an external credential or historical backup is unused. Do not drop, rename, reset, grant, or adopt an old role without reviewed disposition. A sibling PUBLIC CONNECT is HOLD, not permission to change it. Review with infrastructure owner; no blanket revoke or changes to another application. No server-wide HBA/role/ACL edits.

### Retain and retire the observed legacy login

Operator review confirmed the sole remaining Sport object was sport_journal_app (LOGIN, nonprivileged, zero memberships/dependencies/owned objects/sessions/sibling CONNECT; neither database exists). This does not exclude external clients or old backups. After independently reviewing Coolify/external/legacy use and confirming no consumer needs this login, preserve the role and disable login only (no DROP, rename, password reset, grant, or data deletion). Stop concurrent admin/deployment changes. Explicit operator approval by running:

```bash
bash scripts/sport-provision-db.sh --retire-legacy-role --legacy-disposition-reviewed
```

The wrapper requires sole legacy role discovery, network and backup checks. Retirement SQL rechecks PG18 DBA, exact names, no privileged flags, memberships/dependencies/settings/sessions/prepared transactions/sibling CONNECT, and expected LOGIN. It changes only NOLOGIN, then rechecks the committed state. Expected SPORT_LEGACY_ROLE_RETIRED=PASS, SPORT_DB_FRESH_PREFLIGHT=PASS, SPORT_DB_PROVISION=NOT_RUN. Failure is HOLD; do not terminate sessions or retry blindly. An already disabled role can proceed through read-only preflight if detached. The fresh guard permits only this exact retained NOLOGIN role with zero dependencies, memberships, role settings, sessions, prepared transactions, elevated privileges and sibling CONNECT; other collisions remain blocked. Never reenable it for production; recovery is a separately reviewed operation and may use isolated restore.

Only after the owner has reviewed historical/external data and explicitly chooses a fresh canonical installation (old backups remain untouched):
```bash
bash scripts/sport-provision-db.sh --apply-fresh --legacy-disposition-reviewed
```
Creates sport_athlete and two roles (sport_athlete_migrator owner, sport_athlete_app runtime), both NOLOGIN. Locks against concurrent fresh setup and existing backup wrapper; no credentials or new cluster. A failure after CREATE DATABASE may leave partial new objects; stop and inspect, never automatically drop/retry or reuse existing roles. No tables, credentials, application deployment, or Garmin calls. Expected SPORT_DB_PROVISIONED_NOLOGIN=PASS and SPORT_DB_PROVISION=PASS. The script's explicit flag is operator attestation, not automatic evidence of legacy data absence.

## Stage B — atomic fresh schema and runtime grants

Operator accepted Stage A on 2026-12-10: both new roles NOLOGIN, sport_athlete provisioned, legacy sport_journal_app retained NOLOGIN. For this exact empty PG18 target, use the reviewed new offline migration path:
```bash
bash scripts/sport-db-migrate-fresh.sh --apply-fresh-schema
```
The wrapper builds a local image from the clean pinned checkout, generates SQL offline (network none) from the same migration source, ledger definition, splitter and SHA-256 algorithm as the canonical Node runner. It takes the existing backup lock and invokes local DBA psql with one transaction, ON_ERROR_STOP, exact target/empty-state and role guards. The session temporarily SET LOCAL ROLE sport_athlete_migrator for DDL and ledger, resets to DBA for reviewed grants and ACL verification. All roles stay NOLOGIN; no temporary password, no application connection, no seed. Any failure rolls back the transaction; stop and inspect before attempting any repeat, especially if commit outcome is uncertain. Only use this fresh path once, not for updates or existing datasets. Future incremental migrations use the standard Node runner and separately reviewed migration authorization.

Expected SPORT_DB_EMPTY_TARGET=PASS, SPORT_DB_MIGRATION_LEDGER=PASS, SPORT_DB_RUNTIME_GRANTS=PASS, SPORT_DB_RUNTIME_ACL=PASS, both runtime/migrator LOGIN=DISABLED, final SPORT_DB_MIGRATION=PASS only after psql completes the transaction. Intermediate markers alone do not prove commit. No application password is set at this stage.

## Stage B2 — runtime login only, separate deployment approval

After schema acceptance, generate a unique strong runtime password in the owner secret store. Use interactive DBA psql, hidden `\password sport_athlete_app` prompt, then `ALTER ROLE sport_athlete_app LOGIN;` only when the exact protected Coolify deployment is ready. Keep migration role NOLOGIN. Never put passwords in command arguments, Git, chat or build logs. Re-run 03-verify-runtime.psql read-only as DBA. For future migration releases, explicitly review new object grants; there are no default table grants. Retain independent recovery credentials securely.

## Stage C — disabled app deployment, separate approval

Use [G2a.3.2d private preview](SPORT-COOLIFY-PREVIEW.md) for the initial owner-only SSO and exact-schema checks. Never rerun the fresh schema migration after its live PASS.

One Coolify application from this repo, Dockerfile, private shared network, port 3000, no second DB and no direct public route. Follow COOLIFY-AUTHENTIK.md. Domain to be chosen/verified by owner; do not assume DNS ownership from another app. Use runtime role only in DATABASE_URL (URL-encoded secret). AUTH_MODE=proxy, exact HTTPS PUBLIC_ORIGIN, strong independent AUTH_PROXY_SHARED_SECRET; trusted ingress must strip incoming identity headers and inject authenticated stable subject. No health/identity payload in logs. No demo user, no default secret, no migration credential in runtime. All GARMIN_* activation flags false; no Garmin key mount or scheduled task. Verify unauthenticated route cannot access athlete data, authenticated route maps intended subject, DB runtime user and ledger hashes exact. Readiness alone is not schema readiness; run garmin-target-preflight.sh from reviewed revision. PREPARATION_REQUIRED / ATHLETE_NOT_CONFIGURED or MANUAL_BOOTSTRAP_REQUIRED is expected before later personal binding. No real training import yet.

## Stage D — offsite/restore and G2a.4

Use existing encrypted postgres-daily backup, no new backup service. Confirm new database in actual offsite archive and isolated SQL restore with all schema objects/role restrictions, no restored environment provider access. Existing timer ACTIVE does not prove new database coverage. No scheduler/production Garmin enable until separately approved G2a.4 after backup, consent/terms, key and monitoring gates.
