# Requirements — `phase5-incremental-rest-integration`

## Status And Authority

- **Status:** `PLANNED / ARCHITECTURE ACCEPTED FOR LOCAL/Fake-Transport IMPLEMENTATION / NOT IMPLEMENTED` as of `2026-12-25`.
- **Authorization:** On `2026-12-25`, the Human maintainer replied "beleza pode continuar entao" to the required approval text. This accepts the complete [design.md](./design.md) for S1-S8 local/fake-transport implementation only; no roadmap status, production egress, DPO, or runtime-completion approval is implied.
- **Roadmap position:** **Fase 5 — próxima: Integracao REST**, priority **P1**, depends on **Fases 1 e 2**.
- **Sequence:** Fase 9 is administratively complete as of `2026-12-24`; that out-of-sequence closure does not change Phase 5 as the next canonical roadmap phase.
- **Target runtime:** `docflow-next` (Next.js, TypeScript, Zod, MongoDB replica set, server-only encrypted credentials).
- **Decision record:** The Human approved the `D1`, `D4`, `D5`, and `D6` product-policy portions and all five `D7` implementation-policy defaults on `2026-12-24`. On `2026-12-25`, the Human accepted the complete `D2`/`D3` cursor and page contracts, the `D5` additive persistence/inactivity/migration `005` design, the `D6` pinned `node:https` transport and technical controls, the `DOCFLOW_REST_ALLOWED_ORIGINS` contract, the additive public surfaces, and zero new dependencies.
- **Architecture handoff:** S0 is complete for S1-S8 local/fake-transport implementation. DPO acceptance, deployment allowlist/egress approval, replica-set production verification, and final production acceptance remain separate later gates.
- **Trust & Safety verdict:** `PROCEED FOR LOCAL/Fake-Transport IMPLEMENTATION ONLY`. No real external test, preview, or sync, no claim of DPO approval, and no package addition is authorized.

## Objective And Affected User

Enable an authorized DocFlow recruiter or administrator to connect a tenant-scoped external REST talent collection, test and map it, review a bounded first-import preview, and run an incremental manual synchronization that creates or updates normalized talents without reprocessing unchanged records, corrupting the cursor after page failures, or exposing credentials.

The primary user is the **recruiter**, who may configure nonsecret REST fields and run syncs. The **administrator** alone may submit, rotate, or revoke plaintext credential values. The public-destination allowlist is a deployment control; D6 does not assign a new application-level role for maintaining it.

## Source Of Truth

- [ROADMAP_ECOSSISTEMA_INTELIGENTE.md](../../../ROADMAP_ECOSSISTEMA_INTELIGENTE.md) — Fase 5 and its boundaries with Fases 6–8.
- [ESPECIFICACAO_ECOSSISTEMA_INTELIGENTE.md](../../../ESPECIFICACAO_ECOSSISTEMA_INTELIGENTE.md) — integration experience, Sync Run, identity, security, LGPD, confirmation, and user-visible states.
- [INTEGRACOES_BASE_TALENTOS.md](../../../INTEGRACOES_BASE_TALENTOS.md) — REST configuration, normalization, preview, incremental cursor, API, persistence, async execution, security, and LGPD requirements.

## Roadmap And Current-State Classification

### Current state: **Partial real foundation + prototype sync trigger**

| Classification | Evidence |
| --- | --- |
| **Implemented foundation** | `docflow-next/src/lib/integrations.ts` owns tenant-scoped integrations, field mappings, external identities, Sync Runs/items, counters, pause state, and run history. |
| **Implemented Phase 1 dependency** | `docflow-next/src/lib/security/credentials.ts` provides AES-256-GCM envelopes, key rotation, tenant/integration AAD, redacted public metadata, revocation, and server-only decryption. |
| **Implemented Phase 2 dependency** | `docflow-next/src/lib/imports/service.ts`, `normalize.ts`, `piiGuard.ts`, and `schemas.ts` already implement strict mappings, sanitization, PII/protected-header rejection, prompt-injection screening, canonical `content_hash`, external identity reconciliation, transactional create/update, and preview confirmation. |
| **Prototype behavior** | `triggerIntegrationSync(ctx, id)` currently inserts a completed, zero-record Sync Run and updates `last_sync_at`; it does not perform REST I/O or ingest any records. The UI calls this endpoint for every non-CSV integration. |
| **Prototype user surface** | `docflow-next/src/app/page.tsx` can create a generic integration and trigger “Sincronizar agora”, but it cannot configure a REST endpoint, test it, supply fields/mappings through a REST workflow, preview the first page, or inspect a real partial failure. |
| **Existing route/read model** | `/api/integrations`, `/mapping`, `/sync`, `/runs`, and `/runs/[runId]` exist, but public Sync Runs do not yet carry REST cursor/page/retry/deletion evidence and there is no REST configuration/test route. |
| **Existing test evidence, not Phase 5 acceptance** | `ecosystemApi.test.ts` currently asserts the fabricated zero-record completed run. `authIsolation.test.ts` and the import suites establish useful tenant/RBAC/PII patterns, but they do not prove a REST transport or cursor-safe executor. |
| **Pending** | REST configuration and credential flow, SSRF-safe HTTP client, pagination extraction, per-integration limiting, timeout/retry, initial filters, incremental `updated_at`, cursor checkpoints, deletion reconciliation, real runs, and REST-specific UI/E2E behavior. |

