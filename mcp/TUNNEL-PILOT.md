# MCP.3–4 — private Secure MCP Tunnel qualification path

Decision: reuse the already established ArtCraft private tunnel pattern for synthetic external acceptance. This avoids opening a Sport public endpoint or modifying existing Traefik/Auth­entik configuration. It is not proof of Authentik/OAuth application authorization and must not be used for real athlete data. The tunnel association and runtime authorization are the access boundary for this fixture-only pilot. Dedicated tunnel, dedicated profile, no reuse of ArtCraft identity/credential. No database or provider connectivity in the tool implementation.

Source: https://developers.openai.com/api/docs/guides/secure-mcp-tunnels and the existing ArtCraft repository runbook artcraft-mcp/g0/README.md. Recheck installed CLI help. The stdio pilot uses the same 12-tool catalog, read port, and canonical shared source functions as the qualified HTTP pilot; no additional tools. The launcher scrubs the inherited environment. The pilot only returns explicitly synthetic fixture envelopes.

## Operator steps (existing Hetzner browser terminal)

1. Create dedicated Sport Journal synthetic tunnel in https://platform.openai.com/settings/organization/tunnels; associate only the intended account/workspace. Obtain a dedicated runtime key. Never send the key in chat.
2. Use a separate unprivileged account and checkout, with Node 22 and npm available. Copy the already verified official tunnel-client binary from the existing ArtCraft installation into the new account's bin directory (do not reuse ArtCraft profile/credential). Do not grant Docker socket or DB access.
3. Checkout reviewed exact commit; `npm ci --ignore-scripts --no-audit --no-fund` at repository root and under mcp. Run `cd mcp && npm test`. All tests must pass.
4. As that account, set private HOME/XDG directories and enter the tunnel ID and key interactively (hidden key prompt). Run `tunnel-client init --sample sample_mcp_stdio_local --profile sport-journal-synthetic --tunnel-id "$TUNNEL_ID" --mcp-command "bash /absolute/checkout/mcp/launch-stdio-pilot.sh"`. Then doctor and run with that profile. Use the existing foreground session or a dedicated tmux session. No public listener. Do not start a system service until operator acceptance.
5. In https://chatgpt.com/plugins add custom MCP server using Tunnel, select only the Sport synthetic tunnel, select no additional auth for this fixture-only pilot, and keep it private. Refresh discovery or open a new chat. Execute all 12 tools with synthetic inputs; verify `live_data:false` and `provenance.mode:synthetic`. Test rejected athlete override and unsupported mutation.
6. Stop only the Sport pilot tunnel with Ctrl+C; no changes to ArtCraft or Sport web deployment. Revoke dedicated pilot key/tunnel if no longer needed.

The actual Hetzner runtime, tunnel connection, connector discovery, and external calls are operator/client evidence, not inferred from CI. Authentik/OAuth and the live data source interface remain separately open; MCP.5 cannot be approved by this pilot. Do not convert a fixture lineage marker into a production authorization grant.

## Exact candidate and operator command — 2026-12-22

Tested commit [37ffbd77e25ceef085ac5b95c8d36642671b3ea3](https://github.com/GithubLarsKomo/sport-athlete-management-app/commit/37ffbd77e25ceef085ac5b95c8d36642671b3ea3); [GitHub Actions 51040775365](https://github.com/GithubLarsKomo/sport-athlete-management-app/actions/runs/51040775365), job 157588083670: 15/15 test groups PASS, including two independent stdio SDK sessions with all 12 tools, denied invalid inputs, explicit startup/credential checks and the actual launcher environment scrub. Earlier HTTP and application fixture parity tests also passed. Committed npm lock SHA256 16e060c57589a4b8b6554e0b3ab982223da045960dfa2dc0175848f7902b9f45; npm audit reported 0 vulnerabilities at test time. Installer shell syntax checked; actual root installation is NOT_RUN.

In the Hetzner root browser console:

```bash
(
  set -euo pipefail
  REV=37ffbd77e25ceef085ac5b95c8d36642671b3ea3
  F=$(mktemp /tmp/sport-mcp-install.XXXXXX)
  curl -fsSL "https://raw.githubusercontent.com/GithubLarsKomo/sport-athlete-management-app/$REV/mcp/install-tunnel-pilot.sh" -o "$F"
  test "$(git hash-object "$F")" = "99b770cd6aa10e9aa089b45b755abaecabd6e197"
  bash "$F" "$REV"
  rm -f "$F"
)
```

The installer requires a mounted existing volume with the known UUID, creates a new dedicated account and directory, copies the existing root-owned official ArtCraft tunnel binary (not its credentials/profile), installs a separate Node 22.24.0 runtime from the official release using its HTTPS-published checksum (no independent signature verification in this installer), checks out the pinned public commit, installs both committed npm locks as the unprivileged user, runs all tests, freezes runtime/source ownership and repeats the stdio qualification as the pilot user. No database or application configuration is read, no Docker socket grants, no public listeners, no changes to existing services. Refuses to overwrite a previously created pilot. If it stops, diagnose exact failed step; do not blindly rerun or delete the shared volume.

Expected marker `SPORT_MCP_PILOT_INSTALL=PASS_SYNTHETIC_ONLY`. Then run:

```bash
runuser -u sport-mcp-pilot -- env -i PATH=/usr/bin:/bin TERM=xterm /mnt/HC_Volume_107316890/sport-mcp-pilot/bin/start-pilot
```

Enter dedicated tunnel ID and runtime key at the terminal prompts (key hidden), not in chat. Expected `SPORT_MCP_PILOT_DOCTOR=PASS` and connected tunnel runtime. Keep it running for actual ChatGPT connector setup and 12-tool acceptance. Do not reuse the ArtCraft tunnel ID/key. No persistent service in this step; no live egress. Real Authentik/OAuth, private application read interface and source-specific approval remain separate open release prerequisites. This alternative private transport qualifies synthetic external MCP use only; no OAuth pass is implied.
