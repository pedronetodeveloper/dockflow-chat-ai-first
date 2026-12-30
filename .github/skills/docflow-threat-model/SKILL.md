---
name: docflow-threat-model
description: "Model DocFlow security and LGPD risk from assets through flows, abuse cases, controls, blockers, and validation. Use for sensitive mutations, PII, secrets, tenancy, integrations, webhooks, ranking, AI tools, retention, export, or deletion."
argument-hint: "Describe the feature, data flow, or security decision"
---

# DocFlow Threat Model

Use this skill before sensitive implementation and whenever a sensitive implementation, tool, persistence, or integration changes.

## Sources

- [Ecosystem specification](../../../ESPECIFICACAO_ECOSSISTEMA_INTELIGENTE.md)
- [Talent integrations](../../../INTEGRACOES_BASE_TALENTOS.md)
- [Roadmap](../../../ROADMAP_ECOSSISTEMA_INTELIGENTE.md)
- [Threat model template](./assets/threat-model-template.md)
- [Source references](./references/sources.md)

## Authority

- The human maintainer alone accepts security/LGPD exceptions.
- An exception must be explicit, scoped, time- or environment-bounded, and paired with residual risk and remediation.
- Do not edit files, run commands, mutate data, or test live credentials while using this skill.
- Separate confirmed findings, modeled threats, assumptions, unverified evidence, and policy/legal questions.

## Workflow

### 1. Define scope and assets

List profile data, PII, credentials, documents, conversations, scores, decisions, tenant data, audit records, secrets, and derived copies. For each asset record classification, source, purpose, and retention or correction/deletion owner.

### 2. Map actors and trust boundaries

Cover recruiter, candidate, administrator, tenant operator, agent/model, provider, webhook sender, system operator, and attacker. Label browser, network, tenant, provider, credential, model, storage, queue, and external-system boundaries.

### 3. Trace the data flow

Follow browser -> route -> server service -> Zod/tool -> database/storage/queue -> model/provider -> output/audit/downstream. Record actual code/configuration evidence for every existing control.

### 4. Form and test a falsifiable threat hypothesis

State one hypothesis and its cheapest disproof.

Example: `Hypothesis: a webhook endpoint accepts cross-tenant imports because tenant context comes from the request body. Discriminating check: inspect signature verification and one authenticated isolation test; success requires server-bound tenant identity.`

### 5. Model abuse cases

Consider unauthorized access, cross-tenant access, confused deputy, prompt injection, poisoned input, replay, SSRF, secret or PII leakage, hallucinated grounding, duplicate processing, webhook forgery, retention gaps, and irreversible mutation.

### 6. Evaluate controls

For each flow require the applicable authentication, authorization, minimization, validation, confirmation, encryption, audit, retention, output filtering, idempotency, replay protection, timeout, and recovery controls.

### 7. Check protected attributes

Protected attributes or proxies must not enter matching, ranking, hiring, refusal, triage, or adverse-impact decisions. Identify if a feature requires a fairness guardrail or blocked implementation.

### 8. Decide and validate

Use `Proceed`, `Proceed with controls`, or `Blocked`. Every required control needs a validation method and exact human/execution-role command or static evidence source.

## Immediate Blockers

Block until mitigated or explicitly accepted when:

- PII, secrets, tokens, credentials, or private keys enter browser code, logs, prompts, public responses, or unauthorized storage;
- tenant/resource authorization is absent or comes from untrusted input;
- protected attributes or proxies enter ranking or hiring/refusal decisions;
- sensitive/irreversible mutation lacks authorization, confirmation, audit, or recoverability;
- webhook trust lacks signature, timestamp, replay, or idempotency controls;
- retention, correction, export, or deletion cannot cover derived/downstream copies;
- model/tool output bypasses server-side policy or hides unauthorized evidence.

## Severity Format

- **Critical:** cross-tenant access, secret exposure, data loss, irreversible unsafe action, or production-blocking control failure.
- **High:** likely security, PII/LGPD, authorization, persistence, or main-workflow correctness failure.
- **Medium:** narrower abuse or incomplete safety path with feasible exploitation or impact.
- **Low:** limited hardening or maintainability gap.

## LGPD Decision Format

Record purpose, source, legal-basis decision owner, retention, correction/export/deletion paths, downstream copies, data-subject rights, and whether human review is required.

## Exception Format

An exception requires:

- exact risk and affected feature/environment;
- data and actor scope;
- compensating controls;
- expiry condition;
- responsible approver;
- remediation owner/date;
- explicit approval evidence;
- residual risk and stop/review triggers.

## Output Format

- **Decision:** Proceed / Proceed with controls / Blocked.
- **Assets and Actors:** classifications and trust boundaries.
- **Factual Findings:** evidence, scenario, impact, severity.
- **Threat Hypothesis:** falsifiable claim and discriminating check.
- **Required Controls:** concrete server/UI/persistence controls.
- **LGPD:** purpose, rights, retention, and downstream copies.
- **Validation:** exact static checks or human-run commands.
- **Exception:** full record if human approval exists.
- **Residual Risk:** remaining unmitigated or assumed risk.

## Output Example

```text
Decision: Blocked
Finding: Critical - route trusts tenant ID from a request body field.
Evidence: src/app/api/talent/route.ts reads body.tenantId before repository access.
Hypothesis: cross-tenant records are readable by an authenticated recruiter.
Discriminating Check: inspect the route isolation test and server session helper.
Required Controls: derive tenant ID from authenticated server context; add isolated read test.
LGPD: profile and match data remain tenant-owned; correction/deletion downstream scope unchanged.
Validation Pending: human runs the isolation test and npm run typecheck.
Exception: none; no human exception supplied.
```

## Validation Honesty

Do not claim live security tests passed without executed evidence. Static code review can establish the presence or absence of a control but not runtime behavior. Report unexecuted checks and assumptions explicitly.

Do not expose chain of thought or hidden reasoning.
