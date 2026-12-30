# Requirements — `phase1-persistence-and-security`

## Objective And Roadmap Alignment

Deliver **Fase 1 — Persistência e segurança** (priority **P0**, depends on **Fase 0** completed on 2026-12-22) on top of the active `docflow-next` TypeScript runtime. This change replaces remaining in-memory domain stores with tenant-scoped MongoDB persistence, introduces versioned migrations and replica-set transactions, enforces server-side company/recruiter authorization, encrypts integration credentials at rest, hardens log redaction, and adds append-only audit logging for sensitive mutations.

- **Roadmap:** [ROADMAP_ECOSSISTEMA_INTELIGENTE.md](../../../ROADMAP_ECOSSISTEMA_INTELIGENTE.md) — Fase 1 (P0).
- **Target runtime:** `docflow-next` (Next.js + TypeScript + MongoDB 7 replica set `rs0`).
- **Fail-closed posture:** production mode rejects `DOCFLOW_MEMORY_STUB=1`, `DOCFLOW_ALLOW_DEV_AUTH=1`, missing encryption keys, missing auth secrets, and standalone MongoDB when `DOCFLOW_MONGO_TRANSACTIONS=required`.

## Scope

**IN (Fase 1):**

1. Persistent MongoDB collections and compound tenant-scoped indexes for `talents`, `jobs`, `shortlist_notes`, `documents`, `document_chunks`, `document_access`, `documents_pdf.files`, `conversations`, `messages`, `match_results`, `processes`, `match_configs`, `integrations`, `integration_field_mappings`, `integration_sync_runs`, `integration_sync_items`, `talent_external_identities`, `webhook_events`, `integration_credentials`, `schema_migrations`, and `audit_logs` (preserving `moderation_audit`).
2. Idempotent versioned migrations (`schema_migrations`) with SHA-256 checksum verification and additive tenant backfill.
3. Replica-set transactions (`withTransaction`) configured via `DOCFLOW_MONGO_TRANSACTIONS=required|auto`.
4. Server-derived request context (`company_id`, `recruiter_id`, `role`, `auth_source`) with HMAC Bearer tokens, signed proxy headers, and explicit non-production dev/stub fallbacks.
5. Separate AES-256-GCM encrypted credential vault (`integration_credentials`) with canonical AAD, `key_version`, rotation, and revocation.
6. Append-only sensitive mutation audit log (`audit_logs`) with server-generated IDs/timestamps, redacted metadata, and fail-closed critical writes.
7. Recursive secret and PII redactor (`redactString`, `redactValue`, `safeLog`) with prototype-pollution safety.
8. Concurrency, tenant-isolation, and security regression tests (Batch 2+).

**OUT (explicitly excluded — Fases 2–10 / later phases):**

- CSV/Excel upload, column detection, mapping UI, and import preview (Fase 2).
- Explainable Match ATS recalculation UI, factor evidence, presets, and batch application (Fase 3).
- Operational pipeline drag-and-drop, interviews, SLAs, tasks, and notifications (Fase 4).
- External REST connector execution, pagination, retries, rate limiting, and cursors (Fase 5).
- OAuth 2.0 flows, token refresh execution, and inbound webhook processing endpoints (Fase 6).
- Asynchronous Redis queues, background workers, and sync SSE streaming (Fase 7).
- Advanced deduplication heuristics, similarity matching, and merge review UI (Fase 8).
- Contextual constellation visualization (Fase 9).
- Full Artemis RAG/vector search, evaluation harness, and advanced tracing (Fase 10).
- Full LGPD lifecycle automation, physical data retention/erasure workflows, or marketplace features (Fases 11–12).

## Entregas → Acceptance Criteria (EARS)

| Entrega (Fase 1) | AC IDs | Requirement |
| --- | --- | --- |
| 1. Banco persistente para talentos, vagas, matches e processos | `AC-01`, `AC-02` | Persistent MongoDB storage with tenant-scoped indexes; restart preserves all records. |
| 2. Persistência de conversas, decisões e histórico de ações | `AC-02`, `AC-03` | Conversations, messages, match results, and action history scoped by `company_id`. |
| 3. Migrações e transações do banco | `AC-04`, `AC-05`, `AC-06` | Versioned checksum-verified migrations, additive backfill, and replica-set transactions. |
| 4. Entidades de integração, Sync Run e item sincronizado | `AC-07` | Canonical schemas and compound unique indexes for integrations, mappings, sync runs, and items. |
| 5. Entidades de identidade externa | `AC-07` | Canonical `talent_external_identities` schema and unique `(company_id, source_id, source_talent_id)` index. |
| 6. Autorização por empresa e recrutador | `AC-08`, `AC-09`, `AC-10` | Server-derived context, role checks, fail-closed prod guards, and strict tenant isolation. |
| 7. Auditoria de todas as mutações sensíveis | `AC-11`, `AC-12` | Append-only `audit_logs` with redacted metadata and transactional/fail-closed critical writes. |
| 8. Armazenamento separado e criptografado de credenciais | `AC-13`, `AC-14` | AES-256-GCM vault in `integration_credentials`, zero plaintext/envelope exposure, key rotation & revocation. |
| 9. Proteção contra segredo em logs | `AC-15` | Recursive redaction of secrets, JWTs, URL credentials, API keys, PII, and dangerous prototype keys. |
| 10. Testes de concorrência e consistência | `AC-16` | Automated unit/integration coverage for tenant isolation, credential tampering, auth bypass, redaction, and concurrency. |

