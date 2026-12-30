# Design - `phase5-incremental-rest-integration`

- **Status:** `Accepted architecture for local/fake-transport implementation / production acceptance pending`
- **Roadmap:** Phase 5 - Incremental REST integration
- **Date:** 2026-12-24
- **Human architecture approval:** Recorded on 2026-12-25 after the Human maintainer replied "beleza pode continuar entao" to the required complete-design approval text.
- **Authority:** The accepted architecture authorizes S1-S8 local/fake-transport implementation only. It is not DPO production approval or production-egress acceptance.
- **Acceptance baseline:** [requirements.md](./requirements.md) and [tasks.md](./tasks.md)

## 1. Decision

**One-sentence decision:** Add one strict, bounded, tenant-scoped, cursor-token REST connector to `docflow-next`, executed synchronously and request-scoped, using pinned-DNS `node:https`, one-page Mongo transactions, and additive fields on the existing integration, run, item, and external-identity records.

### Implementation classification

> **`PROCEED FOR LOCAL/Fake-Transport IMPLEMENTATION ONLY`**

The 2026-12-25 Human approval accepts the complete architecture, including D2 cursor/pagination, D3 checkpoint/page transaction/`failed`-on-cap status, D5 additive persistence/inactivity/migration `005`, D6 pinned `node:https` transport/no redirects/allowlist/replica-set requirement, the `DOCFLOW_REST_ALLOWED_ORIGINS` contract, the additive public surfaces, and zero new dependencies. S1-S8 local implementation may begin using only an injected local/fake transport.

No real external test, preview, or sync request is authorized. DPO production acceptance, controlled production-egress evidence, deployment allowlist acceptance, and replica-set production verification remain separate later gates. The Trust & Safety recommendation is a required-control requirement, not legal approval.

## 2. Current Behavior And Owning Surfaces

| Surface | Current behavior and Phase 5 responsibility |
| --- | --- |
| [docflow-next/src/lib/integrations.ts](../../../docflow-next/src/lib/integrations.ts) | Owns integration/public schemas, mappings, external identities, run/item records, pause state, counters, and tenant checks. `triggerIntegrationSync` currently creates a fabricated `completed` zero-record run and advances `next_sync_at`; REST must replace that behavior while CSV compatibility is preserved. |
| [docflow-next/src/app/api/integrations/[integrationId]/sync/route.ts](../../../docflow-next/src/app/api/integrations/[integrationId]/sync/route.ts) | Exposes the prototype sync trigger. [page.tsx](../../../docflow-next/src/app/page.tsx) calls it for non-CSV integrations. |
| [docflow-next/src/lib/security/credentials.ts](../../../docflow-next/src/lib/security/credentials.ts) | Owns AES-256-GCM credential envelopes. The existing public credential schema includes `company_id` and the current store helper does not itself prove integration ownership; REST must add route/service prechecks and a REST-specific DTO without widening or changing the admin-only decryption API. |
| [docflow-next/src/lib/imports/service.ts](../../../docflow-next/src/lib/imports/service.ts) and [docflow-next/src/lib/imports/piiGuard.ts](../../../docflow-next/src/lib/imports/piiGuard.ts) | Own Phase 2 normalization, mapping allowlist, canonical hash, PII/protected-field checks, preview confirmation, and transactional reconciliation. REST must reuse these behaviors. The existing `screenTextForInjection` path can reach model-backed moderation and is forbidden for REST; Phase 5 requires a separate strictly local detector. |
| [docflow-next/src/lib/db/migrations.ts](../../../docflow-next/src/lib/db/migrations.ts), [docflow-next/src/lib/db/mongo.ts](../../../docflow-next/src/lib/db/mongo.ts), and [docflow-next/src/lib/db/transactions.ts](../../../docflow-next/src/lib/db/transactions.ts) | Own additive migrations, indexes, Mongo access, and transaction policy. Phase 5 must add migration `005_phase5_incremental_rest`; external mode must require a replica set and `DOCFLOW_MONGO_TRANSACTIONS=required`. |
| [docflow-next/src/lib/ecosystemStore.ts](../../../docflow-next/src/lib/ecosystemStore.ts) | Is the memory-stub parity surface. S1 must add matching copy-on-write behavior and rollback for REST config, checkpoint, run/page evidence, and D7 defaults. |
| [docflow-next/src/lib/talents.ts](../../../docflow-next/src/lib/talents.ts), [docflow-next/src/lib/agent](../../../docflow-next/src/lib/agent), and [docflow-next/src/lib/matching/rankings.ts](../../../docflow-next/src/lib/matching/rankings.ts) | Own active talent search, agent discovery, and the Mongo ranking path. They must apply the D5 all-identities-inactive rule. |
| [docflow-next/src/lib/security/audit.ts](../../../docflow-next/src/lib/security/audit.ts) | Supports session-bound audit writes. REST page-critical audit must use the page transaction session and `critical: true`; a failed critical audit rolls back the page. |
| [docflow-next/src/__tests__/ecosystemApi.test.ts](../../../docflow-next/src/__tests__/ecosystemApi.test.ts) | Currently accepts the zero-record prototype; it is not REST acceptance evidence and must not validate that behavior for REST. |