This change is therefore **not implementation-complete** even though integration persistence and import primitives exist. The zero-record `completed` run is a prototype and must not be treated as acceptance evidence.

## Minimum Acceptance-Ready Slice

The smallest coherent Phase 5 deliverable is one complete, tenant-scoped **manual REST integration workflow**:

1. Create or edit a REST integration with a base URL, collection path, API key/bearer-token reference, custom HTTP headers, initial filters, pagination contract, incremental `updated_at` mapping, deletion contract, timeout/retry, and bounded rate settings.
2. Store credential and secret-header values server-side through the existing encrypted credential module; return only write-only/masked metadata to the browser.
3. Test the connection with a bounded safe request and present a redacted sample plus actionable connection errors without writing talents.
4. Map source fields through the Phase 2 allowlist and preview a bounded initial publication. A preview may be followed by explicit confirmation only; unconfirmed or stale previews cannot mutate talent state.
5. Execute a real manual run through a replaceable REST client. Fetch changed pages, validate and normalize records, compute the canonical content hash, create/update/ignore records, reconcile the approved deletion representation, and record Sync Run/page/item evidence.
6. Commit the integration cursor only with a transactionally successful page. On failure, retain the last committed page cursor and resume idempotently from that point.
7. Expose truthful run results and sanitized errors in the integration history UI, preserving loading, empty, failure, partial-failure, and no-secret states.

Large asynchronous progress, cancellation, scheduling, and worker recovery remain Phase 7. OAuth and webhooks remain Phase 6. Similarity/PII deduplication remains Phase 8.

## Scope: All 11 Phase 5 Deliveries

| # | Roadmap delivery | Required Phase 5 product behavior |
| --- | --- | --- |
| 1 | URL base e coleção configuráveis | Persist a strict base URL plus collection path and let the authorized user edit and test them. Reject unsafe URLs before any egress. |
| 2 | API key ou token no backend | Accept API key or bearer token through a write-only credential input, encrypt it with the existing vault, and decrypt only inside the server executor. |
| 3 | Headers personalizados | Support bounded custom request headers. Values that can carry secrets are write-only and never returned; unsafe/hop-by-hop/reserved headers are rejected. |
| 4 | Filtros iniciais | Persist bounded scalar query filters and apply them to the test/preview/sync requests. Filters cannot override collection path, host, credentials, pagination, or cursor controls. |
| 5 | Paginação | Traverse the selected supported pagination contract deterministically, enforce page-size/page caps, and validate all `next` destinations against the same SSRF policy. |
| 6 | Timeout e retry | Bound every external request and retry only approved transient failures using bounded backoff, jitter, and `Retry-After` handling. Persist attempt/timeout evidence without payloads. |
| 7 | Rate limiting | Enforce a server-side per-integration outbound limit and at most one active manual run per tenant/integration. Honor source throttling rather than hammering after `429`. |
| 8 | Cursor incremental | Persist a cursor checkpoint and advance it atomically only after all canonical writes and item/run evidence for that page succeed. |
| 9 | Atualização por `updated_at` | Query only records newer than the committed source timestamp/token boundary, with deterministic tie handling so equal timestamps are not silently lost. |
| 10 | Exclusões incrementais | Recognize the approved source deletion/tombstone signal and apply the approved reversible DocFlow state with audit and hash/identity consistency. Hard purge is not part of this slice. |
| 11 | `content_hash` para ignorar sem diferença | Reuse the Phase 2 canonical normalized hash. Identical records are recorded as `ignored` and cannot update talent data; changed records update the existing identity target. |

### Explicitly In Scope

- REST create/edit/read/test/mapping/preview/confirm/sync/history user flows.
- Same-tenant `admin`/`recruiter` operations with server-derived authorization: only `admin` submits/rotates/revokes plaintext credential values; recruiters configure nonsecret REST fields and run syncs.
- Zod contracts for untrusted configuration, external payload shape, pagination, cursor, and public redacted responses.
- Additive persistence/index work needed for REST config, per-page cursor/checkpoint state, deletion state, and extended Sync Run evidence.
- Memory-stub parity sufficient to execute focused unit/API tests, plus Mongo-backed behavior for real persistence.
- Audit events for configuration, credential reference changes, connection tests, preview, confirmation, sync start/end/failure, page commits, retries/timeouts, cursor movement, and approved deletion actions. Metadata must be sanitized and never contain secrets or full payloads.
- PII, protected-attribute, prompt-injection, formula/HTML, identity, content-hash, and transactional controls already owned by Phase 2.
- User-visible loading, empty result, invalid mapping, timeout, throttling, page failure, partial failure, and retry guidance states.

## Acceptance Criteria

### Delivery-To-Criteria Map

