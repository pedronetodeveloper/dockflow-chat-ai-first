# Requirements — `phase2-csv-excel-import`

## Objective And Roadmap Alignment

Deliver **Fase 2 — Importação CSV e Excel** (priority **P0**, depends on **Fase 1** completed on `2026-12-23` and [INTEGRACOES_BASE_TALENTOS.md](../../../INTEGRACOES_BASE_TALENTOS.md)) on top of the active `docflow-next` TypeScript runtime (Next.js 16.5, TypeScript, MongoDB 7 replica set `rs0`).

This change introduces safe, authenticated CSV talent imports (initial approved cut per `D1`; `.xlsx` deferred until `exceljs` is approved) with encoding/delimiter detection, PT-BR/EN heuristic column detection, strict allowlist manual mapping, deterministic normalization, extended PII and protected-attribute blocking, prompt-injection screening, simple deduplication by source ID, staged preview persistence with 24-hour TTL, mandatory human confirmation bound to a server-verified `preview_hash`, atomic transactional commit, full `integration_sync_runs` / sanitized `integration_sync_items` recording, and fail-closed `audit_logs`.

- **Roadmap:** [ROADMAP_ECOSSISTEMA_INTELIGENTE.md](../../../ROADMAP_ECOSSISTEMA_INTELIGENTE.md) — Fase 2 (P0).
- **Predecessor context:** Fase 1 (`phase1-persistence-and-security`, completed `2026-12-23`; archiving concurrently to `openspec/changes/archive/phase1-persistence-and-security/`).
- **Target runtime:** `docflow-next` (Next.js 16.5 + TypeScript + MongoDB 7 replica set `rs0`).
- **Fail-closed posture:** unauthenticated requests, unauthorized roles, dangerous/spoofed file formats, PII/protected-attribute headers, unmapped columns, invalid `preview_hash` tokens, and critical audit write failures fail closed. Raw uploaded file bytes are discarded immediately after parsing, and zero raw PII is persisted in staging, sync items, talents, audit logs, application logs, or API error responses.

## Scope

**IN (Fase 2 — CSV-only initial approved cut, zero new npm dependencies):**

1. Safe authenticated multipart upload with magic-byte, extension/MIME, size (`10 MiB`), row (`1,000` default / `5,000` ceiling), column (`100`), cell (`4,000`), and parse-timeout (`10 s`) limits. Explicit `415 excel_not_enabled` rejection for `.xlsx`, `.xls`, `.xlsm`, `.xlsb`, and `.ods`.
2. Encoding (`utf-8-bom`, `utf-8`, `utf-16le`, `utf-16be`, `windows-1252`), delimiter (`,`, `;`, `\t`), and header extraction/validation.
3. Initial PT-BR/EN heuristic auto-detection of columns, excluding PII and protected-attribute headers.
4. Manual column mapping backed by a strict allowlist `target_field` enum, strict `transform` enum, required `external_id`, and no duplicate source or target mappings.
5. Normalization of text (HTML/script/control-char strip, Unicode NFC, spreadsheet formula neutralization), PT-BR/EN seniority enum, delimited lists (deduped, max 32), and canonical SHA-256 `content_hash`.
6. Staged preview classifying rows into `create`, `update`, `duplicate`, `ignored`, `invalid`, and `pii_blocked` inside `import_batches` and `import_batch_rows` with 24h BSON `Date` TTL.
7. Extended PII (CPF mod-11, RG, CNPJ, email, BR/E.164 phone, CEP/street address, birthdate) and protected-attribute header/value blocking plus `moderate(..., { stage: 'document', locale: 'pt-BR' })` prompt-injection screening.
8. Simple deduplication by `(company_id, source_id = integration_id, source_talent_id = external_id)`, intra-file duplicate detection, and unchanged `content_hash` skip.
9. Mandatory human review and explicit confirmation (`{ confirmed: true, preview_hash }`) before any `talents` write, executing atomically inside `withTransaction` (`DOCFLOW_MONGO_TRANSACTIONS=required`).
10. Complete `integration_sync_runs` + sanitized `integration_sync_items` recording, exact counter reconciliation, and fail-closed `audit_logs`.

