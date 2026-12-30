# Design — `phase2-csv-excel-import`

## 1. Context & Verified Existing Building Blocks

Fase 2 builds directly on the TypeScript/MongoDB foundation completed in Fase 1 (`phase1-persistence-and-security`, archived concurrently under `openspec/changes/archive/phase1-persistence-and-security/`).

Existing modules reused without duplicating domain stores:

| Existing Module | Reused Capabilities |
| --- | --- |
| [docflow-next/src/lib/integrations.ts](../../../docflow-next/src/lib/integrations.ts) | `getIntegration`, `saveFieldMapping`, `registerExternalIdentity`, `recordSyncItem`, `IntegrationNotFoundError`, `IntegrationConflictError`, `integration_sync_runs`, `integration_sync_items`, `talent_external_identities` |
| [docflow-next/src/lib/talents.ts](../../../docflow-next/src/lib/talents.ts) | `TalentSenioritySchema`, `TalentSchema`, `TalentCreateSchema`, `TALENT_ID_PATTERN` (`/^TAL_[0-9]{3,}$/`), `createTalent` |
| [docflow-next/src/lib/db/mongo.ts](../../../docflow-next/src/lib/db/mongo.ts) | `getMongoDb`, `isMemoryStubMode`, `ensureCoreIndexes` |
| [docflow-next/src/lib/db/transactions.ts](../../../docflow-next/src/lib/db/transactions.ts) | `withTransaction` (`snapshot` read concern, `majority` write concern, `DOCFLOW_MONGO_TRANSACTIONS=required`) |
| [docflow-next/src/lib/db/migrations.ts](../../../docflow-next/src/lib/db/migrations.ts) | `runPendingMigrations`, SHA-256 checksums, `schema_migrations` (`PHASE1_MIGRATIONS` export preserved untouched) |
| [docflow-next/src/lib/auth/context.ts](../../../docflow-next/src/lib/auth/context.ts) | `requireRequestContext`, `assertRole`, `authErrorResponse`, `RequestContext` |
| [docflow-next/src/lib/security/audit.ts](../../../docflow-next/src/lib/security/audit.ts) | `recordAuditEvent` (append-only `audit_logs`, optional MongoDB `session`, fail-closed critical writes) |
| [docflow-next/src/lib/security/redact.ts](../../../docflow-next/src/lib/security/redact.ts) | `redactString`, `redactValue`, `safeLog` |
| [docflow-next/src/lib/moderation/index.ts](../../../docflow-next/src/lib/moderation/index.ts) | `moderate(..., { stage: 'document', locale: 'pt-BR' })` for prompt-injection & policy screening |
| [docflow-next/src/lib/moderation/backends/regex.ts](../../../docflow-next/src/lib/moderation/backends/regex.ts) | `piiFields`, `maskText` (**warning:** `CPF_RE`, `EMAIL_RE`, and `PHONE_RE` carry the `/g` flag and are stateful across `.test()` calls — always call `piiFields`/`maskText` or construct `new RegExp(re.source)`, never call `.test()` directly on exported `/g` regexes!) |

## 2. Existing Codebase Gaps Closed by Phase 2

Five concrete gaps verified in the current codebase are closed inside Phase 2 (`S2`–`S3`):

1. **Tighten `FieldMappingEntrySchema` & `saveFieldMapping` ([docflow-next/src/lib/integrations.ts](../../../docflow-next/src/lib/integrations.ts)):**
   - Currently `target_field` is `z.string().trim().min(1).max(128)` and `transform` is `z.string().max(64).optional()`, and `saveFieldMapping` only checks duplicate `source_field`.
   - Update to strict allowlist enums (`ImportTargetFieldSchema` excluding internal fields and `match_ats` per `D5`; `ImportTransformSchema` = `'text' | 'list' | 'seniority_enum'`), reject duplicate `target_field`, reject `__proto__`/`constructor`/`prototype`, and reject PII/protected-attribute `source_field` names.
