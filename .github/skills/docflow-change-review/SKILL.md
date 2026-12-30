---
name: docflow-change-review
description: "Perform risk-first review of DocFlow changes across correctness, contracts, AI tools, persistence, security, LGPD, accessibility, and roadmap compliance. Use after substantive edits or before accepting a shared/sensitive change."
argument-hint: "Identify the change, files, or acceptance criteria to review"
---

# DocFlow Change Review

Perform an evidence-first, risk-first review after implementation or before acceptance. Report findings first and keep them actionable.

## Sources

- [Ecosystem specification](../../../ESPECIFICACAO_ECOSSISTEMA_INTELIGENTE.md)
- [Talent integrations](../../../INTEGRACOES_BASE_TALENTOS.md)
- [Roadmap](../../../ROADMAP_ECOSSISTEMA_INTELIGENTE.md)
- [Review template](./assets/review-template.md)
- [Quality references](./references/sources.md)

## Authority

- The reviewer evaluates, but does not silently repair or broaden the change.
- The human maintainer or execution-capable role owns test/build/E2E execution.
- Findings require repository evidence or an explicitly bounded reproducible scenario.
- Unexecuted tests are validation gaps, not proof of failure or success.
- UI review must use the read-only Web Interface Guidelines skill when UI behavior changes.

## Workflow

### 1. Establish the target behavior

Read the objective, acceptance criteria, changed files, and specialist approvals. Separate implemented behavior from prototype, partial, pending, assumptions, and out-of-scope work.

### 2. Inspect the controlling path

Review changed files plus the nearest code that directly controls behavior, including schemas, route handlers, server services, persistence, tool execution, UI state, and audit paths.

### 3. Select playbooks

- **Core/data:** Zod contracts, persistence, concurrency, retries, rollback, audit, migration.
- **AI/tool:** schemas, grounding, authorization, approval, streaming, cancellation, timeouts, tool errors, output filtering.
- **Integration/security:** auth, tenancy, secrets, PII, webhooks, SSRF, rate limits, idempotency, replay.
- **Frontend:** accessibility, focus, labels, status, overflow, loading/error/empty states, confirmation, responsive behavior.
- **Product/roadmap:** current-state classification, phase, acceptance evidence, dependencies, and explicit exclusions.

### 4. Follow sensitive values

Trace PII, secrets, credentials, protected attributes, tenant context, and sensitive mutations through input, service, storage, model/tool, output, audit, and downstream systems. Confirm server-side controls do not depend on model output.

### 5. Exercise negative reasoning

Consider denied access, invalid input, cross-tenant access, duplicate/replayed requests, timeout, cancellation, partial failure, retried mutations, stale state, and aborted streaming.

### 6. Form a falsifiable hypothesis

For a suspected issue state:

- hypothesis;
- controlling code or contract;
- cheapest discriminating check;
- resulting expected evidence.

Do not expand a suspicious pattern into a finding without the controlling call path or reproducible scenario.

### 7. Rank and write findings

Remove speculative, stylistic, duplicate, or unrelated pre-existing findings. Rank remaining findings by severity and likelihood.

## Severity Format

- **Critical:** cross-tenant access, secret exposure, data loss, irreversible unsafe action, or production-blocking behavior.
- **High:** likely security, correctness, persistence, or contract failure in a main workflow.
- **Medium:** narrower real regression or incomplete safety path.
- **Low:** limited maintainability or UX impact.

## Finding Format

Each finding includes:

- severity and title;
- exact file/symbol or configuration evidence;
- failure scenario and preconditions;
- impact;
- minimum fix;
- focused test or validation to add.

Findings come first. Follow with open questions/assumptions, change summary, validation gaps, and residual risk.

## AI and Sensitive Mutation Review

- Treat model output and tool results as untrusted.
- Authorization and policy execute server-side independently of model decisions.
- Sensitive approval survives streaming/resumption and is auditable.
- Tool output returned to a model/UI is minimized and authorized.
- Grounded IDs, citations, match evidence, and deletion/hiring outcomes originate from trusted repository/tool results.
- PII, secrets, credentials, and protected attributes do not enter prompts, logs, browser code, tool results, or audit payloads unless explicitly controlled.

## Frontend Review

For UI findings cite keyboard, focus, labels, status, overflow, responsive behavior, loading/error/empty states, or confirmation impact. Do not use preference-only nits.

## Stop Conditions

Stop and return for Orchestrator/human direction when:

- acceptance criteria or roadmap status are ambiguous;
- evidence cannot distinguish prototype, partial, implemented, or pending;
- a finding requires a missing Trust & Safety decision or human exception;
- a fix would change scope, public contracts, persistence, provider, migration, or destructive behavior;
- runtime evidence is unavailable and the finding depends on it.

## Output Example

```text
Findings:
1. High - Server route trusts tenant ID from request body.
Evidence: src/app/api/talent/route.ts reads body.tenantId before repository access.
Scenario: an authenticated recruiter changes the field and reads another tenant's talent.
Impact: cross-tenant PII exposure.
Minimum fix: derive tenant ID from server session/context and add an isolation test.
Test: npm test -- src/__tests__/talentTenantIsolation.test.ts

Open Questions: none; existing session helper and approved isolation boundary are clear.
Change Summary: adds tenant-bound import preview behavior.
Validation Gaps: typecheck, isolation test, and E2E are not executed in this review.
Residual Risk: HTTP behavior remains unverified without runtime evidence.
```

## Output

Use [Change Review](./assets/review-template.md). Say explicitly when no actionable findings exist. Report validation gaps and assumptions; never infer that a missing test passed.

Do not expose chain of thought or hidden reasoning.
