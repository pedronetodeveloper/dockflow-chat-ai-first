# Design — `phase4-operational-pipeline`

## 1. Context & Verified Existing Building Blocks

Fase 4 extends the active `docflow-next` TypeScript/MongoDB runtime without creating parallel stores, adding npm dependencies, or introducing external network calls.

| Existing Module | Reused Capabilities & Verified Facts |
| --- | --- |
| [docflow-next/src/lib/processes.ts](../../../docflow-next/src/lib/processes.ts) | `ProcessStageSchema`, `ProcessRecordSchema`, `ProcessPublicSchema`, `listProcesses`, `createProcess`, `updateProcessStage`, optimistic locking via `version` / `expected_version`. Re-exports `ProcessStageSchema` from `src/lib/pipeline/schemas.ts` to avoid circular imports. |
| [docflow-next/src/lib/jobs.ts](../../../docflow-next/src/lib/jobs.ts) | `getJob(jobId, ctx)` for verifying job existence and tenant ownership. |
| [docflow-next/src/lib/talents.ts](../../../docflow-next/src/lib/talents.ts) | `getTalent(talentId, ctx)` for verifying talent existence and tenant ownership. |
| [docflow-next/src/lib/auth/context.ts](../../../docflow-next/src/lib/auth/context.ts) | `requireRequestContext`, `assertRole`, `Role` (`admin`, `recruiter`, `viewer`), `AuthError`. |
| [docflow-next/src/lib/imports/piiGuard.ts](../../../docflow-next/src/lib/imports/piiGuard.ts) | `scanCellForPii`, `normalizeHeaderKey`, `PROTECTED_ATTRIBUTE_HEADER_TOKENS`, `PROTECTED_PHRASES`. |
| [docflow-next/src/lib/moderation/backends/regex.ts](../../../docflow-next/src/lib/moderation/backends/regex.ts) | `POLICY_PATTERNS`, `hasInjection`, `maskText`. |
| [docflow-next/src/lib/db/mongo.ts](../../../docflow-next/src/lib/db/mongo.ts) | `getMongoDb`, `isMemoryStubMode`, `ensureCoreIndexes`. |
| [docflow-next/src/lib/db/migrations.ts](../../../docflow-next/src/lib/db/migrations.ts) | `PHASE1_MIGRATIONS`, `PHASE2_MIGRATIONS`, `PHASE3_MIGRATIONS`, `ALL_MIGRATIONS`, `runPendingMigrations`. Keep `001`–`003` untouched; append `PHASE4_MIGRATIONS` (`004`). |
| [docflow-next/src/lib/db/transactions.ts](../../../docflow-next/src/lib/db/transactions.ts) | `withTransaction` (`DOCFLOW_MONGO_TRANSACTIONS=required`). |
| [docflow-next/src/lib/security/audit.ts](../../../docflow-next/src/lib/security/audit.ts) | `recordAuditEvent` (fail-closed `critical: true`, `NODE_ENV=production` strict enforcement from Fase 3 `CF-6`). |
| [docflow-next/src/lib/ecosystemStore.ts](../../../docflow-next/src/lib/ecosystemStore.ts) | Memory-stub parity store extended with Phase 4 collections for deterministic unit tests. |
| [docflow-next/src/app/api/processes/route.ts](../../../docflow-next/src/app/api/processes/route.ts) | Existing `GET`/`POST`/`PATCH` entry point extended additively (`D5`). |
| [docflow-next/src/app/page.tsx](../../../docflow-next/src/app/page.tsx) | Hosts the `Pipeline` view wired to `ProcessBoard.tsx` and `ProcessDetailDrawer.tsx`. |

## 2. Additive Backfill on `processes`

Migration `004_phase4_operational_pipeline` adds missing operational fields non-destructively to existing `processes` documents (preserving `process_id`, `company_id`, `talent_id`, `display_name`, `job_id`, `stage`, `version`, `updated_at`):