2. **Sanitize `integration_sync_items` in `recordSyncItem` ([docflow-next/src/lib/integrations.ts](../../../docflow-next/src/lib/integrations.ts)):**
   - Currently `recordSyncItem` persists `parsed.external_id` and `parsed.error_message` verbatim.
   - Sanitize `error_message` with `redactString(..., { redactPii: true })` / `maskText(...)` and a length cap (e.g., `500` chars); validate `external_id` against PII detectors and reject/mask raw PII before writing to `integration_sync_items`.
3. **Add missing repository helpers in [docflow-next/src/lib/integrations.ts](../../../docflow-next/src/lib/integrations.ts):**
   - `getFieldMappings(ctx, integrationId)` to retrieve saved default mappings per integration.
   - `updateExternalIdentityHash(ctx, { integration_id, external_id, content_hash }, { session })` for transactional updates when an existing talent changes.
   - `getSyncRunWithItems(ctx, integrationId, runId, { page, limit })` and batch lookup `findExternalIdentitiesBySourceIds(ctx, integrationId, externalIds)` to avoid N+1 queries during preview generation.
4. **Harden `createTalent` & bulk ID allocation ([docflow-next/src/lib/talents.ts](../../../docflow-next/src/lib/talents.ts)):**
   - Currently `nextTalentId()` scans every `talent_id` in the company collection per insert — unsuitable and collision-prone inside bulk import transactions. Add a batch allocator helper that reads the current max numeric suffix once inside the transaction session and reserves contiguous `TAL_XXX` IDs for all `create` rows.
   - Add strict length caps on `TalentCreateSchema` text/list fields (`display_name`, `role`, `summary`, `availability`, `location`, item length in `skills`/`domains`).
   - Stop logging raw `role` in `createTalent` audit metadata (lines currently emit `{ role, seniority }`); emit `{ seniority, skills_count, domains_count }` or redacted safe metadata only.
5. **Preserve `PHASE1_MIGRATIONS` export in [docflow-next/src/lib/db/migrations.ts](../../../docflow-next/src/lib/db/migrations.ts):**
   - `src/__tests__/migrationsAndTransactions.test.ts` imports `PHASE1_MIGRATIONS` directly. Keep `PHASE1_MIGRATIONS` unchanged, introduce `PHASE2_MIGRATIONS` containing `002_phase2_import_staging`, and export/iterate `ALL_MIGRATIONS = [...PHASE1_MIGRATIONS, ...PHASE2_MIGRATIONS]` inside `runPendingMigrations`.

## 3. MongoDB Staging Collections & TTL Indexes

Added via migration `002_phase2_import_staging` and mirrored in `ensureCoreIndexes(db)` inside [docflow-next/src/lib/db/mongo.ts](../../../docflow-next/src/lib/db/mongo.ts).

| Collection | Key Fields | Indexes |
| --- | --- | --- |
| `import_batches` | `company_id`, `batch_id`, `integration_id`, `status`, `file_format` (`csv`; `xlsx` deferred per `D1`), `encoding`, `delimiter`, `headers[]`, `blocked_headers[]`, `dropped_unmapped_count`, `auto_mapping[]`, `active_mapping[]`, `summary` (`total_rows`, `create`, `update`, `duplicate`, `ignored`, `invalid`, `pii_blocked`), `preview_hash` (`sha256` hex \| `null`), `sync_run_id` (`string` \| `null`), `created_by`, `created_at`, `updated_at`, `committed_at`, `expires_at` (`Date` \| `null`) | `{ company_id: 1, batch_id: 1 }` (unique); `{ company_id: 1, integration_id: 1, created_at: -1 }`; `{ company_id: 1, status: 1, updated_at: -1 }`; `{ expires_at: 1 }` TTL `{ expireAfterSeconds: 0 }` |
| `import_batch_rows` | `company_id`, `batch_id`, `row_index` (1-based data row), `external_id_hash` (SHA-256 hex or sanitized non-PII key), `external_id_safe` (sanitized non-PII display id \| `null`), `action` (`create` \| `update` \| `duplicate` \| `ignored` \| `invalid` \| `pii_blocked`), `existing_talent_id` (`string` \| `null`), `content_hash` (`string` \| `null`), `normalized` (strictly allowlisted, sanitized, PII-free `TalentNormalized` \| `null` — ALWAYS `null` for `pii_blocked`), `reason_codes[]`, `pii_types[]` (category tags only, e.g., `'cpf'`, `'email'`), `expires_at` (`Date`) | `{ company_id: 1, batch_id: 1, row_index: 1 }` (unique); `{ company_id: 1, batch_id: 1, action: 1, row_index: 1 }`; `{ expires_at: 1 }` TTL `{ expireAfterSeconds: 0 }` |

