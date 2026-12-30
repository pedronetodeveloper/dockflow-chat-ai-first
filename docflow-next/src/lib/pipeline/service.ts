import { randomUUID } from 'node:crypto';
import type { ClientSession } from 'mongodb';
import { MongoServerError } from 'mongodb';
import { assertRole, AuthError, getDefaultCompanyId, type RequestContext } from '@/lib/auth/context';
import { getMongoDb, isMemoryStubMode } from '@/lib/db/mongo';
import { ensureParitySeed } from '@/lib/db/seed';
import { withTransaction } from '@/lib/db/transactions';
import { ecosystemStore } from '@/lib/ecosystemStore';
import {
  assertSafeMeetingRef,
  assertSafePipelineText,
  sanitizeMeetingRefForAudit,
} from '@/lib/pipeline/guards';
import {
  NotificationStatusSchema,
  NotificationUpdateInputSchema,
  PipelineNotFoundError,
  PipelineValidationError,
  ProcessInterviewCreateInputSchema,
  ProcessInterviewPublicSchema,
  ProcessInterviewSchema,
  ProcessInterviewUpdateInputSchema,
  ProcessNoteCreateInputSchema,
  ProcessNotePublicSchema,
  ProcessNoteSchema,
  ProcessNoteUpdateInputSchema,
  ProcessNotificationPublicSchema,
  ProcessNotificationSchema,
  ProcessTaskCreateInputSchema,
  ProcessTaskPublicSchema,
  ProcessTaskSchema,
  ProcessTaskUpdateInputSchema,
  TaskStatusSchema,
  type NotificationStatus,
  type NotificationUpdateInput,
  type ProcessInterview,
  type ProcessInterviewCreateInput,
  type ProcessInterviewPublic,
  type ProcessInterviewUpdateInput,
  type ProcessNote,
  type ProcessNoteCreateInput,
  type ProcessNotePublic,
  type ProcessNoteUpdateInput,
  type ProcessNotification,
  type ProcessNotificationPublic,
  type ProcessStage,
  type ProcessTask,
  type ProcessTaskCreateInput,
  type ProcessTaskPublic,
  type ProcessTaskUpdateInput,
  type SlaSummary,
  type TaskStatus,
} from '@/lib/pipeline/schemas';
import { buildSlaSummary } from '@/lib/pipeline/sla';
import {
  isTerminalStage,
  listProcesses,
  ProcessNotFoundError,
  ProcessRecordSchema,
  type ProcessRecord,
} from '@/lib/processes';
import { recordAuditEvent } from '@/lib/security/audit';

const MS_PER_HOUR = 3_600_000;
const UPCOMING_INTERVIEW_WINDOW_MS = 24 * MS_PER_HOUR;

type StoredProcessNote = ProcessNote & {
  is_archived?: boolean;
  archived_at?: string | null;
  archived_by?: string | null;
};

type StoredProcessTask = ProcessTask & {
  completed_at?: string | null;
  completed_by?: string | null;
};

type StoredProcessNotification = ProcessNotification & {
  read_at?: string | null;
};

function isDuplicateKeyError(error: unknown): boolean {
  return error instanceof MongoServerError
    ? error.code === 11000
    : typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: unknown }).code === 11000;
}

function generateEntityId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
}

function sanitizeOptionalText(
  raw: string | null | undefined,
  fieldLabel: string,
): string | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  return assertSafePipelineText(trimmed, fieldLabel);
}

function toPublicNote(doc: StoredProcessNote): ProcessNotePublic {
  const parsed = ProcessNoteSchema.parse(doc);
  return ProcessNotePublicSchema.parse({
    note_id: parsed.note_id,
    process_id: parsed.process_id,
    body: parsed.body,
    created_by: parsed.created_by,
    created_at: parsed.created_at,
    updated_at: parsed.updated_at,
  });
}

function toPublicTask(doc: StoredProcessTask): ProcessTaskPublic {
  const parsed = ProcessTaskSchema.parse(doc);
  return ProcessTaskPublicSchema.parse({
    task_id: parsed.task_id,
    process_id: parsed.process_id,
    title: parsed.title,
    description: parsed.description,
    priority: parsed.priority,
    status: parsed.status,
    assignee_id: parsed.assignee_id,
    due_at: parsed.due_at,
    created_by: parsed.created_by,
    created_at: parsed.created_at,
    updated_at: parsed.updated_at,
  });
}

function toPublicInterview(doc: ProcessInterview): ProcessInterviewPublic {
  const parsed = ProcessInterviewSchema.parse(doc);
  return ProcessInterviewPublicSchema.parse({
    interview_id: parsed.interview_id,
    process_id: parsed.process_id,
    type: parsed.type,
    status: parsed.status,
    scheduled_at: parsed.scheduled_at,
    duration_minutes: parsed.duration_minutes,
    interviewer_ids: parsed.interviewer_ids,
    meeting_ref: parsed.meeting_ref,
    notes: parsed.notes,
    created_by: parsed.created_by,
    created_at: parsed.created_at,
    updated_at: parsed.updated_at,
  });
}

function toPublicNotification(doc: StoredProcessNotification): ProcessNotificationPublic {
  const parsed = ProcessNotificationSchema.parse(doc);
  return ProcessNotificationPublicSchema.parse({
    notification_id: parsed.notification_id,
    process_id: parsed.process_id,
    type: parsed.type,
    status: parsed.status,
    title: parsed.title,
    message: parsed.message,
    dedupe_key: parsed.dedupe_key,
    recipient_id: parsed.recipient_id,
    created_at: parsed.created_at,
    updated_at: parsed.updated_at,
  });
}

function stageLabelPt(stage: ProcessStage): string {
  switch (stage) {
    case 'aplicado':
      return 'Aplicado';
    case 'triagem':
      return 'Triagem';
    case 'entrevista':
      return 'Entrevista';
    case 'avaliacao':
      return 'Avaliação';
    case 'proposta':
      return 'Proposta';
    case 'contratado':
      return 'Contratado';
    case 'recusado':
      return 'Recusado';
  }
}