| Field | Type | Default / Backfill | Purpose |
| --- | --- | --- | --- |
| `stage_entered_at` | ISO-8601 string | Backfilled from `updated_at` (or migration timestamp) | Baseline for stage SLA age calculation |
| `last_candidate_response_at` | ISO-8601 string \| `null` | `null` | Baseline for candidate unresponsive check (`last_candidate_response_at ?? stage_entered_at`) |
| `next_action` | `ProcessNextAction \| null` | `null` | Explicit next step (`type`, `title`, `due_at`, `assignee_id`) |
| `last_movement_id` | string \| `null` | `null` | Fast pointer to latest movement for undo eligibility checks |
| `owner_recruiter_id` | string \| `null` | Preserved if present, else `null` | Filtering by recruiter owner |

Existing API callers omitting new fields remain compatible (`D5`).

## 3. New Collections, Migration `004` & Indexes

Append `PHASE4_MIGRATIONS` (`004_phase4_operational_pipeline`) to `ALL_MIGRATIONS` in [docflow-next/src/lib/db/migrations.ts](../../../docflow-next/src/lib/db/migrations.ts) leaving `PHASE1_MIGRATIONS`, `PHASE2_MIGRATIONS`, and `PHASE3_MIGRATIONS` untouched. Mirror all indexes in `ensureCoreIndexes(db)` inside [docflow-next/src/lib/db/mongo.ts](../../../docflow-next/src/lib/db/mongo.ts) and mirror collections in [docflow-next/src/lib/ecosystemStore.ts](../../../docflow-next/src/lib/ecosystemStore.ts).

| Collection | Mutability | Key Fields | Indexes |
| --- | --- | --- | --- |
| `processes` (extended) | Versioned update (`expected_version`) | Existing + `stage_entered_at`, `last_candidate_response_at`, `next_action`, `last_movement_id`, `owner_recruiter_id` | `{ company_id: 1, process_id: 1 }` (unique, existing); `{ company_id: 1, stage: 1, stage_entered_at: 1 }`; `{ company_id: 1, owner_recruiter_id: 1, stage: 1 }`; `{ company_id: 1, job_id: 1, stage: 1 }` |
| `process_movements` | **Append-only immutable** | `movement_id`, `company_id`, `process_id`, `job_id`, `talent_id`, `from_stage`, `to_stage`, `from_stage_entered_at`, `reason`, `confirmed`, `is_undo`, `undone_movement_id`, `moved_by`, `moved_at`, `process_version_after` | `{ company_id: 1, movement_id: 1 }` (unique); `{ company_id: 1, process_id: 1, process_version_after: -1 }` (unique); `{ company_id: 1, moved_at: -1 }` |
| `process_notes` | Tenant-scoped CRUD | `note_id`, `company_id`, `process_id`, `body`, `created_by`, `created_at`, `updated_at` | `{ company_id: 1, note_id: 1 }` (unique); `{ company_id: 1, process_id: 1, created_at: -1 }` |
| `process_tasks` | Tenant-scoped CRUD | `task_id`, `company_id`, `process_id`, `title`, `description`, `priority`, `status`, `assignee_id`, `due_at`, `created_by`, `created_at`, `updated_at` | `{ company_id: 1, task_id: 1 }` (unique); `{ company_id: 1, process_id: 1, status: 1, due_at: 1 }`; `{ company_id: 1, assignee_id: 1, status: 1, due_at: 1 }` |
| `process_interviews` | Tenant-scoped CRUD | `interview_id`, `company_id`, `process_id`, `type`, `status`, `scheduled_at`, `duration_minutes`, `interviewer_ids[]`, `meeting_ref`, `notes`, `created_by`, `created_at`, `updated_at` | `{ company_id: 1, interview_id: 1 }` (unique); `{ company_id: 1, process_id: 1, scheduled_at: 1 }`; `{ company_id: 1, status: 1, scheduled_at: 1 }` |
| `process_notifications` | Upsert by `dedupe_key` + `status` update | `notification_id`, `company_id`, `process_id`, `type`, `status`, `title`, `message`, `dedupe_key`, `recipient_id`, `created_at`, `updated_at` | `{ company_id: 1, notification_id: 1 }` (unique); `{ company_id: 1, dedupe_key: 1 }` (unique); `{ company_id: 1, status: 1, created_at: -1 }` |

## 4. Zod Contracts (`docflow-next/src/lib/pipeline/schemas.ts`)

`ProcessStageSchema` lives in `src/lib/pipeline/schemas.ts` (and is re-exported by `src/lib/processes.ts`) so pipeline modules share one canonical definition with zero circular imports.