**TTL behavior (`D4`):**
- On `uploaded`, `mapped`, and `previewed`, both `import_batches.expires_at` and every `import_batch_rows.expires_at` are set to `new Date(Date.now() + 24 * 60 * 60 * 1000)` (BSON `Date`, required by MongoDB TTL monitor).
- On `committed`, `import_batches.expires_at` is set to `null` so MongoDB's TTL monitor skips the summary document (preserving audit trail), while `import_batch_rows` expire automatically after 24 hours.
- On `cancelled`, `import_batch_rows` are deleted immediately inside the transaction and `import_batches.status` becomes `'cancelled'` with `expires_at` retained (24h).
- Note: MongoDB's TTL monitor runs approximately every 60 seconds, so server-side checks MUST also reject batches where `expires_at !== null && expires_at.getTime() <= Date.now()` with `409` (`expired`) regardless of whether MongoDB has swept the doc yet.

**No raw file bytes or raw unmapped columns:**
- Uploaded bytes live solely in bounded memory during the `POST .../imports` request and are released immediately after header extraction + in-memory staged parse (or bounded transient column cache strictly avoided — see below!).
- **Important architectural choice for 2-step upload → mapping:**
  Because we MUST discard raw file bytes and unmapped columns AND enforce zero raw PII persistence, the 4-step wizard has two safe options for mapping → preview:
  1. **Single-pass upload + auto-detect (`POST .../imports`) returning headers/auto-mapping**, where the browser holds the local `File` object in memory solely for Step 2 and **re-uploads the file alongside the confirmed manual mapping** to `PUT .../imports/[batchId]/mapping` (`multipart/form-data`) — **recommended** because zero unmapped raw cell data or raw bytes ever touch MongoDB, Redis, or server disk between Step 1 and Step 2!
  2. In case a client calls `PUT .../mapping` with JSON only against a default mapping saved on Step 1, it is supported only if Step 1 already carried `mapping` (single-request upload+map for API callers).
  - *Trade-off:* the browser sends the ≤10 MiB CSV file twice during interactive wizard flow (negligible on HTTPS/localhost) in exchange for **mathematically zero** unmapped/raw PII ever resting on the server between steps.

## 4. Batch State Machine

```mermaid
stateDiagram-v2
  [*] --> uploaded : POST /imports (magic-byte, limits, headers, auto-map)
  uploaded --> mapped : PUT /imports/:batchId/mapping (re-parse w/ allowlist + PII/moderation guards)
  mapped --> previewed : preview_hash computed & import_batch_rows saved
  previewed --> previewed : PUT /imports/:batchId/mapping (remapping invalidates old preview_hash)
  previewed --> committing : POST /imports/:batchId/commit (confirmed=true, preview_hash match, atomic CAS)
  committing --> committed : withTransaction success (talents, identities, sync_run, audit_logs)
  committing --> previewed : transaction abort / error (rollback restores previewed)
  uploaded --> cancelled : DELETE /imports/:batchId
  mapped --> cancelled : DELETE /imports/:batchId
  previewed --> cancelled : DELETE /imports/:batchId
  uploaded --> expired : expires_at <= now
  mapped --> expired : expires_at <= now
  previewed --> expired : expires_at <= now
  committed --> [*]
  cancelled --> [*]
  expired --> [*]
```