**OUT (explicitly excluded — Fases 3–12):**

- Explainable Match ATS recalculation, scoring weights, evidence, presets, or batch re-ranking (Fase 3).
- Operational pipeline drag-and-drop, interviews, SLAs, tasks, or notifications (Fase 4).
- External REST connector execution, pagination, retries, rate limiting, or incremental cursors (Fase 5).
- OAuth 2.0 flows, token refresh, or inbound webhook processing (Fase 6).
- Asynchronous Redis queues, background workers, or SSE progress streaming (Fase 7).
- Fuzzy deduplication, similarity matching, email/encrypted-CPF matching, or merge review UI (Fase 8).
- Contextual constellation visualization (Fase 9).
- Artemis AI import tools, RAG/vector search, or evaluation harnesses (Fase 10).
- Full LGPD self-service portal, automated erasure/export workflows, or marketplace features (Fases 11–12).
- Any Python, FastAPI, LangGraph, or Python MCP code.

## Entregas → Acceptance Criteria (EARS)

| Entrega (Fase 2) | AC IDs | Requirement Summary |
| --- | --- | --- |
| 1. Upload seguro com limite de tamanho | `AC-01`, `AC-02`, `AC-03` | Authenticated RBAC multipart upload, magic-byte/ZIP validation, format rejection, and strict D2 resource limits. |
| 2. Detecção de encoding e cabeçalhos | `AC-04` | Encoding & delimiter detection with clean header extraction and validation. |
| 3. Detecção automática inicial das colunas | `AC-05` | PT-BR/EN heuristic auto-mapping that excludes PII and protected-attribute headers. |
| 4. Mapeamento manual para o modelo DocFlow | `AC-06`, `AC-07` | Strict allowlist `target_field` and `transform` enums, required `external_id`, duplicate rejection, internal-field exclusion. |
| 5. Normalização de senioridade, skills, lista e texto | `AC-08`, `AC-09` | HTML/control-char strip, Unicode NFC, formula neutralization, seniority mapping, list dedup (max 32), canonical `content_hash`. |
| 6. Preview dos novos, atualizados, duplicados e inválidos | `AC-10`, `AC-11` | Staged preview persistence with 24h TTL, row classification, and zero `talents` writes before commit. |
| 7. Bloqueio de PII não autorizada | `AC-12`, `AC-13`, `AC-14` | Header + cell-value PII & protected-attribute guard, immediate drop of unmapped/raw bytes, zero raw PII persisted, prompt-injection screening. |
| 8. Deduplicação simples por source ID | `AC-15` | Deduplication on `(company_id, source_id, source_talent_id)`, intra-file duplicate detection, and unchanged `content_hash` skip. |
| 9. Revisão humana antes da publicação | `AC-16`, `AC-17`, `AC-18` | Mandatory explicit confirmation with `preview_hash` TOCTOU check, atomic `withTransaction` commit, strict exclusion of `invalid` and `pii_blocked` rows. |
| 10. Registro completo de Sync Run | `AC-19`, `AC-20` | Reconciled `integration_sync_runs`, sanitized `integration_sync_items`, and fail-closed `audit_logs` + tenant/UI safety. |

### Detailed EARS Criteria

