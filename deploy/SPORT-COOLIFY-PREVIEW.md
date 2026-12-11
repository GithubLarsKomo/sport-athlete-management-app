# G2a.3.2d — private personal preview (no athlete data)

Live operator accepted G2a.3.2c on 2026-12-11. PR #49 merged 169358d40857aa8465d6eb8864f6c383f72261b0. 12 migrations and runtime grants committed, both roles NOLOGIN. No app, credential, route or provider activation yet.

## D1 — read-only preflight
```bash
bash scripts/sport-coolify-preflight.sh
```
Expected SPORT_COOLIFY_PREFLIGHT=PASS and SPORT_INGRESS_REVIEW=PENDING. Verifies observed shared PG18, runtime ACL, exact migration hashes, empty athlete/principal/binding, no public PG port and both NOLOGIN roles; reports proxy/outpost candidate names and network names only. Candidate inventory is heuristic; verify actual Coolify resources, proxy and Authentik provider/outpost in UI before any deployment. Do not infer ingress readiness from PASS.

## D2 — approved route and credentials (not yet executed)
Proposed host: sport.ratzeburg-ai.de (not confirmed; check owner/DNS/Coolify host collision before use). Reuse existing Coolify Traefik and Authentik single-app ForwardAuth as documented in [RRC Booking](https://github.com/GithubLarsKomo/rrc-buchungssystem/blob/main/deploy/coolify/README.md); do not reuse unrelated routes/secrets or copy historic internal hostnames unchecked. Use a dedicated Authentik app/provider and access policy containing only the owner, and exact stable X-Authentik-Uid (not username/email); verify locally, never paste identity/credentials into chat. Do not open an allow-all policy. Verify existing outpost address and Traefik HTTPS entrypoint.

One Coolify application, reviewed Git revision, Dockerfile, internal port 3000, no published Docker port, no second DB, no automatic deploy/migration hooks. Initially no public domain/route; provision the private application with the following runtime values only, once owner and route approved. Generate two independent strong random secrets (DB password and proxy shared secret), store only in protected local secret manager/Coolify; no build args, logs or Git. In interactive DBA psql use hidden `\password sport_athlete_app` then `ALTER ROLE sport_athlete_app LOGIN;`. Re-run 03-verify-runtime.psql. Migrator and legacy remain NOLOGIN. No password for migration role needed.

```dotenv
NODE_ENV=production
APP_STATUS=active
PORT=3000
PUBLIC_ORIGIN=https://<approved-host>
DATABASE_URL=postgresql://sport_athlete_app:<url-encoded-password>@n5fixrv7eaigylckgrf8dyti:5432/sport_athlete
DB_POOL_MAX=3
AUTH_MODE=proxy
AUTH_PROXY_SHARED_SECRET=<independent-random-secret-at-least-32-characters>
AUTH_OWNER_SUBJECT=<verified-stable-authentik-uid>
SAM_PERSONAL_DEPLOYMENT=true
SAM_PERSONAL_PREVIEW=true
GARMIN_PERSONAL_ATHLETE_ID=
GARMIN_SCHEDULED_SYNC_ENABLED=false
GARMIN_PRODUCTION_RELEASE_ENABLED=false
GARMIN_SYNC_CONTROL_ENABLED=false
```
All optional external integrations and specialist service credentials absent, no Garmin key mount or scheduled task. Readiness verifies target and ledger; preview additionally requires no athlete/principal/binding. Direct private container /healthz is process-only, /api/v1/deployment-check without both trusted headers must deny. Only valid owner can obtain PRIVATE_PREVIEW_AUTH_PASS; all other application paths except health return 503, even for the owner. No personal data is created by the preview check. Normal app owner restriction remains after later preview exit.

## D3 — ingress review and SSO (separate operator gate)
Create one exact-host TLS router. Review actual installed Traefik configuration; use an application-specific middleware chain in this order: (1) strip all client-supplied x-authentik-* used by the app and x-sam-proxy-secret; (2) Authentik single-app ForwardAuth, copy only X-Authentik-Uid from successful auth response (no email/name required in preview); (3) inject independent x-sam-proxy-secret locally, after successful authentication. Use trusted forwarded-header handling appropriate for actual reverse-proxy topology; never accept arbitrary client-supplied forwarded headers as authenticated. Secret in root-controlled local dynamic configuration, never Git or labels. Authentik outpost callback path on same host routes only to outpost, without app-secret injection. Preserve all unrelated middleware/routers. No alternate route or public port. Do not publish until chain, owner policy, TLS and callback router reviewed. Actual version, outpost DNS/network reachability and effective config not known here; render only after D1 readback.

Acceptance: external unauthenticated GET /api/v1/deployment-check cannot return 200; spoofed X-Authentik-Uid or fake x-sam-proxy-secret cannot authenticate; valid non-owner denied by Authentik or application; authenticated owner gets only {status:'PRIVATE_PREVIEW_AUTH_PASS'}; /api/v1/me and data routes stay 503, no seed. Verify internal direct access without secret returns 401. Check exact image revision, no published port, no provider flags, DB empty and current ledger. If any gate fails remove/disable exact Sport router, stop only Sport app and disable its runtime LOGIN after confirming sessions stopped. No real training data before existing offsite backup and isolated restore accepted (G2a.3.3), no preview exit or Garmin binding without separate approval.