| Phase 5 delivery | Acceptance criteria |
| --- | --- |
| URL + collection | `AC-01`, `AC-02` |
| API key/token backend | `AC-03`, `AC-04` |
| Custom headers | `AC-05` |
| Initial filters | `AC-06` |
| Pagination | `AC-07` |
| Timeout + retry | `AC-08`, `AC-09` |
| Rate limiting | `AC-10` |
| Incremental cursor | `AC-11`, `AC-12`, `AC-13` |
| `updated_at` | `AC-14` |
| Incremental deletions | `AC-15` |
| `content_hash` | `AC-16` |
| Preview/confirmation and all cross-cutting safety | `AC-17`–`AC-23` |
| D7 metadata and production acceptance gate | `AC-24` |

### BDD Given/When/Then Criteria

- **AC-01 (REST configuration, tenant ownership, and integration metadata):** *Given* an authenticated authorized user in `company_id`, *when* they save a valid REST base URL, collection path, filters, pagination, incremental mapping, and strict D7 metadata for an integration owned by that tenant, *then* the server shall require the exact approved purpose, a nonblank `consent_reference` per REST integration, the exact external provider/system name plus system/tenant identifier, and an explicitly assigned `admin` integration owner/responsible actor. It shall reject a source placeholder at confirmation and shall never infer source or responsibility from the creator or tenant. The server shall persist a strict configuration, omit secret values from the response, update the integration audit trail, and allow the same tenant to read the redacted configuration. A nonexistent or cross-tenant integration shall return uniform `404`.

- **AC-02 (SSRF-safe URL and egress):** *Given* a configured base URL or collection path, *when* it is non-HTTPS, is absent from the deployment's canonical public-destination allowlist, contains embedded credentials, targets a private/loopback/link-local/metadata/internal destination, or resolves through DNS rebinding/private resolution, *then* the server shall reject the configuration/request with `422` (or the approved validation code), make no external HTTP request to that disallowed destination, and never echo sensitive URL query values. The accepted D6 `node:https` pinning, original-host TLS, literal/encoded IP, mixed-DNS, no-redirect, body-cap, and zero-I/O gate coverage is mandatory implementation and validation work. Source redirects and source-provided next URLs shall never be followed; the page shall fail safely without cursor advancement.

- **AC-03 (API key/token encryption and write-only response):** *Given* an `admin` supplies an API key or bearer token, *when* the REST configuration is saved or credential reference is changed, *then* the plaintext shall be accepted only by an admin server route, stored through AES-256-GCM in the existing credential vault, and represented publicly only by a credential identifier, credential type, and `has_secret`/masked state. A recruiter attempt to submit, rotate, or revoke plaintext credential values shall return `403`. The plaintext shall never appear in route responses, previews, Sync Runs/items, audits, logs, exceptions, or client state.

- **AC-04 (Authentication, forbidden role, and cross-tenant):** *Given* a request to configure, test, preview, confirm, sync, pause, or read REST data, *when* there is no valid server-derived `RequestContext`, *then* the API shall return `401`. Recruiters may configure nonsecret REST fields and run syncs; only `admin` may submit, rotate, or revoke plaintext credential values. A request by a `viewer`, a recruiter performing a credential mutation, or another role not authorized for the operation shall return `403`. *When* the target integration, config, credential, preview, run, or item belongs to another tenant, *then* it shall return uniform `404` without confirming existence across tenants.

- **AC-05 (Custom-header allowlist):** *Given* custom REST headers, *when* a user configures headers, *then* the server shall accept only bounded, syntactically valid names and explicitly approved values. Hop-by-hop, connection-routing, request-smuggling, and ambient trust headers such as `Host`, `Content-Length`, `Transfer-Encoding`, `Connection`, `Cookie`, `Proxy-Authorization`, and equivalent protected names shall return `422`. Credential values shall enter the vault rather than a public header configuration; `Authorization` shall be constructed server-side from the credential type.

- **AC-06 (Initial filters and test isolation):** *Given* bounded initial scalar filters, *when* the connection test runs, *then* the filters shall be added to the configured origin without overriding the collection path, pagination token, cursor, or credential headers. The test shall fetch only a bounded sample, write zero talents/identities/Sync Runs, persist no full payload or PII, and report either a redacted success sample or sanitized actionable failure.

- **AC-07 (Pagination):** *Given* a mocked source returning at least two pages under the supported pagination contract, *when* a preview or sync traverses it, *then* records from both pages shall be processed once in deterministic order, page size and page count shall remain within configured hard caps, an empty terminal page shall finish cleanly, and an invalid/looping token or unsafe next URL shall stop the run without advancing beyond the last successful page.

- **AC-08 (Timeout):** *Given* the second REST page never completes before the configured request deadline, *when* the client times out, *then* the fetch shall be aborted, the page result shall be marked `timeout`, the Sync Run shall be `failed` with sanitized evidence, the second-page cursor shall not advance, and no timeout error, URL, header, response body, or stack shall reveal a secret or raw PII. The first page's committed writes and cursor shall remain intact.

- **AC-09 (`429`, retry, and retry exhaustion):** *Given* a page returns `429` and a valid bounded `Retry-After`, *when* retries are attempted, *then* the client shall wait within the cap, reuse the same page request idempotently, and continue if a retry succeeds. *When* attempts are exhausted or `Retry-After` is unsafe, *then* the run shall fail on that page, record bounded retry evidence, and leave its cursor unchanged. A retry shall not create duplicate talents or duplicate Sync Items.