- **AC-01 (Auth, RBAC & Upload Boundary):** *When* a client calls any import route without a valid server-derived `RequestContext`, *the* API *shall* return `401`; *when* the caller role is `viewer` (not `admin` or `recruiter`), *the* API *shall* return `403`; *when* the target `integrationId` does not belong to `ctx.company_id`, *the* API *shall* return `404` without leaking cross-tenant existence.
- **AC-02 (File Type, Magic-Byte & Container Safety):** *When* a file is uploaded via `POST /api/integrations/[integrationId]/imports`, *the* parser *shall* verify extension, declared MIME type, and magic bytes; *the* endpoint *shall* reject with `415`: `.xlsx`, `.xls`, `.xlsm`, `.xlsb`, `.ods` and Excel MIME types (`excel_not_enabled` under `D1` CSV-only cut), ZIP (`50 4B 03 04`), OLE2 (`D0 CF 11 E0`), PDF (`%PDF`), ELF (`7F 45 4C 46`), Mach-O, PE/MZ (`4D 5A`), leading HTML/XML/SVG, and filenames containing null-byte spoofs (`\0`).
- **AC-03 (Resource Limits — D2):** *When* an uploaded file exceeds `10 MiB` (`10 * 1024 * 1024` bytes), `5,000` data rows (default `1,000`, configurable via `DOCFLOW_IMPORT_MAX_ROWS`, clamped `1..5000`), `100` columns, `4,000` characters per cell, or `10 s` parse timeout, *the* endpoint *shall* abort parsing without buffering unbounded data and return `413` (size/row limit) or `422` (cell length/malformed/timeout).
- **AC-04 (Encoding, Delimiter & Header Detection):** *When* a valid CSV file is uploaded, *the* detector *shall* identify encoding among `utf-8-bom`, `utf-8`, `utf-16le`, `utf-16be`, and `windows-1252`, detect delimiter among `,`, `;`, and `\t`, strip BOM cleanly, reject binary/null-byte sequences with `415`, reject empty/headerless files or blank/duplicate normalized headers, and reject/strip dangerous prototype keys (`__proto__`, `constructor`, `prototype`).
- **AC-05 (Heuristic Auto-Detection):** *When* headers are extracted, *the* column matcher *shall* propose PT-BR/EN heuristic mappings (`nome`/`full_name`/`name` → `display_name`, `cargo`/`headline`/`title` → `role`, `nivel`/`senioridade`/`level` → `seniority`, `habilidades`/`tecnologias`/`skills` → `skills`, `dominio`/`areas`/`domains` → `domains`, `resumo`/`bio`/`summary` → `summary`, `disponibilidade`/`availability` → `availability`, `cidade`/`localizacao`/`location` → `location`, `id`/`codigo`/`external_id`/`candidate_id` → `external_id`) and *shall* never auto-map any header matching PII or protected-attribute blocklists (flagging those headers as `blocked_header` instead).
- **AC-06 (Strict Allowlist Mapping):** *When* a user submits a mapping via `PUT .../imports/[batchId]/mapping` or `PUT .../mapping`, *the* server *shall* validate every entry against a strict `target_field` allowlist enum (`external_id`, `display_name`, `role`, `seniority`, `skills`, `domains`, `summary`, `availability`, `location`), a strict `transform` enum (`text`, `list`, `seniority_enum`), and *shall* reject internal or ranking-sensitive fields (`company_id`, `talent_id`, `shortlisted`, `match_ats`, `source_id`, `source_talent_id`, `content_hash`, `sync_status`, `sync_error`, `last_synced_at`) unless `D5` explicitly alters `match_ats` policy.
- **AC-07 (Mapping Completeness & Uniqueness):** *When* a mapping is submitted, *the* server *shall* require `external_id` to be mapped, reject duplicate `source_field` values, reject duplicate `target_field` values, reject dangerous prototype keys (`__proto__`, `constructor`, `prototype`), and reject any mapping referencing a PII or protected-attribute header as a mapped source.
- **AC-08 (Text, Formula & Seniority Normalization):** *When* a mapped row is normalized, *the* normalizer *shall* strip HTML/script tags and ASCII control characters (preserving safe whitespace), apply Unicode NFC normalization, enforce per-field character caps (max `4,000` chars/cell and tighter domain field bounds), neutralize spreadsheet formula prefixes matching `/^[=+\-@\t\r]/` before preview or storage, and map PT-BR/EN seniority aliases (`jr`/`júnior`/`junior`/`entry` → `junior`; `pl`/`pleno`/`mid`/`mid-level`/`intermediario` → `pleno`; `sr`/`sênior`/`senior` → `senior`; `staff`/`principal`/`lead`/`especialista` → `staff`), marking unrecognized seniority as `invalid`.
- **AC-09 (List Normalization & Canonical Content Hash):** *When* `skills` or `domains` are transformed with `list`, *the* normalizer *shall* split on `,`, `;`, or `|`, trim whitespace, strip HTML/control chars, deduplicate case-insensitively while preserving first-seen casing, cap at `32` items per list, and compute a canonical deterministic SHA-256 `content_hash` over normalized mapped fields (sorted keys, UTF-8 JSON, excluding internal metadata).
- **AC-10 (Staged Preview Persistence & TTL — D4):** *When* mapping completes successfully, *the* service *shall* persist batch metadata in `import_batches` (status `previewed`, `expires_at = now + 24h` as BSON `Date`, server-computed `preview_hash`) and sanitized row verdicts in `import_batch_rows` (`expires_at = now + 24h` as BSON `Date`), discarding raw uploaded file bytes and all unmapped column values immediately after parsing.
- **AC-11 (No Premature Publication):** *When* a batch is in `uploaded`, `mapped`, `previewed`, `cancelled`, or `expired` state, *the* system *shall* perform zero writes to `talents`, `talent_external_identities`, `integration_sync_runs`, or `integration_sync_items`.
- **AC-12 (Extended PII & Protected-Attribute Guard — D3):** *When* headers or mapped cell values are scanned, *the* guard *shall* detect:
  - PII: CPF (with mod-11 check-digit validation), RG, CNPJ, email, phone (BR and E.164), CEP/street address patterns, and birthdate patterns.
  - Protected attributes: `genero`/`gender`/`sexo`, `raca`/`race`/`cor`/`etnia`, `idade`/`age`, `religiao`/`religion`, `deficiencia`/`pcd`/`disability`, `estado_civil`/`marital_status`, `orientacao_sexual`, `nacionalidade`/`national_origin`, `partido`, `gestante`, `cep`, `bairro`.
  - Under recommended `D3` Option B: blocked headers are rejected from mapping immediately; rows with detected PII or protected-attribute values inside mapped fields are quarantined as `pii_blocked` with sanitized reason codes only (`pii_types[]`, zero raw values). Unmapped columns are dropped immediately at upload without storage.