The reusable foundation is additive and sufficient: encrypted credentials, strict import mappings, canonical content hashing, external identities, Mongo transactions, and migrations 001-004. The missing behavior is the strict REST contract, safe transport, checkpointed executor, reversible inactivity, route/UI workflow, and real evidence.

## 3. D2 - Exact REST And Pagination Contract

Version 1 accepts only one deterministic REST shape.

- Method: `GET` only.
- Configuration: an HTTPS `base_origin` plus an absolute `collection_path`.
- `base_origin` contains no path, query, userinfo, fragment, credential, or wildcard. `collection_path` begins with `/` and cannot change origin or contain a credential-bearing query.
- The response must be a JSON object. Default pointers are `items_path: /data` and `next_cursor_path: /meta/next_cursor`.
- JSON Pointers permit object segments only. They are bounded in length and depth and reject arrays, wildcards, expressions, scripts, prototype keys, and unsafe own-property traversal.
- Field mappings already targeting `external_id` select the external-ID pointer. `updated_at_path` and `deletion_path` are explicit pointers.
- `updated_at` is canonical ISO-8601 UTC. Deletion is active only for the exact boolean value `true`; missing or `false` is active.
- The v1 cursor is an opaque string of 1-512 token-safe/base64 characters. Missing or `null` ends pagination. An empty page with a non-null cursor is `pagination_contract_error`.
- Repeated cursors, duplicate external IDs within a run/page without a deterministic classification, and source ordering regression fail closed.
- Source `next_url`, absolute URLs, and relative URLs are rejected. A source-provided link never influences the request destination. Every request is reconstructed from the approved origin and collection path.
- Static filters are limited to 20 scalar values. They cannot override host, path, auth, `cursor_param`, `page_size_param`, `updated_at_param`, security headers, or reserved query controls.
- The source must return records in ascending lexical order by `(updated_at, normalized external_id)`. The adapter verifies the global sequence and never silently skips a regression.
- Scalar extraction and JSON depth are bounded. Only own properties are read; nested prototype/prototype-key payloads are rejected before normalization.

Hard limits are:

| Limit | Value |
| --- | ---: |
| Response body | 1 MiB |
| Default/maximum page size | 50 / 100 |
| Pages per operation | 10 |
| Records per run | 1,000 |
| Preview | 1 page, maximum 50 records |
| Request timeout | 8 seconds |
| Attempts | 3 total |
| Total operation deadline | 45 seconds |

A request-cap, page-cap, or deadline termination is not a successful partial completion. The existing [SyncRunStatusSchema](../../../docflow-next/src/lib/integrations.ts) has no `incomplete` value, so the run is explicitly finalized as **`failed`** with a sanitized cap/deadline reason. A non-null continuation token remains persisted for the next retry/run. It is never cleared merely because an operation cap was reached.

