# Requirements — `typescript-legacy-cutover`

## Objective And Roadmap Alignment

Decouple the behavior that already exists from the legacy Python services. `docflow-next` must become the active TypeScript runtime while preserving the currently approved domain behavior and public chat compatibility. This change does not introduce new roadmap features or redefine the target product.

- **Roadmap:** Phase 0 cutover only, priority P0.
- **Authority:** `docflow-next` is the target runtime and the sole TypeScript implementation boundary for this change. Legacy services are evidence sources for the inventory and parity checks, not permanent runtime dependencies.
- **No silent fallback:** incomplete or divergent TypeScript behavior must fail explicitly. The runtime must not silently switch requests, stores, providers, tools, or transports to legacy code, memory, fixtures, or another data source.
- **No new behavior:** the TypeScript implementation must preserve the existing observable contracts, effects, errors, documents, chat behavior, and existing data relationships; this change cannot expand them into a new roadmap phase.

## T-00 Reconciliation

Before any implementation or promotion begins, T-00 must reconcile `ROADMAP_ECOSSISTEMA_INTELIGENTE.md`, `ESPECIFICACAO_ECOSSISTEMA_INTELIGENTE.md`, and `INTEGRACOES_BASE_TALENTOS.md`. The reconciliation must record the approved documents and versions, the complete inventory of existing behavior to preserve, contradictions and resolutions, the explicit decoupling-only scope, and human approval. Any canonical requirement change reopens T-00; until it passes, every implementation and cutover activity remains blocked.

## Scope

**IN:**

- Inventory and parity of existing domain, document, tool, and chat behavior.
- TypeScript replacements for existing internal legacy dependencies in `docflow-next`.
- Existing tools replaced by local TypeScript tools that share the authenticated server-side domain services and controls used by existing handlers.
- Existing document upload, processing, storage, retrieval, search, metadata, migration, and deletion paths.
- Chat API compatibility for existing streaming, sessions, history, cancellation, uploads, moderation, grounding, and confirmation behavior.
- Python-free local Compose startup and operation of `docflow-next` with its existing approved dependencies.
- Evidence for data integrity, rollback, E2E, build, and final review.
- Physical source deletion only as separately approved post-cutover operations.

**OUT:**

- CSV/Excel import or export.
- REST/OAuth/webhooks and other new integration surfaces.
- Workers, queues, DLQ, job orchestration, or asynchronous pipeline expansion.
- Advanced matching, new ranking, protected-attribute use, or hiring/refusal behavior.
- A full recruitment process pipeline beyond behavior already implemented.
- Phase 1 production hardening as a new delivery scope.
- A full Phase 11 LGPD lifecycle or a new canonical LGPD matrix.
- New roadmap features, providers, databases, storage systems, frameworks, public protocols, or public/persisted contract changes.

## Required Behavior

- Preserve the same existing observable domain behavior, including contracts, effects, validation, errors, search, shortlist, CRUD, base matches, and authoritative data relationships.
- Preserve existing document paths: upload, MIME and size validation, extraction, chunking, moderation, storage, metadata, retrieval, search, migration, reprocessing, and approved deletion. Do not redesign these paths as part of the cutover.
- Preserve existing chat compatibility: API shape, streaming, sessions, history, cancellation, uploads, moderation, grounding, and confirmation. Existing clients must not observe a protocol or behavior expansion/redefinition caused by this change.
- Replace internal Python and MCP dependencies with local TypeScript tools and services. Tools must call existing authenticated server-side domain paths; MCP is not part of the internal cutover runtime.
- Use the same existing authoritative data and storage paths. A decoupling implementation must not create a parallel store, duplicate data, or silently fall back to another source.
- Preserve the minimum existing server-side controls: server-derived identity/context, existing sensitive-operation confirmation, PII and output controls, document migration/deletion integrity, audit intent and result, and no credentials or secrets in browser code, prompts, logs, public tool output, or persisted audit payloads.
- Expose failures explicitly and preserve the applicable existing loading, empty, cancellation, timeout, partial-failure, and error behavior.
- Make rollback executable against a versioned baseline, with checks that authoritative data was not lost, duplicated, or corrupted.

## Cutover Gates

The only applicable gate identifiers are G0 through G7. G0 is the inventory prerequisite; G1-G7 are the cutover evidence gates:

1. **G0 — Inventory:** Reconcile T-00 and produce the approved inventory of existing domain, document, tool, chat, data, configuration, and legacy dependency behavior. The inventory identifies the TypeScript owner for each dependency and the evidence needed to prove equivalence.
2. **G1 — Domain parity:** Existing domain behavior is implemented in TypeScript and demonstrates parity for contracts, effects, errors, search, shortlist, CRUD, and base matches against the approved legacy evidence. No silent fallback, parallel store, or new roadmap behavior is present.
3. **G2 — Document parity:** Existing document paths are implemented in TypeScript and demonstrate parity for upload, validation, extraction, chunking, moderation, storage, metadata, retrieval, search, migration, reprocessing, and deletion integrity. Existing controls for PII, confirmation, audit, failure, and rollback remain effective.
4. **G3 — Chat parity:** Existing chat clients pass against the TypeScript runtime with compatible streaming, sessions, history, cancellation, uploads, moderation, grounding, and confirmation behavior. Existing public compatibility and failure semantics are preserved.
5. **G4 — Local tools:** Every internal agent action needed by the preserved behavior uses a local TypeScript tool over the same authenticated server-side services as the corresponding Route Handlers. Internal operation has no dependency on Python, FastAPI, LangGraph, or `docflow-mcp-server` transport.
6. **G5 — Data integrity and rollback:** The approved authoritative data and document migration state remain intact across restart, cutover, and exercised rollback. Evidence shows no loss, duplication, corruption, orphaned derivatives, or silent source divergence, and the rollback is documented and approved for the cutover baseline.
7. **G6 — Python-free Compose:** The existing application starts and operates through local Compose without Python, FastAPI, LangGraph, or any of the three legacy service processes in the active runtime path. Configuration, health/readiness, persistence, storage, and existing dependencies are covered by the Python-free configuration.
8. **G7 — Final cutover evidence:** A human-approved evidence package confirms focused tests, E2E, build, clean Python-free startup, rollback, security review, and change review for the narrow scope. It must include regression evidence that existing prompt-injection filtering blocks malicious prompt and document input without sensitive tool invocation, and that protected-attribute exclusions remain enforced in existing matching behavior. Any failed or missing evidence blocks promotion and physical source deletion.