- **AC-10 (Outbound rate and run exclusivity):** *Given* an active or recently completed run for the same tenant/integration, *when* another manual sync or a test would exceed the server-approved request rate or concurrency bound, *then* the server shall return a deterministic `409`/`429`-class conflict, not issue an extra outbound request, and record no false completed run. Tests and pagination shall share the same per-integration limiter.

- **AC-11 (Two-page incremental synchronization):** *Given* a tenant-scoped REST integration and a mocked source with page 1 containing a new record and page 2 containing an updated and an unchanged record, *when* the manual sync succeeds, *then* the normalized new record shall be created, the changed identity shall be updated, the unchanged record shall be ignored from `content_hash`, the run shall reconcile `received/created/updated/ignored/duplicates/deleted/errors`, and the final cursor shall equal the cursor returned by the fully committed second page.

- **AC-12 (Cursor commit after successful page):** *Given* a page fetch and record evaluation succeeded, *when* the talent/identity/Sync Item/page evidence and audit requirements have not all committed transactionally, *then* the cursor shall not move. *When* that page transaction succeeds, *then* the persistent integration checkpoint and run evidence shall advance together to that page's cursor. A successful external fetch alone is insufficient to advance the cursor.

- **AC-13 (Page failure preserves last checkpoint):** *Given* page 1 commits successfully and page 2 fails because of transport, validation, database, or audit failure, *when* the run terminates, *then* page 1 data and cursor remain committed, page 2 has zero durable canonical writes, the run is `failed` with `cursor_before` and `cursor_after` identifying the last success, and retrying shall start from page 2 rather than replaying page 1 as new data.

- **AC-14 (Incremental `updated_at`):** *Given* a configured source update field and committed cursor boundary, *when* a subsequent sync is requested, *then* the client shall request only the `updated_at`/cursor window after that boundary, apply a deterministic ordering/tie rule (such as `updated_at + external_id` or an opaque source cursor), and avoid losing equal-boundary records. Any equal-boundary replay shall be idempotent and counted as ignored when its `content_hash` is unchanged.

- **AC-15 (Incremental deletions and Phase 5 retention):** *Given* a REST page contains a record or tombstone matching the configured deletion contract for an existing external identity, *when* the page is committed, *then* Phase 5 shall apply the approved **reversible source-inactive/tombstone state**, hide that record from active talent discovery, update Sync Run/item deletion evidence and audit, and preserve all process and match history. A later active source version shall permit reactivation. The cursor advances only with the page transaction, and a deletion for an unknown identity is ignored with a sanitized reason. The implementation retention default is **12 months after the source record becomes inactive or consent is withdrawn**; those records remain reversibly inactive and Phase 5 does not auto-purge them. Active records remain retained for the approved purpose and require periodic review. Retention enforcement and erasure belong to Phase 11, and Phase 5 never performs irreversible deletion or purge. The retention wording remains subject to DPO production acceptance.

- **AC-16 (Canonical `content_hash`):** *Given* a record maps and normalizes to the same canonical talent content as its existing external identity, *when* it is encountered during preview or incremental sync, *then* the server shall record it as `ignored` with no talent update and no content-hash churn. *When* normalized content differs, *then* the existing tenant-owned talent identified by `source_id + source_talent_id` shall be updated while preserving `shortlisted` and `match_ats` exactly as the Phase 2 import path does.

- **AC-17 (Initial preview and explicit confirmation):** *Given* a newly configured or remapped REST integration, *when* the bounded preview is produced, *then* it shall show sanitized counts for create/update/ignored/invalid/PII-blocked/deletion candidates and safe sample/error detail without mutating talents. The confirm request shall require `{ confirmed: true }` plus the exact current preview hash; missing/false confirmation or a stale hash shall return the approved `422`/`409` error and make zero talent writes. The preview window and truncation behavior must be explicit so a bounded synchronous Phase 5 preview is not presented as a complete large-source scan.

- **AC-18 (PII, protected headers, and prompt injection):** *Given* a REST sample, mapping, or synchronized record, *when* a source field name is classified as PII/protected/prototype-forbidden, or a mapped value contains PII or prompt-injection content, *then* the field/record shall be rejected or quarantined using the existing Phase 2 policy. No raw blocked value shall be persisted in talent, external identity, preview, Sync Item, audit, error, or log data. Protected attributes shall never become mapping targets or ranking inputs.

- **AC-19 (Schema and external failure handling):** *Given* a `4xx` source response, malformed JSON, a payload that exceeds the configured record/page bounds, or a source `5xx`, *when* the adapter evaluates it, *then* the run shall classify authentication/configuration, throttling, invalid-payload, and transient source failure separately, retry only approved classes, persist a sanitized error code, and not advance the failed page cursor. User guidance shall distinguish user-correctable configuration from source/unavailable conditions without exposing response bodies by default.