REST runs do not use `queued` or `cancelled` for execution. Those values may remain in schemas for backward compatibility, but REST never returns `202` or fabricates asynchronous progress.

## 4. D3 - Checkpoint, Replay, Lease, And Page Atomicity

### Checkpoint

Add one additive `rest_checkpoint_v1` to the existing integration record:

```ts
type RestCheckpointV1 = {
  watermark: { updated_at: string; external_id: string } | null;
  continuation_token: string | null;
  window_floor: string | null;
  last_committed_page: number;
  config_hash: string;
  mapping_hash: string;
  last_committed_at: string | null;
};
```

Only the SHA-256 fingerprint of `continuation_token` may be exposed publicly. The opaque token remains server-only and is bound to the config/mapping revision and operation window.

A completed run clears `continuation_token` but retains `watermark`. The next complete run requests an inclusive `updated_at >= watermark.updated_at` window. Equal-boundary records are re-evaluated by canonical content hash and count as `ignored`; normalized external IDs lexically after the watermark are processed rather than skipped. Late source updates older than the retained timestamp remain a documented residual risk handled by reconciliation, not by weakening cursor safety.

### Page commit and replay

1. Run acquisition reserves a short-lived exact lease with an operation ID and monotonically increasing lease/fencing epoch in a single Mongo CAS transaction.
2. A page fetch, parsing, local safety screening, normalization, and canonical hash work happen outside Mongo transactions.
3. Before the page write, the operation rechecks the exact tenant/integration lease, operation ID, epoch, config hash, mapping hash, credential binding, preview binding, and persisted continuation fingerprint.
4. One transaction commits talent create/update, external-identity state/hash, Sync Item(s), embedded page evidence, counters, checkpoint including the returned continuation token, and critical audit.
5. Any database or critical-audit failure writes zero durable page data and leaves the prior checkpoint unchanged.
6. Page 1's `next_cursor` is committed atomically with page 1. A page-2 failure therefore leaves page 1 and a retry starting at page 2.
7. A retry receives a new run ID. It never rewrites a terminal run and never inserts another talent, identity, or item for an unchanged replay.

If a config or mapping changes, the continuation token may be invalidated, but the logical watermark never moves backward. The next confirmed run resumes with an inclusive full replay from that watermark. A stale lease epoch or cap-retained continuation cannot write after another operation or config revision owns the integration.

Run start/acquisition and terminal `failed` finalization are separate short transactions because they can fail outside the page transaction. Page writes remain fenced to the acquired epoch. Lease-expiry recovery must finalize or block a stale run before a new operation proceeds.

### Stable safe record identity

When a raw external ID is unsafe or blocked from public evidence, the Sync Item uses a stable server-derived identifier computed as base64url SHA-256 over the tenant-scoped integration/source identity plus normalized external ID. Raw external IDs, cursors, and provider samples are not written to public run detail or audit metadata.

## 5. D5 - Additive Persistence And Reversible Inactivity

D5 extends the existing authoritative records; it does not add a parallel integration, identity, or talent store.

| Record | Additive fields |
| --- | --- |
| `integrations` | Nested `rest_config`, `rest_runtime`, D7 readiness and production-blocked state, `rest_checkpoint_v1`, active operation lease/epoch, and persisted per-minute rate window. |
| `integration_sync_runs` | `run_kind`, `cursor_before`, `cursor_after`, `completed_pages`, attempt counts, `deleted`, `reactivated`, sanitized error class, terminal reason, and a maximum ten-entry `pages` array. |
| `integration_sync_items` | `page_number`, stable `safe_record_id`, attempt, and `deleted`/`reactivated` statuses. Existing uniqueness `{company_id, sync_run_id, source_record_id}` remains. |
| `talent_external_identities` | `source_state`, `source_updated_at`, `inactive_at`, `inactive_reason`, `reactivated_at`, `retention_review_due_at`, and policy version. Existing `{company_id, source_id, source_talent_id}` uniqueness remains. |

A talent is excluded from **active** discovery only when it has at least one external identity and every identity is inactive. That exact predicate is mandatory in:

