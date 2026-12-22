# Sport Journal MCP — preparation and release contract

Status: PROPOSED / PREPARATION ONLY  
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

MCP.0: repository audit and draft architecture/tool inventory prepared; client, provider and host feasibility remain pending. MCP.1–6: NOT_RUN. No live operations, secrets, patient/athlete data, credentials, DNS, connector installation, schema changes or deployment are authorized by this document. This draft is not proof of functional or security acceptance. Review scope and then implement the synthetic read-only candidate.