Gates are cumulative and ordered. G0 is mandatory before implementation, and later gates may not be inferred from a prior pass. A failed gate stops the cutover and leaves all legacy source directories intact.

## Acceptance Criteria

- **A-00 / G0:** T-00 must pass before implementation or cutover activity. The approved inventory must cover every preserved behavior and every legacy dependency; unresolved conflicts block the change.
- **A-01 / G1:** Existing domain requests and mutations must preserve current behavior and use TypeScript server-side services over the same authoritative data paths, with no FastAPI proxy, silent fallback, parallel store, or new business rule.
- **A-02 / G2:** Existing document operations must preserve current behavior, metadata, derivatives, storage paths, failure semantics, migration state, and deletion integrity through TypeScript code and adapters.
- **A-03 / G3:** Existing chat clients and flows must retain compatible streaming, session, history, cancellation, upload, moderation, grounding, and confirmation behavior on the TypeScript runtime.
- **A-04 / G4:** Existing internal agent capabilities must execute through authenticated local TypeScript tools that share the server-side domain services and controls used by Route Handlers, without internal Python MCP transport.
- **A-05 / G5:** Cutover and rollback evidence must prove authoritative records and document state remain consistent, with no loss, duplication, corruption, orphaning, or unauthorized reprocessing.
- **A-06 / G6:** Local Compose must start and operate the existing application without Python and without `docflow-backend`, `docflow-chat-gateway`, or `docflow-mcp-server` in the active runtime path.
- **A-07 / G7:** Final promotion requires human-reviewed evidence for focused regression, E2E, build, clean startup, rollback, minimum existing security controls, and the narrow-scope change review. The focused security regression must demonstrate that malicious prompt and document input is filtered, blocked execution cannot proceed, no sensitive tool is invoked, and existing protected-attribute exclusions remain enforced; this tests existing controls only and does not add a moderation platform. Missing or failed evidence blocks the cutover.

No acceptance criterion requires a roadmap feature, a broader integration surface, Phase 1 hardening, or a full Phase 11 LGPD lifecycle.

## Physical Source Deletion

Passing the cutover gates does not itself delete legacy source. Physical deletion is a separate sequence and every step requires its own recorded human approval and fresh cutover validation:

1. `docflow-mcp-server` first.
2. `docflow-chat-gateway` second, only after the MCP deletion is approved and validated.
3. `docflow-backend` last, only after both prior deletions are approved and validated.

Before each deletion, the evidence for G0-G7 must remain applicable to the resulting tree. A failed validation or missing approval stops the sequence and blocks all remaining source deletions. Control of version history must preserve rollback.

## Minimum Existing Security

- Derive identity and request context on the server; do not trust browser or model-provided authority.
- Preserve existing authorization and the existing confirmation step for sensitive mutations, independently of model output.
- Preserve existing PII filtering, output minimization, grounding, and restriction of tool-visible and browser-visible data.
- Preserve and regression-test the existing prompt-injection filtering for malicious prompt and document input, including blocked execution with no sensitive tool invocation. This change adds no moderation platform; it verifies the existing control only.
- Preserve and regression-test the existing exclusion of protected attributes from matching inputs, signals, scoring, and outcomes; no protected-attribute matching is introduced by this cutover.
- Preserve existing document migration and deletion integrity, including authoritative metadata, derived artifacts, and rollback checks for the existing paths only.
- Record audit intent and result using the existing audit boundary; do not place secrets or credentials in logs, prompts, tool results, browser code, or audit payloads.
- Keep model output separate from validation, authorization, confirmation, mutation, and audit decisions.
- Do not introduce credentials, secret propagation, provider changes, tenancy redesign, new LGPD lifecycle behavior, or protected-attribute matching as part of this decoupling.

## Dependencies

- T-00 reconciliation and a recorded human approval.
- An inventory tied to observable existing behavior, current contracts, authoritative data, and legacy call paths.
- Existing TypeScript runtime, schemas, domain services, document adapters, chat handlers, and installed dependencies; this change cannot select new providers or frameworks.
- A versioned rollback baseline and an approved procedure for preserving authoritative data and existing document state.
- Local Compose configuration capable of running the current application without Python in the active path.
- Human-reviewed focused regression, E2E, build, clean-start, rollback, and security evidence.

## Approval And Stop Conditions

The human maintainer must separately approve:

- completion and reopening of T-00;
- the G0 inventory and each G1-G7 gate result;
- the production cutover baseline and rollback procedure;
- each physical source deletion, in the required MCP, chat-gateway, backend order.

The cutover stops when behavior is incomplete or divergent, evidence is missing, a minimum existing control regresses, data integrity cannot be demonstrated, rollback fails, or Python remains in the active Compose path. Silence, a prior slice approval, or an agent statement cannot substitute for an applicable human approval.

Passing this change does not approve a public contract break, provider change, roadmap feature, Phase 1 hardening, or Phase 11 lifecycle expansion. Those require a separate, explicitly scoped human decision.