- talent search in [docflow-next/src/lib/talents.ts](../../../docflow-next/src/lib/talents.ts);
- agent-side talent discovery under [docflow-next/src/lib/agent](../../../docflow-next/src/lib/agent); and
- both Mongo ranking load and count/query branches in [docflow-next/src/lib/matching/rankings.ts](../../../docflow-next/src/lib/matching/rankings.ts).

Direct profile/process/historical-match reads remain available. A returning active source record reactivates the identity atomically, becomes visible through active discovery in the same commit, and is audited. Unknown tombstones are ignored with a sanitized reason. Phase 5 never purges or erases a talent; `retention_review_due_at` is a review trigger, not a TTL or deletion clock.

### Migration 005

`005_phase5_incremental_rest` is additive and backfills:

- REST config shells as unconfigured and production-blocked;
- existing external identities as active;
- existing runs/items with null or default REST/page evidence;
- non-TTL indexes for source state, run/page reads, and checkpoint/lease access.

No TTL index, destructive migration, field drop, credential rewrite, or talent deletion is allowed. Migration 005 and [mongo.ts](../../../docflow-next/src/lib/db/mongo.ts) must stay in parity with [ecosystemStore.ts](../../../docflow-next/src/lib/ecosystemStore.ts), including copy-on-write transaction rollback in memory-stub mode.

## 6. D6 - Pinned-DNS `node:https` Transport (Accepted Implementation Requirement)

The accepted REST transport is server-only and is implemented over `node:https`. The D6 technical controls below are requirements for local/fake-transport implementation and validation, not unresolved architecture decisions. Standard `fetch` is rejected for Phase 5 REST because a preflight DNS check followed by a normal fetch leaves a DNS-to-connect/rebinding TOCTOU boundary.

### Required egress path

For every outbound attempt:

1. Parse the proposed `DOCFLOW_REST_ALLOWED_ORIGINS` environment contract as a JSON array of canonical HTTPS origins. Reject a missing, empty, malformed, duplicate, wildcard, path-bearing, query-bearing, userinfo-bearing, fragment-bearing, or non-HTTPS entry.
2. Canonicalize the configured destination and require exact origin membership, including scheme, hostname, and effective port. Reject subdomains, alternate host spelling, encoded host, Unicode/trailing-dot ambiguity, `//`, backslash, empty authority, and malformed ports before DNS.
3. Resolve all A/AAAA results. Reject the whole request if any answer is loopback, private, link-local, metadata, reserved/non-global, internal, multicast, benchmark, carrier-grade NAT, or an IPv4-mapped disallowed range. CNAME chains cannot terminate in or contain a disallowed answer.
4. Select one previously validated address and pin it with the `https.request` custom `lookup` callback. Retain the original allowlisted hostname for Host, TLS SNI, and certificate verification. Use `agent: false`.
5. Reject every `3xx` response without reading or following `Location`. A relative, absolute, public, or private redirect target is irrelevant because redirects are all rejected.
6. Stream the body with a 1 MiB cap, reject unexpected `Content-Type` and any `Content-Encoding`, parse bounded JSON, and abort with `AbortController` at the 8-second request deadline.

No proxy fallback or ambient proxy behavior is allowed. If a deployment cannot support direct pinned Node TLS/DNS, external sync remains blocked pending a separate Human and Trust & Safety egress-adapter decision.

### SSRF and transport rejection coverage

Focused tests must prove zero DNS/socket I/O for invalid schemes, userinfo, path/query on base origin, malformed or absent allowlist, encoded/alternate IP forms, localhost/private/link-local/metadata/internal literals, and exact-origin mismatches. IPv4 coverage includes decimal, octal, hex, short-form, mapped, reserved, multicast, benchmark, and metadata addresses. IPv6 coverage includes `::`, `::1`, link-local, unique-local, mapped, expanded, reserved, multicast, and zone identifiers. DNS coverage includes mixed public/private answers, private AAAA-only, timeout/NXDOMAIN, CNAME, and public-then-private rebinding. TLS verification must use the original hostname.

