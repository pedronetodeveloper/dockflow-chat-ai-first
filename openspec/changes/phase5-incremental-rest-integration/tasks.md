# Tasks — `phase5-incremental-rest-integration`

## Status

- **Code-complete static checkpoint; human runtime acceptance pending:** `2026-12-28`.
- **Roadmap:** Fase 5 — Integracao REST, priority **P1**, dependencies **Fases 1 e 2**.
- **Predecessor evidence:** Fases 1–4 have reusable code; Fase 9 is administratively complete but Phase 5 remains the next canonical phase.
- **Authorization boundary:** On `2026-12-25`, the Human maintainer replied "beleza pode continuar entao" to the required approval text. This accepts the complete [design.md](./design.md) and permits S1-S8 local/fake-transport implementation only. It does not authorize real external egress, DPO acceptance, production acceptance, or a runtime-completion claim.
- **Implementation state:** The `D1`, `D4`, `D5`, and `D6` product-policy portions and all five `D7` implementation-policy defaults were approved on `2026-12-24`. The complete D2/D3/D5/D6 architecture, `DOCFLOW_REST_ALLOWED_ORIGINS` contract, additive public surfaces, and zero-dependency decision were accepted on `2026-12-25`. S0 is accepted. The essential S1-S6 local/fake-transport vertical slice and focused REST test files are present in code, but S1-S8 runtime acceptance remains pending.
- **Trust & Safety verdict:** `PROCEED FOR HUMAN LOCAL/Fake VALIDATION` on `2026-12-28`. No high-severity or blocker finding applies to that scope. No real external test, preview, or sync, no claim of DPO approval, and no production acceptance is authorized.

## Validation Checkpoint — `2026-12-28`

- **Implemented:** S1-S6 code paths are present for contracts, migration, memory transactions, config/credentials/ownership routes, pinned/fake transport, evaluator/preview/confirmation, paginated executor/checkpoint/lifecycle evidence, and Integrations UI.
- **Focused static review:** Focused REST test files cover schemas, memory-store rollback, security, client, evaluator, API, operations, sync, and migration coverage. Editor `get_errors` is clean for the REST slice.
- **Independent verdicts:** Reviewer final verdict is `APPROVE WITH FOLLOW-UPS` for Human local/fake validation. Trust & Safety verdict is `PROCEED FOR HUMAN LOCAL/Fake VALIDATION`; no high-severity or blocker finding applies to that scope.
- **Runtime pending:** No terminal commands, focused tests, typecheck, build, Playwright, Mongo replica-set transaction smoke test, or human runtime scenario were executed. S8 E2E REST coverage and real Mongo transaction/runtime evidence are absent.
- **Production blocked:** External production, DPO acceptance, real provider integration, deployment egress allowlist, and production replica-set evidence remain blocked, unimplemented, and unaccepted. The unrelated `ConfirmHumanModal` TypeScript diagnostics are outside the Phase 5 REST slice.

The acceptance baseline is [requirements.md](./requirements.md). The `D1`–`D7` gates are not optional follow-up notes. D2/D3/D5/D6 are now accepted implementation requirements; DPO acceptance and real-external egress/production acceptance remain separate independent gates.

## Ordered Implementation Checklist