Note: `mapped` → `previewed` executes inside a single server operation so clients observe `previewed` as soon as mapping completes; `mapped` is preserved as an explicit state in the contract for observability and audit clarity.

## 5. End-to-End Data Flow

```mermaid
flowchart TD
  A[Browser ImportWizardModal / API Client] -->|multipart <= 10 MiB CSV + Auth| B[POST /imports]
  B --> C{Auth + RBAC + Tenant + Magic-Byte/Limits}
  C -->|fail| X[401/403/404/413/415/422]
  C -->|ok| D[encoding.ts + parser.ts]
  D --> E[Extract headers + columnMatcher.ts + piiGuard header blocklist]
  E --> F[Discard raw bytes; save import_batches status=uploaded]
  F --> G[Step 2: User confirms manual allowlist mapping]
  G -->|multipart file + mapping JSON| H[PUT /imports/:batchId/mapping]
  H --> I[Re-validate file, drop unmapped cols, normalize.ts]
  I --> J[piiGuard.ts cell scan + moderate stage=document]
  J --> K[Simple dedupe vs talent_external_identities + intra-file]
  K --> L[Compute canonical preview_hash; save import_batch_rows TTL 24h]
  L --> M[Discard raw bytes; Step 3: Paginated sanitized preview]
  M --> N[Step 4: Explicit checkbox + confirmed=true + preview_hash]
  N --> O[POST /imports/:batchId/commit]
  O --> P{Verify preview_hash & atomic CAS previewed->committing}
  P -->|mismatch/expired/race| Q[409 Conflict]
  P -->|ok| R[withTransaction: bulkWrite chunks of 500]
  R --> S[talents + talent_external_identities + sync_run + sanitized sync_items + audit_logs]
  S --> T[import_batches status=committed, expires_at=null]
```

## 6. Pure Module Map (`docflow-next/src/lib/imports/`)

| Module | Responsibility | Pure / IO |
| --- | --- | --- |
| `schemas.ts` | Zod contracts for target fields, transforms, mapping, batch status, row actions, commit request (`.strict()`), preview summary, API responses, error classes, and limit constants (`IMPORT_LIMITS`). | Pure |
| `encoding.ts` | BOM inspection, encoding detection (`utf-8-bom`, `utf-8`, `utf-16le`, `utf-16be`, `windows-1252`), delimiter scoring (`,`, `;`, `\t`), invalid byte / null-byte rejection. | Pure |
| `parser.ts` | Zero-dependency RFC 4180 CSV parser (quoted fields, embedded newlines, escaped quotes, row/col/cell limits, timeout) + file extension/MIME/magic-byte guard (rejects `.xlsx`/`.xls`/`.xlsm`/`.xlsb`/`.ods` with `415 excel_not_enabled`, ZIP, OLE2, PDF, ELF, Mach-O, PE/MZ, HTML/SVG/XML, null-byte filenames). | Pure |
| `xlsxAdapter.ts` | *(Deferred — out of initial cut per `D1` 2026-12-23)* Future lazy dynamic `import('exceljs')` wrapper once approved; npm `xlsx` (`0.18.5`) strictly banned. | Deferred |
| `columnMatcher.ts` | PT-BR/EN heuristic synonym table mapping normalized headers to `ImportTargetField` while rejecting PII and protected-attribute headers first. | Pure |
| `normalize.ts` | HTML/script/control-char strip, Unicode NFC, formula prefix neutralization (`/^[=+\-@\t\r]/`), PT-BR/EN seniority alias map, list split & case-insensitive dedup (max 32), canonical SHA-256 `content_hash`. | Pure |
| `piiGuard.ts` | Extended header + cell-value scanner: CPF with mod-11 check-digit validation, RG, CNPJ, email, BR/E.164 phone, CEP/street address, birthdate, protected-attribute blocklist; calls `piiFields`/`maskText` safely (never `.test()` on exported `/g` regexes); wraps `moderate(..., { stage: 'document', locale: 'pt-BR' })`. | Pure / Moderation |
| `previewHash.ts` | Deterministic SHA-256 hash over `{ batch_id, company_id, integration_id, active_mapping, ordered rows: [{ row_index, action, external_id_hash, content_hash, existing_talent_id }] }`. | Pure |
| `service.ts` | Orchestrates `createImportBatch`, `mapAndPreviewImportBatch`, `listImportBatches`, `getImportBatch`, `listImportBatchRows`, `commitImportBatch`, `cancelImportBatch` across MongoDB + `withTransaction` + `ecosystemStore` stub parity + `audit_logs`. | IO |