Unsafe `Host`, `Content-Length`, `Transfer-Encoding`, `Connection`, `TE`, `Trailer`, `Upgrade`, `Cookie`, `Proxy-*`, `Expect`, and user-supplied `Authorization` headers are rejected. The server constructs authorization from the credential resolver.

### Retry, rate, and operation gates

- Retry only `429`, `408`, approved transient `5xx`, and bounded network failure: at most two retries, full-jitter backoff, and `Retry-After` capped at 5 seconds.
- Never retry permanent `4xx`, invalid payload, contract, auth, SSRF, redirect, or safety failures.
- A Mongo CAS reserves both the active-operation lease/epoch and per-minute rate budget before outbound work. Test, preview, and sync share the same limiter.
- `409` (active operation) and `429` (budget exhausted) perform zero DNS, TLS, socket, or HTTP I/O.
- No raw transport errors, response body, headers, URL query, cursor, credential, or redactor-dependent arbitrary secret is logged or returned. Audit metadata is limited to fixed reason codes, counts, hashes, host, page, and actor.

No npm package is needed and no dependency addition is part of this design.

## 7. Credentials, Moderation, Tenancy, And Preview Binding

### Credential ownership and origin binding

- Plaintext API keys, bearer tokens, or secret headers are accepted only by admin-only credential write routes; recruiter attempts return `403`.
- Every credential/config/read/preview/run service first resolves the integration by server-derived tenant and returns the same generic `404` for missing and cross-tenant objects. Credential helpers are never assumed to establish ownership.
- The active credential reference is bound to tenant, integration, credential type, config revision, and the canonical approved origin.
- Changing the origin invalidates the binding and requires an administrator to rebind it. A recruiter cannot repoint an administrator's credential across allowlisted providers.
- The existing admin decryption function remains unchanged. A purpose-limited, server-only resolver accepts no credential ID from request input and hands the transport an operation-specific internal auth handle, not a general plaintext API.
- REST public DTOs omit `company_id`, ciphertext, credential envelopes, secret values, raw URL queries, raw cursors, and raw external samples. `CredentialPublicSchema` is not serialized directly.

### Local-only PII and injection controls

REST must not call the existing model-backed moderation chain. The REST evaluator uses local-only checks for PII, protected/prototype-forbidden fields, prompt injection, HTML/control/formula hazards, and bounded scalar values. Tests must prove that the Bedrock/model backend is unreachable for REST. No model call is permitted in configuration, preview, or sync.

Protected attributes and raw PII cannot become mapping targets, talent evidence, ranking input, audit metadata, or prompts.

### Persisted preview authorization

`/preview` is read-only for talent state and creates one persisted server record for at most the first 50 records. The record is bound to tenant, integration, config revision/hash, mapping revision/hash, D7 revision, credential binding, origin, first-page window/cursor, and expiry. `/confirm` and `/sync` atomically recheck that binding.

`/confirm` accepts exactly:

```json
{ "confirmed": true, "preview_hash": "..." }
```

Config, mapping, credential, origin, ownership, D7, source-window, or first-page drift invalidates the preview. Missing, false, stale, reused, or mismatched confirmation writes zero talent/identity/canonical records. `/sync` without a current confirmation returns `422`.

## 8. D7 - Metadata And Production Exception

Every REST configuration requires:

- exact purpose: `sincronizar talentos para recrutamento operacional`;
- nonblank `consent_reference`;
- exact external provider/system name;
- exact external system/tenant identifier;
- `responsible_admin_id` assigned by an admin-only ownership action and matching an authenticated admin;
- a representable 12-month review date after inactivity or consent withdrawal;
- D7 policy version and readiness state.

Source/provider and responsibility are never inferred from creator, tenant, integration name, or placeholder values. A syntactically present `consent_reference` is not DPO evidence that consent exists for every imported candidate.

The `2026-12-24` implementation-policy inputs permit local/fake transport validation only. The local exception must record the approving Human and date, exact feature/environment, tenant/data scope, external-provider prohibition, compensating controls, 12-month no-purge rule, remediation owner/date, and DPO evidence required for expiry. It expires immediately before the first real external production test, preview, or sync request.

