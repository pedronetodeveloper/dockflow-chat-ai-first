# Tasks — `phase4-operational-pipeline`

All implementation tasks (`S1`–`S6`) are scoped strictly to **Fase 4 — Pipeline operacional** (`P1`, zero new npm dependencies, zero external SMTP/calendar calls).

## Ordered Implementation Checklist

- [x] **S0 — Scope & Pragmatic Decisions Authorization (`D1`–`D5`) — Authorized 2026-12-23**
  - [x] Human maintainer authorized planning, OpenSpec creation, and implementation of Fase 4 (`"planeje a fase 4 e crie a change e implemente"` on `2026-12-23`).
  - [x] Pragmatic defaults documented in [requirements.md](./requirements.md): `D1` (confirm `contratado`/`recusado` + `admin` reopen), `D2` (SLA `48/72/120/96/72h` + unresponsive `120h` env-configurable `24..720`), `D3` (in-app notifications with `dedupe_key` only), `D4` (native HTML5 DnD + `<select>` parity), `D5` (backward compat with `ecosystemApi.test.ts`, `concurrency.test.ts`, `authIsolation.test.ts`).

- [x] **S1 — Pure Pipeline Contracts, SLA Engine & Guardrails (Batch 1)**
  - [x] Create `docflow-next/src/lib/pipeline/schemas.ts`: strict Zod contracts (`ProcessStageSchema`, `TERMINAL_STAGES`, `isTerminalStage`, `NextActionTypeSchema`, `ProcessNextActionSchema`, `SlaStatusSchema`, `ProcessSlaSchema`, `ProcessMovementSchema`/`Public`, `ProcessNote*`, `ProcessTask*`, `ProcessInterview*`, `ProcessNotification*`, `ProcessDetailUpdateInputSchema`, `ProcessUndoInputSchema`, `SlaSummarySchema`) and typed errors (`PipelineValidationError`, `PipelineGuardrailError`, `PipelineNotFoundError`, `PipelineConflictError`).
  - [x] Create `docflow-next/src/lib/pipeline/sla.ts`: `STAGE_SLA_LIMIT_HOURS`, `getUnresponsiveThresholdHours`, `getSuggestedNextAction`, `computeProcessSla`, `buildSlaSummary` (pure deterministic with injectable `now`).
  - [x] Create `docflow-next/src/lib/pipeline/guards.ts`: `sanitizePipelineText`, `redactPipelineText`, `DISCRIMINATORY_PHRASES`, `assertSafePipelineText` (raw + tag-collapsed PII scan, `POLICY_PATTERNS`, protected tokens, prompt injection), `assertSafeMeetingRef` (HTTPS-only URL / SSRF / secret-query block + safe room code), `sanitizeMeetingRefForAudit`.

- [x] **S2 — Migration `004`, Indexes, Stub Parity & Process Core Upgrades**
  - [x] Update `docflow-next/src/lib/db/migrations.ts`: keep `001`–`003` untouched; append `PHASE4_MIGRATIONS` (`004_phase4_operational_pipeline` additive backfill on `processes` + indexes for 5 new collections) to `ALL_MIGRATIONS`.
  - [x] Update `docflow-next/src/lib/db/mongo.ts`: mirror Phase 4 indexes in `ensureCoreIndexes(db)`.
  - [x] Update `docflow-next/src/lib/ecosystemStore.ts`: add memory-stub parity collections (`processMovements`, `processNotes`, `processTasks`, `processInterviews`, `processNotifications`).
  - [x] Update `docflow-next/src/lib/processes.ts`: re-export `ProcessStageSchema` from `pipeline/schemas.ts`, enforce terminal confirmation (`confirmed: true`) and `admin`-only reopen, record append-only `process_movements` inside `withTransaction`, implement compensating undo, `next_action`/`last_candidate_response_at` detail updates, and multi-facet filtering with computed SLA.
  - [x] Update `docflow-next/src/__tests__/migrationsAndTransactions.test.ts` to expect `ALL_MIGRATIONS` versions `['001', '002', '003', '004']`.

- [x] **S3 — Domain Services (Notes, Tasks, Interviews, SLA Summary & In-App Notifications)**
  - [x] Create consolidated `docflow-next/src/lib/pipeline/service.ts`:
    - [x] Notes (`listProcessNotes`, `createProcessNote`, `updateProcessNote`, `archiveProcessNote`): tenant-scoped CRUD using `assertSafePipelineText` and audit events.
    - [x] Tasks (`listProcessTasks`, `createProcessTask`, `updateProcessTask`): tenant-scoped CRUD with priority/status/due date/assignee and guarded text.
    - [x] Interviews (`listProcessInterviews`, `createProcessInterview`, `updateProcessInterview`): tenant-scoped CRUD with `assertSafeMeetingRef`, `sanitizeMeetingRefForAudit`, and guarded notes (no external calendar calls).
    - [x] SLA summary (`getPipelineSlaSummary`) and in-app notifications (`listNotifications`, `scanAndCreateNotifications`, `updateNotificationStatus`): idempotent scan using unique `(company_id, dedupe_key)` and `read`/`dismissed` updates (no external SMTP/email).

