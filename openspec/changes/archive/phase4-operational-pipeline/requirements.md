# Requirements — `phase4-operational-pipeline`

## Objective And Roadmap Alignment

Deliver **Fase 4 — Pipeline operacional** (priority **P1**, depends on **Fase 1**; Fases 0–3 completed `2026-12-23`) on top of the active `docflow-next` TypeScript runtime (Next.js 16.5, TypeScript, Zod, MongoDB 7 replica set `rs0`).

This change upgrades the existing minimal `processes` list/stage-update surface into an auditable, collaborative, tenant-isolated operational recruitment pipeline featuring authorized drag-and-drop with keyboard/`<select>` parity, mandatory confirmation for terminal hiring/rejection decisions (`admin`-only reopen), immutable movement history with compensating undo, guarded process notes, tasks with assignees and deadlines, interview scheduling with safe `meeting_ref` handling, explicit next action and deadline tracking, deterministic SLA & unresponsive candidate indicators, idempotent in-app notifications, and multi-facet filtering by job, recruiter, and stage.

- **Roadmap:** [ROADMAP_ECOSSISTEMA_INTELIGENTE.md](../../../ROADMAP_ECOSSISTEMA_INTELIGENTE.md) — Fase 4 (P1).
- **Product specification:** [ESPECIFICACAO_ECOSSISTEMA_INTELIGENTE.md](../../../ESPECIFICACAO_ECOSSISTEMA_INTELIGENTE.md).
- **Predecessor context:**
  - Fase 1 (`phase1-persistence-and-security`, completed `2026-12-23`, archived in [openspec/changes/archive/phase1-persistence-and-security/](../archive/phase1-persistence-and-security/)).
  - Fase 2 (`phase2-csv-excel-import`, completed `2026-12-23`, CSV-only cut, archived in [openspec/changes/archive/phase2-csv-excel-import/](../archive/phase2-csv-excel-import/)).
  - Fase 3 (`phase3-explainable-ats-match`, completed `2026-12-23`, archived in [openspec/changes/archive/phase3-explainable-ats-match/](../archive/phase3-explainable-ats-match/)).
- **Target runtime:** `docflow-next` (Next.js 16.5, TypeScript, Zod, MongoDB 7 replica set `rs0`).
- **Constraints:** **zero new npm dependencies**; **zero external SMTP, email, or calendar API calls**; zero Python/FastAPI/LangGraph/Python MCP code.
- **Fail-closed posture:** unauthenticated requests (`401`), unauthorized roles (`403`), cross-tenant or nonexistent processes/jobs/entities (`404` uniform), invalid payloads/PII/protected attributes/unsafe `meeting_ref`/unconfirmed terminal moves (`422`), stale `expected_version` or duplicate state conflicts (`409`), and critical audit write failures fail closed.

## Scope

**IN (Fase 4 — all 10 roadmap entregas):**