External production remains independently hard-blocked even if D7 form readiness is syntactically complete. DPO must accept the actual legal basis, consent-reference evidence, retention wording, exact provider/system and tenant metadata, responsible administrator, and deployment evidence. Production-acceptance metadata must be immutable and attributable.

**The proposed 90-day cadence is removed from this design and is not an approved default.** Only the approved 12-month reversible-inactive review trigger is represented; it does not schedule purge, erasure, or retention enforcement. Any recurring review cadence requires a future Human/DPO decision.

## 9. Route And Public Contract

The route topology is additive under [docflow-next/src/app/api/integrations](../../../docflow-next/src/app/api/integrations):

| Route | Contract |
| --- | --- |
| `GET /api/integrations/[integrationId]/config` | Read sanitized, tenant-scoped REST config and readiness. Recruiter/admin allowed. |
| `PUT /api/integrations/[integrationId]/config` | Strict nonsecret config and D7 update. Recruiter/admin allowed; ownership precheck required. |
| `POST /api/integrations/[integrationId]/credentials` | Admin-only plaintext secret write. |
| `POST /api/integrations/[integrationId]/credentials/[credentialId]/rotate` | Admin-only plaintext rotation. |
| `POST /api/integrations/[integrationId]/credentials/[credentialId]/revoke` | Admin-only revocation. |
| `POST /api/integrations/[integrationId]/ownership` | Admin-only explicit `responsible_admin_id` assignment. |
| `POST /api/integrations/[integrationId]/test` | Bounded, redacted transport test; zero talent, identity, run, checkpoint, or cursor writes. It shares rate/lease gates. |
| `GET/PUT /api/integrations/[integrationId]/mapping` | Existing mapping route, extended with strict REST pointers. |
| `POST /api/integrations/[integrationId]/preview` | Bounded read-only first page and persisted preview record. |
| `POST /api/integrations/[integrationId]/confirm` | Exact strict body and atomic binding check. |
| `POST /api/integrations/[integrationId]/sync` | Existing route, now real bounded REST execution; completed sync returns `200`. |
| `GET /api/integrations/[integrationId]/runs` | Existing list with additive redacted REST evidence. |
| `GET /api/integrations/[integrationId]/runs/[runId]` | Existing detail with bounded page/item evidence. |
| `POST /api/integrations/[integrationId]/pause` | Existing pause route. |
| `POST /api/integrations/[integrationId]/resume` | New explicit resume route. |

Common behavior:

- unauthenticated: `401`;
- forbidden role: `403`;
- missing/cross-tenant resource: identical generic `404`;
- active operation: `409`, with no I/O;
- exhausted rate budget: `429`, with no I/O;
- invalid config/payload/confirmation: `422`;
- request deadline: `504`;
- sanitized provider failure: `502`;
- no REST `202`;
- REST `next_sync_at` is always `null`.

CSV retains the existing import workflow. OAuth/webhook and CSV `sync` requests return an explicit unsupported-state error instead of creating zero-work completed runs.

## 10. S1-S9 Implementation Sequence

The S0 architecture/local-start gate is complete for S1-S8 implementation against injected local/fake transport. DPO, real-external egress, and production acceptance are independent gates and remain open.

