# T-00 Reconciliation Matrix

- **Artifact:** `T-00 / reconciliation.md`
- **Version:** `0.1.0`
- **Status:** **Accepted baseline (2026-12-22)**
- **Scope:** Reconciliation of `ROADMAP_ECOSSISTEMA_INTELIGENTE.md`, `ESPECIFICACAO_ECOSSISTEMA_INTELIGENTE.md`, and `INTEGRACOES_BASE_TALENTOS.md` against the established Product, Architect, and Trust & Safety outputs in this change.
- **Canonical change evidence:** `requirements.md` (Product acceptance and Trust & Safety constraints), `design.md` (Architect direction and controls), and `tasks.md` (T-00 gate and evidence work).
- **Version baseline:** Accepted on 2026-12-22 as the Phase 0 decoupling baseline (Decision 3). Any canonical drift reopens T-00 and requires renewed human approval.
- **Approval effect:** Decisions 1A, 2B, and 3 are recorded below and authorize Phase 0 decoupling work under the stated constraints. T-90, T-91, and T-92 subsequently received separate human approval and physical deletion was completed; T-60/T-61 remain residual because integrity/rollback evidence was not executed.

## Phase 0 completion record (2026-12-22)

- Unit tests: 140/140 passed in `docflow-next` across 9 test files; TypeScript typecheck passed; Next build passed.
- Playwright E2E: 4/4 passed.
- Podman/Compose clean-start passed for MongoDB, Redis, and Web.
- Smoke test passed: `/api/health` reported `ok` with `mongodb` persistence, and `/api/talents` and `/api/jobs` returned HTTP 200.
- The human approved T-90, T-91, and T-92, and reported that removal/build validations passed. The final physical tree has no `docflow-mcp-server`, `docflow-chat-gateway`, or `docflow-backend` directory, and no active Python/legacy runtime remains.
- T-60/T-61 are not marked complete: no integrity/checksum, rollback, or baseline recovery evidence was recorded by the human. T-70/T-71 are also not claimed because no narrow human git checks were recorded. T-93 remains residual until version-control and rollback review is explicitly recorded.
- This record confirms decoupling evidence only. It does not reinterpret Decisions 1A, 2B, or 3 and does not add Phase 1 behavior.

## Recorded Human Decisions (2026-12-22)

- **Decision 1A — Local/dev-only auth and tenant exception:** Approved as a temporary Phase 0 decoupling exception only.
  - **Scope:** Local development, CI, and single-operator cutover only; hardcoded actor/recruiter `'MR.ROBOT'`.
  - **Compensating controls:** Zod input validation, PII masking, one-time scoped confirmation for sensitive AI mutations, and no external exposure.
  - **Expiry / remediation:** Must be replaced in Phase 1 with real authentication and tenant enforcement before any non-local or multi-company deployment.
- **Decision 2B — Authoritative persistent store (`mongodb@^7.10.0`):** MongoDB (installed `mongodb@^7.10.0` driver, including `GridFSBucket` for PDF bytes) is approved as the single persistent authoritative store in `docflow-next`, with zero new dependencies (standalone `mongo:7` for local/dev cutover). `DOCFLOW_MEMORY_STUB=1` selects explicit in-memory test/dev mode; otherwise missing or unreachable `MONGODB_URI` must throw explicitly (fail-closed, **no** silent fallback to memory or Python).
- **Decision 3 — T-00 approval:** `T-00 / reconciliation.md` is formally approved and accepted as the decoupling baseline.

## Binding Resolutions

1. `docflow-next` is the **one Next.js runtime** and owns the existing UI, Route Handlers, domain services, document paths, local agent tools, and approved existing adapters used by this cutover.
2. Internal DocFlow capabilities use **local TypeScript tools** over the same authenticated server-side services and repositories used by Route Handlers.
3. MCP is **external-only**. `docflow-mcp-server` is not an internal runtime dependency; any real external MCP boundary remains separately approved and outside this cutover.
4. There is **one authority and no fallback**. The runtime never silently switches to memory, fixtures, snapshots, FastAPI, MCP, another collection, a parallel store, mixed responses, or legacy code. Unavailable, divergent, or incomplete behavior fails explicitly.
5. Existing public/persisted contracts and observable effects remain stable. This change reconciles and replaces existing dependencies without adding roadmap behavior or selecting new providers, stores, protocols, or security/LGPD programs.
6. **Physical deletion is separate and ordered:** after applicable cutover evidence passes, delete `docflow-mcp-server` first, then `docflow-chat-gateway`, then `docflow-backend`. Every deletion requires its own recorded human approval and fresh validation.

## Capability Matrix