1. **Drag-and-drop autorizado entre etapas:** Kanban board using native HTML5 drag-and-drop plus accessible `<select>` stage selector parity (`D4`), backed by tenant-scoped `PATCH /api/processes` with RBAC (`admin`/`recruiter`) and optimistic locking (`expected_version`).
2. **Confirmação para contratação e recusa definitiva:** Moving into terminal stages `contratado` or `recusado` requires explicit `{ confirmed: true }` on server and UI confirmation dialog; reopening a process from a terminal stage is restricted to `admin` (`D1`).
3. **Notas por processo:** Tenant-scoped CRUD for internal recruiter notes (`process_notes`) with free-text sanitization, PII/protected-attribute/prompt-injection guardrails, and audit coverage.
4. **Tarefas e responsáveis:** Actionable tasks (`process_tasks`) per process with priority, status (`open`, `done`, `cancelled`), assignee, and due date, plus overdue notification support.
5. **Agendamento de entrevistas:** Structured interview records (`process_interviews`) with type (`screening`, `technical`, `behavioral`, `final`), schedule, duration (`15..480` min), interviewers (max `20`), safe `meeting_ref` (HTTPS-only or safe room code, redacted in audit), and guarded notes — no external calendar sync.
6. **Próxima ação e prazo:** Explicit `next_action` (`type`, `title`, `due_at`, `assignee_id`) and `last_candidate_response_at` on processes, with concise PT-BR suggested next action fallback when unset.
7. **Histórico de movimentações:** Append-only `process_movements` recording every stage transition (`from_stage`, `to_stage`, `from_stage_entered_at`, `reason`, `confirmed`, `is_undo`, `undone_movement_id`, `moved_by`, `moved_at`, `process_version_after`) plus compensating undo for reversible transitions.
8. **Indicadores de SLA:** Deterministic pure SLA calculation (`48/72/120/96/72h` per active stage, `completed` for terminals, `at_risk` at `>= 75%` of limit, `breached` at `>= 100%`) and aggregated `SlaSummary`.
9. **Notificação de candidatos sem resposta:** In-app notifications only (`process_notifications`, `D3`) with unique `(company_id, dedupe_key)` covering `candidate_unresponsive` (default `120h`, env-configurable `DOCFLOW_PIPELINE_UNRESPONSIVE_HOURS` clamped `24..720`), `sla_breach`, `task_overdue`, and `interview_upcoming`.
10. **Filtros por vaga, recrutador e etapa:** Multi-facet server and client filtering on `GET /api/processes` (`job_id`, `owner_recruiter_id`, `stage`, `sla_status`, `unresponsive_only`).

**OUT (explicitly excluded):**

- External REST connector execution, OAuth 2.0, or webhooks (Fases 5–6).
- Asynchronous Redis queues, background workers, cron schedulers, or SSE streaming (Fase 7).
- Fuzzy deduplication or encrypted CPF matching (Fase 8).
- Contextual constellation visualization (Fase 9).
- LLM scoring, RAG, embeddings, or autonomous AI pipeline stage transitions (Fase 10).
- Full LGPD self-service portal, automated erasure/export workflows, or marketplace features (Fases 11–12).
- External SMTP/email/SMS delivery or Google/Microsoft Calendar API integrations.
- Third-party npm drag-and-drop libraries (`dnd-kit`, `react-beautiful-dnd`, etc.).
- Any Python, FastAPI, LangGraph, or Python MCP code.

## Entregas → Acceptance Criteria (EARS)

| Entrega (Fase 4) | AC IDs | Requirement Summary |
| --- | --- | --- |
| 1. Drag-and-drop autorizado entre etapas | `AC-01`, `AC-02`, `AC-03` | Auth/RBAC (`401`/`403`), uniform tenant `404`, optimistic locking (`409`), native HTML5 DnD + `<select>` parity (`D4`). |
| 2. Confirmação para contratação e recusa definitiva | `AC-04`, `AC-05` | `contratado`/`recusado` require explicit `confirmed: true` (`422` otherwise); terminal reopen restricted to `admin` (`403` for `recruiter`/`viewer`, `D1`). |
| 3. Notas por processo | `AC-06`, `AC-07` | Scoped `process_notes` CRUD with Unicode/HTML/control sanitization, PII/protected-attribute/injection hard block (`422`, zero raw echo). |
| 4. Tarefas e responsáveis | `AC-08`, `AC-09` | Scoped `process_tasks` CRUD with strict Zod bounds, priority/status lifecycle, assignee/due date, and audit events. |
| 5. Agendamento de entrevistas | `AC-10`, `AC-11` | Scoped `process_interviews` CRUD (`15..480` min, max `20` interviewers), HTTPS-only/room-code `meeting_ref` validation (`422`), hostname-only audit redaction. |
| 6. Próxima ação e prazo | `AC-12` | `next_action` (`type`, `title`, `due_at`, `assignee_id`) and `last_candidate_response_at` persisted on `processes`; PT-BR suggestion when unset. |
| 7. Histórico de movimentações | `AC-13`, `AC-14` | Append-only `process_movements` written atomically with stage updates; compensating undo (`is_undo: true`, `undone_movement_id`) for reversible moves without deleting history. |
| 8. Indicadores de SLA | `AC-15`, `AC-16` | Deterministic pure `computeProcessSla` (`48/72/120/96/72h`, `at_risk >= 75%`, `breached >= 100%`, `completed` for terminals) and `buildSlaSummary`. |
| 9. Notificação de candidatos sem resposta | `AC-17`, `AC-18` | In-app `process_notifications` only with unique `(company_id, dedupe_key)`, env-configurable `DOCFLOW_PIPELINE_UNRESPONSIVE_HOURS` (`24..720`, default `120`), read/dismiss transitions. |
| 10. Filtros por vaga, recrutador e etapa | `AC-19`, `AC-20` | Multi-facet filtering (`job_id`, `owner_recruiter_id`, `stage`, `sla_status`, `unresponsive_only`), backward compatibility with existing tests (`D5`), accessible UI states. |