1. **S1 - Contracts, persistence, migration, parity.** Add strict Zod contracts, public redacted DTOs, additive fields, `005_phase5_incremental_rest`, indexes, backfills, and memory-stub copy-on-write parity.
2. **S2 - Credential/config route layer.** Add tenant prechecks, admin-only secret/owner writes, credential-origin binding, config/test/readiness routes, and purpose-limited resolver boundaries while preserving CSV routes.
3. **S3 - Transport and gates.** Implement the injected `node:https` transport, exact-origin allowlist, IP classifier, DNS pinning, no redirects, body caps, retry, operation lease, rate gate, and zero-I/O `409`/`429` behavior.
4. **S4 - Evaluator and preview.** Extract the smallest pure Phase 2 record evaluator, add JSON Pointer extraction, strict local safety checks, bounded preview, persisted bindings, and exact confirmation.
5. **S5 - Executor and inactivity.** Implement the synchronous page executor, transactions, checkpoint replay, cap-retained continuation, reversible deletion/reactivation, and search/agent/Mongo ranking filtering. REST `next_sync_at` remains `null`.
6. **S6 - Focused UI.** Add REST wizard/drawer states, masked write-only credentials, test/mapping/preview/confirm/history, honest partial-failure and last-checkpoint retry, and no progress/SSE/cancellation claims.
7. **S7 - Unit/API/transaction tests.** Add transport/security, credential/tenant, PII/local-detector, API, sync, deletion, migration, concurrency, and Mongo transaction coverage, including the falsifying test below.
8. **S8 - Playwright.** Use a test-only fake adapter for complete flow, page-2 failure and retry, redaction, `409`/`429`/timeout, pause/empty/error, and mobile/accessibility states. No live third-party endpoint.
9. **S9 - Independent and Human gates.** Resolve Trust & Safety and Reviewer findings, run Human validation, require replica-set persistence evidence, and block final/external acceptance until DPO sign-off and controlled production-egress evidence exist.

## 11. Cheapest Falsifying Test

The discriminating test injects a transaction fault on page 2:

1. Page 1 contains one new talent and commits successfully with its page-1 watermark and page-2 continuation token.
2. Page 2 contains one changed record and one unchanged record. Inject a fault after evaluation, including a critical-audit fault variant.
3. Assert page 1 remains, while page 2 has zero durable talent, identity, item, page-evidence, counter, audit, lease-state, or checkpoint writes.
4. Assert the run is `failed`, `cursor_before/cursor_after` remain at page 1, the non-null page-2 token is retained, and no `incomplete` status is used.
5. Retry and assert it starts from the page-2 token with a new run ID, commits once without duplicate talent/identity/item, and preserves `shortlisted` and `match_ats`.
6. Run an inclusive full replay and assert every unchanged record is `ignored` and the cursor does not regress.

This test falsifies a non-transactional page model cheaper than a broad E2E suite.

## 12. Alternatives Rejected

| Alternative | Disposition |
| --- | --- |
| Standard `fetch` plus preflight DNS validation | Reject: DNS-to-connect TOCTOU/rebinding remains possible. |
| Follow source-provided URLs or support generic next-link/offset pagination | Reject: expands SSRF, redirect, and ordering surface; v1 needs only an opaque same-origin cursor token. |
| Worker, queue, SSE, polling progress, or cancellation | Reject: Phase 7 owns asynchronous execution and recovery. |
| Whole-run transaction | Reject: lock duration is too long and a page-2 failure would lose page 1. |
| Per-record transaction | Reject: cannot guarantee page-level atomicity for cursor, counters, evidence, and critical audit. |
| New REST config/checkpoint collection or talent purge | Reject: duplicates the authoritative integration model and violates reversible inactivity. |
| New HTTP package or proxy adapter | Reject: no need is shown; any package/proxy requires a separate Human and Trust & Safety gate. |
| Reuse model-backed `screenTextForInjection` unchanged | Reject: REST source data would leave the local trust boundary. |

## 13. Validation And Production Gates

No tests or runtime commands have been run for this design.

Focused S7/S8 evidence must cover:

- strict config and JSON Pointer contracts, duplicate/order/cursor failures, and body/page/operation caps;
- the SSRF/DNS/TLS/redirect matrix, no redirects, pinned lookup, and original Host/SNI/certificate host;
- no model backend call, protected/PII/prototype/injection rejection, and no secret/payload leakage;
- cross-tenant generic `404`, admin-only secret writes, credential-origin rebinding, and purpose-limited resolver tests;
- stale-preview hash/revision/credential/D7 races, exact confirmation body, zero preview writes, and invalidation;
- `409`/`429` zero-I/O, lease/CAS races, crash before/after commit, fencing, and cap-retained continuation;
- page-1 success/page-2 zero-write, critical audit rollback, new-run retry, ignored replay, and no cursor regression;
- reversible inactivity, unknown tombstone, reactivation, preserved process/match history, and no TTL/purge path;
- active search, agent discovery, and Mongo ranking count/query branches hiding only all-inactive talents;
- migration 005, memory parity, backward-compatible CSV behavior, route statuses, and truthful UI states.