- **AC-20 (Sync Run and item integrity):** *Given* any test preview or canonical sync run, *when* it starts or finishes, *then* the authoritative persisted evidence shall include run status, tenant/integration/triggered-by, start/finish, cursor before/after, page count, attempts, received/create/update/ignored/duplicate/delete/error counts, and sanitized per-item/page errors. Counts shall reconcile, read routes shall omit `company_id` and secrets, and a failed run shall retain the last successful checkpoint rather than fabricate `completed` with zero work.

- **AC-21 (Audit and fail-closed mutation):** *When* a REST config, credential reference, preview confirmation, page commit, deletion state, pause, or cursor checkpoint is mutated, *the* server shall write the required audit event in the same approved transactional boundary. A critical audit failure shall fail closed and prevent the corresponding cursor/page claim. Audit metadata shall contain identifiers, redacted reason codes, hashes/counts, and host-only or otherwise sanitized endpoints, never full URLs with query secrets or secret values.

- **AC-22 (UI states and no-secret browser model):** *When* an authorized user opens the REST workflow, *the* UI shall expose configuration/test/mapping/preview/confirmation/history actions and explicit loading, empty, invalid, timeout, `429`, partial-page-failure, completed, paused, and error states. The browser shall not receive plaintext tokens, secret header values, decrypted credential envelopes, or full unredacted external records. The user can retry a failed run from the last cursor, but cannot manually edit or advance the cursor.

- **AC-23 (Phase boundary integrity):** Phase 5 uses the approved bounded, manual, request-scoped synchronous execution model. It shall not include OAuth, HMAC webhooks, a durable queue/worker, scheduler, SSE, controlled background cancellation, advanced similarity/CPF/email deduplication, or AI-origin refresh. The UI and API must not fabricate asynchronous progress or durable cancellation behavior that belongs to Phase 7.

- **AC-24 (D7 implementation metadata and production acceptance exception):** *Given* a REST integration using the approved `2026-12-24` implementation-policy defaults, *when* it is configured or confirmed for fake/local or another non-external validation transport, *then* the implementation shall require the exact D7 metadata and record only explicit configuration values, without creator/tenant inference or source placeholders. A missing/blank `consent_reference` shall make the integration legally not ready and shall fail closed for confirmation/sync readiness. *When* the destination is an external production REST system, *then* Phase 5 production synchronization and acceptance shall remain blocked until DPO confirms the actual legal basis, consent-reference evidence, retention wording, and deployment-specific source/responsible metadata. The temporary implementation exception expires before the first external production synchronization, and no DPO sign-off is claimed by this record.

## Decision Record And Remaining Gates

The Human decisions dated `2026-12-24` approve the `D1`, `D4`, product/policy portions of `D5` and `D6`, and all five `D7` implementation-policy defaults. On `2026-12-25`, the Human accepted the complete design, closing the S0 architecture gate for S1-S8 local/fake-transport implementation. DPO production acceptance, real-external egress, deployment allowlist values, replica-set production verification, and final production acceptance remain independent and outstanding.

### `D1` — Manual execution versus Phase 7 asynchronous ownership (`APPROVED — 2026-12-24`)

**Approved human decision:** Phase 5 may execute a bounded, manual, request-scoped synchronous REST run. It must not claim non-blocking real-time progress. Durable workers, queues, scheduling, SSE, background cancellation, and recovery remain Phase 7 and are not authorized by this decision.

The accepted design fixes bounded request/page limits and truthful `200`/failure behavior. An operation cap, page cap, or deadline is a `failed` run, not a successful partial completion.

### `D2` — REST extraction and pagination contract (`ACCEPTED ARCHITECTURE — 2026-12-25`)

**Accepted implementation contract:** v1 is `GET`-only, accepts one approved HTTPS origin plus collection path, reads an object response through bounded JSON Pointers, uses `/data` and `/meta/next_cursor` defaults, requires a bounded opaque same-origin cursor token, and verifies ascending `(updated_at, normalized external_id)` ordering. Source-provided `next_url`, absolute/relative links, arbitrary scripts, unrestricted path expressions, and unsafe JSON traversal are rejected. The design's body/page/record/preview/time/retry caps are mandatory.

### `D3` — Cursor tie-breaking and idempotency key (`ACCEPTED ARCHITECTURE — 2026-12-25`)

**Accepted implementation contract:** use the additive `rest_checkpoint_v1` compound watermark plus continuation token, lease/fencing epoch, config/mapping/credential bindings, inclusive replay, and atomic one-page writes. Cap/deadline termination finalizes as `failed` and retains a non-null continuation token. Page 2 failure preserves page 1; retry uses a new run ID, resumes from the last atomically committed token, and remains idempotent through canonical hashing and external-identity uniqueness.

### `D4` — Credential-edit RBAC (`APPROVED — 2026-12-24`)

**Approved human decision:** only `admin` may submit, rotate, or revoke plaintext credential values. Recruiters may configure nonsecret REST fields and run syncs, but the implementation must not let a recruiter submit plaintext credentials or bypass `assertRole` through a broader internal helper. Credentials remain server-only and are written through the existing encrypted credential boundary.

### `D5` — Incremental deletion semantics and LGPD (`ARCHITECTURE ACCEPTED — 2026-12-25; DPO PRODUCTION ACCEPTANCE PENDING`)