- [x] **S0 — Architecture And Local/Fake-Transport Start Gate (COMPLETE FOR S1-S8)**
  - [x] Record Human approval for `D1` dated `2026-12-24`: bounded, manual, request-scoped synchronous Phase 5 execution; durable worker/queue/SSE/background cancellation remain Phase 7.
  - [x] Record accepted `D2` architecture dated `2026-12-25`: strict `GET` response shape, bounded JSON Pointers, opaque same-origin cursor, ascending source order, exact caps, and no source-provided next URL.
  - [x] Record accepted `D3` architecture dated `2026-12-25`: `rest_checkpoint_v1`, inclusive replay, lease/fencing, page transaction, cap-retained continuation, `failed` cap/deadline status, and idempotent new-run retry.
  - [x] Record Human approval for `D4` dated `2026-12-24`: only `admin` may submit/rotate/revoke plaintext credentials; recruiters may configure nonsecret REST fields and run syncs.
  - [x] Record accepted `D5` architecture dated `2026-12-25`: additive persistence, all-identities-inactive discovery rule, reversible reactivation, migration `005_phase5_incremental_rest`, 12-month non-purge review metadata, and Mongo/memory-stub parity.
  - [x] Record accepted `D6` architecture dated `2026-12-25`: pinned-DNS `node:https`, exact allowlist, validated A/AAAA/CNAME results, no redirects/proxy fallback, replica-set requirement, zero-I/O gates, bounded retry/body controls, and zero new dependencies. These technical controls are implementation requirements.
  - [x] Record the exact `DOCFLOW_REST_ALLOWED_ORIGINS` contract and additive public route/DTO surfaces as accepted architecture; `CredentialPublicSchema` remains unserialized.
  - [x] Record Human-approved `D7` implementation-policy inputs dated `2026-12-24`: exact purpose `sincronizar talentos para recrutamento operacional`; documented candidate consent under LGPD Art. 7 I with a nonblank `consent_reference`; exact operator-supplied provider/system and system/tenant identifiers; explicitly assigned `admin` responsibility; and 12-month reversible-inactive/no-auto-purge behavior.
  - [x] Record the complete-design Human approval dated `2026-12-25` with reply "beleza pode continuar entao". This closes S0 for S1-S8 local/fake-transport implementation and does not mark any implementation task done.
  - [x] Confirm the planned Phase 5 slice still covers all 11 roadmap deliveries and does not change Phase 6/7/8 ownership.

- [ ] **Independent External Production Acceptance Gate (S9; does not block S1-S8 local implementation)**
  - [ ] Obtain DPO production acceptance and immutable evidence for actual legal basis, consent, retention wording, provider/system and tenant metadata, responsible administrator, and deployment evidence.
  - [ ] Approve controlled deployment values for `DOCFLOW_REST_ALLOWED_ORIGINS`, real external egress, and no-proxy operation.
  - [ ] Verify production replica-set behavior with `DOCFLOW_MONGO_TRANSACTIONS=required` and controlled synthetic transport-security evidence with no candidate PII.
  - [ ] Obtain independent Trust & Safety and Reviewer closure before the first real external test, preview, sync, or final production acceptance.

- [ ] **S1 — Strict REST Contracts, Additive Persistence, And Stub Parity (code implemented; runtime validation pending)**
  - [x] Add server-only, strict Zod contracts for REST configuration create/update, redacted public configuration, secret write input, custom headers, filters, pagination, `updated_at`, deletion, timeout/retry/rate limits, page state, cursor checkpoint, preview, confirmation, strict D7 metadata, production-acceptance state, and Sync Run extensions.
  - [x] Add the accepted REST fields directly to the authoritative `integrations` record; do not create a parallel integration store or adjacent aggregate. Preserve the existing `IntegrationPublic` fields used by CSV and current UI.
  - [x] Add the approved per-run/page evidence: `cursor_before`, `cursor_after`/last committed cursor, completed page count, attempt count, deletion count, sanitized error class, and page result. Preserve existing `queued/running/completed/failed/cancelled` status compatibility where possible; REST execution never uses `queued` or `cancelled` and caps finalize as `failed`.
  - [x] Add the accepted external-identity fields for source state/timestamp, inactivity/reactivation, review date, and policy version. Do not alter existing identity uniqueness; represent the 12-month/periodic-review policy without Phase 5 auto-purge, expiry execution, or erasure.
  - [x] Add `005_phase5_incremental_rest` and its matching indexes/backfills in `docflow-next/src/lib/db/mongo.ts`; preserve Phase 1–4 checksums and migration order.
  - [x] Add stub-memory copy-on-write parity in `docflow-next/src/lib/ecosystemStore.ts` for REST config/page/run evidence, strict D7 confirmation metadata, checkpoint/lease state, and rollback on failure.
  - [x] Add schema/index/migration tests to `migrationsAndTransactions.test.ts` and a focused REST migration/index test without destructive rollback fixtures.
  - [x] Keep `IntegrationCreateInputSchema` backward compatible for existing CSV callers and the current `ecosystemApi.test.ts` setup unless an approved additive migration of the request is required.