Key schemas:
- `ProcessStageSchema`: `aplicado | triagem | entrevista | avaliacao | proposta | contratado | recusado`; `TERMINAL_STAGES = new Set(['contratado', 'recusado'])`; `isTerminalStage(stage)`.
- `NextActionTypeSchema` & `ProcessNextActionSchema` (`.strict()`).
- `SlaStatusSchema` (`on_track | at_risk | breached | completed`) & `ProcessSlaSchema` (`.strict()`).
- `ProcessMovementSchema` & `ProcessMovementPublicSchema` (omits `company_id`).
- `ProcessNoteSchema`, `ProcessNotePublicSchema`, `ProcessNoteCreateInputSchema` (`body` `1..4000`, `.strict()`), `ProcessNoteUpdateInputSchema` (`body` `1..4000`, `.strict()`).
- `TaskPrioritySchema`, `TaskStatusSchema`, `ProcessTaskSchema`, `ProcessTaskPublicSchema`, `ProcessTaskCreateInputSchema` (`.strict()`), `ProcessTaskUpdateInputSchema` (`.strict()`).
- `InterviewTypeSchema`, `InterviewStatusSchema`, `ProcessInterviewSchema`, `ProcessInterviewPublicSchema`, `ProcessInterviewCreateInputSchema` (`duration_minutes` int `15..480`, `interviewer_ids` max `20`, `meeting_ref` max `500` nullable, `notes` max `2000` nullable, `.strict()`), `ProcessInterviewUpdateInputSchema` (`.strict()`).
- `NotificationTypeSchema`, `NotificationStatusSchema`, `ProcessNotificationSchema`, `ProcessNotificationPublicSchema`, `NotificationUpdateInputSchema` (`status: read | dismissed`, `.strict()`).
- `ProcessDetailUpdateInputSchema` (`next_action`, `owner_recruiter_id`, `last_candidate_response_at`, `expected_version`, `.strict()`).
- `ProcessUndoInputSchema` (`expected_version`, `.strict()`).
- `SlaSummarySchema` (`total_active`, `on_track`, `at_risk`, `breached`, `completed`, `unresponsive_count`, `by_stage`).

Typed errors:
- `PipelineValidationError(code, message, suggestion_pt?)` (`statusCode = 422`)
- `PipelineGuardrailError(code, message, suggestion_pt)` (`statusCode = 422`)
- `PipelineNotFoundError(message)` (`statusCode = 404`)
- `PipelineConflictError(code, message)` (`statusCode = 409`)

## 5. Deterministic SLA & Unresponsive Rules (`docflow-next/src/lib/pipeline/sla.ts`)

| Stage | SLA Limit (hours) | `at_risk` Threshold (75%) | `breached` Threshold (100%) | Terminal |
| --- | --- | --- | --- | --- |
| `aplicado` | `48` | `36.0` | `48.0` | No |
| `triagem` | `72` | `54.0` | `72.0` | No |
| `entrevista` | `120` | `90.0` | `120.0` | No |
| `avaliacao` | `96` | `72.0` | `96.0` | No |
| `proposta` | `72` | `54.0` | `72.0` | No |
| `contratado` | `null` | — | — | Yes (`completed`) |
| `recusado` | `null` | — | — | Yes (`completed`) |

- **Unresponsive threshold:** read from `DOCFLOW_PIPELINE_UNRESPONSIVE_HOURS`, default `120`, integer clamped `24..720`.
- **Unresponsive calculation:** for active stages, `unresponsive_hours` is elapsed hours since `last_candidate_response_at ?? stage_entered_at`, clamped `>= 0`, rounded to 1 decimal. `is_unresponsive = unresponsive_hours >= threshold`.
- **Suggested next action:** deterministic PT-BR hint returned by `getSuggestedNextAction(stage)` when `next_action` is `null`.
- **Pure & testable:** all functions accept optional `now: Date = new Date()` with zero I/O or global mutation.

## 6. Stage Transition & Compensating Undo Rules

1. **Authorization:**
   - `viewer`: `403` on all mutations.
   - `recruiter`: may move between non-terminal stages and into terminal stages **only** with `confirmed: true`; **cannot** reopen from `contratado`/`recusado` (`403`).
   - `admin`: full stage control including reopening from `contratado`/`recusado` (still requires `confirmed: true` when moving into a terminal stage).