### Detailed EARS Criteria

- **AC-01 (Auth, RBAC & Uniform Tenant Isolation):** *When* any pipeline endpoint is called without a valid server-derived `RequestContext`, *the* API *shall* return `401`; *when* a `viewer` attempts any mutation (create/move/undo process, notes/tasks/interviews/notifications write, detail update), *the* API *shall* return `403`; *when* a requested process, note, task, interview, movement, or notification does not exist or belongs to another `company_id`, *the* API *shall* return `404` uniformly without leaking cross-tenant existence.
- **AC-02 (Optimistic Locking & Transactional Stage Transitions):** *When* a process stage transition or detail update specifies `expected_version` not matching the persisted `version`, *the* server *shall* return `409 Conflict` without modifying state; concurrent stage moves targeting the same version *shall* allow at most one winner inside `withTransaction`.
- **AC-03 (Native Drag-and-Drop + Accessible `<select>` Parity — `D4`):** *When* a recruiter uses the pipeline board, *they shall* be able to move cards between columns using either native HTML5 drag-and-drop **or** an accessible per-card `<select>` control with identical authorization, confirmation, optimistic-lock, error, and audit behavior — with zero third-party DnD npm dependencies.
- **AC-04 (Mandatory Confirmation for Terminal Stages — `D1`):** *When* a transition sets `stage` to `'contratado'` or `'recusado'` with `confirmed !== true`, *the* server *shall* reject the request with `422` (`confirmation_required`) without mutating state; *when* a user selects a terminal stage in the UI, *the* UI *shall* require explicit confirmation before dispatching `PATCH /api/processes`.
- **AC-05 (Admin-Only Reopen from Terminal Stage — `D1`):** *When* a process is currently in `'contratado'` or `'recusado'` and a caller requests moving it to another stage, *the* server *shall* permit the transition only if `ctx.role === 'admin'` (returning `403` otherwise) and *shall* record a critical audit event with reason and confirmation metadata.
- **AC-06 (Process Notes CRUD & Tenant Ownership):** *When* an authorized `admin` or `recruiter` creates, edits, or deletes a note for a process within `ctx.company_id`, *the* server *shall* validate strict Zod schemas (`body` trimmed `1..4000` chars), persist in `process_notes` scoped by `(company_id, process_id)`, omit `company_id` from public responses, and write an audit event (`process_note.*`).
- **AC-07 (Free-Text Guardrails — PII, Protected Attributes & Injection):** *When* free text is submitted in movement `reason`, `next_action.title`, note `body`, task `title`/`description`, or interview `notes`, *the* server *shall* normalize Unicode NFC, strip `<script>`/`<style>` blocks, HTML tags, control chars (preserving `\n`/`\t`), and zero-width/bidi chars; reject PII (checking both raw and tag-collapsed forms via `scanCellForPii`) with `422` (`pii_detected`), reject discriminatory phrases, `POLICY_PATTERNS`, and protected tokens with `422` (`protected_attribute_blocked`), reject prompt injection (`hasInjection`) with `422` (`content_policy_blocked`), and **never echo raw user input** in errors or audit logs.
- **AC-08 (Tasks Lifecycle & Assignees):** *When* an authorized user creates or updates a task in `process_tasks`, *the* server *shall* validate `.strict()` schemas (`priority`: `low|medium|high`, `status`: `open|done|cancelled`, optional `due_at` ISO datetime with offset, optional `assignee_id`), enforce tenant/process ownership, and record audit events (`process_task.*`).
- **AC-09 (Task Visibility & Overdue Identification):** *When* tasks are queried for a process or board, *the* server *shall* return tasks ordered by status/due date and identify overdue open tasks (`due_at < now && status === 'open'`) to feed idempotent `task_overdue` in-app notifications.
- **AC-10 (Interview Scheduling Bounds):** *When* an interview is created or updated in `process_interviews`, *the* server *shall* enforce `duration_minutes` integer `15..480`, `interviewer_ids` max `20`, `type` in `screening|technical|behavioral|final`, `status` in `scheduled|completed|cancelled|no_show`, guarded `notes` max `2000`, and `.strict()` Zod parsing without making any external calendar call.
- **AC-11 (`meeting_ref` Safety & Audit Redaction):** *When* `meeting_ref` is provided, *the* server *shall* reject control chars/HTML, require `https:` for URLs (blocking `http:`, `javascript:`, `data:`, `vbscript:`, `file:`, `ftp:`), reject embedded credentials, `localhost`, `*.local`, bare IP literals, private/loopback/link-local/metadata IP ranges, and secret query parameters (`token`, `secret`, `password`, `api_key`, `access_token`), or allow only safe room codes matching `/^[A-Za-z0-9][A-Za-z0-9 _:-]{1,63}$/`. Audit logs *shall* persist only `sanitizeMeetingRefForAudit(ref)` (`https://<hostname>` or `'[room_code]'`).
- **AC-12 (Next Action, Deadline & Last Candidate Response):** *When* `next_action` (`type`, `title`, `due_at`, `assignee_id`) or `last_candidate_response_at` is updated on a process, *the* server *shall* guard `next_action.title`, enforce optimistic locking (`expected_version`), increment `version`, and write an audit event (`process.detail_updated`). When `next_action` is unset, *the* UI/API *shall* surface a deterministic PT-BR suggested next action from `getSuggestedNextAction(stage)`.
- **AC-13 (Immutable Append-Only Movement History):** *When* a process stage changes (including creation or undo), *the* server *shall* atomically append a `process_movements` document (`movement_id`, `process_id`, `job_id`, `talent_id`, `from_stage`, `to_stage`, `from_stage_entered_at`, `reason`, `confirmed`, `is_undo`, `undone_movement_id`, `moved_by`, `moved_at`, `process_version_after`) inside the same transaction as the `processes` update and fail-closed `audit_logs` write. No `PUT`, `PATCH`, or `DELETE` route *shall* mutate or remove `process_movements`.
- **AC-14 (Compensating Undo for Reversible Moves):** *When* `POST /api/processes/[processId]/undo` is called with `{ expected_version }`, *the* server *shall* revert only the latest non-terminal, non-undone movement (rejecting terminal undo for non-admins or already-undone/version-mismatched requests with `403`/`409`/`422`), restore `from_stage` and `from_stage_entered_at`, append a new compensating movement (`is_undo: true`, `undone_movement_id`), increment `version`, and write a critical audit event (`process.movement_undone`).
- **AC-15 (Deterministic Stage SLA Indicators — `D2`):** *When* `computeProcessSla` evaluates a process, *it shall* return `{ stage_age_hours: 0, sla_limit_hours: null, sla_status: 'completed', is_unresponsive: false, unresponsive_hours: null }` for terminal stages; for active stages, *it shall* apply `{ aplicado: 48, triagem: 72, entrevista: 120, avaliacao: 96, proposta: 72 }`, round hours to 1 decimal (`>= 0`), and set `sla_status` to `'breached'` (`>= limit`), `'at_risk'` (`>= 0.75 * limit`), or `'on_track'`.
- **AC-16 (Aggregated SLA Summary):** *When* `buildSlaSummary` runs over a filtered list of processes, *it shall* return accurate totals (`total_active`, `on_track`, `at_risk`, `breached`, `completed`, `unresponsive_count`, and `by_stage` breakdown) deterministically without DB side effects.
- **AC-17 (Unresponsive Threshold & In-App Notification Deduplication — `D2`, `D3`):** *When* evaluating candidate responsiveness, *the* server *shall* compute `unresponsive_hours` from `last_candidate_response_at ?? stage_entered_at`, read `DOCFLOW_PIPELINE_UNRESPONSIVE_HOURS` (default `120`, integer clamped `24..720`), and upsert in-app `process_notifications` (`candidate_unresponsive`, `sla_breach`, `task_overdue`, `interview_upcoming`) using unique index `(company_id, dedupe_key)` so repeated scans never duplicate alerts and zero external emails/messages are dispatched.
- **AC-18 (Notification Read/Dismiss Lifecycle):** *When* an authorized user marks a notification `'read'` or `'dismissed'` via `PATCH /api/processes/notifications/[notificationId]`, *the* server *shall* verify tenant ownership (`404` uniform), reject invalid transitions (`422`), persist the status update, and omit `company_id` from public responses.
- **AC-19 (Multi-Facet Filtering):** *When* `GET /api/processes` receives `job_id`, `owner_recruiter_id`, `stage`, `sla_status`, or `unresponsive_only`, *the* server *shall* filter strictly within `ctx.company_id` and return deterministic results with computed `sla` and `suggested_next_action`.
- **AC-20 (Backward Compatibility & Accessible UI — `D4`, `D5`):** *Existing* tests (`ecosystemApi.test.ts`, `concurrency.test.ts`, `authIsolation.test.ts`) *shall* continue passing without breaking existing response fields or default behavior (`D5`). `ProcessBoard.tsx` and `ProcessDetailDrawer.tsx` *shall* provide loading, empty, error, conflict (`409`), and cancellation (`AbortController`) states, keyboard navigation, ARIA roles/labels, and `prefers-reduced-motion` support.