- [ ] **S2 — Credential, Configuration, Test, And Route Contract Layer (code implemented; runtime validation pending)**
  - [x] Investigate and extend `docflow-next/src/lib/integrations.ts` so REST config is tenant-scoped, source-type validated, and distinct from OAuth/webhook state.
  - [x] Reuse `docflow-next/src/lib/security/credentials.ts` for AES-256-GCM API-key/bearer-token storage, rotate/revoke semantics, AAD, and server-only decryption.
  - [x] Enforce `D4`: only `admin` may submit/rotate/revoke plaintext credentials; recruiters may configure nonsecret fields and run syncs. The route must not bypass existing role checks by calling a broader internal credential method. Viewer and recruiter credential mutations return `403`; cross-tenant objects return uniform `404`.
  - [x] Implement a redacted config read response with credential type/reference/`has_secret` and masked custom-header values only. No plaintext token, envelope, secret header value, ciphertext, or full secret-bearing URL may enter the response.
  - [x] Add the accepted additive REST route topology under the existing integration API family: config, credential/rotate/revoke, ownership, test, mapping, preview, confirm, sync, run/history, pause, and explicit resume. Functions must be server-only and strict-Zod validated.
  - [x] Make the connection test bounded to a sample, use approved filters and the same pinned transport guard and rate/lease gates as sync, and perform zero talent/identity/cursor/Sync Run mutation. It may record only an audited sanitized test summary.
  - [x] Map authentication/configuration, throttling, timeout, source failure, validation, and concurrency errors to stable sanitized codes; never return external response bodies or plaintext request headers.
  - [x] Add fail-closed audit coverage for config/credential-reference change, test outcome, preview creation/invalid confirmation, and pause/resume state without secret metadata.

- [ ] **S3 — SSRF-Safe, Bounded REST HTTP Adapter (code implemented; runtime validation pending)**
  - [x] Create the accepted replaceable server-only pinned `node:https` transport boundary; tests must inject a fake transport rather than call the network. Standard `fetch` is forbidden for Phase 5 REST.
  - [x] Implement the accepted D6 controls: strict `DOCFLOW_REST_ALLOWED_ORIGINS`, exact canonical-origin membership, full A/AAAA/CNAME and encoded/literal IP rejection, validated-address custom lookup pinning, original-host TLS/SNI/certificate verification, no redirects, and no proxy fallback.
  - [x] Reject reserved/hop-by-hop/custom-header hazards and build `Authorization` only from a server-decrypted approved credential. Secret values remain server-only.
  - [x] Apply bounded initial scalar filters and cursor/query parameters without allowing them to override host, path, auth, or pagination controls.
  - [x] Enforce an 8-second request deadline with `AbortController`, a 1 MiB streamed body cap, bounded JSON depth/scalars, approved page/record limits, content-type/encoding checks, and malformed JSON classification.
  - [x] Implement three total attempts only for approved transient `429`, `408`, selected `5xx`, and bounded network classes with full-jitter backoff and capped `Retry-After`. Permanent `4xx`, SSRF, redirect, auth, payload, contract, and safety failures do not retry.
  - [x] Implement the Mongo-CAS active-operation lease/fencing epoch and per-minute limiter shared by test, preview, and sync. `409` and `429` perform zero DNS, TLS, socket, or HTTP I/O.
  - [x] Persist only retry count, elapsed time, status class, and fixed sanitized reason code; no payload/header/secret logging.
  - [x] Add no npm, HTTP, provider, or proxy package. Zero new dependencies is part of the accepted architecture.

- [ ] **S4 — Field Mapping, Safe Sample, And Confirmed First Preview (code implemented; runtime validation pending)**
  - [x] Reuse the existing target allowlist and mapping service rather than duplicating CSV mapping behavior.
  - [x] Extract only the minimal pure record-evaluation/normalization boundary needed from `imports/service.ts`; do not convert REST JSON to fake CSV and do not broaden unrelated import refactors.
  - [x] Reuse `classifyHeaderBlock`, `scanCellForPii`, HTML/control/formula handling, seniority/list normalization, `normalizeExternalId`, and `computeCanonicalContentHash`. Do not call the model-backed `screenTextForInjection` path for REST; implement and test a strictly local detector.
  - [x] Reject PII/protected/prototype-forbidden source headers and quarantine PII/injection-bearing rows with sanitized preview detail. Raw blocked values never reach storage, response, audit, or Sync Item, and the model backend must be unreachable.
  - [x] Stage only the configured bounded REST preview window and expose counts plus safe samples. Mark truncation explicitly; never claim that a bounded Phase 5 preview scanned a large source completely.
  - [x] Reuse the preview-hash confirmation pattern: commit accepts exactly `{ "confirmed": true, "preview_hash": "..." }`. Missing/false/mismatched confirmation or a stale preview writes zero talents.
  - [x] Persist the preview bound to tenant, integration, config/mapping revision hashes, D7 revision, credential binding, origin, first-page window/cursor, and expiry. Any listed drift invalidates it and requires a new preview.
  - [x] Add user-visible actions for unmapped/blocked fields without exposing protected source values.