## 7. Zod Contract Outlines (`src/lib/imports/schemas.ts`)

```ts
// Approved allowlist — excludes internal fields (company_id, talent_id, shortlisted,
// source_id, source_talent_id, content_hash, sync_*) and match_ats per D5.
export const ImportTargetFieldSchema = z.enum([
  'external_id',
  'display_name',
  'role',
  'seniority',
  'skills',
  'domains',
  'summary',
  'availability',
  'location',
]);

export const ImportTransformSchema = z.enum(['text', 'list', 'seniority_enum']);

export const ImportBatchStatusSchema = z.enum([
  'uploaded',
  'mapped',
  'previewed',
  'committing',
  'committed',
  'cancelled',
  'expired',
]);

export const ImportRowActionSchema = z.enum([
  'create',
  'update',
  'duplicate',
  'ignored',
  'invalid',
  'pii_blocked',
]);

export const ImportMappingEntrySchema = z
  .object({
    source_field: z.string().trim().min(1).max(128),
    target_field: ImportTargetFieldSchema,
    transform: ImportTransformSchema.default('text'),
    required: z.boolean().default(false),
  })
  .strict();

// .strict() rejects client bypass flags (force, include_invalid, include_pii, etc.).
export const ImportCommitRequestSchema = z
  .object({
    confirmed: z.literal(true),
    preview_hash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
```

`IMPORT_LIMITS` (from `D2`, approved `2026-12-23`):
- `maxBytes`: `10 * 1024 * 1024` (10 MiB)
- `defaultMaxRows`: `1_000`
- `hardMaxRows`: `5_000` (configurable via `DOCFLOW_IMPORT_MAX_ROWS`, clamped `1..5000`)
- `maxColumns`: `100`
- `maxCellLength`: `4_000`
- `parseTimeoutMs`: `10_000`
- `stagingTtlMs`: `24 * 60 * 60 * 1_000` (24h)

## 8. API Route Handlers (7 Import Routes + 2 Companion Routes)

All routes call `requireRequestContext(request)`, enforce `company_id` tenant scoping, and map errors cleanly via `authErrorResponse` / safe status payloads (`401`/`403`/`404`/`409`/`413`/`415`/`422`). No stack traces or raw cell values ever leave the server.

