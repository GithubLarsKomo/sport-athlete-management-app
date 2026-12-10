# Garmin Personal API G0c — manual read-only probe

Scope: one personal account, one sample activity. No DB, file persistence, scheduler, telemetry, external AI or product routes. Use on a trusted host only. Official key exchange: https://developer.garmin.com/gc-developer-program/personal/personal-api/ ; activity endpoint and token shape: https://github.com/garmin/connect-personal-api-python . Review the actual Personal API terms before running. No multi-athlete use.

## Run on Hetzner

Use a trusted checkout of the reviewed commit. With Bash and Docker, from repository root:

```bash
node --test tests/garmin-api-probe.test.mjs # if Node 22 is installed, otherwise use Docker below
# Docker-only test:
docker run --rm --network none -v "$PWD:/app:ro" -w /app node:22-alpine node --test tests/garmin-api-probe.test.mjs

# Manual live test: no key in shell history, arguments, env, Docker metadata or disk.
(
  set +x
  set -o pipefail
  read -rsp 'Garmin Personal API key: ' KEY </dev/tty
  printf '\n' >/dev/tty
  printf '%s' "$KEY" | docker run --rm -i --cap-drop=ALL --security-opt=no-new-privileges --read-only --user node -v "$PWD/scripts/garmin-api-probe.mjs:/probe.mjs:ro" node:22-alpine node /probe.mjs
)
```

Run only after synthetic tests pass. Do not pipe into tee, record input, or enable terminal/session debug. Docker/host administrators can still inspect live processes; this is not protection from a compromised host. No secret is needed for the offline tests. If the key is stored later in Coolify, it must be runtime-only and a separate deployment gate. Never publish a key or a raw provider payload.

Only return the final sanitized two lines. PASS = authenticated token + one structurally valid activity. HOLD = authenticated empty activity list. FAIL = sanitized stage code; no retries, redirect or body output. 401/403: review key and permission; 429: stop and respect limits; 5xx/transport: inspect official service status and host networking without exporting headers. No bypass or insecure TLS. A PASS does not verify FIT download, historical coverage, wellness, or data-use authorization.