- [ ] **S5 — Real Incremental Executor And Page-Level Cursor Transactions (code implemented; runtime validation pending)**
  - [x] Replace the fabricated `completed` zero-record `triggerIntegrationSync` path for REST with a real execution service. Preserve an explicit safe error for unsupported non-CSV/non-REST source types; OAuth/webhooks are still Phase 6.
  - [x] At run start, load the redacted-independent server config and decrypt only the approved credential reference. Validate the integration is active, tenant-owned, preview-ready, and not already running.
  - [x] For each page, fetch changed records after the committed cursor, validate the external payload, normalize mapped records, compute canonical hash, and perform tenant-scoped external identity lookup.
  - [x] Use an exact `source_id + source_talent_id` identity and canonical hash decision: create, update, ignored, duplicate/error, or approved reversible deletion. Preserve `shortlisted` and `match_ats` on updates.
  - [x] Make one page the transaction/recovery boundary: talent/identity changes, Sync Item/page evidence, run counters, deletion state, audit requirement, and cursor checkpoint either commit together or not at all.
  - [x] After page 1 commits, persist its cursor before requesting/committing page 2. A page 2 timeout/`429` exhaustion/database failure/audit failure leaves page 1 intact and the cursor at page 1.
  - [x] Make retries idempotent so a replayed unchanged record is `ignored` and cannot insert another talent, identity, or Sync Item.
  - [x] Implement stable `updated_at`/cursor tie handling per accepted D3; never depend on an unordered source response or silently skip equal-boundary values. Retain a non-null continuation token when a page/request cap or deadline finalizes the run as `failed`.
  - [x] Reconcile run counts so each received record is classified once. Extend public run detail only with approved redacted deletion/page/cursor evidence and a fingerprint, never the raw continuation token.
  - [x] On final success update `last_sync_at`/next display metadata from real results and keep REST `next_sync_at` null. On failure, do not fabricate `completed` or update the checkpoint past the last successful page.
  - [x] Implement the accepted D5 semantics: inactive source records leave active talent discovery, process/match history is preserved, a returning source record reactivates in the same page transaction, unknown tombstones are ignored, and the 12-month post-inactivity/consent-withdrawal rule is representable for periodic review. Phase 5 performs no auto-purge, irreversible purge, retention enforcement, or erasure; those actions belong to Phase 11.
  - [x] Keep the current Phase 2 import commit path unchanged unless a small shared helper is extracted and its CSV regression tests remain green.

- [ ] **S6 — REST Integration UI And Run History (code implemented; runtime validation pending)**
  - [x] Update the integration create/edit flow in `docflow-next/src/app/page.tsx` or a focused adjacent component to collect REST base URL, collection, allowed filters, pagination/incremental fields, rate/timeout policy, and strict `D7` metadata: preserve purpose `sincronizar talentos para recrutamento operacional`; require a nonblank `consent_reference` for documented candidate consent under LGPD Art. 7 I; require the operator-supplied external provider/system name plus system/tenant identifier; require explicit `admin` owner/responsible assignment; and expose the 12-month post-inactivity/consent-withdrawal implementation rule as read-only policy rather than an editable purge control. Reject source placeholders at confirmation and never infer source or responsibility from creator/tenant ownership. The UI shall label the external-production acceptance state as blocked until DPO sign-off.
  - [x] Use write-only masked inputs for API key/token and secret header values. Do not populate the form with decrypted values.
  - [x] Add explicit connection-test, field-mapping, bounded sample preview, counts, confirm, and manual sync actions.
  - [x] Reuse `ImportWizardModal.tsx` interaction patterns where applicable, but do not turn the CSV wizard into a REST-specific monolith or claim that asynchronous progress exists.
  - [x] Show loading, empty/no records, invalid URL/config, source auth failure, `429`, timeout, page/partial failure, last committed cursor, retry guidance, completed, paused, and error states without raw external payloads.
  - [x] Allow the user to retry from the authoritative checkpoint; provide no cursor-edit control.
  - [x] Show truthful history and run detail with received/new/updated/ignored/duplicate/deleted/error counts and sanitized page failures.
  - [x] Provide keyboard/ARIA parity, form error association, focus management, and responsive/mobile behavior consistent with the current workspace.
  - [x] Ensure client state and browser network requests contain no plaintext secret returned from server config.

