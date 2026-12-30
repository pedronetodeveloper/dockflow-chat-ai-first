# Design — `phase1-persistence-and-security`

## 1. MongoDB Collections & Tenant-Scoped Indexes

All tenant-owned collections prefix their query and unique indexes with `company_id` (or `metadata.company_id` for GridFS files). `moderation_audit` is preserved untouched with its existing TTL index managed by `docflow-next/src/lib/moderation/audit.ts`.

| Collection | Status | Key Fields | Indexes |
| --- | --- | --- | --- |
| `talents` | Existing (backfilled) | `company_id`, `talent_id`, `shortlisted`, `seniority` | `{ company_id: 1, talent_id: 1 }` (unique); `{ company_id: 1, shortlisted: 1, seniority: 1, talent_id: 1 }` |
| `jobs` | Existing (backfilled) | `company_id`, `job_id`, `status` | `{ company_id: 1, job_id: 1 }` (unique); `{ company_id: 1, status: 1, job_id: 1 }` |
| `shortlist_notes` | Existing (backfilled) | `company_id`, `talent_id`, `recruiter_id` | `{ company_id: 1, talent_id: 1 }` (unique) |
| `documents` | Existing (backfilled) | `company_id`, `document_id`, `sha256`, `talent_id`, `status` | `{ company_id: 1, document_id: 1 }` (unique); `{ company_id: 1, sha256: 1 }` (unique); `{ company_id: 1, talent_id: 1, status: 1 }` |
| `document_chunks` | Existing (backfilled) | `company_id`, `chunk_id`, `document_id`, `page`, `chunk_index`, `talent_id` | `{ company_id: 1, chunk_id: 1 }` (unique); `{ company_id: 1, document_id: 1, page: 1, chunk_index: 1 }`; `{ company_id: 1, talent_id: 1 }` |
| `document_access` | Existing (backfilled) | `company_id`, `document_id`, `recruiter_id`, `ts` | `{ company_id: 1, document_id: 1, ts: -1 }` |
| `documents_pdf.files` | Existing (backfilled) | `metadata.company_id`, `metadata.document_id` | `{ 'metadata.company_id': 1, 'metadata.document_id': 1 }` (unique) |
| `conversations` | Existing (backfilled) | `company_id`, `session_id`, `recruiter_id`, `last_message_at` | `{ company_id: 1, session_id: 1 }` (unique); `{ company_id: 1, recruiter_id: 1, last_message_at: -1 }` |
| `messages` | Existing (backfilled) | `company_id`, `session_id`, `created_at` | `{ company_id: 1, session_id: 1, created_at: -1 }` |
| `match_results` | Existing (backfilled) | `company_id`, `job_id`, `session_id`, `created_at` | `{ company_id: 1, job_id: 1, created_at: -1 }`; `{ company_id: 1, session_id: 1, created_at: -1 }` |
| `moderation_audit` | Preserved | `sessionId`, `stage`, `action`, `createdAt` | `{ createdAt: 1 }` TTL (owned by `moderation/audit.ts`) |
| `schema_migrations` | New | `version`, `name`, `checksum`, `status`, `applied_at`, `duration_ms` | `{ version: 1 }` (unique) |
| `processes` | New | `company_id`, `process_id`, `talent_id`, `job_id`, `stage` | `{ company_id: 1, process_id: 1 }` (unique); `{ company_id: 1, job_id: 1, stage: 1 }`; `{ company_id: 1, talent_id: 1 }` |
| `match_configs` | New | `company_id`, `job_id`, `version`, `active`, `weights` | `{ company_id: 1, job_id: 1, version: -1 }` (unique); `{ company_id: 1, job_id: 1, active: 1 }` |
| `integrations` | New | `company_id`, `integration_id`, `status`, `updated_at` | `{ company_id: 1, integration_id: 1 }` (unique); `{ company_id: 1, status: 1, updated_at: -1 }` |
| `integration_field_mappings` | New | `company_id`, `integration_id`, `source_field`, `target_field` | `{ company_id: 1, integration_id: 1, source_field: 1 }` (unique) |
| `integration_sync_runs` | New | `company_id`, `sync_run_id`, `integration_id`, `started_at` | `{ company_id: 1, sync_run_id: 1 }` (unique); `{ company_id: 1, integration_id: 1, started_at: -1 }` |
| `integration_sync_items` | New | `company_id`, `sync_run_id`, `source_record_id`, `integration_id`, `status` | `{ company_id: 1, sync_run_id: 1, source_record_id: 1 }` (unique); `{ company_id: 1, integration_id: 1, status: 1 }` |
| `talent_external_identities` | New | `company_id`, `source_id`, `source_talent_id`, `talent_id` | `{ company_id: 1, source_id: 1, source_talent_id: 1 }` (unique); `{ company_id: 1, talent_id: 1 }` |
| `webhook_events` | New | `company_id`, `integration_id`, `event_id`, `status`, `received_at` | `{ company_id: 1, integration_id: 1, event_id: 1 }` (unique); `{ company_id: 1, status: 1, received_at: -1 }` |
| `integration_credentials` | New | `company_id`, `credential_id`, `integration_id`, `credential_type`, `envelope`, `key_version`, `revoked_at` | `{ company_id: 1, credential_id: 1 }` (unique); `{ company_id: 1, integration_id: 1, revoked_at: 1 }` |
| `audit_logs` | New | `audit_id`, `company_id`, `recruiter_id`, `role`, `action`, `entity_type`, `entity_id`, `outcome`, `source`, `metadata`, `ts` | `{ audit_id: 1 }` (unique); `{ company_id: 1, ts: -1 }`; `{ company_id: 1, entity_type: 1, entity_id: 1, ts: -1 }`; `{ company_id: 1, action: 1, ts: -1 }` |