export async function ensureProcessExists(
  ctx: RequestContext,
  processId: string,
  session?: ClientSession,
): Promise<ProcessRecord> {
  if (isMemoryStubMode()) {
    const found = ecosystemStore.processes.find((item) => item.process_id === processId);
    if (!found) {
      throw new ProcessNotFoundError(processId);
    }
    const meta = ecosystemStore.processVersions.get(processId);
    const companyId = meta?.company_id ?? getDefaultCompanyId();
    if (companyId !== ctx.company_id) {
      throw new ProcessNotFoundError(processId);
    }
    const nowFallback = meta?.updated_at ?? new Date().toISOString();
    return ProcessRecordSchema.parse({
      process_id: found.process_id,
      company_id: companyId,
      talent_id: found.talent_id,
      display_name: found.display_name,
      job_id: found.job_id,
      stage: found.stage,
      owner_recruiter_id: meta?.owner_recruiter_id ?? null,
      version: meta?.version ?? 1,
      updated_at: nowFallback,
      created_at: meta?.created_at ?? nowFallback,
      stage_entered_at: meta?.stage_entered_at ?? nowFallback,
      last_activity_at: meta?.last_activity_at ?? nowFallback,
      last_candidate_response_at: meta?.last_candidate_response_at ?? null,
      next_action: meta?.next_action ?? null,
      closed_at: meta?.closed_at ?? (isTerminalStage(found.stage) ? nowFallback : null),
      closed_reason: meta?.closed_reason ?? null,
      previous_stage: meta?.previous_stage ?? null,
    });
  }

  const db = await getMongoDb();
  await ensureParitySeed(db, ctx.company_id);
  const doc = await db
    .collection<ProcessRecord>('processes')
    .findOne(
      { company_id: ctx.company_id, process_id: processId },
      { projection: { _id: 0 }, session },
    );

  if (!doc) {
    throw new ProcessNotFoundError(processId);
  }
  return ProcessRecordSchema.parse(doc);
}

async function touchProcessLastActivity(
  ctx: RequestContext,
  process: ProcessRecord,
  now: string,
  session?: ClientSession,
): Promise<void> {
  if (isMemoryStubMode()) {
    const existingMeta = ecosystemStore.processVersions.get(process.process_id);
    const stageEnteredAt = existingMeta?.stage_entered_at ?? process.stage_entered_at ?? process.updated_at;
    ecosystemStore.processVersions.set(process.process_id, {
      company_id: process.company_id,
      version: existingMeta?.version ?? process.version,
      updated_at: now,
      owner_recruiter_id: existingMeta?.owner_recruiter_id ?? process.owner_recruiter_id ?? null,
      created_at: existingMeta?.created_at ?? process.created_at ?? process.updated_at,
      stage_entered_at: stageEnteredAt,
      last_activity_at: now,
      last_candidate_response_at:
        existingMeta?.last_candidate_response_at ?? process.last_candidate_response_at ?? null,
      next_action: existingMeta?.next_action ?? process.next_action ?? null,
      closed_at: existingMeta?.closed_at ?? process.closed_at ?? null,
      closed_reason: existingMeta?.closed_reason ?? process.closed_reason ?? null,
      previous_stage: existingMeta?.previous_stage ?? process.previous_stage ?? null,
    });
    return;
  }

  const db = await getMongoDb();
  await db.collection<ProcessRecord>('processes').updateOne(
    { company_id: ctx.company_id, process_id: process.process_id },
    {
      $set: {
        last_activity_at: now,
        updated_at: now,
      },
    },
    { session },
  );
}

// ---------- Notes ----------

export async function listProcessNotes(
  ctx: RequestContext,
  processId: string,
  options?: { includeArchived?: boolean },
): Promise<ProcessNotePublic[]> {
  if (options?.includeArchived === true) {
    assertRole(ctx, ['admin']);
  }
  await ensureProcessExists(ctx, processId);

  if (isMemoryStubMode()) {
    return (ecosystemStore.processNotes as StoredProcessNote[])
      .filter((item) => {
        if (item.company_id !== ctx.company_id || item.process_id !== processId) {
          return false;
        }
        if (!options?.includeArchived && item.is_archived === true) {
          return false;
        }
        return true;
      })
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map(toPublicNote);
  }

  const query: Record<string, unknown> = {
    company_id: ctx.company_id,
    process_id: processId,
  };
  if (!options?.includeArchived) {
    query.is_archived = { $ne: true };
  }

  const db = await getMongoDb();
  const docs = await db
    .collection<StoredProcessNote>('process_notes')
    .find(query, { projection: { _id: 0 } })
    .sort({ created_at: -1 })
    .toArray();
  return docs.map(toPublicNote);
}

export async function createProcessNote(
  ctx: RequestContext,
  processId: string,
  input: ProcessNoteCreateInput,
): Promise<ProcessNotePublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  const parsed = ProcessNoteCreateInputSchema.parse(input);
  const safeBody = assertSafePipelineText(parsed.body, 'nota');
  const now = new Date().toISOString();

  return withTransaction(async (session) => {
    const process = await ensureProcessExists(ctx, processId, session);
    const note: StoredProcessNote = {
      ...ProcessNoteSchema.parse({
        note_id: generateEntityId('NOTE'),
        company_id: ctx.company_id,
        process_id: processId,
        body: safeBody,
        created_by: ctx.recruiter_id,
        created_at: now,
        updated_at: now,
      }),
      is_archived: false,
      archived_at: null,
      archived_by: null,
    };

    if (isMemoryStubMode()) {
      ecosystemStore.processNotes.push(note);
    } else {
      const db = await getMongoDb();
      await db.collection<StoredProcessNote>('process_notes').insertOne(note, { session });
    }

    await touchProcessLastActivity(ctx, process, now, session);
    await recordAuditEvent(
      {
        ctx,
        action: 'process.note_created',
        entity_type: 'process_note',
        entity_id: note.note_id,
        outcome: 'success',
        source: 'api',
        metadata: {
          process_id: processId,
          body_length: safeBody.length,
        },
      },
      { session, critical: true },
    );

    return toPublicNote(note);
  });
}