- **AC-01:** *When* the application restarts against persistent MongoDB, *the* system *shall* retain all `talents`, `jobs`, `shortlist_notes`, `documents`, `document_chunks`, `match_results`, and `processes` without resetting to fixtures.
- **AC-02:** *When* a query or mutation targets any domain collection, *the* repository *shall* filter and index by `company_id` so records from another company are never returned or mutated.
- **AC-03:** *When* chat turns or match decisions are saved, *the* persistence layer *shall* store `conversations`, `messages`, and `match_results` with `company_id`, `recruiter_id`, and timestamps without losing prior history.
- **AC-04:** *When* `getMongoDb()` initializes a database connection, *the* runner *shall* execute pending `schema_migrations` before `ensureCoreIndexes(db)` and fail with `MigrationError` if an already-applied version has a mismatched SHA-256 checksum.
- **AC-05:** *When* migration `001_phase1_tenant_and_indexes` runs against legacy documents missing `company_id`, *the* runner *shall* perform an additive backfill using `DOCFLOW_DEFAULT_COMPANY_ID` (and `DOCFLOW_DEFAULT_RECRUITER_ID` where applicable), drop legacy single-key unique indexes safely, and create compound tenant-scoped indexes.
- **AC-06:** *When* `withTransaction(fn)` executes outside memory stub mode, *the* runtime *shall* detect replica-set/mongos topology via `{ hello: 1 }`, execute `session.withTransaction` with `snapshot` read concern and `majority` write concern, and throw `MongoTransactionUnavailableError` on standalone MongoDB when `DOCFLOW_MONGO_TRANSACTIONS=required`.
- **AC-07:** *When* Phase 1 core indexes are created, *the* database *shall* enforce compound tenant-scoped uniqueness for `processes`, `match_configs`, `integrations`, `integration_field_mappings`, `integration_sync_runs`, `integration_sync_items`, `talent_external_identities`, and `webhook_events`.
- **AC-08:** *When* a request includes an `Authorization` header, *the* auth layer *shall* require a valid HMAC-SHA256 `Bearer` token verified via `crypto.timingSafeEqual` and reject malformed, wrong-signature, or expired tokens with `401` even in non-production stub/dev modes.
- **AC-09:** *When* `DOCFLOW_TRUST_PROXY_HEADERS=1` and `x-docflow-proxy-signature` is provided, *the* auth layer *shall* verify `DOCFLOW_PROXY_HMAC_SECRET`, enforce a ±60s timestamp window, and compare signatures with `crypto.timingSafeEqual`.
- **AC-10:** *When* `NODE_ENV=production` and either `DOCFLOW_ALLOW_DEV_AUTH=1` or `DOCFLOW_MEMORY_STUB=1` is set, *the* runtime *shall* fail closed with a configuration error and never fall back to a default context or in-memory store.
- **AC-11:** *When* a sensitive mutation executes, *the* audit module *shall* append an immutable entry to `audit_logs` with server-generated `audit_id` and `ts`, deeply redacted `metadata`, and optional MongoDB `session` participation.
- **AC-12:** *When* persisting a critical audit event (`critical !== false` and `DOCFLOW_AUDIT_STRICT !== '0'`) fails outside stub mode, *the* audit module *shall* rethrow the error so the mutation fails closed; `listAuditLogs` *shall* require `role: 'admin'` and filter strictly by `ctx.company_id`.
- **AC-13:** *When* encrypting an integration credential, *the* vault *shall* require a valid non-zero 32-byte key (from `DOCFLOW_CREDENTIALS_KEYS` or `DOCFLOW_CREDENTIALS_KEY`), generate a fresh 12-byte random IV per call, bind canonical AAD (`company_id:integration_id:credential_id:credential_type:key_version`), and store the AES-256-GCM envelope solely in `integration_credentials`.
- **AC-14:** *When* listing credentials, *the* vault *shall* enforce `admin` role, project `{ _id: 0, envelope: 0 }`, and never expose `ciphertext`, `iv`, `auth_tag`, or plaintext secrets; `decryptCredentialForServer` *shall* reject revoked credentials and throw `CredentialDecryptionError` on any integrity or AAD mismatch.
- **AC-15:** *When* `redactString`, `redactValue`, or `safeLog` processes arbitrary payloads or `Error` instances, *the* redactor *shall* mask Bearer tokens, JWTs, secret URL query params, connection-string credentials, API key prefixes, secret-named fields, optional PII patterns, circular references (`[Circular]`), excessive depth (`[MaxDepth]`), and skip `__proto__`, `constructor`, and `prototype`.
- **AC-16:** *When* Batch 2+ tests run, *the* suite *shall* verify concurrent transactions, duplicate key handling, cross-tenant rejection, auth tampering, credential AAD mismatch/rotation/revocation, audit fail-closed behavior, and log redaction edge cases.

