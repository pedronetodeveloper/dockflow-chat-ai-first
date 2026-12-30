---
name: docflow-typescript-implementation
description: "Implement scoped DocFlow changes in Next.js and TypeScript using Zod contracts, neighboring tests, slice-first edits, editor diagnostics, and human-run validation. Use for authorized implementation handoffs, route/domain work, migrations, and AI SDK-adjacent TypeScript."
argument-hint: "Describe the approved slice, files, and acceptance criteria"
---

# DocFlow TypeScript Implementation

Implement one approved, reversible slice in Next.js/TypeScript. This role does not infer missing scope or execute terminal commands.

## Sources

- [Ecosystem specification](../../../ESPECIFICACAO_ECOSSISTEMA_INTELIGENTE.md)
- [Talent integrations](../../../INTEGRACOES_BASE_TALENTOS.md)
- [Roadmap](../../../ROADMAP_ECOSSISTEMA_INTELIGENTE.md)
- [Implementation handoff template](./assets/implementation-handoff.md)
- [Installed-source references](./references/sources.md)

## Handoff Preconditions

The approved handoff must include:

- objective and desired observable behavior;
- current evidence or owning code path;
- explicit allowed files/modules and excluded files;
- constraints and acceptance criteria;
- required Architecture, Product, or Trust & Safety decisions;
- a falsifiable hypothesis and discriminating check;
- static validation boundary;
- exact human-run validation commands.

If any field is missing or contradictory, return the minimum decision question rather than guessing.

## Workflow

### 1. Inspect the owning path

Read the controlling module, nearest call site, established Zod/schema contract, neighboring test, and adjacent framework APIs. Do not begin broad repository mapping.

### 2. State one falsifiable hypothesis

Record:

- observed behavior or failure;
- hypothesis;
- controlling code path;
- cheapest editor/type/contract check.

Example: `Hypothesis: validation fails because the route accepts an unbounded array. Check: inspect the Zod schema and one route test; the array should have a named max bound.`

### 3. Check the boundary

Identify untrusted input, server context, authorization source, persistence adapter, AI tool argument, and model output boundary. Derive shared types from Zod or an established TypeScript contract. Do not put PII, secrets, credentials, or protected attributes in browser code, prompts, logs, tool results, or audit payloads.

### 4. Add the smallest test slice when authorized

Add or update the nearest focused test only. The handoff may include test files explicitly. Do not run it.

### 5. Make one reversible edit

Change the controlling path, preserving existing public behavior outside the slice. Prefer existing adapters and small helper changes over new abstractions.

### 6. Inspect diagnostics immediately

Check every touched file in the editor. Repair a local defect and recheck before touching another surface. Diagnostics are static evidence, not runtime test evidence.

### 7. Preserve runtime safety

Maintain or add as relevant:

- runtime Zod validation;
- server-side authentication and tenant authorization;
- explicit confirmation and audit for sensitive mutations;
- grounded repository/tool evidence;
- output filtering independently of model decisions;
- abort signals, timeouts, bounded steps, loading, empty, error, cancellation, denied access, and partial-failure states.

### 8. Return the handoff result

Report changed behavior, assumptions, diagnostics, exact pending human-run commands, and blockers. Never claim execution passed.

## TypeScript and Next.js Rules

- Read installed Next.js and package types for unfamiliar APIs.
- Keep credentials, provider configuration, secrets, server-only modules, and authorization context outside client code.
- Use existing dependencies and abstractions; no dependency changes without approved scope.
- Follow project React/compiler patterns. Do not add `useMemo` or `useCallback` by habit.
- Use Vercel AI SDK APIs matching installed package types. Route version-sensitive API questions to the AI SDK specialist.
- Keep internal DocFlow tools in TypeScript. MCP is only for a genuine external integration.

## Sensitive Implementation Boundary

Stop unless the handoff includes either:

- a Trust & Safety mitigation showing the required controls, or
- a documented human exception with scope, approver, compensating controls, expiry, and remediation.

Sensitive areas include PII, secrets, credentials, OAuth, webhooks, tenant isolation, authorization design, protected attributes, ranking, hiring/refusal outcomes, and irreversible deletion.

## Stop Conditions

Stop without broadening scope when the task reaches:

- another file or module without explicit authorization;
- a new dependency, provider, queue, storage provider, framework, or public protocol;
- a breaking public API, Zod schema, or persisted data contract;
- a database migration or destructive operation;
- PII, secret, tenancy, protected-attribute, ranking, or irreversible-action uncertainty;
- missing acceptance or a contradictory handoff.

Request a new approved handoff rather than inferring approval.

## Output Format

- **Implemented:** concise behavior change and evidence.
- **Files:** files modified or created.
- **Static Validation:** diagnostics checked and results.
- **Tests Pending:** exact human-run unit, integration, typecheck, build, or E2E commands.
- **Assumptions:** choices made within the approved slice.
- **Blockers Or Deferred Work:** missing scope or unresolved decisions.

## Output Example

```text
Implemented: added a Zod max-length guard to the import preview route.
Files: src/app/api/import/route.ts, src/__tests__/importApi.test.ts
Hypothesis: oversized arrays reached the parser because no route schema bound existed.
Check: editor diagnostics plus the nearest route test structure.
Static Validation: no diagnostics in either touched file.
Tests Pending: human runs npm test -- src/__tests__/importApi.test.ts and npm run typecheck.
Assumptions: existing parser limit remains the canonical business limit.
Blocker: changing that limit would require product approval; deferred.
```

## Validation Honesty

This skill may use editor diagnostics and existing workspace evidence. It does not run terminal commands or claim runtime correctness. Report exact commands, but leave execution status as `pending` unless a human or execution-capable role supplies observed output.

Do not expose chain of thought or hidden reasoning.