export async function updateProcessNote(
  ctx: RequestContext,
  processId: string,
  noteId: string,
  input: ProcessNoteUpdateInput,
): Promise<ProcessNotePublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  const parsed = ProcessNoteUpdateInputSchema.parse(input);
  const safeBody = assertSafePipelineText(parsed.body, 'nota');
  if (!safeBody) {
    throw new PipelineValidationError(
      'empty_after_sanitize',
      'O conteúdo da nota não pode ficar vazio.',
      'Informe um texto objetivo sem apenas marcações HTML.',
    );
  }
  const now = new Date().toISOString();

  return withTransaction(async (session) => {
    const process = await ensureProcessExists(ctx, processId, session);

    if (isMemoryStubMode()) {
      const existing = (ecosystemStore.processNotes as StoredProcessNote[]).find(
        (item) =>
          item.company_id === ctx.company_id &&
          item.process_id === processId &&
          item.note_id === noteId &&
          item.is_archived !== true,
      );
      if (!existing) {
        throw new PipelineNotFoundError(`Nota ${noteId} não encontrada.`);
      }
      if (existing.created_by !== ctx.recruiter_id && ctx.role !== 'admin') {
        throw new AuthError(
          403,
          'forbidden',
          'Apenas o autor ou administradores podem editar esta nota.',
        );
      }

      existing.body = safeBody;
      existing.updated_at = now;
      await touchProcessLastActivity(ctx, process, now, session);
      await recordAuditEvent(
        {
          ctx,
          action: 'process.note_updated',
          entity_type: 'process_note',
          entity_id: noteId,
          outcome: 'success',
          source: 'api',
          metadata: {
            process_id: processId,
            body_length: safeBody.length,
          },
        },
        { session, critical: true },
      );
      return toPublicNote(existing);
    }

    const db = await getMongoDb();
    const collection = db.collection<StoredProcessNote>('process_notes');
    const existing = await collection.findOne(
      {
        company_id: ctx.company_id,
        process_id: processId,
        note_id: noteId,
        is_archived: { $ne: true },
      },
      { projection: { _id: 0 }, session },
    );
    if (!existing) {
      throw new PipelineNotFoundError(`Nota ${noteId} não encontrada.`);
    }
    if (existing.created_by !== ctx.recruiter_id && ctx.role !== 'admin') {
      throw new AuthError(
        403,
        'forbidden',
        'Apenas o autor ou administradores podem editar esta nota.',
      );
    }

    const updated = await collection.findOneAndUpdate(
      {
        company_id: ctx.company_id,
        process_id: processId,
        note_id: noteId,
        is_archived: { $ne: true },
      },
      { $set: { body: safeBody, updated_at: now } },
      { returnDocument: 'after', projection: { _id: 0 }, session },
    );
    if (!updated) {
      throw new PipelineNotFoundError(`Nota ${noteId} não encontrada.`);
    }

    await touchProcessLastActivity(ctx, process, now, session);
    await recordAuditEvent(
      {
        ctx,
        action: 'process.note_updated',
        entity_type: 'process_note',
        entity_id: noteId,
        outcome: 'success',
        source: 'api',
        metadata: {
          process_id: processId,
          body_length: safeBody.length,
        },
      },
      { session, critical: true },
    );
    return toPublicNote(updated);
  });
}

export async function archiveProcessNote(
  ctx: RequestContext,
  processId: string,
  noteId: string,
): Promise<{ archived: true; note_id: string }> {
  assertRole(ctx, ['admin', 'recruiter']);
  const now = new Date().toISOString();

  return withTransaction(async (session) => {
    const process = await ensureProcessExists(ctx, processId, session);

    if (isMemoryStubMode()) {
      const existing = (ecosystemStore.processNotes as StoredProcessNote[]).find(
        (item) =>
          item.company_id === ctx.company_id &&
          item.process_id === processId &&
          item.note_id === noteId &&
          item.is_archived !== true,
      );
      if (!existing) {
        throw new PipelineNotFoundError(`Nota ${noteId} não encontrada.`);
      }
      if (existing.created_by !== ctx.recruiter_id && ctx.role !== 'admin') {
        throw new AuthError(
          403,
          'forbidden',
          'Apenas o autor ou administradores podem arquivar esta nota.',
        );
      }

      existing.is_archived = true;
      existing.archived_at = now;
      existing.archived_by = ctx.recruiter_id;
      existing.updated_at = now;
      await touchProcessLastActivity(ctx, process, now, session);
      await recordAuditEvent(
        {
          ctx,
          action: 'process.note_archived',
          entity_type: 'process_note',
          entity_id: noteId,
          outcome: 'success',
          source: 'api',
          metadata: { process_id: processId },
        },
        { session, critical: true },
      );
      return { archived: true, note_id: noteId };
    }

    const db = await getMongoDb();
    const collection = db.collection<StoredProcessNote>('process_notes');
    const existing = await collection.findOne(
      {
        company_id: ctx.company_id,
        process_id: processId,
        note_id: noteId,
        is_archived: { $ne: true },
      },
      { projection: { _id: 0 }, session },
    );
    if (!existing) {
      throw new PipelineNotFoundError(`Nota ${noteId} não encontrada.`);
    }
    if (existing.created_by !== ctx.recruiter_id && ctx.role !== 'admin') {
      throw new AuthError(
        403,
        'forbidden',
        'Apenas o autor ou administradores podem arquivar esta nota.',
      );
    }

    await collection.updateOne(
      { company_id: ctx.company_id, process_id: processId, note_id: noteId },
      {
        $set: {
          is_archived: true,
          archived_at: now,
          archived_by: ctx.recruiter_id,
          updated_at: now,
        },
      },
      { session },
    );

    await touchProcessLastActivity(ctx, process, now, session);
    await recordAuditEvent(
      {
        ctx,
        action: 'process.note_archived',
        entity_type: 'process_note',
        entity_id: noteId,
        outcome: 'success',
        source: 'api',
        metadata: { process_id: processId },
      },
      { session, critical: true },
    );
    return { archived: true, note_id: noteId };
  });
}