- **AC-13 (Zero Raw PII Persistence):** *When* data is written to `import_batch_rows`, `integration_sync_items` (including `error_message` and `external_id`), `talents`, `audit_logs`, structured logs, or API error bodies, *the* system *shall* contain zero raw PII values (replacing/rejecting PII in `external_id` and redacting/truncating `error_message`).
- **AC-14 (Prompt-Injection Screening):** *When* free-text fields (`display_name`, `role`, `summary`, `availability`, `location`, `skills`, `domains`) are staged before commit, *the* service *shall* screen them via `moderate(..., { stage: 'document', locale: 'pt-BR' })` and classify blocked rows as `invalid` with reason code `content_policy_blocked` (never storing the malicious payload verbatim in audit or error messages).
- **AC-15 (Simple Source-ID Deduplication):** *When* building the preview, *the* service *shall* match rows strictly by `(company_id, source_id = integration_id, source_talent_id = external_id)` against `talent_external_identities`:
  - Duplicate `external_id` appearing later within the same file → `duplicate` (`intra_file_duplicate`).
  - Existing identity with identical `content_hash` → `duplicate` (`unchanged_content_hash`).
  - Existing identity with different `content_hash` → `update`.
  - No existing identity → `create`.
- **AC-16 (Mandatory Human Confirmation & TOCTOU Protection):** *When* `POST /api/integrations/[integrationId]/imports/[batchId]/commit` is called, *the* server *shall* require a strict JSON payload `{ confirmed: true, preview_hash: <sha256> }`, reject any extra/bypass/force keys (`force`, `include_invalid`, `include_pii`, `skip_validation`), and return `409 Conflict` if the supplied `preview_hash` does not match the server-computed hash for the current staged `import_batches` + `import_batch_rows` state.
- **AC-17 (Atomic State Transition & Transaction Commit):** *When* commit begins, *the* service *shall* atomically transition `import_batches.status` via conditional update `previewed -> committing -> committed` inside `withTransaction` (`DOCFLOW_MONGO_TRANSACTIONS=required`), rejecting concurrent double-commits or expired/cancelled batches with `409`, writing `talents` and `talent_external_identities` in bounded `bulkWrite` chunks (500), using batch-allocated `TAL_XXX` IDs (no full-collection `nextTalentId()` collision), and clearing `import_batches.expires_at = null` on commit while leaving `import_batch_rows` to expire via TTL.
- **AC-18 (Strict Row Exclusion at Commit):** *When* committing a batch, *the* server *shall* strictly exclude every row with action `invalid` or `pii_blocked` (and `ignored`/`duplicate` from `talents` writes), regardless of any client-provided parameter.
- **AC-19 (Sync Run Reconciliation & Audit):** *When* a commit finishes, *the* transaction *shall* record an `integration_sync_runs` document, sanitized `integration_sync_items` entries (one per processed row), update parent `integrations` aggregate counters (`imported`, `created`, `updated`, `ignored`, `errors`, `last_sync_at`), verify exact reconciliation `total_rows === created + updated + ignored + duplicates + errors`, and emit fail-closed `audit_logs` events (`import.batch_uploaded`, `import.batch_mapped`, `import.batch_committed`, `import.batch_cancelled`, `import.pii_blocked`) containing counts/codes only (zero raw cell data or PII).
- **AC-20 (UI Wizard States & Accessibility):** *When* a recruiter uses `ImportWizardModal.tsx` from the `integracoes` tab for a `source_type === 'csv'` integration, *the* UI *shall* guide through 4 steps (Upload → Mapping → Preview → Confirm), display exact counts for created, updated, duplicated, ignored, invalid, and `pii_blocked` rows, keep the Confirm button disabled until an explicit human confirmation checkbox is checked, and handle loading, empty, error, cancellation, timeout, keyboard navigation, ARIA semantics, and `prefers-reduced-motion`.