| Dependency | Existing behavior and contract | Decoupling conflict | Binding resolution | T-00 evidence gate |
|---|---|---|---|---|
| T-00 canonical documents | The approved versions of `ROADMAP_ECOSSISTEMA_INTELIGENTE.md`, `ESPECIFICACAO_ECOSSISTEMA_INTELIGENTE.md`, and `INTEGRACOES_BASE_TALENTOS.md` define the baseline to reconcile. | Unversioned or contradictory statements could expand the cutover or authorize behavior outside the narrowed change. | Record document versions, accepted conflicts and resolutions, the complete inventory, exact current contracts, and human approval. Any canonical drift reopens T-00. | Approved version identifiers, complete inventory, mapped resolutions, and recorded human acceptance. |
| Chat and session | Preserve existing JSON and stream chat, events, sessions, history, cancellation, uploads, moderation, grounding, confirmation, resume/restart behavior, errors, and identifiers. | Python gateway, proxy, alternate history/session paths, or optional in-memory behavior can still appear in the active runtime. | `docflow-next` owns the existing chat contract and services. Keep the exact public behavior and failure semantics; fail explicitly when the authority or TypeScript path is unavailable. | Contract and E2E parity for existing clients, history/session restart integrity, cancellation, errors and partial failures, with no active Python dependency. |
| Talent, job, base match, shortlist, CRUD, and existing process only | Preserve existing contracts, fields, IDs, validation, errors, searches, filters, relationships, effects, shortlist, CRUD, base matches, and only process behavior already implemented. | Legacy schemas or APIs may become a parallel authority, compatibility proxy, or accidental source of new behavior. | Use TypeScript services and one authority per existing aggregate. Route Handlers and local tools share the same service/repository; no proxy, dual write, source mixing, or new business rule. | Exact current contract mapping, read/mutation parity, relationship and ID stability, current error/effect parity, and integrity checks. |
| Documents | Preserve existing upload, MIME/size/file validation, forwarding, extraction, chunking, moderation, storage, metadata, retrieval, download, search, migration/reconciliation, reprocessing, and approved deletion paths. | Blob, metadata, chunks, and indexes can diverge, or a TypeScript path can skip an existing control or relationship. | Reuse the existing authoritative metadata, storage, and adapter paths. Preserve existing errors and controls, reconcile derivatives to stable IDs and relationships, and fail rather than reprocess or retry blindly. | Document-path parity, metadata/blob/chunk/index integrity, restart behavior, failure cases, approved deletion integrity, and rollback without loss or orphaning. |
| Internal tools | Preserve the currently inventory-listed internal agent capabilities and their observable arguments, results, errors, grounding, cancellation, timeout, and partial-failure behavior. | Existing internal actions may still depend on Python, FastAPI, LangGraph, or `docflow-mcp-server` transport. | Replace only inventoried internal capabilities with local TypeScript tools that call the same authenticated services and repositories as equivalent Route Handlers. | Inventory-to-tool coverage, contract parity, existing control regression checks, and proof that internal execution has no Python or MCP transport dependency. |
| External MCP boundary | MCP references in canonical sources may describe a real external protocol rather than the legacy internal transport. | Treating `docflow-mcp-server` as an internal bridge preserves a legacy dependency and blurs the ownership boundary. | MCP is external-only and outside this internal cutover. `docflow-next` has no runtime dependency on `docflow-mcp-server`; any external adapter requires a separate approval and boundary. | Active-path dependency inspection and a clean local operation proving no internal MCP transport is required. |
| Existing persistence source | Each preserved aggregate and document state already has an authoritative existing data or storage path. | Memory, fixtures, FastAPI, another collection, snapshots, or a mixed response may compete with the existing source. | Use the already authoritative source through TypeScript adapters. Do not copy, dual-write, mix reads, select providers, or change persisted/public contracts as part of T-00. | Inventory of source ownership, stable contract and relationship mapping, restart integrity, counts/checksums, and no parallel or fallback path. |
| Minimum identity, auth, audit, and PII controls | Preserve server-derived identity/context, existing authorization and confirmation, audit intent/result, grounding and PII/output minimization, the existing no-secret boundary, existing prompt-injection filtering for malicious chat and document input, blocked execution with no sensitive tool invocation, and existing protected-attribute exclusions. | A TypeScript route or tool can bypass an established legacy control, trust model/client authority, prompt-injection defense, sensitive-tool execution boundary, protected-attribute exclusion, or leak sensitive values. | Route Handlers and tools share the same existing server-side controls. Preserve them as regression-only behavior without redesigning tenancy, moderation, ranking, provider policy, retention, or a broader compliance lifecycle. | Allowed/denied/control parity, confirmation evidence, sanitized audit correlation, output/secret checks, no model-provided authority, and regression tests proving malicious chat/document input is filtered, blocked requests invoke no sensitive tools, and protected attributes remain excluded. |
| Legacy FastAPI and Python runtime | `docflow-backend`, `docflow-chat-gateway`, and `docflow-mcp-server` are baseline evidence and current legacy dependencies, not permanent runtime owners. | “Backend,” FastAPI, Python, or MCP references can preserve an active proxy or fallback dependency. | `docflow-next` becomes the only active runtime. No new Python, FastAPI, LangGraph, proxy, or per-request fallback. Legacy source remains intact until separately approved physical deletion in MCP-to-gateway-to-backend order. | G0 inventory, parity and minimum-control evidence, one-authority integrity and rollback, Python-free Compose operation, then separate approval and fresh validation for each deletion. |

