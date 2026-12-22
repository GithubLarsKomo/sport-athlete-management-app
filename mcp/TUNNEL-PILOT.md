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
