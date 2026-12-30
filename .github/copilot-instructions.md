# DocFlow Project Instructions

## Mission And Authority

Build one auditable recruitment platform in TypeScript. Keep product behavior aligned with the ecosystem specification, integration specification, and roadmap.

The human maintainer owns scope, priorities, architecture decisions, destructive actions, and acceptance. Specialists may analyze, recommend, implement an approved slice, or review evidence within their declared authority. They must not reinterpret priorities, silently expand scope, or change the roadmap or specifications without explicit authorization.

Source documents:

- [Ecosystem specification](../ESPECIFICACAO_ECOSSISTEMA_INTELIGENTE.md)
- [Talent base integrations](../INTEGRACOES_BASE_TALENTOS.md)
- [Roadmap](../ROADMAP_ECOSSISTEMA_INTELIGENTE.md)
- [DocFlow agent orchestration skill](./skills/docflow-agent-orchestration/SKILL.md)

Read the relevant specification and roadmap sections before changing architecture or product behavior. Link all product and roadmap conclusions to repository evidence or an explicit maintainer decision.

## Architecture And Data Ownership

- `docflow-next` is the target runtime. Use Next.js and TypeScript for UI, Route Handlers, domain logic, persistence adapters, document processing, integrations, and tests.
- Use Vercel AI SDK for model calls, agents, tools, structured output, and streaming; use installed types and documentation as the version authority.
- Zod schemas validate untrusted server boundaries and shared types derive from schemas or documented TypeScript contracts.
- Domain data has one authoritative persistence layer. Do not create parallel stores for the same entity.
- Keep persistence, storage, queues, moderation, model providers, and external integrations behind replaceable TypeScript adapters.
- Use internal TypeScript tools for DocFlow actions. Use MCP only for a genuine external integration boundary, never as an internal bridge between DocFlow modules.
- Do not add Python, FastAPI, LangGraph, Python MCP, or a new framework/provider solely to implement a TypeScript cutover slice.
- Treat `docflow-backend`, `docflow-chat-gateway`, and `docflow-mcp-server` as temporary legacy references. Remove or migrate them only after a separate approved cutover has equivalent behavior, focused regression coverage, and working deployment configuration.
- Server-side code must enforce authentication, authorization, confirmation, audit, and output filtering independently of model output.
- Never use protected attributes in matching, ranking, or hiring/refusal decisions.

## Specialist Boundaries

Use only the specialist needed for the current decision:

- `DocFlow Orchestrator`: coordinate non-trivial work and produce explicit handoffs; it does not silently approve scope or expand authority.
- `DocFlow Product Planner`: convert approved requirements into a roadmap-aligned, testable slice; it does not change priority or accept sensitive outcomes.
- `DocFlow Architect`: compare and recommend cross-module architecture; it is read-only and does not approve a migration or edit implementation.
- `DocFlow Trust & Safety`: threat-model PII, secrets, tenancy, authorization, protected attributes, integrations, and irreversible actions; confirmed blockers cannot be overridden by delegation.
- `Vercel AI SDK`: identify installed and verified SDK APIs and review AI contracts; it does not edit or execute the runtime.
- `DocFlow Implementer`: make one approved, reversible implementation slice within explicitly listed files and acceptance criteria; it uses editor diagnostics and does not run terminal commands.
- `DocFlow Reviewer`: independently evaluate findings and revalidation; it may not silently repair or broaden the change.

Relevant skills:

- [DocFlow orchestration](./skills/docflow-agent-orchestration/SKILL.md)
- [Product slice](./skills/docflow-product-slice/SKILL.md)
- [Architecture decision](./skills/docflow-architecture-decision/SKILL.md)
- [TypeScript implementation](./skills/docflow-typescript-implementation/SKILL.md)
- [Trust and threat model](./skills/docflow-threat-model/SKILL.md)
- [Change review](./skills/docflow-change-review/SKILL.md)
- [Vercel AI SDK](./skills/docflow-ai-sdk/SKILL.md)
- [Web interface review](./skills/web-design-guidelines/SKILL.md)

