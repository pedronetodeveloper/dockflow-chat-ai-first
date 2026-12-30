---
name: docflow-product-slice
description: "Translate DocFlow product requests into roadmap-aligned implementation slices with BDD acceptance criteria, readiness classification, dependencies, risks, and explicit out-of-scope boundaries. Use for feature planning, roadmap alignment, specification conflicts, or readiness assessment."
argument-hint: "Describe the product need or roadmap phase"
---

# DocFlow Product Slice

Use this skill before implementing a non-trivial feature or changing product behavior. The result is a bounded, testable slice, not a silent roadmap interpretation.

## Sources

- [Ecosystem specification](../../../ESPECIFICACAO_ECOSSISTEMA_INTELIGENTE.md)
- [Talent integrations](../../../INTEGRACOES_BASE_TALENTOS.md)
- [Roadmap](../../../ROADMAP_ECOSSISTEMA_INTELIGENTE.md)
- [Product slice template](./assets/product-slice-template.md)
- [Source references](./references/sources.md)

## Authority

- The human maintainer decides scope, priority, and acceptance.
- The roadmap and specification are baselines, not proof of implementation.
- Do not mark a capability complete when only UI, mocks, fixed data, in-memory routes, partial tests, or unexecuted checks exist.
- Do not silently resolve conflicts or broaden the roadmap phase.
- Architecture, security, PII, legal/LGPD, and protected-attribute decisions need their specialist or explicit human authority.

## Workflow

### 1. Ground the request

Read the relevant ecosystem, integration, and roadmap sections. Identify the user or operator, affected domain, nearest flow, owning code, public contract, and neighboring tests.

### 2. Separate fact, inference, and assumption

- **Fact:** direct repository or executed evidence.
- **Inference:** a proposed interpretation, tied to named evidence.
- **Assumption:** unresolved information that could change scope or acceptance.
- **Decision needed:** the smallest human or specialist choice that can unblock work.

### 3. Classify current state

- **Implemented:** authoritative runtime behavior and evidence exist.
- **Partial:** real behavior exists but acceptance, persistence, authorization, or safety evidence remains incomplete.
- **Prototype:** UI or demo behavior depends on fixed data, mocks, or memory.
- **Pending:** no functional implementation exists.

A current-state table must include one concrete evidence item per capability.

### 4. Form a slice hypothesis

State:

- current behavior or gap;
- falsifiable hypothesis;
- controlling flow or contract;
- cheapest discriminating check.

Example: `Hypothesis: the import UI is considered complete although rows are still stored in memory. Check: trace the submit handler to the persistence adapter and inspect one integration test.`

### 5. Build the minimum slice

Include only behavior and controls needed for an observable outcome. Preserve a single source of truth, existing Next.js/TypeScript patterns, and server-side authorization.

### 6. Write acceptance criteria

Use observable Given/When/Then cases. Include relevant happy path, denied access, invalid input, timeout, cancellation, duplicate request, partial failure, and sensitive confirmation states.

### 7. Map dependencies and decisions

Identify product, roadmap/specification, architecture, persistence, Zod contracts, AI tools, PII/secrets, tenant isolation, LGPD, protected attributes, UX, and human approvals.

### 8. Prepare delegated outputs

Use [Product Slice](./assets/product-slice-template.md) for the slice, then create the implementation and human-validation handoffs. Include exact allowed files and commands that a human or execution-capable role should run.

## Conflict Rule

When a request conflicts with a specification or roadmap:

1. Stop normal slicing.
2. Quote the exact repository requirements that conflict.
3. Describe product, data, security, dependency, and UX impact.
4. List alternatives as candidates, not settled decisions.
5. Ask for the minimum human decision needed.

Never reinterpret the specification to fit an implementation shortcut.

## Readiness Gates

A slice is not acceptance-ready when it relies on:

- fixed demo data presented as integrated data;
- a route that only mutates memory;
- UI without controlling server behavior;
- AI output without grounded tool/repository evidence;
- mutation without required authorization, confirmation, audit, or recoverability;
- PII, credentials, protected attributes, or secrets entering prompts, logs, browser code, or audit payloads;
- tests that were named but not executed.

## Stop Conditions

Stop and return for human decision when:

- roadmap priority or specification behavior conflicts;
- the requested change affects protected attributes, ranking, hiring/refusal, PII, secrets, tenancy, or irreversible deletion;
- persistence, provider, public contract, migration, or architecture scope lacks approval;
- implementation would require out-of-scope files or dependencies;
- the minimum slice cannot be acceptance-tested with observable behavior.

## Output Format

- **Objective:** user/operator and problem.
- **Roadmap Context:** phase, priority, evidence, and assumptions.
- **Current State:** Implemented / Partial / Prototype / Pending with evidence.
- **Hypothesis:** falsifiable statement and discriminating check.
- **Minimum Slice:** ordered behavior and safety controls.
- **Acceptance Criteria:** Given/When/Then cases.
- **Decisions:** required Product, Architecture, Trust & Safety, or human approvals.
- **Out of Scope:** explicit exclusions.
- **Implementation Handoff:** allowed files, test, and stop conditions.
- **Validation Pending:** exact human or execution-role commands.
- **Risks/Rollback:** failure, recovery, and residual risk.

## Output Slice Example

```text
Objective: let a recruiter retry a completed CSV import.
Current State: Prototype - the UI calls an in-memory route; no persistence evidence exists.
Hypothesis: the route can rerun because it keys no stored import run.
Discriminating check: inspect the route and ImportService neighboring tests.
Minimum Slice: one persisted retry endpoint, authorization check, duplicate guard, and one UI retry state.
Acceptance: Given an authorized operator with a failed import, When retry is requested, Then one new run starts once and duplicate attempts return the existing run.
Out of Scope: new queue provider, OAuth, and deduplication enhancements.
Validation Pending: human runs the focused import test, npm run typecheck, and the named Playwright case.
```

## Validation Honesty

Report whether evidence was observed or merely requested. Never mark a phase complete or a test passing without actual executed evidence. Keep unresolved assumptions visible; do not hide them in acceptance language.

Do not expose chain of thought or hidden reasoning. Report repository conclusions and decisions only.