## Pragmatic Decisions (`D1`–`D5`)

| ID | Decision | Approved Choice | Rationale |
| --- | --- | --- | --- |
| `D1` | Terminal confirmation & reopen policy | Require explicit `confirmed: true` for moving to `contratado` or `recusado`; restrict reopening from a terminal stage to `admin` only. | Protects hiring/rejection outcomes while giving admins an audited recovery path. |
| `D2` | SLA limits & unresponsive threshold | Fixed stage limits `{ aplicado: 48, triagem: 72, entrevista: 120, avaliacao: 96, proposta: 72 }` (hours); unresponsive default `120h`, configurable via `DOCFLOW_PIPELINE_UNRESPONSIVE_HOURS` clamped `24..720`. | Predictable operational baselines with low-friction environment tuning. |
| `D3` | Notification delivery mechanism | In-app `process_notifications` collection only, idempotent via unique `(company_id, dedupe_key)`. No SMTP, email, push, or Redis cron. | Zero new dependencies, zero external secrets, aligns with Fase 7 deferral of async workers. |
| `D4` | Drag-and-drop implementation | Native HTML5 drag-and-drop API paired with accessible `<select>` stage switcher on every card. | Zero npm DnD libraries, full keyboard and screen-reader parity. |
| `D5` | Backward compatibility | Preserve existing `GET/POST/PATCH /api/processes` fields and behavior relied on by `ecosystemApi.test.ts`, `concurrency.test.ts`, and `authIsolation.test.ts` (additive fields only; optional `confirmed` handled consistently with new terminal rule). | Zero regression risk across Fase 1–3 contracts. |