After focused suites exist, the Human maintainer is expected to run the narrow tests, typecheck, full tests, build, focused Playwright, and full Playwright commands listed in [tasks.md](./tasks.md). Mongo transaction/restart evidence must run on a replica set with `DOCFLOW_MONGO_TRANSACTIONS=required`; an `auto` or standalone fallback is prohibited for external mode.

The 2026-12-25 Human architecture approval is satisfied for S1-S8 local/fake-transport implementation. Before any real external production test, preview, or sync request, all of the following independent gates remain mandatory:

- explicit DPO production acceptance and immutable evidence for the actual legal basis, consent, retention wording, deployment metadata, and responsible administrator;
- controlled approval of the deployment `DOCFLOW_REST_ALLOWED_ORIGINS` values and production egress;
- controlled synthetic endpoint transport-security tests, with no candidate PII in the smoke test;
- deployment allowlist review, replica-set verification with `DOCFLOW_MONGO_TRANSACTIONS=required`, and no proxy fallback;
- independent Trust & Safety and Reviewer closure for production acceptance.

## 14. Human Architecture Approval Recorded

On 2026-12-25, the Human maintainer replied "beleza pode continuar entao" to the required approval text. This is recorded as explicit acceptance of the complete architecture of record:

- D2 exact REST, pagination, bounds, pointer, cursor, and ordering contract;
- D3 checkpoint, inclusive replay, lease/fencing, cap-retained continuation, `failed` terminal status, and page-transaction boundary;
- D5 additive persistence, all-identities-inactive predicate, migration `005`, and reversible reactivation mechanics;
- D6 `node:https`, exact pinned-DNS behavior, no redirects, zero-I/O gates, and replica-set requirement;
- the exact `DOCFLOW_REST_ALLOWED_ORIGINS` environment contract and production allowlist process;
- the additive public route/DTO fields without serializing the existing `CredentialPublicSchema`;
- the decision to add no package or dependency.

The approval closes S0 as an architecture gate for S1-S8 local/fake-transport implementation and makes the D6 technical controls implementation requirements. It does not mark any implementation task done and does not authorize a real external test, preview, or sync.

The 90-day cadence is removed and is not part of that approval. DPO acceptance, external egress, deployment values, replica-set production evidence, and final production acceptance remain separate outstanding gates. None can be inferred from Human architecture approval, Trust & Safety guidance, syntactic D7 readiness, or local fake-transport evidence.

## 15. Rollback And Recovery

Rollback is additive and non-destructive:

- disable REST mutation UI and routes and hard-disable external egress;
- retain config, encrypted credentials, checkpoint, lease/rate state, identities, run/item evidence, and audit;
- do not drop fields or indexes, rewrite credentials, remove talent, or purge inactive records;
- resume after repair from the last atomically committed watermark/continuation, never from an arbitrary manually edited cursor;
- stop further tombstone processing if D5 behavior is suspect; correct reversible inactive state instead of deleting data;
- preserve existing CSV import, integration list/pause/history, and credential behavior.

## 16. Explicit Exclusions

- **Phase 6:** OAuth 2.0, token refresh/revocation, webhooks, HMAC/signature verification, and replay protection.
- **Phase 7:** durable queue/worker, scheduler, SSE, real-time progress, cancellation, and worker recovery.
- **Phase 8:** authorized email/CPF matching, fuzzy similarity, automatic merge, and human ambiguity deduplication.
- Also excluded: model/AI refresh, cursor editing, automatic purge/erasure, a new provider package, GraphQL/SOAP/files/plugins, and any real third-party network call in tests before DPO production acceptance.
