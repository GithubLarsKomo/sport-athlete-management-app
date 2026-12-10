# G1a — bounded Garmin original FIT download / decode

Predecessor: G0c accepted by operator, PR #41. Scope: manually read one latest activity, bounded list pagination and archive validation, existing FIT SDK normalization; no storage or scheduler. ZIPs with exactly one ordinary FIT file only; multiple entries, other formats and unusual archives fail closed and need review. Cloud activity ID retained separately as raw-payload provenance, native FIT ID and SHA-256 unchanged. G1b must verify cloud-ID conflicts, prior manual imports, idempotency, exact athlete binding, source authorization, and checkpoint/failure behavior before any DB writes. No clinical or training inference. Read terms before real runs.

## Offline tests

From the trusted branch checkout, build using the repository Dockerfile, and test with mounted read-only tests and no network. Use a disposable local image only; no Coolify deployment.

```bash
docker build -t sport-journal-g1a-local .
docker run --rm --network none --read-only -v "$PWD/tests:/app/tests:ro" sport-journal-g1a-local node --test tests/garmin-client.test.mjs
```

## Live probe (only after tests pass)

```bash
(
  set +x
  set -o pipefail
  read -rsp 'Garmin Personal API key: ' KEY </dev/tty
  printf '\n' >/dev/tty
  printf '%s' "$KEY" | docker run --rm -i --cap-drop=ALL --security-opt=no-new-privileges --read-only sport-journal-g1a-local node scripts/garmin-fit-probe.mjs
)
```

Expected final lines: sanitized JSON and `GARMIN_G1A=PASS`. HOLD means empty list. FAIL prints stage code only. No raw response, credentials, activity ID, dates, hashes or health data in output. Key via stdin; do not record terminal input. No FIT stored on disk. Live success confirms one real Garmin archive can be decoded, not all archives or database import. Use no other host, no redirects and no retries. See https://github.com/garmin/connect-personal-api-python for provider endpoints.
