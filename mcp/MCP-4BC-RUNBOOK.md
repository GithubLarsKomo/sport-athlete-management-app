# MCP.4b–c — OAuth candidate and persistent synthetic operation

**SUPERSEDED FOR PERSONAL OPERATION (2026-12-22).** Owner explicitly selects the existing private ArtCraft-style stdio tunnel. Do not execute the additional Authentik provider/HTTP tunnel setup for the personal release. The evidence below is retained as deferred multi-user preparation. Current release authority: [section 13 of the MCP release contract](../docs/sport-mcp-preparation.md#13-superseding-decision-personal-operation-using-the-proven-artcraft-tunnel--2026-12-22). Live data remain disabled pending the separate owner-only gate.


As of 2026-12-22. User-approved scope: retain synthetic-only egress until separate MCP.5 release.

## Evidence

- Original exact host revision 37ffbd77e25ceef085ac5b95c8d36642671b3ea3: operator returned 15/15 tests, 3/3 repeated as service UID, source and Node distribution checksum PASS. Installation marker SPORT_MCP_PILOT_INSTALL=PASS_SYNTHETIC_ONLY. Foreground doctor initially failed because default 127.0.0.1:8080 was occupied; only the Sport script's doctor call was changed to 127.0.0.1:0 (run already used that address). Operator returned doctor PASS; no unrelated process was stopped.
- MCP.4a: actual private ChatGPT connector discovered all twelve tools and each returned valid synthetic results. P1 and P2 metadata, empty interval, four rejection probes (client schema denied target override, server denied invalid future and reversed dates and mismatched specialist class), repeat status live_data:false. No Authentik authorization proof from this stdio link.
- Exact new candidate [885954be0aa12f826527864e4c6c53d8f53d2c72](https://github.com/GithubLarsKomo/sport-athlete-management-app/commit/885954be0aa12f826527864e4c6c53d8f53d2c72), [CI 51054149731](https://github.com/GithubLarsKomo/sport-athlete-management-app/actions/runs/51054149731), job 157633522654: 18/18 PASS, zero skipped, zero failures, npm audit 0 findings at test time. Existing HTTP + stdio regression, OAuth-style access-token introspection against a mocked issuer, all twelve tools over real SDK HTTP, scope/issuer/audience/identity/expiry/revocation rejection, app state gate and read-only PostgreSQL 18 synthetic test database. First remote fixture test failed due to Host override in the Node HTTP test; fixed by binding private loopback authority independently of stable resource identifier. Initial PG service setup failed because of single-quoted health command; fixed runner quoting. Final CI green. Actual Authentik token, real PKCE login, live service install/restart and post-restart external verification are NOT_RUN.
- A subsequent connector status call before persistent conversion returned Session terminated. Do not equate this transport error with a proven host crash. Repeat external calls after service readiness; refresh connector session if necessary.

## 1. Operator ONE-SHOT: persistent stdio pilot + staged OAuth HTTP candidate

Stop only the Sport foreground tunnel with Ctrl+C in its original terminal if still running. In Hetzner root browser console:

```bash
(
  set -euo pipefail
  REV=885954be0aa12f826527864e4c6c53d8f53d2c72
  W=$(mktemp -d /tmp/sport-mcp-4bc.XXXXXX)
  curl -fsSL "https://raw.githubusercontent.com/GithubLarsKomo/sport-athlete-management-app/$REV/mcp/install-persistent-tunnel.sh" -o "$W/persist.sh"
  curl -fsSL "https://raw.githubusercontent.com/GithubLarsKomo/sport-athlete-management-app/$REV/mcp/stage-oauth-pilot.sh" -o "$W/stage.sh"
  test "$(git hash-object "$W/persist.sh")" = f3a2d17c4c24b773b8d935915103715e21e15502
  test "$(git hash-object "$W/stage.sh")" = fd46f5dccb12b634f8388bc4ba6050a844fdfc83
  bash "$W/persist.sh"
  bash "$W/stage.sh" "$REV"
  rm -rf -- "$W"
)
```

Enter the existing dedicated restricted Sport runtime key at the hidden prompt. Do not paste it in chat, config, or Git. Expected: SPORT_MCP_PERSISTENT_PREFLIGHT=PASS, SPORT_MCP_PERSISTENT_HEALTH=PASS, SPORT_MCP_PERSISTENT_RESTART=PASS, SPORT_MCP_PERSISTENT=PASS_SYNTHETIC_ONLY, SPORT_MCP_OAUTH_STAGE=PASS_SYNTHETIC_ONLY. Existing stdio source/profile and tunnel association preserved. Host-bound encrypted systemd credential, dedicated UID, boot enablement and mount dependency, dynamic local health port, bounded resources, exactly one tunnel process, controlled service restart with readiness and different PID. Host runtime tests skip CI-only disposable PG fixture (17 tests pass, one skip); exact CI ran all 18. Separate OAuth checkout root-owned after tests. No public listener, existing service restart, production DB login, Garmin changes or production source/data access. Systemd service restart is not a host reboot test or offsite restore test. Trusted synthetic child and tunnel share UID; environment scrubbing is not complete same-UID secret isolation. Exclude encrypted credentials from routine backup; retain key separately for replacement host re-encryption. If install stops, inspect exact marker, do not blindly rerun partial installation. Rollback only this service: systemctl disable --now sport-journal-mcp.service, then start the already accepted foreground pilot. Do not delete the profile, key or shared volume. If stage fails after persistence succeeded, keep persistent service running and diagnose only stage.

## 2. OAuth candidate and private app boundary

The existing accepted stdio connector cannot convey authenticated HTTP caller identity. It remains fixture-only. For the new candidate use a separate HTTP tunnel profile and private ChatGPT connection while keeping the accepted stdio service available. OAuth-capable tunnel forwards Authorization and protected-resource discovery; it does not itself verify resource audience. The upstream Authentik browser authorization and token endpoints need to be reachable by the intended client. Use a stable HTTPS resource identifier ending /mcp (not the loopback address, dynamic port or existing Sport web URL), a dedicated Authentik provider/application, explicit owner-only access policy, authorization code + PKCE S256, preconfigured confidential client, and exact redirect URI shown by the ChatGPT management page. Do not reuse the existing proxy provider, generic app client, or wildcard callbacks. Do not use client credentials grant as a substitute for user login. Scopes: sport:mcp:synthetic, sport:read:training, sport:read:wellness, sport:read:assessment, sport:read:specialist. Keep token lifetime <= 15 minutes. No sensitive custom profile claims needed.

Candidate [oauth-pilot.mjs](oauth-pilot.mjs) performs bounded TLS introspection on a fixed issuer origin, no redirects, requires active, exact issuer, exact resource audience, dedicated client ID, exact owner subject, bearer access-token type, expiry and scope; maps the owner only to the fixture principal; rechecks after read. Does not trust raw decoded tokens or caller identity headers. Introspection response format and resource indicator support MUST be proved against deployed Authentik. Do not silently substitute client ID audience, override ID token audience or weaken checks if Authentik does not implement resource binding. Actual IdP compatibility remains HOLD pending proof of code+PKCE, resource parameter at auth/token endpoints, intended audience, wrong-resource denial, token type and revocation. A dedicated provider/client ID equal to resource URI may be evaluated only if supported and resource contract proven; otherwise an appropriately qualified OAuth resource authorization layer federated to Authentik is required.

Staged [oauth-pilot-runner.mjs](oauth-pilot-runner.mjs) reads a locally created private 0600 JSON config only (never commit, send or print). Example shape with non-real placeholders:

```json
{"mode":"synthetic","issuer":"https://auth.example.invalid/application/o/sport-mcp-pilot/","resource":"https://mcp.example.invalid/mcp","introspectionEndpoint":"https://auth.example.invalid/application/o/introspect/","clientId":"dedicated-client","clientSecret":"LOCAL_SECRET_ONLY","ownerSubject":"LOCAL_VERIFIED_OAUTH_SUBJECT","listenPort":4318}
```

Use the exact issuer, introspection endpoint and claim mapping from the actual provider discovery/token proof. The actual owner subject must be obtained locally from that provider; it is not assumed to be the existing proxy UID. Run as the pilot account with only the required clean environment:

```bash
BASE=/mnt/HC_Volume_107316890/sport-mcp-pilot
runuser -u sport-mcp-pilot -- env -i PATH=/usr/bin:/bin \
  SPORT_MCP_OAUTH_PILOT=true \
  SPORT_MCP_OAUTH_CONFIG_FILE="$BASE/home/oauth-pilot.private.json" \
  "$BASE/runtime/node/bin/node" "$BASE/oauth-candidate/mcp/oauth-pilot-runner.mjs"
```

Keep loopback-only listener; use separate tunnel ID, restricted runtime credential and separate profile initialized using the installed CLI's HTTP sample (inspect help samples; --mcp-server-url http://127.0.0.1:<chosen-port>/mcp). Add separate OAuth connector with actual client credentials in connector setup, not chat. No live egress. Inspect actual OAuth discovery and interactive login, test access-token positive and wrong resource/client/issuer/expired/revoked/other user and missing scopes negatives; all twelve tools remain synthetic. Persist authenticated HTTP service only after this acceptance. Current persistent stdio pilot is not the final OAuth production service.

[Private app port](../src/mcp-private-read-port.mjs) uses fixed synthetic dependencies and checks enabled, app status, preview and maintenance. [Prepared repository primitives](../src/persistence/mcp-read-repository.mjs) resolve existing owner without provisioning/writes, bind bounded assessment query to that owner in a repeatable read read-only transaction. Real PostgreSQL tested only using invented fixture rows. They are intentionally not registered in production server.mjs. No generic repository egress; remaining live projections, provider-specific permission, app lifecycle binding, actual schema/data access and explicit user consent must be qualified before MCP.5. No read-port release of live data under this gate.

## 3. External recovery acceptance

After service health and restart, invoke all twelve tools from existing ChatGPT Sport Journal connector and check synthetic envelope/12 tools, P1/P2 filtering, four invalid-input rejections, empty result and final live_data:false. Then repeat for the separate OAuth candidate only after real login and authority evidence. Do not mark OAuth or final MCP.4b-c PASS on simulated issuer tests. Reboot and offsite restore remain independent checks; never reboot shared Hetzner for this gate.

## References

- https://developers.openai.com/plugins/build/auth — exact protected resource, issuer, scopes, PKCE S256, actual callback URI.
- https://github.com/openai/tunnel-client/blob/master/docs/architecture.md — stdio has no caller HTTP headers, private HTTP supports OAuth header forwarding and stable resource identifier, discovery via tunnel.
- https://docs.goauthentik.io/add-secure-apps/providers/oauth2/ — Authentik provider-scoped introspection and revocation; live instance compatibility not established.
- ArtCraft G0 systemd service pattern adapted for the isolated synthetic Sport pilot.
