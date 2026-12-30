# Tasks — `phase2-csv-excel-import`

All `S0` decisions (`D1`–`D5`) were approved on **2026-12-23**. Initial cut is **CSV-only with zero new npm dependencies**; `S5` (`.xlsx` via `exceljs`) is deferred.

## Ordered Implementation Checklist

- [x] **S0 — Human Approvals (`D1`–`D5`) — Approved 2026-12-23**
  - `D1` (Approved): **CSV-only initial cut** — pure-TS RFC 4180 CSV parser (zero new deps). Reject `.xlsx`, `.xls`, `.xlsm`, `.xlsb`, `.ods` explicitly with `415 excel_not_enabled` (`xlsx` npm `0.18.5` strictly banned; `.xlsx` adapter slot deferred until `exceljs` is approved).
  - `D2` (Approved): limits **`10 MiB`** max upload (`10 * 1024 * 1024` bytes), `1,000` default / `5,000` hard-ceiling data rows (configurable via `DOCFLOW_IMPORT_MAX_ROWS`, clamped `1..5000`), `100` max columns, `4,000` max chars/cell, `10 s` parse timeout.
  - `D3` (Approved): **row-level quarantine (`pii_blocked`)** + hard-block sensitive/protected column names from mapping + immediate drop of unmapped column values + zero raw PII persisted in `import_batch_rows`, `integration_sync_items`, `talents`, `audit_logs`, logs, or API error responses.
  - `D4` (Approved): staging storage & 24h BSON `Date` TTL (`import_batches` + `import_batch_rows`, `expireAfterSeconds: 0`, zero raw file bytes, committed summary `expires_at: null`).
  - `D5` (Approved): exclude `match_ats` (and internal fields `company_id`, `talent_id`, `shortlisted`, `source_id`, `source_talent_id`, `content_hash`, `sync_status`, `sync_error`, `last_synced_at`) from spreadsheet import allowlist; restrict `location` to city/state/remote granularity (block `cep`, `endereco`, `logradouro`, `rua`, `bairro`); document legal basis & retention confirmation required before external production rollout.

- [x] **S1 — Pure Parsing Core (`docflow-next/src/lib/imports/`)**
  - Create `schemas.ts`: Zod contracts (`ImportTargetFieldSchema`, `ImportTransformSchema`, `ImportBatchStatusSchema`, `ImportRowActionSchema`, `ImportMappingEntrySchema`, `ImportCommitRequestSchema` with `.strict()`, `ImportPreviewSummarySchema`, `IMPORT_LIMITS`).
  - Create `encoding.ts`: BOM detection, encoding detection (`utf-8-bom`, `utf-8`, `utf-16le`, `utf-16be`, `windows-1252`), delimiter detection (`,`, `;`, `\t`), invalid/null-byte rejection.
  - Create `parser.ts`: zero-dependency RFC 4180 CSV parser (quoted fields, newlines, escaped quotes, limits, timeout abort), magic-byte & container validator (reject `.xlsm`, `.xlsb`, `.xls`/OLE2, HTML, ELF/PE/Mach-O, PDF, null-byte spoofs), and ZIP central-directory bomb guard (`vbaProject.bin`, `activeX`, `externalLinks`, `embeddings`, encryption, path traversal, duplicate entries, `25 MiB` / `20:1` / `200` entries).
  - Create `columnMatcher.ts`: PT-BR/EN heuristic auto-detection excluding PII and protected-attribute headers, prototype-pollution safe (`Object.create(null)` / `Map`, skip `__proto__`, `constructor`, `prototype`).
  - Create `normalize.ts`: HTML/script/control-char strip, Unicode NFC, formula neutralization (`/^[=+\-@\t\r]/`), PT-BR/EN seniority mapping (`junior`/`pleno`/`senior`/`staff`), list split & case-insensitive dedup (max 32), canonical SHA-256 `content_hash`.

