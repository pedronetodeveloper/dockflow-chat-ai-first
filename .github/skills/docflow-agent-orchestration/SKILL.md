---
name: docflow-agent-orchestration
description: "Coordinate DocFlow Product, Architecture, Trust & Safety, AI SDK, Implementation, and Review agents with explicit handoffs, security vetoes, roadmap priority, and human arbitration. Use for non-trivial or cross-module work requiring multiple specialists."
argument-hint: "Describe the task and desired outcome"
---

# DocFlow Agent Orchestration

Coordinate only the specialists needed to complete a bounded DocFlow slice. Keep delegations reversible, evidence-based, and independent of model confidence.

## Sources

- [Ecosystem specification](../../../ESPECIFICACAO_ECOSSISTEMA_INTELIGENTE.md)
- [Talent integrations](../../../INTEGRACOES_BASE_TALENTOS.md)
- [Roadmap](../../../ROADMAP_ECOSSISTEMA_INTELIGENTE.md)
- [Agent handoff template](./assets/handoff-template.md)
- [Orchestrator references](./references/sources.md)

## Authority

- The human maintainer owns scope, priority, architecture direction, destructive actions, and acceptance.
- Product determines a roadmap-aligned slice, not whether runtime behavior exists.
- Architecture recommends boundaries and migration order; it does not approve a migration or silently change the roadmap.
- Trust & Safety can block PII, secret, tenancy, protected-attribute, ranking, hiring/refusal, irreversible, or unapproved integration work.
- Implementation edits only explicitly listed files and does not run terminal commands.
- Review reports findings and does not repair or broaden the change.
- The execution-capable role or human maintainer reports only commands actually run.

## Routing

1. Route behavior, acceptance, or roadmap ambiguity to **Product**.
2. Route ownership, persistence, provider, Zod, public-contract, or migration ambiguity to **Architecture**.
3. Route auth, tenancy, PII, secrets, protected attributes, ranking, AI mutations, deletion, export, or integrations to **Trust & Safety** before implementation.
4. Route installed AI SDK API/version questions to **AI SDK**; do not treat recommendations as runtime validation.
5. Route explicit, reversible implementation slices to **TypeScript Implementation**.
6. Route substantive or sensitive changes to **Change Review** after implementation.

## Workflow Phases

### 1. Establish evidence

Read the relevant repository specifications, roadmap phases, owning module, public contract, and neighboring tests. Separate:

- **Observed fact:** produced by code, schema, configuration, test output, or repository evidence.
- **Inference:** a reasonable interpretation that must identify its evidence.
- **Assumption:** an unresolved belief that must be escalated or bounded.
- **Decision:** human approval or specialist recommendation that changes scope or authority.

Do not describe prototype or in-memory behavior as implemented.

### 2. Frame the local problem

State:

- the observed behavior or decision;
- one falsifiable hypothesis;
- the owning code, contract, or data path;
- the cheapest discriminating check;
- one small reversible slice that could test it.

Example: `Hypothesis: the route rejects an allowed tenant because authorization reads a body field. Check: inspect the route and one existing isolation test; expected evidence is an authorization helper reading trusted server context.`

### 3. Delegate safely

Create one handoff per specialist phase. Include objective, desired behavior, evidence, allowed files/modules, exclusions, required decisions, acceptance criteria, validation boundary, and escalation triggers.

Use [Agent Handoff](./assets/handoff-template.md). Do not start implementation with missing scope or acceptance.

### 4. Sequence work

For non-sensitive features: Product -> Architecture only if needed -> Implementation -> Review.
For sensitive, cross-module, or AI-tool work: Product -> Trust & Safety -> Architecture/AI SDK as needed -> Implementation -> Review.
Do not run implementation and review concurrently on the same unverified assumptions.

### 5. Validate and synthesize

After a substantive edit, the touched specialist rechecks the same slice with the narrowest available diagnostics or human-run command. If evidence changes the hypothesis, return to the nearest owning abstraction instead of broadening scope.

Synthesize:

- implemented behavior;
- unresolved assumptions;
- validation executed and not executed;
- specialist decisions;
- required human decisions;
- remaining risks and rollback.

## Arbitration

- Trust & Safety blockers cannot be overridden by delegation or schedule pressure.
- A blocker is cleared only by an evidenced mitigation or a documented human exception with scope, approver, compensating controls, expiry, and remediation.
- The roadmap controls sequencing after human approval, never as a substitute for acceptance evidence.
- Architecture and AI SDK recommendations do not silently alter public APIs, schemas, providers, or persisted contracts.
- Conflicts between product, security, architecture, and evidence return to the human maintainer with alternatives, not inferred resolution.

## Handoff Contract

Every delegation must contain:

- objective and desired behavior;
- factual evidence and owning code path;
- roadmap/specification context;
- allowed files/modules and edit execution boundaries;
- explicit exclusions;
- required specialist decisions and approvals;
- one falsifiable hypothesis and discriminating check;
- acceptance criteria;
- static and human validation boundaries;
- exact pending commands where known;
- stop conditions and escalation path;
- expected return format.

## Severity Format

Use findings only when review is involved:

- **Critical:** cross-tenant access, secret exposure, data loss, irreversible unsafe action, or production-blocking behavior.
- **High:** likely security, correctness, persistence, or contract failure in a main workflow.
- **Medium:** narrower real regression or incomplete safety path.
- **Low:** limited maintainability or UX impact.

## Stop Conditions

Pause and return control to the human maintainer when:

- product, specification, roadmap, or acceptance requirements conflict;
- a new provider, database, queue, storage provider, framework, protocol, public API, or Zod/persisted contract is proposed without approval;
- PII, secrets, credentials, tenancy, protected attributes, ranking, hiring/refusal, or irreversible deletion lack a Trust & Safety decision;
- work requires files, dependencies, or migrations outside the approved scope;
- a destructive action or external side effect lacks authorization;
- runtime validation is necessary but no authorized execution role exists;
- evidence cannot distinguish prototype, partial, implemented, or pending behavior.

## Output Example

```text
Implemented: coordinated a route-only implementation slice.
Active handoff: DocFlow TypeScript Implementation
Hypothesis: authorization reads untrusted route input.
Discriminating check: isolated route test plus server-context helper review.
Assumption: Redis is configured; not evidenced in unit environment.
Validation: editor diagnostics pending implementation; human runs npm run typecheck.
Human decision: approve the changed public contract before implementation.
Stop: no handoff for the new data field.
```

## Validation Honesty

Never claim that tests, builds, migrations, or deployments passed unless they were actually executed and reported by an authorized role. State `pending`, `not executed`, or `evidence unavailable` without inference.

Do not expose private chain-of-thought or hidden reasoning. Report conclusions, evidence, assumptions, risks, decisions, and execution status only.