// ---------- Tasks ----------

export async function listProcessTasks(
  ctx: RequestContext,
  processId: string,
  options?: { status?: TaskStatus; assignee_id?: string },
): Promise<ProcessTaskPublic[]> {
  await ensureProcessExists(ctx, processId);
  const statusFilter = options?.status ? TaskStatusSchema.parse(options.status) : undefined;

  if (isMemoryStubMode()) {
    return (ecosystemStore.processTasks as StoredProcessTask[])
      .filter((item) => {
        if (item.company_id !== ctx.company_id || item.process_id !== processId) {
          return false;
        }
        if (statusFilter && item.status !== statusFilter) return false;
        if (options?.assignee_id !== undefined && item.assignee_id !== options.assignee_id) {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (a.due_at && b.due_at) return a.due_at.localeCompare(b.due_at);
        if (a.due_at) return -1;
        if (b.due_at) return 1;
        return b.created_at.localeCompare(a.created_at);
      })
      .map(toPublicTask);
  }

  const query: Record<string, unknown> = {
    company_id: ctx.company_id,
    process_id: processId,
  };
  if (statusFilter) query.status = statusFilter;
  if (options?.assignee_id !== undefined) query.assignee_id = options.assignee_id;

  const db = await getMongoDb();
  const docs = await db
    .collection<StoredProcessTask>('process_tasks')
    .find(query, { projection: { _id: 0 } })
    .sort({ due_at: 1, created_at: -1 })
    .toArray();
  return docs.map(toPublicTask);
}

export async function createProcessTask(
  ctx: RequestContext,
  processId: string,
  input: ProcessTaskCreateInput,
): Promise<ProcessTaskPublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  const parsed = ProcessTaskCreateInputSchema.parse(input);
  const safeTitle = assertSafePipelineText(parsed.title, 'título da tarefa');
  const safeDescription = sanitizeOptionalText(parsed.description, 'descrição da tarefa');
  const now = new Date().toISOString();

  return withTransaction(async (session) => {
    const process = await ensureProcessExists(ctx, processId, session);
    const task: StoredProcessTask = {
      ...ProcessTaskSchema.parse({
        task_id: generateEntityId('TASK'),
        company_id: ctx.company_id,
        process_id: processId,
        title: safeTitle,
        description: safeDescription,
        priority: parsed.priority,
        status: 'open',
        assignee_id: parsed.assignee_id ?? null,
        due_at: parsed.due_at ?? null,
        created_by: ctx.recruiter_id,
        created_at: now,
        updated_at: now,
      }),
      completed_at: null,
      completed_by: null,
    };

    if (isMemoryStubMode()) {
      ecosystemStore.processTasks.push(task);
    } else {
      const db = await getMongoDb();
      await db.collection<StoredProcessTask>('process_tasks').insertOne(task, { session });
    }

    await touchProcessLastActivity(ctx, process, now, session);
    await recordAuditEvent(
      {
        ctx,
        action: 'process.task_created',
        entity_type: 'process_task',
        entity_id: task.task_id,
        outcome: 'success',
        source: 'api',
        metadata: {
          process_id: processId,
          status: task.status,
          priority: task.priority,
          has_due_at: task.due_at !== null,
          has_assignee: task.assignee_id !== null,
          title_length: safeTitle.length,
          description_length: safeDescription?.length ?? 0,
        },
      },
      { session, critical: true },
    );

    return toPublicTask(task);
  });
}