- [x] **S2 — Security, PII Guard & Existing Module Hardening**
  - Create `docflow-next/src/lib/imports/piiGuard.ts`: header + cell-value scanning for CPF (mod-11 check-digit), RG, CNPJ, email, phone (BR/E.164), CEP/street address, birthdate, and protected attributes (`genero`/`gender`/`sexo`, `raca`/`race`/`cor`/`etnia`, `idade`/`age`, `religiao`/`religion`, `deficiencia`/`pcd`/`disability`, `estado_civil`/`marital_status`, `orientacao_sexual`, `nacionalidade`/`national_origin`, `partido`, `gestante`, `cep`, `bairro`); reuse `piiFields`/`maskText` safely (never `.test()` on shared `/g` regexes); wrap `moderate(..., { stage: 'document', locale: 'pt-BR' })` for prompt-injection screening.
  - Update `docflow-next/src/lib/integrations.ts`:
    - Tighten `FieldMappingEntrySchema` & `saveFieldMapping` (strict allowlist enum, reject duplicate `target_field`, dangerous prototype keys, PII/protected fields).
    - Sanitize `error_message` (redact + cap) and validate/sanitize `external_id` against PII in `recordSyncItem`.
    - Add `getFieldMappings`, `updateExternalIdentityHash`, `findExternalIdentitiesBySourceIds`, and `getSyncRunWithItems`.
  - Update `docflow-next/src/lib/talents.ts`:
    - Add strict length caps on `TalentCreateSchema` text/list fields.
    - Add batch-safe `TAL_XXX` ID allocator helper (reads max suffix once inside transaction session).
    - Stop logging raw `role` in `createTalent` audit metadata.

- [x] **S3 — Staging Persistence, Migration `002` & Import Service**
  - Update `docflow-next/src/lib/db/migrations.ts`: preserve `PHASE1_MIGRATIONS` export unchanged; add `PHASE2_MIGRATIONS` (`002_phase2_import_staging` creating `import_batches` & `import_batch_rows` tenant indexes + BSON `Date` TTL `{ expires_at: 1 }, { expireAfterSeconds: 0 }`); iterate `ALL_MIGRATIONS`.
  - Update `docflow-next/src/lib/db/mongo.ts`: mirror `import_batches` & `import_batch_rows` indexes in `ensureCoreIndexes(db)`.
  - Update `docflow-next/src/lib/ecosystemStore.ts`: add memory-stub parity collections (`importBatches`, `importBatchRows`).
  - Create `docflow-next/src/lib/imports/previewHash.ts`: deterministic SHA-256 hash over batch metadata, mapping, and ordered row verdicts.
  - Create `docflow-next/src/lib/imports/service.ts`:
    - `createImportBatch`, `mapAndPreviewImportBatch`, `listImportBatches`, `getImportBatch`, `listImportBatchRows`, `commitImportBatch`, `cancelImportBatch`.
    - Zero `talents` writes before commit; enforce `preview_hash` TOCTOU verification; atomic CAS `previewed -> committing -> committed` inside `withTransaction` (`DOCFLOW_MONGO_TRANSACTIONS=required`).
    - Chunked `bulkWrite` (500 docs/chunk), batch `TAL_XXX` allocation, strict exclusion of `invalid` and `pii_blocked` rows, `import_batches.expires_at = null` on commit.
    - Full `integration_sync_runs` + sanitized `integration_sync_items`, exact counter reconciliation (`total_rows === created + updated + ignored + duplicates + errors`), and fail-closed `audit_logs` (`import.batch_uploaded`, `import.batch_mapped`, `import.batch_committed`, `import.batch_cancelled`, `import.pii_blocked`).

- [x] **S4 — API Route Handlers (7 Import + 2 Companion Routes)**
  - Create `docflow-next/src/app/api/integrations/[integrationId]/imports/route.ts` (`POST`, `GET`).
  - Create `docflow-next/src/app/api/integrations/[integrationId]/imports/[batchId]/route.ts` (`GET`, `DELETE`).
  - Create `docflow-next/src/app/api/integrations/[integrationId]/imports/[batchId]/rows/route.ts` (`GET`).
  - Create `docflow-next/src/app/api/integrations/[integrationId]/imports/[batchId]/mapping/route.ts` (`PUT`).
  - Create `docflow-next/src/app/api/integrations/[integrationId]/imports/[batchId]/commit/route.ts` (`POST`).
  - Create `docflow-next/src/app/api/integrations/[integrationId]/mapping/route.ts` (`GET`, `PUT`).
  - Create `docflow-next/src/app/api/integrations/[integrationId]/runs/[runId]/route.ts` (`GET`).
  - Wire `requireRequestContext`, `assertRole`, `company_id` scoping, safe `401`/`403`/`404`/`409`/`413`/`415`/`422` errors, and no raw PII or stack traces in responses.

- [ ] **S5 — `.xlsx` Adapter via `exceljs` — Deferred / Out of approved CSV-only initial cut (2026-12-23)**
  - Out of scope for the approved CSV-only initial slice (zero new npm dependencies). Re-open only when `exceljs` dependency is explicitly approved; npm `xlsx` (`0.18.5`) remains strictly banned.
  - When un-deferred: create `docflow-next/src/lib/imports/xlsxAdapter.ts` using lazy dynamic `import('exceljs')`, reading first visible worksheet values only with zero formula execution, rejecting macros/external links/OLE2/zip-bombs, and enforcing `IMPORT_LIMITS` + timeout.
  - Wire `.xlsx` dispatch in `parser.ts` / `service.ts`.