- [ ] **S7 — Focused Unit And API Test Suites (test files present; runtime execution pending)**
  - [x] Add `restIntegrationSecurity.test.ts` for the accepted D6 `node:https` design: strict `DOCFLOW_REST_ALLOWED_ORIGINS`, unsafe schemes/userinfo/hosts/literals/private or rebinding DNS/redirects, pinning with original Host/SNI/certificate host, dangerous headers, secret-free outputs, local-only PII/protected/injection rejection, model-backend unreachability, and zero I/O for invalid/`409`/`429` cases.
  - [x] Add `restIntegrationClient.test.ts` for filter propagation, two-page pagination, looping/unsafe tokens, timeout abort, `429` + bounded `Retry-After`, retry exhaustion, full-jitter bounds, body/page limits, and zero-I/O rate/concurrency conflict.
  - [x] Add `restIntegrationSync.test.ts` for the cheapest falsifying scenario:
    - page 1: one new record, successful transaction and cursor commit;
    - page 2: one changed and one unchanged record;
    - expected: one create, one update, one unchanged `ignored`, final cursor after page 2, no duplicate identity/talent;
    - replay: all unchanged records ignored and cursor remains safe;
    - page failure variant: page 1 persists, page 2 writes/cursor do not, retry starts from page 2.
  - [x] Add deletion tests for the approved reversible source-inactive state, hidden-from-active-discovery behavior, reactivation when the source returns, unknown deletion identity, failed deletion page, audit, and preserved process/match history; assert the 12-month policy can be represented/reviewed and that no Phase 5 auto-purge, erasure, or irreversible purge path exists.
  - [x] Add route/API tests for `401`, `403`, uniform cross-tenant `404`, config/test/preview/confirm/sync status codes, stale preview hash, missing confirmation, paused integration, active-run `409`, and invalid config `422`; include recruiter attempts to submit/rotate/revoke credentials, blank `consent_reference`, source placeholders at confirmation, missing explicit admin owner, creator/tenant inference attempts, and the external-production DPO acceptance block.
  - [x] Add content-hash/update regression assertions that `shortlisted` and `match_ats` survive REST updates exactly as Phase 2 requires.
  - [x] Add run reconciliation tests for cursor before/after, page/attempt state, sanitized item errors, failure classes, and no fabricated completed zero-work REST run.
  - [x] Update `ecosystemApi.test.ts` so it no longer treats the fake zero-record REST behavior as acceptance evidence; preserve or separately test generic CSV integration list/pause behavior.
  - [ ] Extend/verify `authIsolation.test.ts`, `credentialsCrypto.test.ts`, `importServiceAndApi.test.ts`, and `importSecurity.test.ts` for regression compatibility with additive Phase 5 contracts.
  - [ ] Add Mongo transaction tests proving the failed-page boundary and cursor/page atomicity under real replica-set transaction behavior, not only memory stubs.

- [ ] **S8 — Focused Playwright E2E And Regression Evidence**
  - [ ] Add `docflow-next/e2e/rest-integration.spec.ts` using a test-only fake REST adapter; no live third-party endpoint or committed credential.
  - [ ] Cover create REST integration → configure URL/collection → supply write-only credential → safe test → map fields → view bounded preview → confirm → successful run summary → run history.
  - [ ] Cover a page-2 failure in the test adapter: UI shows partial success and the last checkpoint; retry proceeds without duplicating page 1.
  - [ ] Cover unauthenticated/unauthorized access only where the E2E environment can represent those contexts; otherwise preserve them in route tests.
  - [ ] Cover timeout, `429`, invalid/unsafe URL, no secret in browser payload/DOM, no PII in sample/error, empty page, and paused integration behavior.
  - [ ] Verify responsive/mobile form layout, keyboard labels/focus, and that loading/failure text fits without overlap.
  - [ ] Preserve existing `chat`, `import`, `match`, `pipeline`, and `constellation` Playwright flows.