export async function updateProcessTask(
  ctx: RequestContext,
  processId: string,
  taskId: string,
  input: ProcessTaskUpdateInput,
): Promise<ProcessTaskPublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  const parsed = ProcessTaskUpdateInputSchema.parse(input);
  const safeTitle =
    parsed.title !== undefined ? assertSafePipelineText(parsed.title, 'título da tarefa') : undefined;
  if (safeTitle !== undefined && !safeTitle) {
    throw new PipelineValidationError(
      'empty_after_sanitize',
      'O título da tarefa não pode ficar vazio.',
      'Informe um texto objetivo sem apenas marcações HTML.',
    );
  }
  const safeDescription =
    parsed.description !== undefined
      ? sanitizeOptionalText(parsed.description, 'descrição da tarefa')
      : undefined;
  const now = new Date().toISOString();

  const updatedFields: string[] = [];
  if (safeTitle !== undefined) updatedFields.push('title');
  if (safeDescription !== undefined) updatedFields.push('description');
  if (parsed.priority !== undefined) updatedFields.push('priority');
  if (parsed.status !== undefined) updatedFields.push('status');
  if (parsed.assignee_id !== undefined) updatedFields.push('assignee_id');
  if (parsed.due_at !== undefined) updatedFields.push('due_at');

  return withTransaction(async (session) => {
    const process = await ensureProcessExists(ctx, processId, session);

    if (isMemoryStubMode()) {
      const existing = (ecosystemStore.processTasks as StoredProcessTask[]).find(
        (item) =>
          item.company_id === ctx.company_id &&
          item.process_id === processId &&
          item.task_id === taskId,
      );
      if (!existing) {
        throw new PipelineNotFoundError(`Tarefa ${taskId} não encontrada.`);
      }
      const fromStatus = existing.status;
      if (safeTitle !== undefined) existing.title = safeTitle;
      if (safeDescription !== undefined) existing.description = safeDescription;
      if (parsed.priority !== undefined) existing.priority = parsed.priority;
      if (parsed.assignee_id !== undefined) existing.assignee_id = parsed.assignee_id;
      if (parsed.due_at !== undefined) existing.due_at = parsed.due_at;
      if (parsed.status !== undefined) {
        existing.status = parsed.status;
        if (parsed.status === 'done' && fromStatus !== 'done') {
          existing.completed_at = now;
          existing.completed_by = ctx.recruiter_id;
        } else if (parsed.status === 'open') {
          existing.completed_at = null;
          existing.completed_by = null;
        }
      }
      existing.updated_at = now;

      await touchProcessLastActivity(ctx, process, now, session);
      await recordAuditEvent(
        {
          ctx,
          action: 'process.task_updated',
          entity_type: 'process_task',
          entity_id: taskId,
          outcome: 'success',
          source: 'api',
          metadata: {
            process_id: processId,
            from_status: fromStatus,
            to_status: existing.status,
            priority: existing.priority,
            updated_fields: updatedFields,
          },
        },
        { session, critical: true },
      );
      return toPublicTask(existing);
    }

    const db = await getMongoDb();
    const collection = db.collection<StoredProcessTask>('process_tasks');
    const existing = await collection.findOne(
      { company_id: ctx.company_id, process_id: processId, task_id: taskId },
      { projection: { _id: 0 }, session },
    );
    if (!existing) {
      throw new PipelineNotFoundError(`Tarefa ${taskId} não encontrada.`);
    }

    const setFields: Record<string, unknown> = { updated_at: now };
    if (safeTitle !== undefined) setFields.title = safeTitle;
    if (safeDescription !== undefined) setFields.description = safeDescription;
    if (parsed.priority !== undefined) setFields.priority = parsed.priority;
    if (parsed.assignee_id !== undefined) setFields.assignee_id = parsed.assignee_id;
    if (parsed.due_at !== undefined) setFields.due_at = parsed.due_at;
    if (parsed.status !== undefined) {
      setFields.status = parsed.status;
      if (parsed.status === 'done' && existing.status !== 'done') {
        setFields.completed_at = now;
        setFields.completed_by = ctx.recruiter_id;
      } else if (parsed.status === 'open') {
        setFields.completed_at = null;
        setFields.completed_by = null;
      }
    }

    const updated = await collection.findOneAndUpdate(
      { company_id: ctx.company_id, process_id: processId, task_id: taskId },
      { $set: setFields },
      { returnDocument: 'after', projection: { _id: 0 }, session },
    );
    if (!updated) {
      throw new PipelineNotFoundError(`Tarefa ${taskId} não encontrada.`);
    }

    await touchProcessLastActivity(ctx, process, now, session);
    await recordAuditEvent(
      {
        ctx,
        action: 'process.task_updated',
        entity_type: 'process_task',
        entity_id: taskId,
        outcome: 'success',
        source: 'api',
        metadata: {
          process_id: processId,
          from_status: existing.status,
          to_status: updated.status,
          priority: updated.priority,
          updated_fields: updatedFields,
        },
      },
      { session, critical: true },
    );
    return toPublicTask(updated);
  });
}

// ---------- Interviews ----------

export async function listProcessInterviews(
  ctx: RequestContext,
  processId: string,
): Promise<ProcessInterviewPublic[]> {
  await ensureProcessExists(ctx, processId);

  if (isMemoryStubMode()) {
    return (ecosystemStore.processInterviews as ProcessInterview[])
      .filter((item) => item.company_id === ctx.company_id && item.process_id === processId)
      .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at))
      .map(toPublicInterview);
  }

  const db = await getMongoDb();
  const docs = await db
    .collection<ProcessInterview>('process_interviews')
    .find(
      { company_id: ctx.company_id, process_id: processId },
      { projection: { _id: 0 } },
    )
    .sort({ scheduled_at: 1 })
    .toArray();
  return docs.map(toPublicInterview);
}

export async function createProcessInterview(
  ctx: RequestContext,
  processId: string,
  input: ProcessInterviewCreateInput,
): Promise<ProcessInterviewPublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  const parsed = ProcessInterviewCreateInputSchema.parse(input);
  const safeNotes = sanitizeOptionalText(parsed.notes, 'notas da entrevista');
  const safeMeetingRef = assertSafeMeetingRef(parsed.meeting_ref);
  const now = new Date().toISOString();

  return withTransaction(async (session) => {
    const process = await ensureProcessExists(ctx, processId, session);
    const interview: ProcessInterview = ProcessInterviewSchema.parse({
      interview_id: generateEntityId('INTV'),
      company_id: ctx.company_id,
      process_id: processId,
      type: parsed.type,
      status: 'scheduled',
      scheduled_at: parsed.scheduled_at,
      duration_minutes: parsed.duration_minutes,
      interviewer_ids: parsed.interviewer_ids,
      meeting_ref: safeMeetingRef,
      notes: safeNotes,
      created_by: ctx.recruiter_id,
      created_at: now,
      updated_at: now,
    });

    if (isMemoryStubMode()) {
      ecosystemStore.processInterviews.push(interview);
    } else {
      const db = await getMongoDb();
      await db
        .collection<ProcessInterview>('process_interviews')
        .insertOne(interview, { session });
    }

    await touchProcessLastActivity(ctx, process, now, session);
    await recordAuditEvent(
      {
        ctx,
        action: 'process.interview_created',
        entity_type: 'process_interview',
        entity_id: interview.interview_id,
        outcome: 'success',
        source: 'api',
        metadata: {
          process_id: processId,
          type: interview.type,
          status: interview.status,
          duration_minutes: interview.duration_minutes,
          interviewer_count: interview.interviewer_ids.length,
          has_meeting_ref: safeMeetingRef !== null,
          meeting_ref_summary: sanitizeMeetingRefForAudit(safeMeetingRef),
          notes_length: safeNotes?.length ?? 0,
        },
      },
      { session, critical: true },
    );

    return toPublicInterview(interview);
  });
}