- [x] **S6 — 4-Step Wizard UI (`ImportWizardModal.tsx`)**
  - Create `docflow-next/src/components/ImportWizardModal.tsx` (Upload → Mapeamento → Preview → Confirmação).
  - Integrate minimally inside `docflow-next/src/app/page.tsx` (`integracoes` tab, `source_type === 'csv'` cards only).
  - Ensure locked `blocked_headers` badges, strict allowlist dropdowns, paginated sanitized preview, explicit unchecked confirmation checkbox, `AbortController` cancel support, accessible ARIA/keyboard/focus-trap/`prefers-reduced-motion`, and loading/empty/error states.

- [x] **S7 — Tests, Validation, Review & Roadmap Sign-Off**
  - [x] Create and validate focused Vitest suites (2026-12-23: `npm test` **18/18 files, 209/209 tests passed**):
    - `docflow-next/src/__tests__/importEncodingAndParser.test.ts` (all 5 encodings, 3 delimiters, quoted RFC 4180, magic-byte spoofs, `.xlsm`/`.xlsb`/`.xls`/OLE2, ZIP bomb, entry/ratio/size/row/col/cell limits, timeout).
    - `docflow-next/src/__tests__/importNormalizeAndPii.test.ts` (HTML/control-char strip, Unicode NFC, formula neutralization, PT-BR/EN seniority, list dedup max 32, canonical `content_hash`, CPF mod-11, RG, CNPJ, email, phone, CEP/address, birthdate, protected attributes, `/g` regex repeat-call safety, prompt injection via `moderate`).
    - `docflow-next/src/__tests__/importSecurity.test.ts` (zero raw PII in staging/`integration_sync_items`/`talents`/`audit_logs`/errors, allowlist mapping & `match_ats` rejection, prototype-pollution keys, `.strict()` commit bypass rejection, `preview_hash` TOCTOU mismatch, cross-tenant `404` & `viewer` `403`, unauth `401`, fail-closed audit).
    - `docflow-next/src/__tests__/importServiceAndApi.test.ts` (end-to-end upload → map → preview → commit, simple dedupe create/update/duplicate, intra-file duplicate, zero writes before commit, concurrent double-commit race `409`, cancel purging rows, TTL expiry check, counter reconciliation, chunked `bulkWrite` batch `TAL_XXX` allocation, companion `/mapping` & `/runs/[runId]` routes).
  - [x] Static & build validation (2026-12-23): `npm run typecheck` **exit 0**, `npm test` **18/18 files / 209/209 tests**, `npm run build` **exit 0**.
  - [x] Create and validate Playwright E2E `docflow-next/e2e/import.spec.ts` (full 4-step wizard flow with real CSV, blocked PII header/row verification, explicit confirmation checkbox gating, reconciled receipt): **1/1 passed in 7.4s on isolated `:5174`**; prior full E2E run **5/5 passed**.
  - [x] Independent `DocFlow Reviewer` review (2026-12-23): verdict **`APPROVE`** (blockers `B1`–`B8` verified).
  - [ ] Human maintainer runs Compose `rs0` smoke test verifying migration `002_phase2_import_staging` and persistence across restart *(Deferred/not executed in this cut; recommended before external production rollout, alongside `D5` legal/LGPD basis & retention confirmation)*.
  - [x] Update [ROADMAP_ECOSSISTEMA_INTELIGENTE.md](../../../ROADMAP_ECOSSISTEMA_INTELIGENTE.md) with Fase 2 evidence and archive OpenSpec change (human approval on `2026-12-23`; `DocFlow Reviewer` verdict `APPROVE`, blockers `B1`–`B8` verified; targeted for archiving at `openspec/changes/archive/phase2-csv-excel-import/`).

## Human-Run Validation Commands

From `docflow-next/`:

```bash
npm run typecheck
npm test
npm run build
npm run test:e2e
```

From repository root (Compose MongoDB `rs0` smoke test):

```bash
# Supply non-empty DOCFLOW_AUTH_SECRET and DOCFLOW_CREDENTIALS_KEY via .env
docker compose up -d --build
docker compose ps   # verify mongo rs0 is healthy
# Verify migration 002_phase2_import_staging applied once in schema_migrations
# Run CSV import upload -> mapping -> preview -> commit via UI or API
# Verify counters reconcile, zero raw PII exists in import_batch_rows/integration_sync_items/audit_logs
docker compose restart web mongo
# Verify committed talents, integration_sync_runs, and import_batches summary persist
```