- [ ] **S9 — Independent Review, Human Validation, And Closure**
  - [x] Request `DocFlow Trust & Safety` review for the accepted D6 implementation, secrets, tenancy, PII, protected attributes, prompt injection, LGPD metadata, deletion, logs/audit, retention, and the boundary between local implementation evidence and DPO production acceptance. Verdict on `2026-12-28`: `PROCEED FOR HUMAN LOCAL/Fake VALIDATION` for the local/fake scope, with no high-severity or blocker finding for that scope.
  - [x] Request `DocFlow Reviewer` risk-first review for D2/D3 contracts, cursor atomicity, idempotency, retries, run reconciliation, UI states, and phase ownership. Final verdict on `2026-12-28`: `APPROVE WITH FOLLOW-UPS` for Human local/fake validation.
  - [ ] Human maintainer runs all focused and broad commands in the validation section below; record exact counts/exit codes only after execution.
  - [ ] Human maintainer verifies Mongo Compose migration/index/page-failure persistence with the replica set and encrypted credential key configured through environment, not hardcoded secrets. This local evidence does not authorize real external egress.
  - [ ] Obtain DPO production acceptance sign-off for the actual legal basis, consent-reference evidence, retention wording, provider/system and tenant metadata, responsible administrator, and deployment evidence before the first real external test, preview, or sync. Record the evidence without treating the `2026-12-24` policy inputs or `2026-12-25` architecture acceptance as DPO sign-off.
  - [ ] Obtain controlled approval of deployment `DOCFLOW_REST_ALLOWED_ORIGINS` values, direct/no-proxy egress, synthetic endpoint transport-security evidence with no candidate PII, and production replica-set behavior with `DOCFLOW_MONGO_TRANSACTIONS=required`.
  - [ ] Update `requirements.md` and `tasks.md` with actual decisions/evidence; do not mark the capability implemented because only a UI, stub route, mock client, or unit test passed.
  - [ ] After Human runtime acceptance and all independent DPO/egress/production approvals, propose the Phase 5 roadmap status/evidence update and any necessary specification clarification. Do not alter roadmap status during implementation planning.
  - [ ] After acceptance, archive the OpenSpec directory using the neighboring phase pattern.

## Focused Test Acceptance Matrix

| Scenario | Minimum proof |
| --- | --- |
| Two-page successful sync | Vitest assertion for one create, one update, one unchanged `ignored`, final second-page cursor, and no duplicate identity/talent. |
| Page 2 failure and retry | Page 1 canonical state/cursor persists; page 2 has no canonical write; retry starts at page 2 and is idempotent. |
| `429` and timeout | Bounded retries honor `Retry-After`; abort on deadline; failed page cursor does not advance; no secret/payload leakage. |
| SSRF | Scheme, userinfo, localhost, metadata/private/loopback/link-local IPv4/IPv6, DNS rebinding, and redirect/relative next destination are blocked or safely rejected by test. |
| Secret handling | Public config/preview/run/audit/log/error/DOM never contain token, secret header, envelope, ciphertext, or decrypted plaintext. |
| Auth/tenant/RBAC | `401` unauthenticated, `403` forbidden mutation, uniform cross-tenant `404`, server role enforcement for credentials. |
| PII/protected/injection | Header and value blocks occur before canonical persistence; no raw value appears in preview/run/audit/log. |
| Deletion/retention | Reversible source-inactive action is audited and preserves history; unknown identity ignored; failure does not advance cursor; the 12-month post-inactivity/withdrawal rule is representable, no Phase 5 auto-purge/erasure path exists, and Phase 11 owns enforcement. |
| D7 confirmation | Exact purpose, nonblank `consent_reference`, explicit provider/system plus system/tenant source, and explicit `admin` owner are present; placeholders and creator/tenant inference fail; a fake/local adapter can validate the implementation while external production remains DPO-gated. |
| Confirmation | Initial/invalidated preview requires `{ confirmed: true }` and exact current preview hash; no talent write otherwise. |
| Run integrity | Counts reconcile, status is truthful, last committed cursor is visible, and no REST run fabricates `completed` with zero work. |
| E2E | Complete REST wizard/preview/confirm/history flow plus partial-failure retry with a local fake adapter; external production synchronization remains unavailable before DPO acceptance. |

## Human-Run Validation Commands

The Product Planner has run none of these commands. The Implementer role may only perform editor/static diagnostics under the project instruction; the human maintainer or an explicitly authorized execution agent runs runtime validation.