- [x] **S4 — API Route Handlers**
  - [x] Update `docflow-next/src/app/api/processes/route.ts`: multi-facet filters, SLA summary, terminal confirmation & reopen error mapping (`D5` compatible).
  - [x] Create `docflow-next/src/app/api/processes/sla-summary/route.ts` (`GET`).
  - [x] Create `docflow-next/src/app/api/processes/[processId]/route.ts` (`GET`, `PATCH`).
  - [x] Create `docflow-next/src/app/api/processes/[processId]/movements/route.ts` (`GET` only — append-only).
  - [x] Create `docflow-next/src/app/api/processes/[processId]/undo/route.ts` (`POST`).
  - [x] Create `docflow-next/src/app/api/processes/[processId]/notes/route.ts` (`GET`, `POST`) and `[noteId]/route.ts` (`PATCH`, `DELETE`).
  - [x] Create `docflow-next/src/app/api/processes/[processId]/tasks/route.ts` (`GET`, `POST`) and `[taskId]/route.ts` (`PATCH`).
  - [x] Create `docflow-next/src/app/api/processes/[processId]/interviews/route.ts` (`GET`, `POST`) and `[interviewId]/route.ts` (`PATCH`).
  - [x] Create `docflow-next/src/app/api/notifications/route.ts` (`GET`), `scan/route.ts` (`POST`), and `[notificationId]/route.ts` (`PATCH`).

- [x] **S5 — Accessible UI (`ProcessBoard.tsx`, `ProcessDetailDrawer.tsx` & `page.tsx`)**
  - [x] Create `docflow-next/src/components/ProcessBoard.tsx`: filter bar, SLA summary, notification badge/scan, native HTML5 DnD + accessible `<select>` stage parity (`D4`), terminal confirmation dialog, `admin` reopen guard, quick undo, loading/empty/error/`409` states.
  - [x] Create `docflow-next/src/components/ProcessDetailDrawer.tsx`: tabs for Resumo (`next_action`, deadline, owner, `last_candidate_response_at`), Notas, Tarefas, Entrevistas, and Histórico (immutable timeline + undo), ARIA/keyboard/`prefers-reduced-motion`.
  - [x] Update `docflow-next/src/app/page.tsx` minimally to mount `ProcessBoard` and `ProcessDetailDrawer`.

- [x] **S6 — Focused Vitest Suites, Playwright E2E & Review**
  - [x] Add focused unit/integration tests: `docflow-next/src/__tests__/pipelineSlaAndGuards.test.ts`, `docflow-next/src/__tests__/pipelineUndoAndTerminal.test.ts`, and `docflow-next/src/__tests__/pipelineServiceAndApi.test.ts` (SLA calculations, unresponsive threshold clamping, free-text guardrails including raw & split-tag PII / discriminatory phrases / injection, `meeting_ref` SSRF/scheme/query blocking & audit redaction, terminal confirm & `admin` reopen, compensating undo immutability, notification `dedupe_key` idempotency, and tenant/RBAC isolation).
  - [x] Verify backward compatibility with `ecosystemApi.test.ts`, `concurrency.test.ts`, and `authIsolation.test.ts` (`D5`).
  - [x] Add `docflow-next/e2e/pipeline.spec.ts` covering drag-and-drop / `<select>` move, terminal confirmation dialog, undo, notes/tasks/interviews, filters, SLA badges, and in-app notification scan.
  - [x] Independent `DocFlow Reviewer` review completed (`2026-12-23`): **`APPROVE WITH FOLLOW-UPS`**.

- [ ] **Post-Review Pending Closure (Human Maintainer)**
  - [ ] Run Docker Compose MongoDB `rs0` smoke test verifying migration `004_phase4_operational_pipeline` backfill, indexes, and persistence across restart. *(Deferred/not executed in this cut; recommended before external production rollout)*
  - [x] Human sign-off to close Fase 4, update [ROADMAP_ECOSSISTEMA_INTELIGENTE.md](../../../ROADMAP_ECOSSISTEMA_INTELIGENTE.md), and archive `openspec/changes/phase4-operational-pipeline/`. *(Approved by human maintainer on `2026-12-23`; `DocFlow Reviewer` verdict: **`APPROVE WITH FOLLOW-UPS`**; target archive path: `openspec/changes/archive/phase4-operational-pipeline/`.)*

## Validation Evidence (`2026-12-23`)

`DocFlow Reviewer` verdict: **`APPROVE WITH FOLLOW-UPS`** (`2026-12-23`).

Commands executed from `docflow-next/`:

- `npm run typecheck`: **exit 0**
- `npm test`: **exit 0** (**27/27 arquivos, 266/266 testes passaram** em `2.56s`)
- `npm run build`: **exit 0** (Next.js `16.5.1` Turbopack, `18/18` páginas estáticas)
- `npm run test:e2e`: **exit 0** (**7/7 passaram** em `18.3s` na porta isolada `:5174` — `chat`, `import`, `match`, `pipeline`)

### Follow-ups (Low)

1. `createProcessNote` / `createProcessTask` error code parity (`empty_after_sanitize` vs Zod `validation_error` — both return HTTP `422`).
2. `{ company_id: 1, process_id: 1, process_version_after: -1 }` index is non-unique in `migrations.ts`/`mongo.ts` vs unique in `design.md`.
3. Minor `design.md` doc sync (`/api/notifications/*` path and `409 terminal_stage_not_undoable` on terminal undo).

## Human-Run Validation Commands

From `docflow-next/`:

```bash
npm run typecheck
npm test
npm run build
npm run test:e2e
```

From repository root (Compose MongoDB `rs0` smoke test — pending):

```bash
docker compose up -d --build
docker compose ps   # verify mongo rs0 is healthy
# Verify migration 004_phase4_operational_pipeline applied once in schema_migrations
# Verify processes backfill (stage_entered_at, last_candidate_response_at, next_action, last_movement_id)
# Move process to contratado without confirmed=true -> expect 422
# Move with confirmed=true -> verify append-only process_movements + audit_logs
# Trigger notifications/scan twice -> verify dedupe_key prevents duplicates
docker compose restart web mongo
# Verify all 5 new collections and movement history persist
```