## Approved Decisions (`D1`–`D5` — Approved 2026-12-23)

All `D1`–`D5` decisions were approved by the human maintainer on `2026-12-23`.

| ID | Decision | Approved Choice | Status |
| --- | --- | --- | --- |
| `D1` | Parser choice / Excel `.xlsx` scope | **CSV-only initial cut:** pure-TS RFC 4180 CSV parser (**zero new npm dependencies**). `.xlsx`, `.xls`, `.xlsm`, `.xlsb`, and `.ods` are explicitly rejected with `415 excel_not_enabled`. Package `xlsx` (SheetJS `0.18.5` on npm) is **strictly banned**; `.xlsx` adapter slot (`S5`) is deferred until `exceljs` is approved. | Approved (2026-12-23) |
| `D2` | Upload size, row, column & timeout limits | **`10 MiB`** max upload (`10 * 1024 * 1024` bytes), `1,000` default / `5,000` hard-ceiling data rows (configurable via `DOCFLOW_IMPORT_MAX_ROWS`, clamped `1..5000`), `100` max columns, `4,000` max chars/cell, `10 s` parse timeout. | Approved (2026-12-23) |
| `D3` | Unauthorized PII policy | **Option B — Row-level quarantine (`pii_blocked`)** + hard-block sensitive/protected column names from mapping + immediate drop of unmapped column values + zero raw PII persisted in `import_batch_rows`, `integration_sync_items`, `talents`, `audit_logs`, logs, or API error responses. | Approved (2026-12-23) |
| `D4` | Staging storage & TTL | MongoDB `import_batches` + `import_batch_rows` with 24h BSON `Date` TTL (`expireAfterSeconds: 0`); zero raw uploaded file bytes stored; retain committed `import_batches` summary with `expires_at: null`. | Approved (2026-12-23) |
| `D5` | LGPD/scope & `match_ats` policy | Exclude `match_ats` (and internal fields `company_id`, `talent_id`, `shortlisted`, `source_id`, `source_talent_id`, `content_hash`, `sync_status`, `sync_error`, `last_synced_at`) from spreadsheet import allowlist; restrict `location` to city/state/remote granularity (block `cep`, `endereco`, `logradouro`, `rua`, `bairro`); document legal basis & retention confirmation required before external production rollout. | Approved (2026-12-23) |

