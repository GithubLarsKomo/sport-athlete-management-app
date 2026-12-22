# MCP.4b-PERSONAL / MCP.5 personal release contract

Status 2026-12-22: PERSONAL_DB_BRIDGE_SYNTHETIC_QUALIFIED; live egress not authorized or deployed. Supersedes additional OAuth installation for this use case. Existing tunnel, runtime key, systemd service and browser Authentik remain unchanged.

## Exact candidate and evidence

- [Reverse integration PR #66](https://github.com/GithubLarsKomo/sport-athlete-management-app/pull/66) merged current main 867e1948c91f19f2a096ba441d9e2db867f40eb0 into MCP branch only, merge 45f500ecee4f5f19e0f81bfe9dd068b405a936d3. No main write or production deploy.
- [Qualified revision 2e3202cfabf5365fbb48caa6cc2dbb4aa9cb07ec](https://github.com/GithubLarsKomo/sport-athlete-management-app/commit/2e3202cfabf5365fbb48caa6cc2dbb4aa9cb07ec); [CI 51069021690](https://github.com/GithubLarsKomo/sport-athlete-management-app/actions/runs/51069021690), job 157684492135: 22/22 PASS, no skips/failures, 0 dependency audit findings. Actual PostgreSQL 18 disposable database with all 14 canonical migrations, invented records for two distinct athletes, actual app read port -> private Unix socket -> separate stdio facade -> official MCP SDK; 12/12 real SQL-backed tool calls and schema/text parity, P1/P2 filtering, source approvals, owner revocation, credential revocation, deny wrong source and record change, source review inventory, read-only snapshot and fresh post-read owner check, unchanged business/audit row counts, disabled default and preview gate. No production DB/real data. First seed test failed on JSONB driver cast and was corrected to the actual application's ?::text::jsonb encoding; final run green.
- [Ordinary app regression CI 51069033303](https://github.com/GithubLarsKomo/sport-athlete-management-app/actions/runs/51069033303) is independently required before merge/deploy. Host Unix mount/permissions, actual personal connector association and live data qualification are NOT_RUN.

## Runtime architecture

Existing private OpenAI stdio tunnel (same dedicated key/connector and service) -> personal stdio facade with no DB, browser proxy or provider credentials -> dedicated authenticated Unix domain socket -> existing app process with existing PostgreSQL connection. No published HTTP endpoint, new OAuth provider, second tunnel, DNS or schema migration. The app always selects existing AUTH_OWNER_SUBJECT and policy-pinned active athlete, never a request-supplied identity or target. Both ends validate exact tool inputs and response schemas. A distinct read credential authorizes only the fixed private /read operation. All data reads are in PostgreSQL REPEATABLE READ, READ ONLY transactions, bounded queries with timeouts, current owner/policy/token recheck before release. No raw fields, provider calls, writes or coach/third-party identities. Socket-only transport is separate from public HTTP.

Actual source mapping: today/week planned_sessions; week comparison existing canonical ActivityRepository joining plan/completion/activity; list activities bounded actual activities plus activity_sources provider lineage; checkin daily_checkins and latest owner-authored audit event; wellness/analytics Garmin observation, coverage and sync tables with exact series and shared buildSeries logic; assessments actual performance_tests scheduled_at range and reconstructed stored result JSON with existing validator; adaptation decisions and applied timestamp; allowed latest specialist metadata; goals. All twelve are implemented; enablement is per tool and per data class, not implied by presence. Existing app DB role does not receive additional grants. The bridge never exposes SQL, arbitrary paths or general repository. The canonical week comparison still reads broad internal records as part of existing app logic but projects only approved fields; actual production volume/latency remains to be checked.

The qualification provenance is distinct from synthetic stdio fixtures and personal mode. The production facade rejects qualification envelopes. The production listener is absent unless SAM_MCP_PERSONAL_ENABLED=true, and cannot disclose data unless SAM_MCP_LIVE_EGRESS=true and the dedicated valid policy is installed. Explicit preview/maintenance or disabled policy fails closed; when browser ingress alone enters maintenance, revoke/disable the MCP policy as part of that existing operator operation. No automatic change to Garmin/other services.

## 1. Stage only (safe to do before MCP.5)

Run in Hetzner root console if staging is desired:
```bash
(
  set -euo pipefail
  REV=2e3202cfabf5365fbb48caa6cc2dbb4aa9cb07ec
  F=$(mktemp /tmp/sport-mcp-personal.XXXXXX)
  curl -fsSL "https://raw.githubusercontent.com/GithubLarsKomo/sport-athlete-management-app/$REV/mcp/stage-personal-candidate.sh" -o "$F"
  test "$(git hash-object "$F")" = f3185b3bde3533c3b34c689543d953a6a54424c7
  bash "$F" "$REV"
  rm -f "$F"
)
```
Uses accepted Node/tunnel runtime, new root-owned source candidate on same volume, dependency locks and tests as existing pilot account; no new credential, profile switch, app deploy or restart. Expect SPORT_MCP_PERSONAL_STAGE=PASS_SYNTHETIC_ONLY. Two CI-only PG tests skip on host because they already ran in isolated CI. No real user database tested by staging.

## 2. Scope/source review before personal release

Confirm existing connector is private/exclusive to intended owner, no shared workspace access, and ability to disconnect/revoke its access. Runtime key authenticates tunnel, not the user. Verify existing service/connector readiness and accepted app release and regular backup/recovery. Do not equate previous external synthetic PASS with current connectivity.

Use the local inventory CLI only in the accepted new app image running with existing app config, after authorizing local inventory (read-only, no egress):
```bash
umask 077
docker exec -e SAM_MCP_LOCAL_REVIEW=true <actual-sport-container> node scripts/mcp-personal-review.mjs --local-review-only > /root/sport-mcp-review.private.json
```
The file contains private owner/athlete IDs, bounded record IDs + review digests and available provider/series counts, not raw health measurements, tokens or passwords. Keep local; never post it to chat/Git. This is inventory, not approval. [Disabled policy template](personal-release.disabled.example.json). Operator explicitly approves data classes, recipient and retention/revocation expectations and verifies source-specific rights. Set enabled=true only after that decision. The owner and athlete must be the actual existing pair; no automatic provisioning. approval_ref is a local reference to that decision, not a credential. For structured locally owned plan/goals/owner-authored checkin, use local_classes local_plan/local_goal/owner_checkin if verified appropriate. Activity providers must all be explicitly approved and canonical source must be among them; Garmin wellness requires explicit Garmin permission plus exact family/variant/source_field/metric_code/unit and coverage families. Do not automatically approve any provider because it appears in the inventory. Stored performance results, completed-session comparisons, adaptation decisions and specialist metadata lacking sufficient universal source lineage require explicitly reviewed record digests; changed content invalidates its old digest. Review matching records in app/local source, not hashes alone. Unknown/restricted rows fail SOURCE_NOT_APPROVED rather than quietly reporting empty. Choose initial scope conservatively; 12 tools qualify functionally, not all source classes are necessarily permitted for live export. A 365-day large query may be rejected by the existing result bound.

## 3. Prepared deployment contract (do not execute live release under this gate)

After exact candidate normal CI, owner approval and current operational evidence, integrate the app candidate through the existing Coolify deployment path. Verify actual app UID/GID and volume mount before provisioning. Root-controlled dedicated host directory under the same volume:
- socket subdirectory bind-mounted rw to /run/sport-journal-mcp/socket; directory is non-world-accessible, app creates read.sock mode 0660; existing sport-mcp-pilot UID can traverse/connect via minimal group/ACL; cannot alter policy.
- separate config dir mounted read-only to /run/sport-journal-mcp-config, files read.token and release.json root-controlled, only app-readable (e.g. 0440 with verified group). Separate same dedicated token copy readable by facade only, never its tunnel runtime key. Generate locally only for approved release; never reuse browser proxy secret or provider token.
- Set SAM_MCP_PERSONAL_ENABLED=true, SAM_MCP_PERSONAL_SOCKET=/run/sport-journal-mcp/socket/read.sock, SAM_MCP_PERSONAL_TOKEN_FILE=/run/sport-journal-mcp-config/read.token, SAM_MCP_PERSONAL_POLICY_FILE=/run/sport-journal-mcp-config/release.json, SAM_MCP_LIVE_EGRESS=false initially. Keep production personal deployment/auth owner and APP_STATUS unchanged, preview false required. No public socket port. Check SPORT_MCP_PERSONAL_LISTENER=READY, confirm default-denied and wrong-token access. Missing/stale socket does not trigger automatic unlink; inspect exact socket after stopping only relevant app service as needed.
- Existing stdio profile remains pointed at accepted fixture launcher until release. After separate authorization, switch only existing profile's exact MCP command to root-owned staged launch-personal-stdio.sh with accepted Node path, host socket path and facade token file path, preserving prior profile/command as rollback. Verify exact installed tunnel CLI/profile format locally; do not overwrite or create a tunnel. Use one controlled target-service restart (Sport MCP only). No additional OAuth, public route, DB credential or sync.
- Only after scoped policy/egress approval set SAM_MCP_LIVE_EGRESS=true using ordinary app release, and perform minimal read-only external tool calls through the intended private connector. Verify values/units, exact provenance mode personal, source permissions, safe empty/denial responses and approved scope. No real values or identifiers in CI or Git. Test disable/credential revocation and no mutation with redacted evidence. Normal app/garmin operation must remain unchanged.
- Rollback: remove/disable policy first (checked each request; in-flight rechecks), set live egress false, restore prior exact stdio command and restart only that service as needed. Keep data/database and prior fixture source unchanged. No general host reboot or database restore forced. Existing backup and recovery process applies; actual current normal backup/offsite restore is to be verified, not assumed. No automatic production data enablement.

Release disposition: MCP.4b-PERSONAL candidate qualifies against the actual migrated schema with invented data; MCP.5 prepared, not executed. PR #62 remains draft until deployment/egress decision; additional OAuth path deferred. Neither real data nor actual ownership/permissions have been approved merely by selecting the personal architecture.