2. **Confirmation:** moving into `contratado` or `recusado` requires `confirmed: true` (`422 confirmation_required` otherwise).
3. **Reason sanitization:** optional `reason` is passed through `assertSafePipelineText(reason, 'motivo')` before persistence.
4. **Atomic transaction:** `withTransaction` updates `processes` (checking `version === expected_version` when supplied, updating `stage`, `stage_entered_at`, `last_movement_id`, `updated_at`, `$inc: { version: 1 }`), appends a `process_movements` document, and writes a critical `audit_logs` event (`critical: true` for terminal moves, reopens, and undos).
5. **Compensating undo (`POST /api/processes/[processId]/undo`):**
   - Requires `{ expected_version }`.
   - Loads latest movement (`process.last_movement_id`); rejects if none exists (`422`), already undone (`409`), or is itself an undo record (`422`).
   - If latest movement landed on a terminal stage, requires `ctx.role === 'admin'` (`403`).
   - Restores `stage = latest.from_stage` and `stage_entered_at = latest.from_stage_entered_at`.
   - Appends a **new** movement with `is_undo: true`, `undone_movement_id: latest.movement_id` (original movement record is never mutated or deleted).
   - Writes critical audit event `process.movement_undone`.

## 7. Free-Text & `meeting_ref` Guardrails (`docflow-next/src/lib/pipeline/guards.ts`)

- **Sanitization (`sanitizePipelineText`):** Unicode NFC, strips `<script>`/`<style>` blocks, strips HTML tags, strips control characters (except `\n` and `\t`), strips zero-width and bidi override chars, trims.
- **PII detection:** runs `scanCellForPii` from [docflow-next/src/lib/imports/piiGuard.ts](../../../docflow-next/src/lib/imports/piiGuard.ts) on raw, sanitized, and tag-collapsed text (defeating split-tag obfuscation like `123.<span>456</span>.789-00`). Fails closed with `PipelineGuardrailError('pii_detected', ..., suggestion_pt)` without echoing raw input.
- **Discriminatory / protected-attribute blocking:** checks `POLICY_PATTERNS` from [docflow-next/src/lib/moderation/backends/regex.ts](../../../docflow-next/src/lib/moderation/backends/regex.ts), `DISCRIMINATORY_PHRASES` (ageism, pregnancy/family, protected traits), `PROTECTED_PHRASES`, and standalone protected tokens (`PROTECTED_ATTRIBUTE_HEADER_TOKENS` + `'gravida'`, excluding ambiguous `'bairro'`). Fails closed with `PipelineGuardrailError('protected_attribute_blocked', ..., suggestion_pt)` without echoing raw input.
- **Prompt injection blocking:** checks `hasInjection` from [docflow-next/src/lib/moderation/backends/regex.ts](../../../docflow-next/src/lib/moderation/backends/regex.ts). Fails closed with `PipelineGuardrailError('content_policy_blocked', ..., suggestion_pt)`.
- **`meeting_ref` validation (`assertSafeMeetingRef`):**
  - Rejects control chars and angle brackets.
  - For URLs (`://` or leading scheme `^[a-zA-Z][a-zA-Z0-9+.-]*:`): requires `protocol === 'https:'`; blocks `username`/`password`; blocks `localhost`, `*.local`, bare IPv4/IPv6 literals, loopback/private/link-local/metadata ranges (`127.*`, `10.*`, `192.168.*`, `172.16-31.*`, `169.254.*`, `::1`, `fc00:`/`fd00:`); blocks query parameters containing `token`, `secret`, `password`, `api_key`, or `access_token`.
  - For non-URL room codes: requires `/^[A-Za-z0-9][A-Za-z0-9 _:-]{1,63}$/`.
- **Audit redaction (`sanitizeMeetingRefForAudit`):** logs only `https://<hostname>` (no path/query/hash) for URLs or `'[room_code]'` for room codes so meeting passcodes never reach `audit_logs`.

## 8. Trust Boundaries & Data Flow