| Method & Path | Roles | Purpose | Status Codes |
| --- | --- | --- | --- |
| `POST /api/integrations/[integrationId]/imports` | `admin`, `recruiter` | Multipart upload; validates magic-byte/ZIP/limits, detects encoding/delimiter/headers/auto-mapping, blocks PII/protected headers, discards raw bytes, creates `import_batches` (`uploaded`). Supports optional `mapping` JSON part for single-shot API imports. | `201`, `401`, `403`, `404`, `413`, `415`, `422` |
| `GET /api/integrations/[integrationId]/imports` | `admin`, `recruiter`, `viewer` | Lists import batches for the integration (paginated, summary metadata only, no rows). | `200`, `401`, `403`, `404` |
| `GET /api/integrations/[integrationId]/imports/[batchId]` | `admin`, `recruiter`, `viewer` | Returns batch metadata, headers, blocked headers, active mapping, summary counts, and `preview_hash`. | `200`, `401`, `403`, `404` |
| `GET /api/integrations/[integrationId]/imports/[batchId]/rows` | `admin`, `recruiter`, `viewer` | Paginated sanitized preview rows (`?action=&page=&limit=`). `normalized` is always `null` for `pii_blocked`. | `200`, `401`, `403`, `404` |
| `PUT /api/integrations/[integrationId]/imports/[batchId]/mapping` | `admin`, `recruiter` | `multipart/form-data` with `mapping` JSON + file (or saved default mapping); validates allowlist, drops unmapped cols, runs normalization, PII guard, `moderate`, simple dedupe, saves `import_batch_rows` (24h TTL), computes `preview_hash`, transitions to `previewed`. | `200`, `401`, `403`, `404`, `409`, `413`, `415`, `422` |
| `POST /api/integrations/[integrationId]/imports/[batchId]/commit` | `admin`, `recruiter` | Strict `{ confirmed: true, preview_hash }`; verifies `preview_hash`, atomically executes `previewed -> committing -> committed` inside `withTransaction`, strictly excludes `invalid` & `pii_blocked`, writes `talents`, `talent_external_identities`, `integration_sync_runs`, sanitized `integration_sync_items`, and fail-closed `audit_logs`. | `200`, `401`, `403`, `404`, `409`, `422` |
| `DELETE /api/integrations/[integrationId]/imports/[batchId]` | `admin`, `recruiter` | Cancels non-committed batch (`uploaded`/`mapped`/`previewed`), deletes `import_batch_rows`, marks `cancelled`, records audit log. | `200`, `401`, `403`, `404`, `409` |
| `GET / PUT /api/integrations/[integrationId]/mapping` *(companion)* | `GET`: all; `PUT`: `admin`, `recruiter` | Reads or saves reusable default allowlist field mapping for the integration via hardened `getFieldMappings` / `saveFieldMapping`. | `200`, `401`, `403`, `404`, `409`, `422` |
| `GET /api/integrations/[integrationId]/runs/[runId]` *(companion)* | `admin`, `recruiter`, `viewer` | Returns sync run summary + paginated sanitized `integration_sync_items` (never raw PII). | `200`, `401`, `403`, `404` |

## 9. UI Design (`ImportWizardModal.tsx`)

- Location: `docflow-next/src/components/ImportWizardModal.tsx` (new focused component), integrated minimally inside the `integracoes` tab of [docflow-next/src/app/page.tsx](../../../docflow-next/src/app/page.tsx) (line 857) by adding an **"Importar CSV/Excel"** button on cards where `integration.source_type === 'csv'`.
- **4-Step Accessible Flow:**
  1. **Upload:** drag-and-drop or file picker (`.csv`, `.xlsx`), displays size/row limit guidance, validates client-side extension/size (server remains authoritative), calls `POST .../imports`, keeps local `File` reference in React state only until modal closes/commits.
  2. **Mapeamento:** shows detected encoding/delimiter, pre-populated PT-BR/EN heuristic mapping dropdowns limited strictly to `ImportTargetFieldSchema` allowlist + "Ignorar coluna", highlights `blocked_headers` (PII/protected) as non-selectable locked badges, requires `external_id` to advance, optionally saves as default mapping, calls `PUT .../mapping`.
  3. **Preview:** summary cards for `create`, `update`, `duplicate`, `ignored`, `invalid`, and `pii_blocked`; filterable paginated table showing sanitized normalized preview and safe reason codes/`pii_types[]` (no raw PII ever displayed). Allows stepping back to adjust mapping (automatically invalidates old `preview_hash`).
  4. **Confirmação:** summarizes exact rows to be published vs excluded (`invalid`, `pii_blocked`, `duplicate`, `ignored`), explicit unchecked confirmation checkbox ("Confirmo a importação destes talentos e entendo que linhas inválidas ou com PII bloqueada não serão publicadas"), enables Confirm button only when checked, calls `POST .../commit` with `{ confirmed: true, preview_hash }`, shows final reconciled `SyncRun` receipt (`created`, `updated`, `ignored`, `duplicates`, `errors`).