## 2. Migration & Transaction Architecture

### Initialization Order (`src/lib/db/mongo.ts`)
```text
getMongoDb()
  ├─ Rejects NODE_ENV=production + DOCFLOW_MEMORY_STUB=1
  ├─ Connects singleton MongoClient (exported via getMongoClient())
  ├─ Runs runPendingMigrations(db)   // backfill + drop legacy single-key unique indexes
  └─ Runs ensureCoreIndexes(db)      // idempotently creates all canonical compound indexes
```
Running `runPendingMigrations(db)` prior to `ensureCoreIndexes(db)` prevents `IndexOptionsConflict` and duplicate-key failures when upgrading existing single-tenant databases.

### Migration Runner (`src/lib/db/migrations.ts`)
- Tracks applied versions in `schema_migrations` with `{ version, name, checksum, status, applied_at, duration_ms }`.
- Checksum is SHA-256 of `${version}:${name}`. Mismatched checksum on an `'applied'` migration throws `MigrationError` immediately.
- Migration `001_phase1_tenant_and_indexes`:
  1. Backfills missing/null `company_id` across `talents`, `jobs`, `shortlist_notes`, `documents`, `document_chunks`, `document_access`, `conversations`, `messages`, `match_results`, and `metadata.company_id` on `documents_pdf.files`.
  2. Backfills missing/null `recruiter_id` on `shortlist_notes` and `document_access`.
  3. Drops legacy single-key unique indexes (`talent_id_1`, `job_id_1`, `document_id_1`, `sha256_1`, `chunk_id_1`, `metadata.document_id_1`), ignoring Mongo error codes `27` (`IndexNotFound`) and `26` (`NamespaceNotFound`).
  4. Creates compound tenant-scoped unique indexes for upgraded collections.

### Transaction Helper (`src/lib/db/transactions.ts`)
- Detects replica-set/mongos support once per `MongoClient` instance via `WeakMap<MongoClient, boolean>` using `db.admin().command({ hello: 1 })` (`Boolean(hello.setName || hello.msg === 'isdbgrid')`).
- Reads `DOCFLOW_MONGO_TRANSACTIONS` (`'required'` default, or `'auto'`).
- In stub mode: executes `fn(undefined)`.
- On replica-set/mongos: executes `session.withTransaction(() => fn(session), { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } })` and ends the session in `finally`.
- On standalone: throws `MongoTransactionUnavailableError` in `'required'` mode; logs one-time redacted warning and executes `fn(undefined)` in `'auto'` mode.

## 3. Auth Boundary (`src/lib/auth/context.ts`)

- Zod contract `RequestContextSchema`: `company_id`, `recruiter_id`, `role` (`admin | recruiter | viewer`), `auth_source` (`bearer_hmac | trusted_proxy | memory_stub | dev_fallback`), optional `request_id`.
- Resolution precedence in `requireRequestContext(request?)`:
  1. `Authorization` header present → MUST be valid `Bearer <payloadB64>.<sigB64>` HMAC-SHA256 using `DOCFLOW_AUTH_SECRET` and `crypto.timingSafeEqual`; rejects expired/malformed tokens with `401` even in dev/stub mode.
  2. `DOCFLOW_TRUST_PROXY_HEADERS=1` and `x-docflow-proxy-signature` present → verifies `x-docflow-company-id`, `x-docflow-recruiter-id`, `x-docflow-role`, `x-docflow-proxy-timestamp` (within ±60s) against `DOCFLOW_PROXY_HMAC_SECRET` via `crypto.timingSafeEqual`.
  3. Non-prod `DOCFLOW_MEMORY_STUB=1` → returns default context with `auth_source: 'memory_stub'`.
  4. Non-prod `DOCFLOW_ALLOW_DEV_AUTH=1` → returns default context with `auth_source: 'dev_fallback'`.
  5. Otherwise throws `AuthError(401, 'unauthorized', ...)`.
- `NODE_ENV=production` with `DOCFLOW_ALLOW_DEV_AUTH=1` or `DOCFLOW_MEMORY_STUB=1` throws `AuthConfigurationError`.
- `assertRole(ctx, allowed)` enforces RBAC (`403 forbidden`).

