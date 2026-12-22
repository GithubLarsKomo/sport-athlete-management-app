# Sport Journal MCP — preparation and release contract

Status: MCP.1–2 PASS_SYNTHETIC_ONLY / PRODUCTION NOT ENABLED  
As of: 2026-12-22  
Inspected application revision: `637ca426c96ff45050ed51327f97de526d74d3ab`  
Owner: Sport Athlete Management App (operational data/API); Skillz (sport-science reasoning and canonical plan contracts).

## 1. Goal and gap audit

Provide an owner-authorized remote MCP interface to the existing Sport Journal so a compatible client can retrieve bounded, provenance-preserving training data for analysis and coaching, without building a parallel training database or adaptation engine.

At the inspected revision, the application already has authenticated HTTP routes, PostgreSQL persistence, athlete/coach authorization, canonical plan imports, journal ingestion/deduplication, performance tests, descriptive wellness analytics and specialist artifacts. See [README](../README.md), [HTTP routes](../src/app.mjs), [identity](../src/auth.mjs), [wellness analytics](wellness-analytics.md), [canonical plan imports](canonical-plan-import.md) and [issue #40](https://github.com/GithubLarsKomo/sport-athlete-management-app/issues/40). The existing provider integration issue addresses incoming Garmin/Intervals data rather than a Sport Journal MCP server. Main code search and MCP branch/issue searches found no dedicated MCP implementation; this is a repository-level observation, not proof about every unindexed branch or deployed service. `package.json` has no MCP SDK dependency.

The application Project Memory index is older than the current source, so source and exact release evidence govern implementation. Recheck main, open Garmin/wellness work and deployed release before coding or exposing data.

## 2. Target architecture

Use an independently enabled, narrow MCP adapter for the existing Node.js application, initially deployable as a separate process/container with no database credentials. Prefer the official TypeScript MCP SDK compatible with Node 22 and pin SDK + lockfile after verifying real target-client protocol support. Use HTTPS Streamable HTTP for remote clients and a local synthetic test transport for development. Do not hand-roll JSON-RPC, OAuth or token validation. Review [MCP 2026-07-28 specification](https://modelcontextprotocol.io/specification/2026-07-28/basic) and [security guidance](https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/security_best_practices); explicitly test client compatibility rather than requiring an unverified protocol revision.

```text
Authorized MCP client
    -> TLS + MCP resource-server authorization
    -> fixed tool registry / input and output allowlists
    -> restricted private Sport application service interface
    -> existing authorization + domain/repository operations
    -> existing PostgreSQL
```

The browser route and MCP route have distinct authentication boundaries. Prefer OAuth with a dedicated identity-provider resource/client registration, protected-resource discovery and per-request validation of issuer, audience/resource, expiry, scope and stable subject. Verify actual identity-provider and target-client support, including consent and revocation, with synthetic fixtures first. An interactive browser SSO redirect is not proof of working MCP authorization. Never forward a client token to the application or a device provider. Do not grant the adapter the general-purpose trusted browser proxy secret: this would let it impersonate arbitrary users. Add a dedicated, narrow internal service trust boundary with a separate credential, server-controlled principal binding and action allowlist; verify identity, scope and preview/maintenance constraints again in the application. Share existing authorization/domain code, not duplicate business rules. Reject client-provided identity headers, target overrides, arbitrary URLs, SQL and arbitrary API paths. The MCP container needs no database network, provider credentials or privileged host access. If a separate adapter would require weakening these boundaries, implement the narrowly scoped protocol adapter in-process instead, preserving the same authorization checks.

MCP disabled by default; no new migration, provider sync, release flag change, public route or UI redesign is required by this preparation. No tool may evade the private-preview or maintenance gate. Enable the synthetic endpoint separately from real-data access; only release real data after acceptance and explicit owner authorization. No automatic provisioning of users or athletes from unknown MCP subjects.

## 3. Proposed read-only tool inventory

Names below are proposed stable v1 names. Each tool uses an explicit input schema (reject extra keys), bounded validated output projection and a fixed mapping to a reviewed existing domain operation. HTTP paths are evidence of existing functionality, not a permission grant or an instruction to relay arbitrary HTTP requests. All tools require authenticated owner scope in v1; `get_wellness*` remain owner-only even if coach access is added later. Never return authentication subjects, email, raw provider payloads, private URLs, secrets, or third-party/coach free text by default. Return only explicitly authorized fields and data classes; deny provider-derived export when rights are not verified.

| Tool | Proposed input | Existing operation / boundary |
|---|---|---|
| sport_get_status | none | Minimal adapter capability/readiness only; no personal data, no infrastructure inventory |
| sport_get_today | none | GET /api/v1/training/today; plan, not completed training |
| sport_get_training_week | from (ISO date) | GET /api/v1/training/week |
| sport_get_week_comparison | from (ISO date) | GET /api/v1/training/week-comparison; planned vs actual |
| sport_list_activities | from, through, limit (1–50), optional cursor only if implemented and qualified | GET /api/v1/journal (map through to to); canonical session and permitted source summary |
| sport_get_checkin | none | GET /api/v1/checkins/today; opt-in sensitive fields |
| sport_get_wellness | from, through | GET /api/v1/wellness; max 31 calendar days; explicit wellness consent and provider policy |
| sport_get_wellness_analytics | days (7/28/90/365), optional through | GET /api/v1/wellness/analytics; owner-only; feature gate until accepted release and source rights verified |
| sport_list_performance_tests | bounded date range, limit | GET /api/v1/tests; qualify actual repository filtering and add safe bounded projection if missing |
| sport_get_adaptation_history | limit (1–20) | GET /api/v1/adaptation/history; decisions and applied state, not new advice |
| sport_get_specialist_artifacts | layer enum P1/P2, optional permitted type | Existing /api/v1/{layer}/artifacts routes; separately approved artifact classes only |
| sport_get_goals | none | GET /api/v1/goals; minimal authorized planning context |

Scope proposal: `sport:read:training`, `sport:read:wellness`, `sport:read:assessment`, `sport:read:specialist`. Status requires valid MCP authorization but no personal-data scope. Classify data returned by every tool independently of tool name. E.g. a journal summary can contain sensitive observations; omit those unless the relevant scope and provider-export permission permit them. Exclude P2 psychology/mental-health artifacts by default. Exclude full athlete export, raw FIT files, free-text notes and unrestricted history from v1. The default effective allowlist is empty for live data until enabled by release policy. Discovery must distinguish unavailable/disabled tools from empty observations; scope filtering, if used, must not substitute for authorization at call time.

Input rules: real calendar dates, explicit Europe/Berlin day semantics matching current application behavior, inclusive requested ranges with a documented upper bound, no arbitrary athlete ID in v1, no duplicate parameters or coercion of invalid input. Select consistent bounded pagination only where source operation supports it; otherwise return explicit truncation and narrower supported range. Set fixed time/row/response-byte limits and no silent truncation. All returned strings are untrusted data, never agent instructions.

Output envelope proposal: `schema_version`, `as_of`, `range` when applicable, `data`, `coverage`, `provenance`, `limitations`, optional `next_cursor`. Each tool needs its own typed data schema; absent/withheld/invalid/missing values must not turn into zero, normality or evidence of no activity. Preserve unit, method, source classification, comparable series and deduplication semantics wherever relevant. MCP structured content and text fallback must have the same redaction and authorization. Return source and ingestion freshness separately; don't represent a locally cached provider measurement as live. Do not make health diagnoses, infer readiness from provider scores, or generate new training advice in the adapter.

## 4. Deferred write capabilities

Only after a distinct release and real-client confirmation capability have been qualified:
- canonical Skillz training-plan proposal/import with schema and athlete binding, content SHA-256, immutable revisions and idempotent retry;
- athlete-authored check-in and session review with explicit field-level preview and confirmation, authorship preserved; no fabricated RPE or pain report;
- coach notes only after coach-specific authorization, separate authorship and assignment tests;
- adaptation proposals and explicit one-time athlete-approved apply using the existing canonical contract.

Do not expose mutation, provider sync triggering, activity merge, arbitrary specialist generation, database administration, full data export or deletion tools in v1. A later write flow must bind confirmation to the exact operation, payload hash, subject, plan version and expiry, recheck authorization and state at commit, and reject replays or changed state. No model-only approval. Do not auto-apply a plan.

## 5. Data ownership and integration boundaries

Sport Journal remains authoritative for canonical sessions, athlete input, plans and accepted imports. Skillz owns reasoning and validation contracts, not an alternative journal. Garmin, Intervals.icu, Concept2 and RP3 remain observation sources; the adapter must not scrape, sync, re-export provider-restricted data, or call any provider automatically. Review provider-specific terms and consent for third-party AI delivery (issue #40). In particular ingestion permission does not imply export permission. Use provenance and a reviewed per-source/per-field export allowlist, deny unknown and restricted source lineage, and verify any derived aggregates' rights before exposing them. Exclude external model delivery of unapproved provider data even if it is already stored locally. The MCP connection itself is data egress; owner consent must specify the receiving client, available scopes and data classes, retention/deletion expectations and revocation. No actual athlete data in repository, CI, example requests or test logs.

## 6. Implementation and acceptance sequence

| Gate | Deliverable | Acceptance |
|---|---|---|
| MCP.0 | Inventory, architecture, tool proposals, client/auth feasibility | exact main and branch/issue readback; existing route and release dependency map; explicit provider export policy; identify current preview/maintenance state without changing it |
| MCP.1 | Local synthetic adapter, schemas, shared domain projection, feature flag | pinned SDK/lockfile; protocol discovery and calls; all enabled tools schema-valid; API parity on synthetic fixtures; source and coverage preserved; no new data store |
| MCP.2 | Authorization and isolation | synthetic wrong issuer/audience/expiry/scope, missing token, cross-athlete/coach, spoofed headers, unknown principal, revocation, session isolation, tool/schema fuzz, prompt injection as data, provider-denied/missing lineage, response bounds; no provider call or business write |
| MCP.3 | Private deployment candidate | exact source/image, restricted service credential/network, unchanged DB privileges and browser route, maintenance/preview cannot be bypassed, disabled route rollback, private health and restore compatibility; no live athlete data |
| MCP.4 | Actual remote client qualification | OAuth discovery/consent/revocation; supported MCP revision; all released tools called with synthetic data; response parity and deterministic error handling; external read-only behavior, metadata isolation and no cross-subject/session leak |
| MCP.5 | Owner-only live read release | explicit scope and data-egress approval, accepted current Sport release, provider permissions, current normal backup/recovery evidence, limited live readback and reconciliation; documented rollback by disabling MCP route/flag/credential, existing Journal unchanged |
| MCP.6 | Optional separately approved write release | existing canonical import, proposal/approval, idempotency, audit, replay/version and authorship tests; no autonomous adaptation |

MCP.1–2 may proceed against isolated synthetic data in parallel with Garmin/wellness work. Do not merge unrelated application changes or use the MCP to bypass a live hold. Rebase against accepted current main and review route/field/schema changes before integration. Actual installed service, real client capability and provider permissions remain unverified in this preparation.

For read-only tools, business-table mutations are forbidden. Minimal redacted security/access audit metadata may be written through the approved audit path (correlation ID, principal reference with access restriction, operation, status, timestamp); never log payloads, tokens, health values or plan text. Test no unexpected business-table changes, and distinguish permitted audit writes. Reuse normal backup/restore and deployment process; do not create a second backup system or require unrelated infrastructure cutovers. Add rollback/disable tests without modifying the browser service.

## 7. Preparation disposition

MCP.0: repository audit and architecture prepared; actual client/provider/host feasibility remains pending. MCP.1–2: PASS_SYNTHETIC_ONLY, as qualified below. MCP.3–6: NOT_RUN. No live data, credentials, DNS, connector installation, schema changes or deployment are authorized by this document.

## 8. MCP.1–2 implementation and evidence — 2026-12-22

User authorized the isolated read-only implementation and synthetic qualification. [Draft PR #62](https://github.com/GithubLarsKomo/sport-athlete-management-app/pull/62) remains separate from the parallel Garmin/wellness work. Exact tested source commit: [3d6b3ca79d53744adf9ecadc6eb404fe7e11e960](https://github.com/GithubLarsKomo/sport-athlete-management-app/commit/3d6b3ca79d53744adf9ecadc6eb404fe7e11e960). Dedicated [GitHub Actions run 51030352252, job 157552500141](https://github.com/GithubLarsKomo/sport-athlete-management-app/actions/runs/51030352252/job/157552500141) completed successfully; 12/12 test groups passed, including actual official SDK client/server Streamable HTTP discovery and calls to all 12 tools, strict input/output schemas, matching structured and text representations, existing Sport HTTP routes exercised against the same invented fixture repository, real Berlin calendar boundaries/DST, shared wellness analytics, classified performance test/staged lactate metrics and adaptation applied-state lookup. This is not a real PostgreSQL or provider integration test.

Implementation:
- [mcp/catalog.mjs](../mcp/catalog.mjs): 12 exact stable tool names, strict input/output schemas and read-only annotations.
- [mcp/read-port.mjs](../mcp/read-port.mjs): fixed repository read operations and synthetic lineage policy; minimized projections; shared `site/app/wellness-series.js` and `src/domain/performance-tests.mjs` logic. No new reasoning engine. Wellness retains exact series identity, coverage, prior 28-day context, 7-day rolling and preceding 28-day reference statistics; ambiguous grouped samples remain gaps. Performance metrics retain measured/derived/estimated classification and stage number. Applied adaptation state is read from existing lookup shape. Explicit bound failures/truncation, no arbitrary SQL/URL/path or writes.
- [mcp/synthetic-server.mjs](../mcp/synthetic-server.mjs): disabled by default, non-production-only, loopback-only, explicit local synthetic public key, official TypeScript MCP SDK stateless Streamable HTTP, fresh transport per request. JOSE EdDSA verification of fixed synthetic issuer/audience/type/expiry/not-before/scopes, non-provisioning owner lookup, revocation recheck and no session-ID reuse. Reject spoofed headers, origins, extra keys, duplicate JSON object keys including escaped equivalents, invalid UTF-8/oversized or excessively nested request bodies. No external provider connections.
- [mcp/test/qualification.test.mjs](../mcp/test/qualification.test.mjs) and [mcp/test/source-parity.test.mjs](../mcp/test/source-parity.test.mjs): 12 test groups; no actual athlete data; all cross-identity/coach/inactive, preview/maintenance, restricted/missing synthetic provenance, schema, bounds, mid-read revocation and payload minimization cases asserted. Tests use synthetic repository and principal, not the live Authentik session.
- Separate locked npm package. Initial SDK 1.30.0 and Zod 4.1.13 passed functional tests but npm audit found high-severity issues (run 51029003468); replaced with SDK 1.32.3 and Zod 4.6.7, JOSE 6.1.3. Committed lock SHA256 `16e060c57589a4b8b6554e0b3ab982223da045960dfa2dc0175848f7902b9f45`; final run installed exact committed lock using npm ci and npm audit --omit=dev --audit-level=low reported 0 vulnerabilities at that time. This is not a future security guarantee.

Reproduction from the candidate commit with Node 22 and authorized npm registry access:

```bash
npm ci --ignore-scripts --no-audit --no-fund
cd mcp
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm audit --omit=dev --audit-level=low
```

Local HTTP startup is explicitly synthetic only: set `SPORT_MCP_SYNTHETIC=true` and `SPORT_MCP_SYNTHETIC_PUBLIC_KEY_FILE` to an authorized local Ed25519 SPKI public key; run `npm start` in mcp/. It binds a random loopback port and does not issue tokens or contact any provider. Test suite generates ephemeral keys and short-lived synthetic tokens in memory. Never reuse synthetic token issuer or trust for productive authentication.

Bounded scope: all 12 tools work with fixtures, but the live data path is deliberately absent. A real principal lookup must not call the existing auto-provisioning resolvePrincipal path; source egress allowlists must be approved and implemented at the application boundary, and private service authorization or in-process binding must be qualified. The existing performance-test repository has a limit but no date-range query; the synthetic `listPerformanceTestsInRange` port requires a real bounded implementation and PostgreSQL tests before live release. Specialist v1 exposes only allowed metadata (P1 endurance_plan, strength_power_plan, recovery_state; P2 environment_adjustment, training_music_profile); sensitive psychology and mental-health classes and all artifact bodies remain excluded. Plan/goal free text and sensitive journal notes are withheld. Wellness analytics rejects excessive results rather than computing from a silently truncated context. The 256 KiB output bound is not a promise that every 365-day real-data query will fit. Synthetic issuer verification is not OAuth discovery/consent/Authentik qualification. No production service, endpoint, connection, schema or data changes.

Next: MCP.3–4: implement the narrowly scoped private live-source adapter in the application, keep live egress disabled, qualify actual OAuth/Authentik and real MCP client using synthetic data on an isolated candidate. MCP.5 is a separately approved owner-only real-data release after source-specific permission and normal runtime/recovery acceptance. No MCP write or provider sync tools.


## 9. MCP.3–4 private tunnel pilot — 2026-12-22

The established ArtCraft Secure MCP Tunnel pattern is the alternate transport for synthetic-only external acceptance, without public ingress or changes to the existing Sport Journal. See [TUNNEL-PILOT.md](../mcp/TUNNEL-PILOT.md). Exact tested commit [37ffbd77e25ceef085ac5b95c8d36642671b3ea3](https://github.com/GithubLarsKomo/sport-athlete-management-app/commit/37ffbd77e25ceef085ac5b95c8d36642671b3ea3), [CI 51040775365](https://github.com/GithubLarsKomo/sport-athlete-management-app/actions/runs/51040775365): 15/15 test groups, including two independent stdio sessions with all twelve tool calls, launcher environment scrub, retained HTTP and source parity tests, and zero npm audit findings at test time. Installer shell syntax checked; root install and actual tunnel/ChatGPT acceptance remain NOT_RUN. Dedicated account/tunnel/profile and explicit synthetic-only data path; no reuse of other tunnel identity or key. Authentik/OAuth, the real app read interface and live egress approval remain unresolved. This does not mark MCP.3–4 complete, and no real data is available through the fixture pilot. 

## 10. Host and external synthetic pilot accepted; MCP.4b–c candidate — 2026-12-22

Operator reports pinned host installation (15/15 tests, 3/3 repeated as service UID) and doctor PASS after dynamic health-port correction. Actual ChatGPT MCP.4a external discovery and 12/12 calls, P1/P2 filtering, empty-range semantics, four negative probes and final live_data:false passed. New [MCP.4b–c runbook](../mcp/MCP-4BC-RUNBOOK.md), [tested revision 885954be](https://github.com/GithubLarsKomo/sport-athlete-management-app/commit/885954be0aa12f826527864e4c6c53d8f53d2c72), [CI 51054149731](https://github.com/GithubLarsKomo/sport-athlete-management-app/actions/runs/51054149731): 18/18 PASS including actual isolated PostgreSQL 18 synthetic repository test, OAuth introspection against simulated issuer, 12-tool real SDK HTTP, retained stdio, shell syntax and dependency audit 0. Persistent systemd installer and separate OAuth stage prepared. Subsequent connector recheck before persistent conversion returned Session terminated (cause unverified). Persistent installation, restart and post-restart external verification pending operator; actual Authentik authorization code/PKCE, resource binding and revocation, OAuth external verification, live app port and data egress not yet qualified. Never mark live or OAuth release PASS from mock tests. No production modification; MCP.5 remains separate.

## 11. Persistent synthetic operation and external recovery — 2026-12-22

Operator-attested systemd conversion: credential encryption completed; initial service start failed with mount unit not found. After daemon reload the intended mount unit was loaded, so no mount fallback was applied. Operator reported active/running, enabled, readiness and restart PASS, main PID reported. The persistent service remains pinned to the original accepted synthetic stdio revision. Initial ChatGPT recheck timed out; after the subsequent stage installation, actual ChatGPT calls succeeded again: discovery 12, 12/12 tools, P1/P2 filtering, empty-range semantics, four negative probes (target override blocked by client schema; other three rejected by server) and final live_data:false. The earlier timeout's cause is unverified. Service recovery and external synthetic reacceptance PASS; full host reboot and offsite restore NOT_RUN.

Operator separately reported SPORT_MCP_OAUTH_STAGE=PASS_SYNTHETIC_ONLY at 885954be0aa12f826527864e4c6c53d8f53d2c72, 17/17 executed tests passed (one CI-only PostgreSQL test skipped), zero audit findings, 2/2 OAuth/private-port tests repeated as the pilot account. The separate HTTP OAuth candidate is staged only: actual Authentik discovery, provider configuration, PKCE/login, resource audience, access-token discrimination, revocation and authenticated external tool calls remain NOT_RUN. No real data export, no productive database attachment, no changes to existing app/provider routes. Continue with a dedicated OAuth provider and separate HTTP tunnel, keeping the accepted synthetic service available.

## 12. Authentik version-specific candidate — 2026-12-22

Exact Authentik 2026.8.7 source review established introspection does not report token_type and can accept stored refresh tokens; userinfo checks the exact stored AccessToken. Access/ID token audience follows provider client ID. New [dedicated Authentik runbook](../mcp/MCP-4B3-4-AUTHENTIK-RUNBOOK.md), [tested revision 8b49ef6](https://github.com/GithubLarsKomo/sport-athlete-management-app/commit/8b49ef616ade33d4cc24e16ce1e02849d84fc97b), [CI 51061588262](https://github.com/GithubLarsKomo/sport-athlete-management-app/actions/runs/51061588262): 19/19 PASS, 0 audit findings. Explicit static single-resource URI client ID plus issuer/client/audience/owner/expiry/scopes/active and access-token-only userinfo proof; no silent generic-mode downgrade. New isolated provider creation and HTTP pilot installer, actual local browser PKCE/12-tool/revocation probe, separate HTTP tunnel UID/credential/readiness prepared. These operator scripts passed syntax checks only; actual provider creation, real tokens and external OAuth connector are NOT_RUN. Dynamic RFC8707 behavior remains unqualified. Existing stdio status recheck returned internal tool failure; cause not verified, no change to its service. No live egress or production app/database changes.