- **Accessibility & UX States:** `role="dialog"`, `aria-modal="true"`, labelled step indicator (`aria-current="step"`), keyboard focus trap & `Escape` to cancel (with confirmation if preview exists), loading spinners, empty states, clear Portuguese error banners, cancel/abort (`AbortController`), and respects `prefers-reduced-motion`.

## 10. Trade-offs & Transaction Batching

- **Chunked `bulkWrite` (500 docs/chunk) inside single `withTransaction`:** With a `5,000` row hard ceiling, each chunk is well below MongoDB's 16 MiB command/BSON limit and fits comfortably inside replica-set `rs0` transaction limits while guaranteeing all-or-nothing atomicity across `talents`, `talent_external_identities`, `integration_sync_runs`, `integration_sync_items`, `integrations` counters, `import_batches`, and `audit_logs`. If production datasets later grow beyond `5,000` rows or approach timeouts, Fase 7 introduces asynchronous Redis workers without changing the staging contract.
- **Re-sending the file in Step 2 (`PUT .../mapping`):** Avoids storing raw/unmapped spreadsheet content or raw PII on server disk, Redis, or MongoDB between Step 1 and Step 2.
- **Pure-TS CSV + lazy `exceljs` (`D1` Option A):** Zero runtime cost for CSV-only calls; eliminates the CVE-affected `xlsx` npm package; dynamic `import('exceljs')` isolates parser memory and keeps initial route compilation light.
- **`match_ats` excluded from spreadsheet mapping (`D5`):** Prevents untrusted spreadsheets from forging ATS ranking scores; newly created talents receive the domain default (`50`), and updates preserve existing `match_ats` until Fase 3 implements deterministic explainable scoring.
- **Batch `TAL_XXX` allocation:** Reading the company's max `TAL_XXX` suffix once inside the transaction avoids `nextTalentId()` scanning the entire collection per row and prevents duplicate-key collisions during bulk inserts.

## 11. Risks & Rollback Procedure

| Risk | Mitigation |
| --- | --- |
| `exceljs` audit CVEs or Next.js 16.5 Turbopack bundling issues | Hard gate at `S0`/`S5`; lazy dynamic `import()`; fallback to `D1` Option B (CSV-only) if blocked. |
| Regex ReDoS or stateful `/g` regex bugs | Bounded cell length (`4,000` chars), parse timeout (`10 s`), non-backtracking parsers, and never calling `.test()` on exported `/g` regexes (`CPF_RE`, `EMAIL_RE`, `PHONE_RE`). |
| TOCTOU race or double commit | Server-computed `preview_hash` + conditional atomic `previewed -> committing` transition inside `withTransaction` (`DOCFLOW_MONGO_TRANSACTIONS=required`). |
| PII leakage via `error_message` or `external_id` | Redact/truncate `error_message` in `recordSyncItem`; reject/hash PII in `external_id`; dedicated regression suite `importSecurity.test.ts`. |
| Uncommitted staging buildup | 24h BSON `Date` TTL on `import_batch_rows` and uncommitted `import_batches` + explicit server-side expiry check. |

**Rollback procedure:**
1. Migration `002_phase2_import_staging` is strictly additive (adds `import_batches` and `import_batch_rows` only; zero mutation to Phase 1 collections).
2. Revert application code to Fase 1 tag; Fase 1 ignores `import_batches` and `import_batch_rows`.
3. If desired after human sign-off, drop `import_batches` and `import_batch_rows` and remove version `'002'` from `schema_migrations`.
4. Do not modify or remove committed `talents` or `integration_sync_runs` records automatically during rollback; any cleanup requires explicit human review and backup verification.