```mermaid
flowchart TD
  subgraph TB1[TB1: Browser / Untrusted Client]
    UI[ProcessBoard.tsx + ProcessDetailDrawer.tsx]
  end

  subgraph TB2[TB2: Auth & RBAC Gateway]
    AUTH[requireRequestContext + assertRole + uniform 404]
  end

  subgraph TB3[TB3: Validation & Guardrails]
    ZOD[Strict Zod schemas in pipeline/schemas.ts]
    GRD[pipeline/guards.ts: PII + protected + injection + meeting_ref]
    SLA[pipeline/sla.ts: pure stage SLA + unresponsive]
  end

  subgraph TB4[TB4: Transactional Persistence Mongo rs0]
    TX[withTransaction required]
    PROC[(processes + additive SLA fields)]
    MOV[(process_movements append-only)]
    OPS[(process_notes / tasks / interviews)]
    NOTIF[(process_notifications dedupe_key unique)]
    AU[(audit_logs critical + redacted)]
  end

  UI -->|HTTPS + JSON| AUTH
  AUTH -->|401/403/404 fail closed| UI
  AUTH --> ZOD --> GRD
  GRD -->|422 + suggestion_pt| UI
  GRD --> TX
  TX --> PROC
  TX --> MOV
  TX --> OPS
  TX --> AU
  PROC --> SLA --> NOTIF
```

## 9. API Route Map

| Method & Route | Auth / RBAC | Purpose | Status Codes | Audit Action |
| --- | --- | --- | --- | --- |
| `GET /api/processes` | Authenticated | List filtered processes (`job_id`, `owner_recruiter_id`, `stage`, `sla_status`, `unresponsive_only`) with computed `sla` + `sla_summary` | `200`, `401`, `422` | — |
| `POST /api/processes` | `admin`, `recruiter` | Create process + initial movement record | `201`, `400`, `401`, `403`, `404`, `409`, `422` | `process.created` (critical) |
| `PATCH /api/processes` | `admin`, `recruiter` (`admin` reopen) | Stage transition (`confirmed`, `reason`, `expected_version`) + append movement | `200`, `400`, `401`, `403`, `404`, `409`, `422` | `process.stage_updated` |
| `GET /api/processes/[processId]` | Authenticated | Full process detail with SLA, suggested next action, latest movement, counts | `200`, `401`, `404` | — |
| `PATCH /api/processes/[processId]` | `admin`, `recruiter` | Update `next_action`, `owner_recruiter_id`, `last_candidate_response_at` (`expected_version`) | `200`, `400`, `401`, `403`, `404`, `409`, `422` | `process.detail_updated` |
| `GET /api/processes/[processId]/movements` | Authenticated | Read immutable movement timeline (newest first, paginated) | `200`, `401`, `404`, `422` | — |
| `POST /api/processes/[processId]/undo` | `admin`, `recruiter` (`admin` terminal) | Compensating undo for latest movement (`expected_version`) | `200`, `400`, `401`, `403`, `404`, `409`, `422` | `process.movement_undone` (critical) |
| `GET /api/processes/[processId]/notes` | Authenticated | List process notes | `200`, `401`, `404` | — |
| `POST /api/processes/[processId]/notes` | `admin`, `recruiter` | Create guarded note | `201`, `400`, `401`, `403`, `404`, `422` | `process_note.created` |
| `PATCH /api/processes/[processId]/notes/[noteId]` | `admin`, `recruiter` | Edit guarded note | `200`, `400`, `401`, `403`, `404`, `422` | `process_note.updated` |
| `DELETE /api/processes/[processId]/notes/[noteId]` | `admin`, `recruiter` | Delete note | `200`, `401`, `403`, `404` | `process_note.deleted` |
| `GET /api/processes/[processId]/tasks` | Authenticated | List process tasks | `200`, `401`, `404` | — |
| `POST /api/processes/[processId]/tasks` | `admin`, `recruiter` | Create guarded task | `201`, `400`, `401`, `403`, `404`, `422` | `process_task.created` |
| `PATCH /api/processes/[processId]/tasks/[taskId]` | `admin`, `recruiter` | Update task status/priority/assignee/due date | `200`, `400`, `401`, `403`, `404`, `422` | `process_task.updated` |
| `DELETE /api/processes/[processId]/tasks/[taskId]` | `admin`, `recruiter` | Delete task | `200`, `401`, `403`, `404` | `process_task.deleted` |
| `GET /api/processes/[processId]/interviews` | Authenticated | List scheduled interviews | `200`, `401`, `404` | — |
| `POST /api/processes/[processId]/interviews` | `admin`, `recruiter` | Create interview (`meeting_ref` validated, audit redacted) | `201`, `400`, `401`, `403`, `404`, `422` | `process_interview.created` |
| `PATCH /api/processes/[processId]/interviews/[interviewId]` | `admin`, `recruiter` | Update interview | `200`, `400`, `401`, `403`, `404`, `422` | `process_interview.updated` |
| `DELETE /api/processes/[processId]/interviews/[interviewId]` | `admin`, `recruiter` | Cancel/delete interview | `200`, `401`, `403`, `404` | `process_interview.deleted` |
| `GET /api/processes/notifications` | Authenticated | List in-app notifications (`status`, `type`) | `200`, `401`, `422` | — |
| `POST /api/processes/notifications/scan` | `admin`, `recruiter` | Idempotently generate in-app SLA/unresponsive/overdue/upcoming notifications using `dedupe_key` | `200`, `401`, `403` | `process_notification.scanned` |
| `PATCH /api/processes/notifications/[notificationId]` | `admin`, `recruiter` | Mark notification `read` or `dismissed` | `200`, `400`, `401`, `403`, `404`, `422` | `process_notification.updated` |

