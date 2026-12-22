# MCP.4b.3–4 — dedicated Authentik 2026.8.7 HTTP pilot

**SUPERSEDED FOR PERSONAL OPERATION (2026-12-22).** Owner explicitly selects the existing private ArtCraft-style stdio tunnel. Do not execute the additional Authentik provider/HTTP tunnel setup for the personal release. The evidence below is retained as deferred multi-user preparation. Current release authority: [section 13 of the MCP release contract](../docs/sport-mcp-preparation.md#13-superseding-decision-personal-operation-using-the-proven-artcraft-tunnel--2026-12-22). Live data remain disabled pending the separate owner-only gate.


Status 2026-12-22: candidate tested, operator creation / actual login / external authenticated calls NOT_RUN. The existing persistent stdio connector is not changed. Its latest incidental status call returned an internal tool failure; cause unverified. No live data, app DB connection, production ingress change, or provider upgrade.

## Source-specific compatibility decision

Reviewed actual source at tag [version/2026.8.7](https://github.com/goauthentik/authentik/tree/version/2026.8.7):
- [Introspection](https://github.com/goauthentik/authentik/blob/version/2026.8.7/authentik/providers/oauth2/views/introspection.py), exact implementation queries stored access OR refresh tokens and returns active, scope, client_id and stored IDToken claims, not token_type.
- [Userinfo access-token decorator](https://github.com/goauthentik/authentik/blob/version/2026.8.7/authentik/providers/oauth2/utils.py) only accepts an exact stored, unexpired, unrevoked AccessToken with required scopes; [userinfo](https://github.com/goauthentik/authentik/blob/version/2026.8.7/authentik/providers/oauth2/views/userinfo.py) requires openid and returns subject.
- [ID token](https://github.com/goauthentik/authentik/blob/version/2026.8.7/authentik/providers/oauth2/id_token.py) sets aud to provider client_id. Access token serialization is separate. Subject mode USER_UUID returns the actual existing user's UUID.
- [RFC 9068 issue](https://github.com/goauthentik/authentik/issues/22070): generic token typing/resource support cannot be assumed.

Do not simply remove the token-kind check. New explicit authentik-static-resource contract: one dedicated confidential OAuth client with client ID equal to the canonical HTTPS MCP resource URI, distinct from other clients. Require exact aud, client_id, iss, owner UUID, active, expiry, mandatory scopes; additionally query the pinned Authentik access-token-only userinfo endpoint with the same bearer and match subject. An introspectable refresh token must fail userinfo. No weakening of the existing generic resource-indicator mode. Do not override ID token claims via scope mappings. No resource parameter-based multi-resource issuance is established. Static URI audience binding is a bounded compatibility pilot, not proof of RFC8707 conformance. Wrong-resource issuance behavior remains unqualified; do not unlock MCP.5 on static-only evidence.

## Verified CI

[Exact revision 8b49ef616ade33d4cc24e16ce1e02849d84fc97b](https://github.com/GithubLarsKomo/sport-athlete-management-app/commit/8b49ef616ade33d4cc24e16ce1e02849d84fc97b), [CI 51061588262](https://github.com/GithubLarsKomo/sport-athlete-management-app/actions/runs/51061588262), job 157659017571: 19/19 PASS, 0 skipped/failures, 0 npm audit findings at test time. New tests emulate the reviewed Authentik introspection and userinfo contracts; actual SDK HTTP 12 tools, negative token kind/subject/client/audience, expiry, revocation. Existing PostgreSQL18 fixture tests retained. Installer/tunnel shell syntax, Python provisioning syntax and Node live probe syntax checked, not executed on production. No claim that ORM creation or local authorization has already succeeded.

## Operator ONE-SHOT

Pre-create a NEW private OpenAI tunnel for Sport Journal OAuth; obtain a separate restricted runtime key with Tunnels Read + Use. In Hetzner root browser console:

```bash
(
  set -euo pipefail
  REV=8b49ef616ade33d4cc24e16ce1e02849d84fc97b
  F=$(mktemp /tmp/sport-authentik-install.XXXXXX)
  curl -fsSL "https://raw.githubusercontent.com/GithubLarsKomo/sport-athlete-management-app/$REV/mcp/install-authentik-pilot.sh" -o "$F"
  test "$(git hash-object "$F")" = 15317e734ef0ad8285ed75c92e560ba73a667c71
  bash "$F" "$REV"
  rm -f "$F"
  D=/mnt/HC_Volume_107316890/sport-mcp-pilot/authentik-pilot
  bash "$D/start-local-proof"
  test "$(git hash-object "$D/source/mcp/start-authentik-tunnel.sh")" = a0dbb0a24e555d88320b43312d9b480f2b9fb175
  bash "$D/source/mcp/start-authentik-tunnel.sh"
)
```

Prompts: select existing Authentik SERVER container (requires exact reviewed image tag 2026.8.7, no automatic upgrade), its HTTPS origin, a stable canonical MCP resource URI (identifier only; no DNS needed), existing owner username, exact ChatGPT redirect URI if shown (Enter if not yet available), existing signing certificate (default authentik Self-signed Certificate), confirm CREATE. No Authentik admin API key is requested; the authorized root operator executes version-pinned management-shell code. Explicit consent flow, authorization code/refresh only, 10-minute access token, existing owner UUID binding, new dedicated mappings returning no extra identity claims. The provisioning transaction only creates new objects; refuses any matching existing name/client/slug/mapping. No edits to existing app/providers/outposts. Root-private stdout capture stores generated client secret in 0600 local config; do not print or share it except directly into the intended OAuth client configuration. The existing persistent stdio service and previous OAuth candidate remain intact; new source and two separate unprivileged UIDs, HTTP config inaccessible to the tunnel UID, distinct transient systemd services, no public listener. New HTTP pilot can use loopback private resource-metadata URL while advertising stable HTTPS audience; tunnel rewrites connector-facing metadata. Discovery trusts only the configured Authentik origin and local HTTP, no extra forwarding origins or arbitrary callout targets.

Local probe prints a browser authorization URL with PKCE S256 (no credential, no secret). Open in your browser and authenticate as the chosen owner. It returns to an intentionally unserved local loopback redirect URI on the browser machine; browser may display connection refused. Copy the complete address containing the code ONLY into the local hidden console prompt (not chat, not a screenshot). The probe validates state and issuer when supplied, exchanges code with client secret and verifier, confirms actual access token against pinned issuer/audience/client/subject/userinfo, tests denial of actual ID and refresh tokens and invalid token, invokes all 12 tools with real OAuth access token against local fixture HTTP, revokes just the test tokens and verifies access denied. It explicitly does not certify dynamic resource indicators or external ChatGPT. No code/token or raw IdP response is printed; the authorization URL includes transient state and PKCE challenge and should not be shared. If local proof fails, do not start a tunnel or weaken auth. The tunnel script only proceeds after local proof marker. Separate OAuth runtime key entered hidden, encrypted host-bound credential, new HTTP tunnel profile sample_mcp_with_dcr (sample merely enables discovery, actual provider has no DCR). Old stdio ID is rejected. Wait for readiness; no public ingress. No permanent OAuth promotion yet; transient units survive terminal close, not host reboot.

Expected safe markers: SPORT_AUTHENTIK_PROVIDER_CREATED=PASS, SPORT_AUTHENTIK_INSTALL=PASS_SYNTHETIC_LISTENER_ONLY, SPORT_AUTHENTIK_DISCOVERY=PASS, SPORT_MCP_UNAUTHENTICATED=PASS, SPORT_AUTHENTIK_CODE_PKCE=PASS, SPORT_AUTHENTIK_REAL_RESOURCE_AND_TOKEN_KIND=PASS, SPORT_AUTHENTIK_LOCAL_SDK=PASS_12_OF_12, SPORT_AUTHENTIK_REAL_REVOCATION=PASS, SPORT_AUTHENTIK_LOCAL_ACCEPTANCE=PASS_STATIC_RESOURCE_SYNTHETIC_ONLY, SPORT_AUTHENTIK_TUNNEL=PASS_READY_SYNTHETIC_ONLY. Host npm test runs 18 groups, one CI-only PostgreSQL test skipped.

Partial failure: do not rerun installer blindly or remove shared volume; root-only candidate may exist, provider transaction commits before local listener starts. Diagnose exact marker. Stop only new services `systemctl stop sport-journal-mcp-authentik-tunnel.service sport-journal-mcp-authentik-http.service`; old service untouched. Secret/IdP objects remain until explicit rollback; no general delete. Restart after a code proof failure may require a new authorization attempt; stale state file is private; only remove that specific file after confirming the prior attempt is abandoned. No full host restart.

## External OAuth connector

Use [ChatGPT connector settings](https://chatgpt.com/#settings/Connectors) to create NEW Sport Journal OAuth, select new tunnel and OAuth with predefined client ID = exact chosen resource URI and generated client secret. Copy the exact callback URI displayed in the new connector management page. If it was not already entered during provisioning, add that URI as a strict authorization redirect in Authentik > Applications > Providers > Sport Journal MCP OAuth Synthetic; retain local test callback until qualification is finished. No wildcard or regex callback. Copy generated client secret directly from the local console into the intended ChatGPT OAuth setup:
```bash
python3 -c 'import json; print(json.load(open("/mnt/HC_Volume_107316890/sport-mcp-pilot/authentik-pilot/home/oauth.private.json"))["clientSecret"])'
```
Never send that output in chat. Complete actual interactive login. If discovery, callback, resource mapping or login fails, do not downgrade to no auth. Use official [OpenAI OAuth documentation](https://developers.openai.com/plugins/build/auth) and [tunnel OAuth architecture](https://github.com/openai/tunnel-client/blob/master/docs/architecture.md). ChatGPT callback depends on issuer identification capability; do not guess exact URI. User owns browser consent; no direct browser/host authorization available in this chat.

After connection, invoke the NEW OAuth connector specifically, all twelve tools + invalid ranges/artifact class/empty + final synthetic status, distinguish the old stdio connector. Real wrong-client/other-user/resource and PKCE wrong-verifier proof, dynamic resource parameter behavior, actual ChatGPT revocation/re-authorization, persistent OAuth recovery remain separate checks where not already established. Do not approve MCP.5 without actual app read-port integration, provider export permission, least privilege and separate real-data authorization.