export async function updateProcessInterview(
  ctx: RequestContext,
  processId: string,
  interviewId: string,
  input: ProcessInterviewUpdateInput,
): Promise<ProcessInterviewPublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  const parsed = ProcessInterviewUpdateInputSchema.parse(input);
  const safeNotes =
    parsed.notes !== undefined
      ? sanitizeOptionalText(parsed.notes, 'notas da entrevista')
      : undefined;
  const safeMeetingRef =
    parsed.meeting_ref !== undefined ? assertSafeMeetingRef(parsed.meeting_ref) : undefined;
  const now = new Date().toISOString();

  const updatedFields: string[] = [];
  if (parsed.type !== undefined) updatedFields.push('type');
  if (parsed.status !== undefined) updatedFields.push('status');
  if (parsed.scheduled_at !== undefined) updatedFields.push('scheduled_at');
  if (parsed.duration_minutes !== undefined) updatedFields.push('duration_minutes');
  if (parsed.interviewer_ids !== undefined) updatedFields.push('interviewer_ids');
  if (safeMeetingRef !== undefined) updatedFields.push('meeting_ref');
  if (safeNotes !== undefined) updatedFields.push('notes');

  return withTransaction(async (session) => {
    const process = await ensureProcessExists(ctx, processId, session);

    if (isMemoryStubMode()) {
      const existing = (ecosystemStore.processInterviews as ProcessInterview[]).find(
        (item) =>
          item.company_id === ctx.company_id &&
          item.process_id === processId &&
          item.interview_id === interviewId,
      );
      if (!existing) {
        throw new PipelineNotFoundError(`Entrevista ${interviewId} não encontrada.`);
      }
      const fromStatus = existing.status;
      if (parsed.type !== undefined) existing.type = parsed.type;
      if (parsed.status !== undefined) existing.status = parsed.status;
      if (parsed.scheduled_at !== undefined) existing.scheduled_at = parsed.scheduled_at;
      if (parsed.duration_minutes !== undefined) {
        existing.duration_minutes = parsed.duration_minutes;
      }
      if (parsed.interviewer_ids !== undefined) {
        existing.interviewer_ids = parsed.interviewer_ids;
      }
      if (safeMeetingRef !== undefined) existing.meeting_ref = safeMeetingRef;
      if (safeNotes !== undefined) existing.notes = safeNotes;
      existing.updated_at = now;

      await touchProcessLastActivity(ctx, process, now, session);
      await recordAuditEvent(
        {
          ctx,
          action: 'process.interview_updated',
          entity_type: 'process_interview',
          entity_id: interviewId,
          outcome: 'success',
          source: 'api',
          metadata: {
            process_id: processId,
            from_status: fromStatus,
            to_status: existing.status,
            updated_fields: updatedFields,
            meeting_ref_summary: sanitizeMeetingRefForAudit(existing.meeting_ref),
          },
        },
        { session, critical: true },
      );
      return toPublicInterview(existing);
    }

    const db = await getMongoDb();
    const collection = db.collection<ProcessInterview>('process_interviews');
    const existing = await collection.findOne(
      { company_id: ctx.company_id, process_id: processId, interview_id: interviewId },
      { projection: { _id: 0 }, session },
    );
    if (!existing) {
      throw new PipelineNotFoundError(`Entrevista ${interviewId} não encontrada.`);
    }

    const setFields: Record<string, unknown> = { updated_at: now };
    if (parsed.type !== undefined) setFields.type = parsed.type;
    if (parsed.status !== undefined) setFields.status = parsed.status;
    if (parsed.scheduled_at !== undefined) setFields.scheduled_at = parsed.scheduled_at;
    if (parsed.duration_minutes !== undefined) {
      setFields.duration_minutes = parsed.duration_minutes;
    }
    if (parsed.interviewer_ids !== undefined) {
      setFields.interviewer_ids = parsed.interviewer_ids;
    }
    if (safeMeetingRef !== undefined) setFields.meeting_ref = safeMeetingRef;
    if (safeNotes !== undefined) setFields.notes = safeNotes;

    const updated = await collection.findOneAndUpdate(
      { company_id: ctx.company_id, process_id: processId, interview_id: interviewId },
      { $set: setFields },
      { returnDocument: 'after', projection: { _id: 0 }, session },
    );
    if (!updated) {
      throw new PipelineNotFoundError(`Entrevista ${interviewId} não encontrada.`);
    }

    await touchProcessLastActivity(ctx, process, now, session);
    await recordAuditEvent(
      {
        ctx,
        action: 'process.interview_updated',
        entity_type: 'process_interview',
        entity_id: interviewId,
        outcome: 'success',
        source: 'api',
        metadata: {
          process_id: processId,
          from_status: existing.status,
          to_status: updated.status,
          updated_fields: updatedFields,
          meeting_ref_summary: sanitizeMeetingRefForAudit(updated.meeting_ref),
        },
      },
      { session, critical: true },
    );
    return toPublicInterview(updated);
  });
}

// ---------- SLA Summary & Notifications ----------

export async function getPipelineSlaSummary(
  ctx: RequestContext,
  filters?: { job_id?: string; owner_recruiter_id?: string },
): Promise<SlaSummary> {
  const processes = await listProcesses(ctx, {
    job_id: filters?.job_id,
    owner_recruiter_id: filters?.owner_recruiter_id,
  });
  return buildSlaSummary(processes);
}