**Approved product/policy decision:** Phase 5 uses reversible source-inactive/tombstone semantics. Records inactive at the source are hidden from active talent discovery while process and match history are preserved. A source record that returns must be eligible for reactivation. Phase 5 must never perform irreversible deletion or purge.

**Approved Phase 5 retention implementation default:** the retention clock is **12 months after the source record becomes inactive or consent is withdrawn**. Such records remain reversibly inactive and are not auto-purged in Phase 5. Active records remain retained for the approved purpose and require periodic review. Phase 11 owns retention enforcement and erasure; Phase 5 shall not infer an expiry job, auto-purge path, or broader data-subject erasure flow.

The accepted additive design extends the existing integration, run, item, and external-identity records; requires migration `005_phase5_incremental_rest`; applies the all-identities-inactive predicate in all active-discovery paths; and preserves reversible reactivation in page transactions. DPO must still confirm the production retention wording and applicable evidence before the first external production synchronization. This Human policy/default and architecture approval does not claim that confirmation.

### `D6` — SSRF and deployment egress policy (`ARCHITECTURE ACCEPTED — 2026-12-25; PRODUCTION ACCEPTANCE PENDING`)

**Accepted product and technical design:**

- HTTPS is the only allowed transport, implemented server-side with pinned-DNS `node:https`; standard `fetch` is not an approved Phase 5 REST transport.
- `DOCFLOW_REST_ALLOWED_ORIGINS` is a strict JSON-array contract for canonical HTTPS origins and exact-origin membership.
- All A/AAAA answers are checked for disallowed ranges, CNAME chains are evaluated, and the validated address is pinned while original Host/SNI/certificate hostname behavior is retained.
- Every `3xx` response is rejected without reading or following `Location`; no proxy fallback is allowed.
- Body, type, encoding, request deadline, retry, lease, and rate caps are mandatory; `409` and `429` gates perform zero DNS/socket/TLS/HTTP I/O.
- External mode requires a Mongo replica set with `DOCFLOW_MONGO_TRANSACTIONS=required`.

These technical controls are implementation requirements. Acceptance does not authorize real external egress, approve deployment allowlist values, or add a package dependency.

### `D7` — LGPD integration metadata (`IMPLEMENTATION POLICY INPUTS RESOLVED — 2026-12-24; DPO PRODUCTION ACCEPTANCE PENDING`)

The Human approved the following values as implementation-policy defaults on `2026-12-24`. They are valid for architecture, implementation, and local/non-external validation. They are not a claim that the DPO has approved the actual production legal basis or deployment evidence.

| Field | Approved implementation policy and validation rule |
| --- | --- |
| `purpose` | **APPROVED — 2026-12-24:** `sincronizar talentos para recrutamento operacional`. Preserve this exact value. |
| `legal_basis_or_consent_reference` | **IMPLEMENTATION DEFAULT — 2026-12-24:** documented candidate consent, LGPD Art. 7 I. Every REST integration requires a nonblank `consent_reference`; a sync shall never be accepted as legally ready without that reference. This is a policy default, not DPO confirmation of actual production evidence. |
| `source` | **IMPLEMENTATION DEFAULT — 2026-12-24:** the operator supplies the exact external system/provider name and the exact external system/tenant identifier in each REST integration configuration. There is no global inferred source. A source placeholder is not accepted at confirmation. |
| `responsible_recruiter_or_function` | **IMPLEMENTATION DEFAULT — 2026-12-24:** an `admin` is explicitly assigned as the REST integration owner/responsible actor in configuration. The implementation shall not infer this actor from the creator or tenant. |
| `retention_period` | **IMPLEMENTATION DEFAULT — 2026-12-24:** 12 months after the source record becomes inactive or consent is withdrawn. Records remain reversibly inactive and are not auto-purged in Phase 5. Active records remain retained for the approved purpose and require periodic review; retention enforcement/erasure belongs to Phase 11. |

**Scoped human exception for Phase 5 implementation:** implementation may proceed from the D7 defaults above and may use fake/local transports for non-external validation. Before first external production synchronization, DPO must confirm the actual legal basis, consent-reference evidence, retention wording, and deployment-specific source/responsible metadata. Final Phase 5 acceptance and any production-external REST synchronization remain blocked until that sign-off. The exception expires before the first external production synchronization, and no DPO sign-off is claimed now.

This exception does not weaken `D4` or `D6`: plaintext credentials remain admin-only, and HTTPS, the deployment public-destination allowlist, private/internal destination rejection, and no redirects remain mandatory. Confirmation must reject blank `consent_reference`, source placeholders, missing explicit admin ownership, or inferred creator/tenant metadata. Full self-service export/erasure remains outside Phase 5.

## Architecture, Security, Data, AI, And UX Dependencies

### Domain and data

- Extend the existing `integrations` record with additive REST config/runtime/checkpoint/lease/rate fields; no parallel authoritative integration store or adjacent aggregate is allowed.
- Extend Sync Run/page evidence with cursor before/after, page/attempt state, deletion counts, and sanitized failure classification.
- Extend the existing external-identity records with `source_state`, source timestamp, inactivity/reactivation, review, and policy metadata; preserve existing uniqueness.
- Add the approved additive `005_phase5_incremental_rest` migration and matching indexes in `db/mongo.ts`; preserve existing Phase 1–4 migrations and checksums.
- Keep stub-memory copy-on-write transaction rollback behavior in parity for focused test execution, including tenant ownership and cursor checkpoints.