## Anchor-First Method

Start from the nearest concrete anchor: a specification section, roadmap phase, failing behavior, owning module, public contract, schema, or neighboring test.

Before editing, state locally:

1. the observed behavior or decision to be made;
2. the one falsifiable local hypothesis;
3. the controlling code or contract; and
4. the cheapest discriminating check that could disprove the hypothesis.

Make the smallest coherent reversible slice that tests the hypothesis. Inspect diagnostics immediately after the first substantive edit. Repair a local defect before widening scope. Do not continue broad exploration after the nearest controlling path is known.

## Handoff Contract

A delegated task must include:

- objective and desired behavior;
- roadmap/specification context;
- current evidence or owning code path;
- allowed files or modules;
- explicit exclusions;
- constraints and acceptance criteria;
- required specialist decisions and approvals;
- the cheapest discriminating check;
- validation boundary and exact pending commands; and
- stop conditions and escalation path.

If required behavior, scope, authority, or acceptance is ambiguous, stop and return the minimum decision question. Do not infer product, legal, architecture, or security approval.

## Change And Security Boundaries

- Preserve unrelated user changes and existing behavior.
- Do not refactor unrelated modules or rename public contracts without an approved slice.
- Do not add dependencies, database providers, model providers, queues, storage providers, public protocols, or frameworks unless the handoff explicitly requires and approves them.
- Treat credentials, tokens, OAuth secrets, private keys, PII, and protected attributes as sensitive. They must not enter browser code, prompts, model context, logs, tool results, telemetry, audit payloads, or persisted records unless a documented approved purpose and control are present.
- AI tool mutations affecting deletion, hiring/refusal outcomes, PII, credentials, tenant access, or irreversible actions require independent server-side confirmation and audit.
- AI-generated answers and tool arguments are untrusted. Trusted repositories and services ground responses; authorization and validation remain server-side.
- Handle loading, empty, error, cancellation, timeout, abort, denied access, and partial-failure states relevant to the slice.
- Add or update the smallest focused tests that cover changed behavior and acceptance criteria.

## Stop And Severity Conditions

Stop without broadening scope when:

- the handoff has no allowed files or acceptance criteria;
- another module or public contract becomes necessary;
- PII, secrets, tenancy, protected attributes, ranking, hiring, refusal, or irreversible deletion requires a missing Trust & Safety decision;
- a database, provider, queue, storage provider, framework, protocol, migration, or public API change lacks approval;
- architecture and product authority conflict;
- a destructive operation or external side effect lacks authorization;
- evidence is insufficient to distinguish prototype, partial, implemented, or pending behavior.

For review findings use: Critical for cross-tenant access, secret exposure, data loss, irreversible unsafe action, or production-blocking behavior; High for likely security, correctness, persistence, or contract failure in a main workflow; Medium for narrower real regressions or incomplete safety paths; Low for limited maintainability or UX impact.

## Validation And Honesty

Use the narrowest executable check that falsifies the current hypothesis, then broaden only for shared contracts, persistence, authentication, AI tools, or cross-module changes.

Common commands from `docflow-next`:

- `npm run typecheck`
- `npm test`
- `npm run build`
- `npm run test:e2e`

A result is valid only with executed evidence. Report exact commands, exit status, and concise outcomes where execution occurred. Missing, unrun, or editor-only validation is a residual gap, never a passing test claim. Do not expose internal chain of thought or hidden reasoning; report conclusions, evidence, assumptions, risks, and decisions only.

## Documentation And Roadmap

Update the roadmap only when a task explicitly authorizes documentation and the implementation changes phase status, architecture, sequencing, or acceptance criteria. Update relevant specifications or runtime documentation only for approved contract or setup changes. Never mark a phase complete based only on UI scaffolding, mocks, or route stubs. Distinguish prototype, partial, implemented, and pending behavior explicitly.