export async function listNotifications(
  ctx: RequestContext,
  options?: { status?: NotificationStatus; recipient_recruiter_id?: string; limit?: number },
): Promise<ProcessNotificationPublic[]> {
  const statusFilter = options?.status ? NotificationStatusSchema.parse(options.status) : undefined;
  const targetRecipient = options?.recipient_recruiter_id ?? ctx.recruiter_id;

  if (targetRecipient !== ctx.recruiter_id && ctx.role !== 'admin') {
    throw new AuthError(
      403,
      'forbidden',
      'Apenas administradores podem listar notificações de outro recrutador.',
    );
  }

  const safeLimit = Math.min(200, Math.max(1, Math.trunc(options?.limit ?? 50)));

  if (isMemoryStubMode()) {
    return (ecosystemStore.processNotifications as StoredProcessNotification[])
      .filter((item) => {
        if (item.company_id !== ctx.company_id) return false;
        if (item.recipient_id !== targetRecipient) return false;
        if (statusFilter && item.status !== statusFilter) return false;
        return true;
      })
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, safeLimit)
      .map(toPublicNotification);
  }

  const query: Record<string, unknown> = {
    company_id: ctx.company_id,
    recipient_id: targetRecipient,
  };
  if (statusFilter) query.status = statusFilter;

  const db = await getMongoDb();
  const docs = await db
    .collection<StoredProcessNotification>('process_notifications')
    .find(query, { projection: { _id: 0 } })
    .sort({ created_at: -1 })
    .limit(safeLimit)
    .toArray();
  return docs.map(toPublicNotification);
}

export async function scanAndCreateNotifications(
  ctx: RequestContext,
  now: Date = new Date(),
): Promise<{ created: number; skipped_duplicates: number; evaluated_processes: number }> {
  assertRole(ctx, ['admin', 'recruiter']);
  const nowIso = now.toISOString();
  const nowMs = now.getTime();
  const dayBucket = nowIso.slice(0, 10);

  const processes = await listProcesses(ctx);
  const processOwnerById = new Map<string, string | null>();
  const activeProcesses = processes.filter((proc) => {
    processOwnerById.set(proc.process_id, proc.owner_recruiter_id ?? null);
    return !isTerminalStage(proc.stage);
  });
  const activeProcessIds = new Set(activeProcesses.map((proc) => proc.process_id));

  const candidates: Array<{
    process_id: string;
    type: ProcessNotification['type'];
    title: string;
    message: string;
    dedupe_key: string;
    recipient_id: string | null;
  }> = [];

  for (const proc of activeProcesses) {
    const owner = proc.owner_recruiter_id ?? ctx.recruiter_id;
    const stagePt = stageLabelPt(proc.stage);

    if (proc.sla.sla_status === 'breached') {
      candidates.push({
        process_id: proc.process_id,
        type: 'sla_breach',
        title: 'SLA excedido no processo',
        message: `O processo ${proc.process_id} ultrapassou o prazo esperado na etapa ${stagePt} (${proc.sla.stage_age_hours}h).`,
        dedupe_key: `sla_breach:${proc.process_id}:${proc.stage}:${dayBucket}`,
        recipient_id: owner,
      });
    }

    if (proc.sla.is_unresponsive) {
      candidates.push({
        process_id: proc.process_id,
        type: 'candidate_unresponsive',
        title: 'Candidato sem retorno recente',
        message: `O processo ${proc.process_id} está sem retorno registrado há ${proc.sla.unresponsive_hours ?? 0}h na etapa ${stagePt}.`,
        dedupe_key: `candidate_unresponsive:${proc.process_id}:${proc.stage}:${dayBucket}`,
        recipient_id: owner,
      });
    }
  }

  let openTasks: StoredProcessTask[] = [];
  let scheduledInterviews: ProcessInterview[] = [];

  if (activeProcessIds.size > 0) {
    if (isMemoryStubMode()) {
      openTasks = (ecosystemStore.processTasks as StoredProcessTask[]).filter(
        (task) =>
          task.company_id === ctx.company_id &&
          task.status === 'open' &&
          task.due_at !== null &&
          activeProcessIds.has(task.process_id),
      );
      scheduledInterviews = (ecosystemStore.processInterviews as ProcessInterview[]).filter(
        (interview) =>
          interview.company_id === ctx.company_id &&
          interview.status === 'scheduled' &&
          activeProcessIds.has(interview.process_id),
      );
    } else {
      const db = await getMongoDb();
      const activeIdsArray = Array.from(activeProcessIds);
      const [taskDocs, interviewDocs] = await Promise.all([
        db
          .collection<StoredProcessTask>('process_tasks')
          .find(
            {
              company_id: ctx.company_id,
              status: 'open',
              due_at: { $ne: null },
              process_id: { $in: activeIdsArray },
            },
            { projection: { _id: 0 } },
          )
          .toArray(),
        db
          .collection<ProcessInterview>('process_interviews')
          .find(
            {
              company_id: ctx.company_id,
              status: 'scheduled',
              process_id: { $in: activeIdsArray },
            },
            { projection: { _id: 0 } },
          )
          .toArray(),
      ]);
      openTasks = taskDocs;
      scheduledInterviews = interviewDocs;
    }
  }

  for (const task of openTasks) {
    if (!task.due_at) continue;
    const dueMs = Date.parse(task.due_at);
    if (!Number.isFinite(dueMs) || dueMs >= nowMs) continue;
    const owner = task.assignee_id ?? processOwnerById.get(task.process_id) ?? ctx.recruiter_id;
    candidates.push({
      process_id: task.process_id,
      type: 'task_overdue',
      title: 'Tarefa em atraso',
      message: `A tarefa ${task.task_id} vinculada ao processo ${task.process_id} está vencida.`,
      dedupe_key: `task_overdue:${task.task_id}:${dayBucket}`,
      recipient_id: owner,
    });
  }

  for (const interview of scheduledInterviews) {
    const scheduledMs = Date.parse(interview.scheduled_at);
    if (
      !Number.isFinite(scheduledMs) ||
      scheduledMs < nowMs ||
      scheduledMs > nowMs + UPCOMING_INTERVIEW_WINDOW_MS
    ) {
      continue;
    }
    const owner = processOwnerById.get(interview.process_id) ?? ctx.recruiter_id;
    const scheduledDayBucket = interview.scheduled_at.slice(0, 10);
    candidates.push({
      process_id: interview.process_id,
      type: 'interview_upcoming',
      title: 'Entrevista próxima',
      message: `A entrevista ${interview.interview_id} do processo ${interview.process_id} ocorrerá nas próximas 24 horas.`,
      dedupe_key: `interview_upcoming:${interview.interview_id}:${scheduledDayBucket}`,
      recipient_id: owner,
    });
  }

  let created = 0;
  let skippedDuplicates = 0;

  if (isMemoryStubMode()) {
    const existingKeys = new Set(
      (ecosystemStore.processNotifications as StoredProcessNotification[])
        .filter((item) => item.company_id === ctx.company_id)
        .map((item) => item.dedupe_key),
    );
    for (const candidate of candidates) {
      if (existingKeys.has(candidate.dedupe_key)) {
        skippedDuplicates += 1;
        continue;
      }
      const notification: StoredProcessNotification = {
        ...ProcessNotificationSchema.parse({
          notification_id: generateEntityId('NOTIF'),
          company_id: ctx.company_id,
          process_id: candidate.process_id,
          type: candidate.type,
          status: 'unread',
          title: candidate.title,
          message: candidate.message,
          dedupe_key: candidate.dedupe_key,
          recipient_id: candidate.recipient_id,
          created_at: nowIso,
          updated_at: nowIso,
        }),
        read_at: null,
      };
      ecosystemStore.processNotifications.push(notification);
      existingKeys.add(candidate.dedupe_key);
      created += 1;
    }
  } else {
    const db = await getMongoDb();
    const collection = db.collection<StoredProcessNotification>('process_notifications');
    for (const candidate of candidates) {
      const notification: StoredProcessNotification = {
        ...ProcessNotificationSchema.parse({
          notification_id: generateEntityId('NOTIF'),
          company_id: ctx.company_id,
          process_id: candidate.process_id,
          type: candidate.type,
          status: 'unread',
          title: candidate.title,
          message: candidate.message,
          dedupe_key: candidate.dedupe_key,
          recipient_id: candidate.recipient_id,
          created_at: nowIso,
          updated_at: nowIso,
        }),
        read_at: null,
      };
      try {
        await collection.insertOne(notification);
        created += 1;
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          skippedDuplicates += 1;
        } else {
          throw error;
        }
      }
    }
  }

  await recordAuditEvent(
    {
      ctx,
      action: 'process.notifications_scanned',
      entity_type: 'process_notification',
      entity_id: null,
      outcome: 'success',
      source: 'api',
      metadata: {
        created,
        skipped_duplicates: skippedDuplicates,
        evaluated_processes: activeProcesses.length,
      },
    },
    { critical: true },
  );

  return {
    created,
    skipped_duplicates: skippedDuplicates,
    evaluated_processes: activeProcesses.length,
  };
}