## Out-of-Scope

- CSV/Excel import or export feature development.
- OAuth, webhook, REST, and other new integration feature development.
- Worker, queue, DLQ, job orchestration, or asynchronous pipeline feature development.
- Advanced matching, new ranking rules, protected-attribute use, or hiring/refusal behavior.
- A full recruitment process pipeline beyond behavior already implemented.
- Provider selection, framework, database, storage, index, protocol, and public or persisted contract changes.
- Broader identity, tenancy, credential, encryption, retention, hardening, or LGPD lifecycle decisions, except the minimum existing controls and integrity needed to preserve current behavior.

## T-00 Approval Checklist

- [x] **T-00 approval:** The human maintainer accepts this versioned reconciliation as the decoupling baseline (Decision 3, 2026-12-22). Any canonical drift in the three root documents reopens T-00.
- [ ] **Inventory:** G0 contains the complete inventory of existing domain, document, tool, chat, data, configuration, contract, and legacy dependency behavior to preserve.
- [ ] **Exact current contracts:** Public and persisted contracts, fields, IDs, relationships, errors, effects, events, and failure semantics are mapped exactly without expansion or incompatibility.
- [x] **One authority:** `docflow-next` is the one active runtime; MongoDB (`mongodb@^7.10.0`, including `GridFSBucket` for PDF bytes; standalone `mongo:7` for local/dev cutover) is approved as the single persistent authoritative store with fail-closed behavior and explicit `DOCFLOW_MEMORY_STUB=1` mode only (Decision 2B, 2026-12-22). Runtime evidence across all migrated paths continues under T-01..T-80.
- [ ] **Minimum existing controls:** Current server-derived identity/context (temporarily scoped to Phase 0 local/dev exception Decision 1A), authorization, confirmation, audit intent/result, grounding, PII/output controls, and no-secret boundaries remain effective on every migrated path. Regression testing proves existing prompt-injection filtering blocks malicious chat and document input, blocked execution invokes no sensitive tool, and existing protected-attribute exclusions remain effective; this is regression only, with no new moderation platform, ranking behavior, or feature.
- [ ] **Data and document integrity:** Data, metadata, blobs, chunks, indexes, relationships, restart state, and approved deletion paths preserve IDs and effects without loss, duplication, corruption, orphaning, or unauthorized reprocessing.
- [ ] **Rollback:** A human-approved, versioned baseline and executable procedure prove recovery without loss, duplication, corruption, orphaning, repeated effect, or source divergence. T-61 remains unproved; no rollback evidence was recorded.
- [x] **Python-free Compose:** Clean-start Podman/Compose passed for MongoDB, Redis, and Web, with the health and talent/job smoke checks confirming no active Python/legacy runtime dependency.
- [x] **Separately approved deletion:** T-90, T-91, and T-92 received separate human approval; the MCP server, gateway, and backend directories were removed physically in that order after the reported removal/build validations.

## Explicit Blockers

1. **T-00 approval (resolved 2026-12-22 — Decision 3):** Accepted as the decoupling baseline; canonical drift in the three root documents reopens T-00 and requires renewed approval.
2. **Inventory:** Any preserved behavior, dependency, data source, document path, or legacy call without an approved G0 inventory entry blocks the cutover.
3. **Exact current contracts:** Missing or incompatible contracts, fields, IDs, relationships, effects, errors, events, or observed failure behavior block the affected path.
4. **One authority:** A parallel store, dual write, proxy, fixture/memory fallback, mixed read, source switching, internal MCP transport, or active Python dependency blocks promotion.
5. **Minimum existing controls:** A regression or missing regression evidence for existing identity/context, authorization, confirmation, audit, grounding, PII/output filtering, prompt-injection filtering of malicious chat or document input, blocked execution with no sensitive tool invocation, protected-attribute exclusions, or secret containment blocks the affected path. These requirements preserve existing controls only and do not authorize a new moderation platform, ranking behavior, or feature.
6. **Data and document integrity:** Loss, duplication, corruption, orphaning, broken relationship, identity drift, unauthorized reprocessing, or failed approved deletion integrity blocks promotion and rollback.
7. **Rollback:** Missing approval, baseline, procedure, integrity checks, or an exercised rollback that is not lossless and repeat-safe blocks promotion.
8. **Python-free Compose:** A Python interpreter or legacy process in the active startup/runtime path, or an unvalidated build, health, readiness, persistence, storage, or existing dependency path blocks cutover.
9. **Separately approved deletion:** No physical source deletion is authorized by T-00 or cutover evidence alone. Missing per-directory approval or failed fresh validation stops the MCP-to-gateway-to-backend sequence.