## Security Blockers Resolution Checklist

- [x] **Blocker 1 — Unauthenticated / forged tenant context:** Server-derived `RequestContext` via HMAC-SHA256 Bearer tokens and HMAC-signed proxy headers (±60s window, `timingSafeEqual`); invalid headers always return `401`; prod rejects dev/stub flags.
- [x] **Blocker 2 — Cross-tenant data exposure / IDOR:** All entity indexes are prefixed with `company_id`; `credentials.ts` and `audit.ts` enforce `assertRole` and scope every query/mutation by `ctx.company_id`; Batch 2 applies scoping to all domain repositories and routes.
- [x] **Blocker 3 — Plaintext or hardcoded integration credentials:** Separate `integration_credentials` collection using AES-256-GCM with fresh 12-byte IV, canonical AAD, `key_version`, strict 32-byte non-zero key validation, zero hardcoded fallback outside non-prod stub ephemeral key, and `{ envelope: 0 }` projections.
- [x] **Blocker 4 — Secret / PII leakage in logs and error payloads:** Dedicated recursive `redactString` / `redactValue` / `safeLog` module strips secret keys, tokens, DSN credentials, API keys, PII, and arbitrary `Error` properties while blocking prototype-pollution keys; `authErrorResponse` returns safe structured errors.
- [x] **Blocker 5 — Missing or bypassable audit trail:** Append-only `audit_logs` with server-generated `audit_id` and `ts`, redacted metadata, transaction session support, fail-closed critical writes by default, and admin-only tenant-scoped read access.
- [x] **Blocker 6 — Non-atomic multi-document writes & unversioned schema drift:** Single-node MongoDB replica set `rs0` with persistent volume in Compose, topology-aware `withTransaction` (`required` default), and checksum-verified `schema_migrations` executed before index creation.

## Documented Architectural Decisions

- **D1 — Auth Strategy:** Use HMAC-SHA256 signed `Bearer` tokens (`DOCFLOW_AUTH_SECRET`) and optional HMAC-signed reverse-proxy headers (`DOCFLOW_TRUST_PROXY_HEADERS=1` + `DOCFLOW_PROXY_HMAC_SECRET`, ±60s window). Non-production `DOCFLOW_MEMORY_STUB=1` and `DOCFLOW_ALLOW_DEV_AUTH=1` provide local development fallbacks only when no `Authorization` or proxy signature header is supplied; both flags throw in `NODE_ENV=production`.
- **D2 — Transactions & Topology:** Run `mongo:7` as single-node replica set `rs0` in `docker-compose.yml` with a named `mongo_data` volume and idempotent `rs.initiate` healthcheck. Control transaction enforcement via `DOCFLOW_MONGO_TRANSACTIONS=required|auto` (default `required`). Standalone topologies fail closed in `required` mode and log a single warning in `auto` mode.
- **D3 — Credential Vault:** Store encrypted integration secrets separately in `integration_credentials` using AES-256-GCM (`aes-256-gcm`), 12-byte random IV, 16-byte auth tag, versioned env keys (`DOCFLOW_CREDENTIALS_KEYS` + `DOCFLOW_CREDENTIALS_ACTIVE_KEY_VERSION` or single `DOCFLOW_CREDENTIALS_KEY`), and canonical AAD bound to tenant, integration, credential ID, type, and key version.
- **D4 — Additive Tenant Backfill:** Backfill legacy documents lacking `company_id` additively to `DOCFLOW_DEFAULT_COMPANY_ID` (default `'default'`) and missing `recruiter_id` on `shortlist_notes`/`document_access` to `DOCFLOW_DEFAULT_RECRUITER_ID` (default `'MR.ROBOT'`) via `001_phase1_tenant_and_indexes` before replacing legacy single-key unique indexes.