export async function updateNotificationStatus(
  ctx: RequestContext,
  notificationId: string,
  input: NotificationUpdateInput,
): Promise<ProcessNotificationPublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  const parsed = NotificationUpdateInputSchema.parse(input);
  const now = new Date().toISOString();

  return withTransaction(async (session) => {
    if (isMemoryStubMode()) {
      const existing = (ecosystemStore.processNotifications as StoredProcessNotification[]).find(
        (item) =>
          item.company_id === ctx.company_id && item.notification_id === notificationId,
      );
      if (!existing) {
        throw new PipelineNotFoundError(`Notificação ${notificationId} não encontrada.`);
      }
      if (existing.recipient_id !== ctx.recruiter_id && ctx.role !== 'admin') {
        throw new AuthError(
          403,
          'forbidden',
          'Apenas o destinatário ou administradores podem atualizar esta notificação.',
        );
      }

      const fromStatus = existing.status;
      existing.status = parsed.status;
      existing.updated_at = now;
      if (parsed.status === 'read') {
        existing.read_at = now;
      }

      await recordAuditEvent(
        {
          ctx,
          action: 'process.notification_updated',
          entity_type: 'process_notification',
          entity_id: notificationId,
          outcome: 'success',
          source: 'api',
          metadata: {
            process_id: existing.process_id,
            from_status: fromStatus,
            to_status: parsed.status,
          },
        },
        { session, critical: true },
      );

      return toPublicNotification(existing);
    }

    const db = await getMongoDb();
    const collection = db.collection<StoredProcessNotification>('process_notifications');
    const existing = await collection.findOne(
      { company_id: ctx.company_id, notification_id: notificationId },
      { projection: { _id: 0 }, session },
    );
    if (!existing) {
      throw new PipelineNotFoundError(`Notificação ${notificationId} não encontrada.`);
    }
    if (existing.recipient_id !== ctx.recruiter_id && ctx.role !== 'admin') {
      throw new AuthError(
        403,
        'forbidden',
        'Apenas o destinatário ou administradores podem atualizar esta notificação.',
      );
    }

    const setFields: Record<string, unknown> = {
      status: parsed.status,
      updated_at: now,
    };
    if (parsed.status === 'read') {
      setFields.read_at = now;
    }

    const updated = await collection.findOneAndUpdate(
      { company_id: ctx.company_id, notification_id: notificationId },
      { $set: setFields },
      { returnDocument: 'after', projection: { _id: 0 }, session },
    );
    if (!updated) {
      throw new PipelineNotFoundError(`Notificação ${notificationId} não encontrada.`);
    }

    await recordAuditEvent(
      {
        ctx,
        action: 'process.notification_updated',
        entity_type: 'process_notification',
        entity_id: notificationId,
        outcome: 'success',
        source: 'api',
        metadata: {
          process_id: existing.process_id,
          from_status: existing.status,
          to_status: parsed.status,
        },
      },
      { session, critical: true },
    );

    return toPublicNotification(updated);
  });
}