## Hard Security Blockers Checklist (`B1`–`B6`)

All 6 blockers must be implemented, tested, and verified before Fase 4 closure:

- [ ] **B1 — Tenant isolation, RBAC & uniform `404`:** Every pipeline route enforces `requireRequestContext`, role checks (`403` for `viewer` mutations and non-`admin` terminal reopen), and `company_id` scoping returning uniform `404`.
- [ ] **B2 — Free-text PII, protected-attribute & injection hard block:** All recruiter-authored text (`reason`, `next_action.title`, note `body`, task `title`/`description`, interview `notes`) passes `assertSafePipelineText` (raw + tag-collapsed PII scan, discriminatory phrases, `POLICY_PATTERNS`, protected tokens, prompt injection) with zero raw input echoed in errors or audit payloads.
- [ ] **B3 — Terminal confirmation & append-only movement audit:** `contratado`/`recusado` require `confirmed: true`; `admin`-only reopen; `process_movements` append-only with compensating undo; critical `audit_logs` committed inside the same `withTransaction`.
- [ ] **B4 — Safe `meeting_ref` & audit redaction:** Strict HTTPS-only URL validation blocking dangerous schemes, embedded credentials, localhost/private/loopback/link-local/metadata IPs, and secret query parameters; safe room-code regex; `sanitizeMeetingRefForAudit` ensures passcodes/paths never reach `audit_logs`.
- [ ] **B5 — Optimistic locking & notification idempotency:** All state updates verify `expected_version` (`409` on mismatch/race); `process_notifications` enforces unique `(company_id, dedupe_key)` preventing alert flooding.
- [ ] **B6 — Zero new dependencies & zero external egress:** Zero new npm packages (no DnD libs), zero SMTP/email/calendar calls, zero autonomous AI stage transitions.