## 4. Credential Vault & AAD Format (`src/lib/security/credentials.ts`)

- Stored solely in `integration_credentials` (separate from `integrations`).
- Keys loaded from `DOCFLOW_CREDENTIALS_KEYS` (JSON map of version → base64 32-byte key) + `DOCFLOW_CREDENTIALS_ACTIVE_KEY_VERSION`, or single `DOCFLOW_CREDENTIALS_KEY`. All keys must decode to exactly 32 non-zero bytes. No hardcoded fallback key; ephemeral random 32-byte key on `globalThis` allowed only in non-prod `DOCFLOW_MEMORY_STUB=1`.
- Encryption: AES-256-GCM with fresh 12-byte random IV per call and 16-byte authentication tag.
- Canonical AAD:
  ```text
  UTF-8(`${company_id}:${integration_id}:${credential_id}:${credential_type}:${key_version}`)
  ```
- Read API (`listCredentials`) requires `admin` role and projects `{ _id: 0, envelope: 0 }`.
- Server-only decryption (`decryptCredentialForServer`) requires `admin`, rejects revoked credentials, verifies envelope shape/IV/tag lengths, and maps all crypto errors to `CredentialDecryptionError`.

## 5. Append-Only Audit Log (`src/lib/security/audit.ts`)

- Persists to `audit_logs` (distinct from `moderation_audit`).
- Server-generated `audit_id` (`crypto.randomUUID()`) and `ts` (ISO string).
- `metadata` is deeply sanitized via `redactValue(metadata, { redactPii: true })`.
- Accepts optional MongoDB `session` so audit entries commit atomically with domain mutations.
- Fail-closed by default when `options.critical !== false` and `DOCFLOW_AUDIT_STRICT !== '0'`.
- `listAuditLogs` enforces `admin` role and scopes strictly by `company_id: ctx.company_id`.

## 6. Recursive Log Redactor (`src/lib/security/redact.ts`)

- `redactString`: masks `Bearer` tokens, JWTs, secret URL query parameters, Mongo/Redis DSN credentials, API key prefixes (`sk-...`, `AKIA...`), and optionally PII via `maskText` imported directly from `@/lib/moderation/backends/regex` (avoiding circular dependencies).
- `redactValue`: recursively clones objects/arrays up to `maxDepth` (default 8, returns `'[MaxDepth]'`), detects cycles via `WeakSet` (`'[Circular]'`), skips `__proto__`/`constructor`/`prototype`, redacts normalized secret key names (`password`, `secret`, `token`, `apikey`, `authorization`, `envelope`, `ciphertext`, `authtag`, etc.), safely extracts `{ name, message, stack }` from `Error` instances, converts `Date` → ISO string and `bigint` → string, and bounds overly long strings/arrays.
- `safeLog.{info,warn,error}` writes single-line redacted JSON to `stdout`/`stderr`.

## 7. Route Cutover Map (Batch 2+)

| Surface | Batch 1 | Batch 2+ Cutover Action |
| --- | --- | --- |
| `/api/talents`, `/api/talents/[talentId]`, `/api/talents/from-document` | Foundation & indexes ready | Require `requireRequestContext`, pass `ctx`, audit mutations |
| `/api/jobs`, `/api/jobs/[jobId]` | Foundation & indexes ready | Require `requireRequestContext`, pass `ctx`, audit open/close/delete |
| `/api/processes` | Collection & seed ready | Replace `ecosystemStore.processes` with Mongo repo + `withTransaction` + audit |
| `/api/integrations`, `/api/integrations/[integrationId]` | Vault & indexes ready | Replace `ecosystemStore.integrations` with Mongo repo + vault refs + audit |
| `/api/documents`, `/api/documents/[documentId]` | Indexes & backfill ready | Scope GridFS/metadata/chunks/access by `ctx.company_id` |
| `/api/chat/*` | Indexes & backfill ready | Scope `conversations`, `messages`, `match_results` by `ctx.company_id` |
| `/api/health` | Ready | Preserve `200`/`503` semantics; verify Mongo connectivity without leaking URIs |

## 8. Trade-offs & Rollback

- **Single-node replica set `rs0`:** Slightly heavier startup (initial `rs.initiate`) in exchange for real ACID multi-document transactions and production parity locally.
- **Fail-closed defaults:** Requires explicit env configuration (`DOCFLOW_AUTH_SECRET`, `DOCFLOW_CREDENTIALS_KEY`, `MONGODB_URI?replicaSet=rs0`) in production, preventing accidental insecure boot.
- **Rollback procedure:**
  1. Keep backups/snapshots of MongoDB before running `001_phase1_tenant_and_indexes`.
  2. Because backfill is strictly additive (`company_id` / `recruiter_id`), rolling back application code to Fase 0 remains data-compatible if single-tenant IDs remain unique within the default company.
  3. If a schema rollback is required, restore the pre-migration snapshot or drop newly added Phase 1 collections (`schema_migrations`, `audit_logs`, `integration_credentials`, etc.) only after human sign-off.