**No `PUT`, `PATCH`, or `DELETE` routes exist for `process_movements`.**

## 10. UI Component Architecture

- **`docflow-next/src/components/ProcessBoard.tsx`:**
  - Filter bar (`job_id`, `owner_recruiter_id`, `stage`, `sla_status`, `unresponsive_only`) + compact SLA summary bar (`total_active`, `on_track`, `at_risk`, `breached`, `unresponsive_count`) + in-app notification popover/badge with scan trigger.
  - 7-column Kanban board using **native HTML5 drag-and-drop** (`draggable`, `onDragStart`, `onDragOver`, `onDrop`) paired with an **accessible `<select>` stage switcher** on every card (`D4`).
  - Terminal moves (`contratado`/`recusado`) open a confirmation dialog requiring explicit reason/confirm before sending `confirmed: true`; reopening from terminal is shown/enabled only for `admin`.
  - Cards display candidate name, job, owner, SLA badge, unresponsive indicator, `next_action` (or PT-BR suggestion), overdue task count, and quick undo button for the latest reversible move.
  - Full loading, empty, error, `409` conflict-refresh, and `AbortController` handling plus `prefers-reduced-motion`.
- **`docflow-next/src/components/ProcessDetailDrawer.tsx`:**
  - Slide-over drawer with tabs: **Resumo** (next action, deadline, owner, `last_candidate_response_at`, SLA breakdown), **Notas**, **Tarefas**, **Entrevistas** (with safe `meeting_ref` hint), and **Histórico** (immutable timeline + compensating undo control).
  - Surfaces guardrail `suggestion_pt` calmly without echoing blocked PII.
  - Keyboard/Escape focus management and ARIA roles/labels.

## 11. Trade-Offs, Risks & Rollback

- **Compensating undo vs destructive delete:** keeps `process_movements` strictly append-only and auditable at the cost of one extra document per undo.
- **On-demand idempotent notification scan vs Redis cron:** zero infrastructure overhead in Fase 4; same `dedupe_key` unique index plugs cleanly into Fase 7 scheduled workers later.
- **Native HTML5 DnD + `<select>` parity:** eliminates third-party DnD dependencies and ensures full keyboard accessibility; touch-device drag ergonomics are covered by the `<select>` control.
- **Risks:**
  - *Existing test regressions (`D5`):* mitigated by additive `processes` fields and verifying `ecosystemApi.test.ts`, `concurrency.test.ts`, and `authIsolation.test.ts`.
  - *Guardrail false positives on neutral recruiter notes:* mitigated by limiting standalone blocking to protected/discriminatory terms and returning clear `suggestion_pt`.
- **Rollback:**
  - Migration `004` is purely additive (new fields with defaults + 5 new collections); rolling back code leaves `processes`, `talents`, `jobs`, `match_rankings`, and migrations `001`–`003` intact.
  - No external side effects exist to unwind (zero SMTP or calendar calls).