## Residual Human LGPD Decisions

The following governance decisions remain explicitly with the human maintainer / DPO and are **not** automated inside Fase 4:

1. **Retention periods:** Define TTL/archival duration for `process_movements`, `process_notes`, `process_tasks`, `process_interviews`, and `process_notifications` after job closure or candidate withdrawal.
2. **Art. 18 LGPD erasure cascade:** Confirm whether data-subject erasure deletes or anonymizes process notes/interviews while retaining minimal anonymized movement audit counts (full self-service workflow tracked in Fase 11).
3. **`viewer` note visibility policy:** Confirm whether `viewer` role may read internal recruiter notes (`process_notes`) or only stage/SLA metadata and sanitized movement summaries.
4. **Optional `meeting_ref` vendor allowlist:** Decide whether production deployments should further restrict HTTPS interview URLs to an explicit host allowlist (e.g., `meet.google.com`, `zoom.us`, `teams.microsoft.com`) beyond current scheme/SSRF/secret-param guards.

## Stop Conditions

Stop implementation immediately and escalate to the Orchestrator / human maintainer if any of the following occurs:

1. A requirement emerges to add an npm dependency (e.g., drag-and-drop library, mail SDK, calendar SDK).
2. A requirement emerges to send external emails, webhooks, calendar invites, or add Redis cron workers (belongs to Fases 5–7).
3. A requirement emerges to delete/mutate `process_movements` instead of appending compensating undo records.
4. A change breaks backward compatibility with `ecosystemApi.test.ts`, `concurrency.test.ts`, or `authIsolation.test.ts` without explicit human approval.
5. Free-text guardrail or `meeting_ref` SSRF/redaction gaps cannot be mitigated within the approved module scope.