### Reuse boundary

- Reuse `computeCanonicalContentHash`, `normalizeExternalId`, normalization, `scanCellForPii`, `classifyHeaderBlock`, strict mapping targets, and transactional upsert semantics from Phase 2.
- Do not call the model-backed `screenTextForInjection` path for REST. Expose a separate strictly local detector for PII, protected/prototype hazards, prompt injection, HTML/control/formula hazards, and bounded scalar values; prove the model backend is unreachable.
- Refactor only if needed to expose a pure record evaluation/commit boundary for REST; do not duplicate CSV parsing into REST or make REST payloads become fake CSV.
- Preserve `shortlisted` and `match_ats` on updates.
- Preserve existing CSV import behavior and preview-hash confirmation contracts.

### API and transport

- Define strict server Zod contracts for config create/update, redacted public config, test, preview, confirm, and sync request/response.
- Keep the accepted pinned-DNS `node:https` transport behind a replaceable server-only adapter so tests inject two-page/timeout/`429` behavior without external calls; standard `fetch` is not the Phase 5 REST transport.
- Use `AbortController`, the original hostname for TLS/SNI/certificate verification, and bounded response/body sizes; never stream arbitrary response bodies into logs or memory.
- Add no provider SDK, HTTP package, proxy adapter, or other dependency. Zero new dependencies is part of the accepted architecture.

### Credential and secret handling

- Reuse `integration_credentials`; no second secret store and no browser-held token.
- Store secret custom-header values through the same envelope or an explicitly approved equivalent reference.
- Never put secrets in integration config public schemas, audit metadata, error messages, client component props, or URL query strings.
- Safe redaction shall be defense in depth, not a substitute for avoiding secret serialization.

### Security and LGPD

- Implement the accepted D6 SSRF controls: strict `DOCFLOW_REST_ALLOWED_ORIGINS`, canonical exact-origin checks, complete A/AAAA/CNAME classification, custom-lookup pinning, original-host TLS/SNI, no redirects, no proxy fallback, body caps, and zero-I/O `409`/`429` gates. The D7 exception does not relax these controls.
- PII/protected content is blocked by strictly local checks before canonical persistence and response serialization; no REST path may invoke a model backend.
- Every cross-tenant read/write returns uniform `404`; every unauthorized mutation returns `403`; production unauthenticated access returns `401`.
- Critical audit writes fail closed for cursor/page commits and sensitive configuration changes.
- Record the purpose exactly as **“sincronizar talentos para recrutamento operacional”**. Enforce documented candidate consent under LGPD Art. 7 I as the implementation policy, require a nonblank `consent_reference`, require explicit provider/system and system/tenant source metadata, assign an `admin` owner/responsible actor, and apply the 12-month reversible-inactive retention default without Phase 5 auto-purge. Do not infer source or responsibility from creator/tenant context. These implementation defaults do not replace DPO confirmation before external production use.

### AI and matching

- No AI SDK, model, embedding, or LLM call is required or permitted in Phase 5 execution.
- Protected attributes and raw PII cannot enter matching/ranking.
- Newly committed REST talents become available through existing normalized repositories; Artemis tool integration remains Phase 10.

### UX

- Keep the current integration tab and generic list, adding a focused REST wizard/drawer rather than a broad page redesign.
- Use segmented steps, explicit field labels, masked credential controls, and a clear preview/confirm step.
- Loading, empty, timeout, throttling, partial failure, and last-checkpoint retry states must be visible and truthful.
- Phase 7 progress percentages, SSE, cancellation, and worker recovery must not be fabricated in Phase 5.

## Implementation Handoff

The Human architecture handoff is complete. S1-S8 local/fake-transport implementation may begin under the accepted [design.md](./design.md), using the exact `D7` policy defaults and the 12-month reversible-inactive retention rule. S0 does not mark any implementation task complete. The scoped exception does not authorize a real external test, preview, sync, production egress, or final acceptance; DPO confirmation of legal basis, consent evidence, retention wording, deployment metadata, controlled allowlist values, and responsible administration remains an independent gate.

The Implementer must preserve the accepted `D1`-`D6` architecture without weakening it: synchronous bounded execution, exact D2 cursor/pagination, D3 page/checkpoint atomicity, admin-only plaintext credentials, D5 additive persistence and reversible no-purge inactivity, D6 pinned `node:https`/no redirects/zero-I/O gates/replica requirement, and the approved public surfaces. The implementation adds no package. The approved purpose and strict D7 validation rules above must be preserved in the handoff.