From `docflow-next/` after the focused suites exist:

```bash
npm test -- src/__tests__/restIntegrationSecurity.test.ts
npm test -- src/__tests__/restIntegrationClient.test.ts src/__tests__/restIntegrationSync.test.ts src/__tests__/restIntegrationApi.test.ts
npm test -- src/__tests__/ecosystemApi.test.ts src/__tests__/authIsolation.test.ts src/__tests__/credentialsCrypto.test.ts src/__tests__/importServiceAndApi.test.ts src/__tests__/importSecurity.test.ts
npm run typecheck
npm test
npm run build
npm run test:e2e -- e2e/rest-integration.spec.ts
npm run test:e2e
```

From repository root for the Mongo replica-set smoke test, after valid `DOCFLOW_AUTH_SECRET` and `DOCFLOW_CREDENTIALS_KEY` values are supplied by the local environment:

```bash
docker compose up -d --build
docker compose ps
docker compose logs --tail=200 web
docker compose exec mongo mongosh --quiet 'mongodb://localhost:27017/docflow?directConnection=true' --eval 'db.schema_migrations.find({}, {_id: 0, version: 1, name: 1, status: 1}).sort({version: 1}).toArray()'
docker compose restart web mongo
```

The human must additionally perform the two-page REST scenario against the local test adapter in Compose, inspect the page/checkpoint records after page 2 failure, verify the cursor remains at page 1, retry, verify idempotent completion, and confirm the data persists after restart. These are runtime assertions, not static claims to record before execution.

## Documentation And Rollback Checklist

- [ ] Do not edit `ROADMAP_ECOSSISTEMA_INTELIGENTE.md` before human runtime acceptance.
- [ ] Do not edit `ARQUITETURA_SISTEMA_ATUAL.md` in this change. Changes to `design.md`, `requirements.md`, and `tasks.md` require an explicit authorized documentation handoff.
- [ ] Record any approved conflict resolution precisely in `requirements.md`; update the ecosystem/integration specifications only if the accepted product contract materially changes.
- [ ] Keep the Phase 5 migration additive and leave prior Phase 1–4 collections, credentials, external identities, CSV staging, and audit history intact on rollback.
- [ ] On rollback, pause REST sync and disable the REST mutation UI. Preserve encrypted config/credentials, runs/items, identities, audit, and the last committed cursor for recovery.
- [ ] Never roll a cursor back to an arbitrary time as the default recovery; resume from the last atomically committed page after proving idempotent hash behavior.
- [ ] Do not attempt rollback through irreversible talent deletion. Use only the approved reversible source-inactive state.
- [ ] Re-run the focused security/cursor suites and existing import/credential/auth regression suites before re-enabling the connector.

## Definition Of Ready For Acceptance

Phase 5 is not complete until:

- all 11 roadmap deliveries have observable runtime evidence;
- the S0 architecture/local-start gate is recorded as complete for S1-S8: the full D2/D3/D5/D6 design was accepted on `2026-12-25`, the D6 controls are implementation requirements, and the D7 defaults enforce exact purpose, nonblank `consent_reference`, strict source metadata, explicit `admin` responsibility, and the 12-month reversible-inactive/no-auto-purge policy without blank, placeholder, or creator/tenant inference;
- the separate DPO production acceptance sign-off is recorded before the first real external test, preview, or sync, confirming the actual legal basis, consent-reference evidence, retention wording, and deployment-specific source/responsible metadata; local/fake-transport validation under the scoped Human exception does not satisfy this gate;
- deployment `DOCFLOW_REST_ALLOWED_ORIGINS` values, direct/no-proxy egress, controlled transport evidence with no candidate PII, production replica-set behavior, and independent Trust & Safety/Reviewer closure are accepted;
- REST config uses real tenant-scoped authoritative persistence and the existing encrypted credential vault;
- the two-page/page-failure/checkpoint scenario passes against authoritative Mongo transaction behavior;
- authorization, SSRF, PII/protected-header, secret leakage, timeout, `429`, preview/confirmation, deletion, and audit criteria pass focused tests;
- loading/empty/error/partial states and responsive UI pass E2E;
- the Human maintainer has run and recorded typecheck, tests, build, E2E, and Compose smoke results;
- Trust & Safety and Reviewer findings are resolved or explicitly accepted as follow-ups;
- the roadmap/specification update occurs only after acceptance.