## Hard Security Blockers Checklist (`B1`–`B8`)

All 8 blockers identified by `DocFlow Trust & Safety` must be resolved and verified by tests and review before Fase 2 can be accepted:

- [ ] **B1 — Macro, binary & spoofed file rejection:** Reject `.xlsm`, `.xlsb`, `.xls` (OLE2), encrypted workbooks, VBA/ActiveX/externalLinks/embeddings, HTML/ELF/PDF, and null-byte spoofs via magic-byte and ZIP central-directory inspection before invoking any parser.
- [ ] **B2 — Vulnerable parser ban:** Never install or import npm `xlsx` (`0.18.5`). Verify dependency audit and lazy `exceljs` loading (if `D1` Option A is approved) with zero formula evaluation.
- [ ] **B3 — Zero raw PII persistence (including `integration_sync_items`):** Drop unmapped columns at upload, discard raw bytes after parse, sanitize `integration_sync_items.error_message` and reject/redact PII in `external_id`, verify zero raw PII across `import_batch_rows`, `talents`, `audit_logs`, logs, and API errors.
- [ ] **B4 — Protected-attribute & mapping allowlist enforcement:** Block protected attributes and PII headers in auto-detection and manual mapping; enforce strict `target_field` allowlist (excluding internal fields and `match_ats` per `D5`) and strict `transform` enum; reject duplicate source/target fields and dangerous prototype keys.
- [ ] **B5 — Strict commit gating with `preview_hash`:** Require `{ confirmed: true, preview_hash }` with `.strict()` Zod schema; reject client bypass flags; verify server-computed `preview_hash`; strictly exclude `invalid` and `pii_blocked` rows during commit.
- [ ] **B6 — Tenancy, RBAC & atomic commit:** Enforce `requireRequestContext`, `assertRole(ctx, ['admin', 'recruiter'])`, `company_id` scoping on every query/index/write, conditional `previewed -> committing -> committed` transition inside `withTransaction` (`DOCFLOW_MONGO_TRANSACTIONS=required`), and batch-safe `TAL_XXX` allocation.
- [ ] **B7 — Formula, HTML & prompt-injection controls:** Strip HTML/script/control chars, normalize Unicode NFC, neutralize `/^[=+\-@\t\r]/` formula prefixes, and screen free-text fields via `moderate(..., { stage: 'document', locale: 'pt-BR' })`.
- [ ] **B8 — Staging TTL, redaction & LGPD sign-off:** Enforce 24h BSON `Date` TTL on `import_batch_rows` and uncommitted `import_batches`, retain committed summary without raw rows (`expires_at: null`), avoid logging raw `role` in `createTalent` audit metadata, and obtain `D5` legal/LGPD sign-off prior to production.

## Stop Conditions

Stop implementation immediately and escalate to the Orchestrator / human maintainer if any of the following occurs:

1. `D1`–`D5` have not been explicitly approved before editing source files or installing `exceljs`.
2. Installing `exceljs` introduces critical/high unpatchable security vulnerabilities, Next.js 16.5 Turbopack bundling failures, or unacceptable server bundle bloat → fall back to `D1` Option B (CSV-only slice) with human approval.
3. Synchronous imports within `D2` limits hit HTTP/MongoDB transaction timeouts → do **not** introduce Redis workers or queues in Fase 2 (that belongs to Fase 7).
4. Any requirement emerges to store raw uploaded files, persist raw email/phone/CPF values, allow encrypted CPF dedup, or import `match_ats` / protected attributes → requires a new Threat Model and explicit human exception.
5. An edit outside the approved Fase 2 module/route/test boundaries or a change to `PHASE1_MIGRATIONS` becomes necessary.