- `docflow-next/src/lib/integrations.ts` — public schemas, tenant checks, mappings, identities, fake sync, runs/items, and counters.
- `docflow-next/src/lib/security/credentials.ts` — credential lifecycle and server-only decryption.
- `docflow-next/src/lib/imports/service.ts`, `schemas.ts`, `normalize.ts`, `piiGuard.ts`, and `previewHash.ts` — reusable normalization, guardrails, hash, preview, and transactional reconciliation.
- `docflow-next/src/app/api/integrations/route.ts` and current `[integrationId]/{mapping,sync,runs,imports}` routes — additive compatibility and error conventions.
- `docflow-next/src/lib/db/migrations.ts`, `mongo.ts`, and `ecosystemStore.ts` — additive migration/index/stub state.
- `docflow-next/src/app/page.tsx` and `src/components/ImportWizardModal.tsx` — neighboring interaction and minimal integration UI patterns.
- `docflow-next/src/__tests__/ecosystemApi.test.ts`, `authIsolation.test.ts`, `credentialsCrypto.test.ts`, `importServiceAndApi.test.ts`, and `importSecurity.test.ts` — regression anchors and new focused test neighbors.
- `docflow-next/e2e/import.spec.ts` — preview/confirmation and accessible wizard E2E pattern.

No parallel store, Python service, raw URL fetch in a React client, OAuth/webhook implementation, queue/worker, or fuzzy deduplication may be introduced.

## Outside Scope

- **Phase 6:** OAuth 2.0, token refresh/revocation flows, webhook HMAC/signature/replay handling, and webhook event delivery.
- **Phase 7:** Redis/serverless queue, durable worker, scheduler, SSE, real-time per-record progress, controlled cancellation, and worker recovery.
- **Phase 8:** authorized email/CPF matching, fuzzy name/location similarity, resume similarity, automatic merge, and human ambiguity review beyond exact external identity.
- **Phase 10:** Artemis/AI SDK tools for integration refresh, grounding explanations, or AI-driven sync actions.
- **Later LGPD phase:** Full self-service export/rectification/erasure portal, broad retention enforcement, or irreversible cross-domain purge.
- Periodic automatic schedule or “next execution” daemon behavior.
- CSV/Excel redesign; existing Phase 2 behavior remains additive and unchanged.
- GraphQL, SOAP, file transfer, arbitrary scripts/plugins, and unvalidated source-specific custom code.
- Manual user editing of cursors or Sync Run history.
- Real third-party network calls in test suites or committed credentials.

## Stop Conditions

Implementation must stop and escalate to the Orchestrator/Human if:

1. A developer replaces the approved bounded synchronous `D1` model with worker/SSE/queue behavior or fabricates a `202` without durable behavior.
2. Standard `fetch`, an unpinned client, a proxy fallback, an absent/mismatched allowlist entry, a non-HTTPS URL, a redirect, or a DNS/private/internal destination can perform or reach external I/O without the accepted D6 controls.
3. Plaintext secrets or unmasked secret headers would enter a public schema, route response, client state, audit, log, preview, Sync Item, or error, or a recruiter can submit/rotate/revoke them.
4. A deletion design uses irreversible purge, auto-purges a reversibly inactive record in Phase 5, hides history, omits source-record reactivation, or skips the approved 12-month/periodic-review policy boundary.
5. REST processing duplicates or bypasses Phase 2 normalization, PII, protected-attribute, prompt-injection, canonical hash, or tenant identity controls.
6. Phase 6 OAuth/webhooks, Phase 7 worker/cancellation, or Phase 8 fuzzy deduplication is pulled into Phase 5 without explicit scope approval.
7. Cursor advancement is not atomic with the successful page, or the failure model loses the last committed page.
8. Any required `D7` value is blank; `consent_reference` is missing; a source placeholder is accepted at confirmation; source/responsibility is inferred from creator or tenant; retention is implemented as Phase 5 auto-purge/erasure; or an external production synchronization is attempted before DPO confirmation.

## Documentation, Validation, And Rollback

### Documentation impact

- Do **not** edit the roadmap during planning. After human runtime acceptance, update the Phase 5 status/evidence in `ROADMAP_ECOSSISTEMA_INTELIGENTE.md` without changing its delivery list.
- Update the integration specification only if the accepted architecture intentionally changes the documented execution, deletion, pagination, or role semantics.
- Document any required environment configuration for SSRF/egress and credentials in the target runtime README or deployment notes; never document real secret values.
- Move/archive this OpenSpec change only after human sign-off, review, and runtime evidence, following the neighboring phase pattern.

### Validation handoff

The human maintainer must run the exact commands listed in `tasks.md`. This planner has not run tests, builds, migrations, Compose, or E2E and makes no runtime-completion claim.

### Rollback and recovery notes

- Use an additive migration; do not drop prior integration/import collections or credential envelopes in rollback.
- Disable/pause REST sync and hide the REST mutation UI if a release must be rolled back. Preserve existing REST config, encrypted credentials, identities, Sync Runs/items, audit, and the last committed cursor for forensic recovery.
- Never rewind a cursor manually or replay from zero as the default recovery. After repair, resume from the last successfully committed page and prove idempotency with `content_hash`.
- If deletion behavior is suspect, stop sync before further tombstones; reversible source-inactive state permits correction. A hard purge must never be the Phase 5 rollback strategy.
- Existing CSV import, integration list/pause/history, and Phase 1 credential behavior must remain intact.
