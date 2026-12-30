---
name: docflow-architecture-decision
description: "Produce a lightweight ADR for cross-module DocFlow decisions, including TypeScript cutover, persistence boundaries, shared Zod contracts, provider adapters, migration order, validation, and rollback. Use for architecture choices or roadmap-impacting technical tradeoffs."
argument-hint: "State the architectural decision or conflict"
---

# DocFlow Architecture Decision

Use this skill for cross-module or roadmap-sensitive architecture. Recommend and document; do not approve or implement the decision unless separately authorized.

## Sources

- [Ecosystem specification](../../../ESPECIFICACAO_ECOSSISTEMA_INTELIGENTE.md)
- [Talent integrations](../../../INTEGRACOES_BASE_TALENTOS.md)
- [Roadmap](../../../ROADMAP_ECOSSISTEMA_INTELIGENTE.md)
- [ADR template](./assets/adr-template.md)
- [Official and source references](./references/sources.md)

## Authority

- The human maintainer approves architecture, provider, protocol, public API, persisted contract, and roadmap changes.
- Keep `docflow-next` as the target runtime unless an approved ADR changes it.
- Treat legacy Python services as parity references, not extension points.
- Do not invent production capability from prototype or in-memory behavior.
- A breaking public API or persisted-data contract is a stop condition, not an implementation detail.

## Workflow

### 1. Frame the decision

Write one sentence naming the question and why it is necessary now.

### 2. Establish context and evidence

Map current behavior, owning modules, browser/server boundaries, route handlers, services, persistence, AI tools, provider adapters, relevant tests, and data/source-of-truth ownership.

### 3. Separate conclusions

Label repository facts, architectural assumptions, measured constraints, and human decisions. Do not cite intent or documentation structure as runtime evidence.

### 4. Compare alternatives

Generate only materially different options. Evaluate:

- source-of-truth ownership;
- Next.js/TypeScript fit and installed dependencies;
- Zod/public contract compatibility;
- migration and rollback cost;
- security, LGPD, tenancy, PII, secrets, protected attributes, and audit;
- local/deployment operability;
- AI SDK/MCP boundary;
- observability, concurrency, retry, idempotency, and validation cost.

### 5. Form a falsifiable hypothesis

State the smallest architectural proof and discriminating check.

Example: `Hypothesis: an adapter boundary prevents the route from depending directly on MongoDB. Check: the route imports a domain repository interface and the focused test supplies a memory implementation.`

### 6. Recommend reversibly

Recommend the smallest option that resolves the controlling constraint and preserves a rollback path. State confidence and unknowns.

### 7. Sequence implementation

Produce ordered slices with allowed files, explicit exclusions, acceptance, static checks, and broad human-run validation gates. Do not include a patch unless the approved task also delegates implementation.

### 8. Return the ADR decision record

Use [ADR template](./assets/adr-template.md). The status remains `Proposed` until a human decision is recorded.

## Cutover Rules

- Internal DocFlow tools are TypeScript functions sharing authenticated backend services with route handlers.
- MCP is for genuine external integrations unless a separate approved handoff says otherwise.
- Database, storage, queue, moderation, and model providers stay behind replaceable adapters.
- Shared domain contracts derive from validated Zod schemas or documented established contracts.
- Fallback behavior must be explicit and temporary; never silently split sources of truth.
- Legacy removals require separate approved cutover phases, parity evidence, focused regression coverage, and working deployment configuration.

## Decision Format

- **Decision:** proposed recommendation.
- **Status:** Proposed / Approved / Rejected / Superseded.
- **Evidence:** repository facts and test/diagnostic evidence.
- **Assumptions:** unresolved claims that affect the option.
- **Consequences:** product, security/LGPD, data, operations, tests, roadmap, and rollback.
- **Approvals Required:** named architecture, product, or Trust & Safety decisions.

## ADR Output Example

```text
Decision: use a TypeScript repository adapter behind REST import routes.
Status: Proposed
Hypothesis: routes can change persistence without modifying domain validation.
Discriminating check: a focused service test proves the route depends only on the adapter interface.
Recommendation: the adapter option, because it has one source of truth and a bounded rollback.
Approval Required: human approval for the Mongo persistence contract and migration scope.
Out of Scope: queue migration, OAuth, and deduplicated retry behavior.
Validation Pending: npm run typecheck and the focused import test selected by the implementation handoff.
```

## Stop Conditions

Pause for a human decision when:

- the target runtime or legacy cutover sequence is in dispute;
- a provider, database, queue, storage provider, protocol, public API, Zod schema, or persisted contract changes;
- trust boundaries, PII, secrets, tenancy, protected attributes, ranking, or irreversible actions lack a Trust & Safety decision;
- a fallback could create parallel or silently divergent domain state;
- the architecture would require files or migrations outside the approved handoff.

## Validation Honesty

Do not claim that a proof or migration succeeded without executed evidence. Return `pending` or `not executed` for checks left to a human or execution-capable role.

Do not expose chain of thought or hidden reasoning. Report conclusions, evidence, assumptions, risks, and approvals only.
