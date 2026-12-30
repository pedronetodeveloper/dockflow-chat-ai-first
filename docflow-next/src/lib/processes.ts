import { randomUUID } from 'node:crypto';
import type { ClientSession } from 'mongodb';
import { MongoServerError } from 'mongodb';
import { z } from 'zod';
import {
  assertRole,
  AuthError,
  getDefaultCompanyId,
  type RequestContext,
} from '@/lib/auth/context';
import { getMongoDb, isMemoryStubMode } from '@/lib/db/mongo';
import { ensureParitySeed } from '@/lib/db/seed';
import { withTransaction } from '@/lib/db/transactions';
import { ecosystemStore } from '@/lib/ecosystemStore';
import { jobs as jobParityFixtures } from '@/lib/fixtures/jobs';
import { talents as talentParityFixtures } from '@/lib/fixtures/talents';
import { getJob, JobNotFoundError } from '@/lib/jobs';
import {
  assertSafePipelineText,
  sanitizePipelineText,
} from '@/lib/pipeline/guards';
import {
  isTerminalStage,
  PipelineConflictError,
  PipelineNotFoundError,
  PipelineValidationError,
  ProcessDetailUpdateInputSchema,
  ProcessMovementPublicSchema,
  ProcessMovementSchema,
  ProcessNextActionSchema,
  ProcessSlaSchema,
  ProcessStageSchema,
  ProcessUndoInputSchema,
  TERMINAL_STAGES,
  type ProcessDetailUpdateInput,
  type ProcessMovement,
  type ProcessMovementPublic,
  type ProcessNextAction,
  type ProcessStage,
  type ProcessUndoInput,
  type SlaStatus,
} from '@/lib/pipeline/schemas';
import { computeProcessSla, getSuggestedNextAction } from '@/lib/pipeline/sla';
import { recordAuditEvent } from '@/lib/security/audit';
import { getTalent, TalentNotFoundError } from '@/lib/talents';

export { ProcessStageSchema, TERMINAL_STAGES, isTerminalStage };
export type { ProcessStage };

export const ProcessRecordSchema = z.object({
  process_id: z.string().min(1),
  company_id: z.string().min(1),
  talent_id: z.string().min(1),
  display_name: z.string().min(1),
  job_id: z.string().min(1),
  stage: ProcessStageSchema,
  owner_recruiter_id: z.string().nullable().optional(),
  version: z.number().int().min(1),
  updated_at: z.string().min(1),
  created_at: z.string().min(1).optional(),
  stage_entered_at: z.string().min(1).optional(),
  last_activity_at: z.string().min(1).optional(),
  last_candidate_response_at: z.string().nullable().optional(),
  next_action: ProcessNextActionSchema.nullable().optional(),
  closed_at: z.string().nullable().optional(),
  closed_reason: z.string().nullable().optional(),
  previous_stage: ProcessStageSchema.nullable().optional(),
});
export type ProcessRecord = z.infer<typeof ProcessRecordSchema>;

export const ProcessPublicSchema = ProcessRecordSchema.omit({ company_id: true }).extend({
  created_at: z.string().min(1),
  stage_entered_at: z.string().min(1),
  last_activity_at: z.string().min(1),
  last_candidate_response_at: z.string().nullable(),
  next_action: ProcessNextActionSchema.nullable(),
  closed_at: z.string().nullable(),
  closed_reason: z.string().nullable(),
  previous_stage: ProcessStageSchema.nullable(),
  sla: ProcessSlaSchema,
  suggested_next_action: z.string().min(1).optional(),
});
export type ProcessPublic = z.infer<typeof ProcessPublicSchema>;

export const ProcessListItemSchema = ProcessPublicSchema.extend({
  canMoveStage: z.boolean(),
  canReopenTerminal: z.boolean(),
});
export type ProcessListItem = z.infer<typeof ProcessListItemSchema>;

export function getProcessCapabilities(ctx: RequestContext): Pick<
  ProcessListItem,
  'canMoveStage' | 'canReopenTerminal'
> {
  return {
    canMoveStage: ctx.role === 'admin' || ctx.role === 'recruiter',
    canReopenTerminal: ctx.role === 'admin',
  };
}

export const ProcessUpdateInputSchema = z
  .object({
    process_id: z.string().min(1),
    stage: ProcessStageSchema,
    expected_version: z.number().int().min(1),
    confirmed: z.boolean().optional(),
    reason: z.string().trim().max(1000).nullable().optional(),
  })
  .strip();
export type ProcessUpdateInput = z.input<typeof ProcessUpdateInputSchema>;

export const ProcessCreateInputSchema = z
  .object({
    talent_id: z.string().min(1),
    display_name: z.string().min(1).max(200),
    job_id: z.string().min(1),
    stage: ProcessStageSchema.default('aplicado'),
    confirmed: z.boolean().optional(),
    reason: z.string().trim().max(1000).nullable().optional(),
  })
  .strip();
export type ProcessCreateInput = z.input<typeof ProcessCreateInputSchema>;

export class ProcessNotFoundError extends Error {
  readonly statusCode = 404;

  constructor(public readonly processId: string) {
    super(`Processo ${processId} não encontrado.`);
    this.name = 'ProcessNotFoundError';
  }
}

export class ProcessConflictError extends Error {
  readonly statusCode = 409;

  constructor(message: string) {
    super(message);
    this.name = 'ProcessConflictError';
  }
}

const PARITY_TALENT_IDS: ReadonlySet<string> = new Set<string>(
  talentParityFixtures.map((item) => item.talent_id),
);
const PARITY_JOB_IDS: ReadonlySet<string> = new Set<string>(
  jobParityFixtures.map((item) => item.job_id),
);

let stubBootTs: string | undefined;

function getStubBootTs(): string {
  stubBootTs ??= new Date().toISOString();
  return stubBootTs;
}

export function resetStubPipelineStores(): void {
  ecosystemStore.processMovements.splice(0);
  ecosystemStore.processNotes.splice(0);
  ecosystemStore.processTasks.splice(0);
  ecosystemStore.processInterviews.splice(0);
  ecosystemStore.processNotifications.splice(0);
  stubBootTs = undefined;
}

function isDuplicateKeyError(error: unknown): boolean {
  return error instanceof MongoServerError
    ? error.code === 11000
    : typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: unknown }).code === 11000;
}

function getStubProcessMeta(processId: string) {
  const existing = ecosystemStore.processVersions.get(processId);
  if (existing) {
    return existing;
  }
  const bootTs = getStubBootTs();
  return {
    company_id: getDefaultCompanyId(),
    version: 1,
    updated_at: bootTs,
    owner_recruiter_id: null,
    created_at: bootTs,
    stage_entered_at: bootTs,
    last_activity_at: bootTs,
    last_candidate_response_at: null,
    next_action: null,
    closed_at: null,
    closed_reason: null,
    previous_stage: null,
  };
}

function normalizeProcessRecord(record: ProcessRecord): ProcessRecord & {
  created_at: string;
  stage_entered_at: string;
  last_activity_at: string;
  last_candidate_response_at: string | null;
  next_action: ProcessNextAction | null;
  closed_at: string | null;
  closed_reason: string | null;
  previous_stage: ProcessStage | null;
} {
  const baseTs = record.updated_at;
  return {
    ...record,
    owner_recruiter_id: record.owner_recruiter_id ?? null,
    created_at: record.created_at ?? baseTs,
    stage_entered_at: record.stage_entered_at ?? baseTs,
    last_activity_at: record.last_activity_at ?? baseTs,
    last_candidate_response_at: record.last_candidate_response_at ?? null,
    next_action: record.next_action ?? null,
    closed_at: record.closed_at ?? (isTerminalStage(record.stage) ? baseTs : null),
    closed_reason: record.closed_reason ?? null,
    previous_stage: record.previous_stage ?? null,
  };
}

function toPublicProcess(record: ProcessRecord, now: Date = new Date()): ProcessPublic {
  const normalized = normalizeProcessRecord(record);
  const sla = computeProcessSla(
    {
      stage: normalized.stage,
      stage_entered_at: normalized.stage_entered_at,
      last_candidate_response_at: normalized.last_candidate_response_at,
    },
    now,
  );
  return ProcessPublicSchema.parse({
    process_id: normalized.process_id,
    talent_id: normalized.talent_id,
    display_name: normalized.display_name,
    job_id: normalized.job_id,
    stage: normalized.stage,
    owner_recruiter_id: normalized.owner_recruiter_id ?? null,
    version: normalized.version,
    updated_at: normalized.updated_at,
    created_at: normalized.created_at,
    stage_entered_at: normalized.stage_entered_at,
    last_activity_at: normalized.last_activity_at,
    last_candidate_response_at: normalized.last_candidate_response_at,
    next_action: normalized.next_action,
    closed_at: normalized.closed_at,
    closed_reason: normalized.closed_reason,
    previous_stage: normalized.previous_stage,
    sla,
    suggested_next_action: getSuggestedNextAction(normalized.stage),
  });
}

function toPublicMovement(movement: ProcessMovement): ProcessMovementPublic {
  const parsed = ProcessMovementSchema.parse(movement);
  return ProcessMovementPublicSchema.parse({
    movement_id: parsed.movement_id,
    process_id: parsed.process_id,
    job_id: parsed.job_id,
    talent_id: parsed.talent_id,
    from_stage: parsed.from_stage,
    to_stage: parsed.to_stage,
    from_stage_entered_at: parsed.from_stage_entered_at,
    reason: parsed.reason,
    confirmed: parsed.confirmed,
    is_undo: parsed.is_undo,
    undone_movement_id: parsed.undone_movement_id,
    moved_by: parsed.moved_by,
    moved_at: parsed.moved_at,
    process_version_after: parsed.process_version_after,
  });
}

function generateProcessId(): string {
  return `PROC_${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
}

function generateMovementId(): string {
  return `MOV_${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
}

function sanitizeDisplayName(raw: string): string {
  const sanitized = sanitizePipelineText(raw);
  if (!sanitized) {
    throw new PipelineValidationError(
      'invalid_display_name',
      'O nome de exibição não pode ficar vazio.',
      'Informe um nome válido para o candidato no processo.',
    );
  }
  return sanitized.slice(0, 200);
}

function sanitizeOptionalReason(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  return assertSafePipelineText(trimmed, 'motivo');
}

function buildStubProcessRecord(process: (typeof ecosystemStore.processes)[number]): ProcessRecord {
  const meta = getStubProcessMeta(process.process_id);
  return ProcessRecordSchema.parse({
    process_id: process.process_id,
    company_id: meta.company_id,
    talent_id: process.talent_id,
    display_name: process.display_name,
    job_id: process.job_id,
    stage: process.stage,
    owner_recruiter_id: meta.owner_recruiter_id ?? null,
    version: meta.version,
    updated_at: meta.updated_at,
    created_at: meta.created_at ?? meta.updated_at,
    stage_entered_at: meta.stage_entered_at ?? meta.updated_at,
    last_activity_at: meta.last_activity_at ?? meta.updated_at,
    last_candidate_response_at: meta.last_candidate_response_at ?? null,
    next_action: meta.next_action ?? null,
    closed_at: meta.closed_at ?? (isTerminalStage(process.stage) ? meta.updated_at : null),
    closed_reason: meta.closed_reason ?? null,
    previous_stage: meta.previous_stage ?? null,
  });
}

function setStubProcessMeta(record: ProcessRecord): void {
  const normalized = normalizeProcessRecord(record);
  ecosystemStore.processVersions.set(normalized.process_id, {
    company_id: normalized.company_id,
    version: normalized.version,
    updated_at: normalized.updated_at,
    owner_recruiter_id: normalized.owner_recruiter_id ?? null,
    created_at: normalized.created_at,
    stage_entered_at: normalized.stage_entered_at,
    last_activity_at: normalized.last_activity_at,
    last_candidate_response_at: normalized.last_candidate_response_at,
    next_action: normalized.next_action,
    closed_at: normalized.closed_at,
    closed_reason: normalized.closed_reason,
    previous_stage: normalized.previous_stage,
  });
}

function canUndoMovement(
  processVersion: number,
  latest: ProcessMovement | null,
): boolean {
  if (!latest) return false;
  if (latest.is_undo) return false;
  if (latest.from_stage === null) return false;
  if (isTerminalStage(latest.from_stage) || isTerminalStage(latest.to_stage)) return false;
  return processVersion === latest.process_version_after;
}

async function assertReferencesNotOwnedByOtherTenant(
  ctx: RequestContext,
  talentId: string,
  jobId: string,
  session?: ClientSession,
): Promise<void> {
  if (isMemoryStubMode()) {
    const defaultCtx: RequestContext = { ...ctx, company_id: getDefaultCompanyId() };

    const talentExistsAnywhere = ecosystemStore.talents.some(
      (item) => item.talent_id === talentId,
    );
    if (talentExistsAnywhere) {
      try {
        await getTalent(talentId, ctx);
      } catch (error) {
        if (!(error instanceof TalentNotFoundError)) {
          throw error;
        }
        // In stub mode, un-overridden parity fixtures mirror Mongo's per-tenant ensureParitySeed.
        let isSharedParityFixture = false;
        if (PARITY_TALENT_IDS.has(talentId) && ctx.company_id !== defaultCtx.company_id) {
          try {
            await getTalent(talentId, defaultCtx);
            isSharedParityFixture = true;
          } catch {
            isSharedParityFixture = false;
          }
        }
        if (!isSharedParityFixture) {
          throw new PipelineNotFoundError(`Talento ${talentId} não encontrado.`);
        }
      }
    }

    const jobExistsAnywhere = ecosystemStore.jobs.some((item) => item.job_id === jobId);
    if (jobExistsAnywhere) {
      try {
        await getJob(jobId, ctx);
      } catch (error) {
        if (!(error instanceof JobNotFoundError)) {
          throw error;
        }
        let isSharedParityFixture = false;
        if (PARITY_JOB_IDS.has(jobId) && ctx.company_id !== defaultCtx.company_id) {
          try {
            await getJob(jobId, defaultCtx);
            isSharedParityFixture = true;
          } catch {
            isSharedParityFixture = false;
          }
        }
        if (!isSharedParityFixture) {
          throw new PipelineNotFoundError(`Vaga ${jobId} não encontrada.`);
        }
      }
    }
    return;
  }

  const db = await getMongoDb();
  const ownTalent = await db
    .collection<{ company_id: string }>('talents')
    .findOne(
      { company_id: ctx.company_id, talent_id: talentId },
      { projection: { _id: 0, company_id: 1 }, session },
    );
  if (!ownTalent) {
    const otherTalent = await db
      .collection<{ company_id: string }>('talents')
      .findOne(
        { talent_id: talentId, company_id: { $ne: ctx.company_id } },
        { projection: { _id: 0, company_id: 1 }, session },
      );
    if (otherTalent) {
      throw new PipelineNotFoundError(`Talento ${talentId} não encontrado.`);
    }
  }

  const ownJob = await db
    .collection<{ company_id: string }>('jobs')
    .findOne(
      { company_id: ctx.company_id, job_id: jobId },
      { projection: { _id: 0, company_id: 1 }, session },
    );
  if (!ownJob) {
    const otherJob = await db
      .collection<{ company_id: string }>('jobs')
      .findOne(
        { job_id: jobId, company_id: { $ne: ctx.company_id } },
        { projection: { _id: 0, company_id: 1 }, session },
      );
    if (otherJob) {
      throw new PipelineNotFoundError(`Vaga ${jobId} não encontrada.`);
    }
  }
}

async function getLatestMovementInternal(
  ctx: RequestContext,
  processId: string,
  session?: ClientSession,
): Promise<ProcessMovement | null> {
  if (isMemoryStubMode()) {
    const matching = ecosystemStore.processMovements
      .map((doc) => ProcessMovementSchema.parse(doc))
      .filter(
        (item) => item.company_id === ctx.company_id && item.process_id === processId,
      )
      .sort((a, b) => b.process_version_after - a.process_version_after);
    return matching[0] ?? null;
  }

  const db = await getMongoDb();
  const doc = await db
    .collection<ProcessMovement>('process_movements')
    .findOne(
      { company_id: ctx.company_id, process_id: processId },
      { projection: { _id: 0 }, sort: { process_version_after: -1 }, session },
    );
  return doc ? ProcessMovementSchema.parse(doc) : null;
}

export async function listProcesses(
  ctx: RequestContext,
  filters?: {
    job_id?: string;
    stage?: ProcessStage;
    owner_recruiter_id?: string;
    sla_status?: SlaStatus;
    unresponsive?: boolean;
  },
): Promise<ProcessListItem[]> {
  const stageFilter = filters?.stage ? ProcessStageSchema.parse(filters.stage) : undefined;
  const now = new Date();
  const capabilities = getProcessCapabilities(ctx);

  let records: ProcessRecord[];
  if (isMemoryStubMode()) {
    records = ecosystemStore.processes
      .map((item) => buildStubProcessRecord(item))
      .filter((record) => {
        if (record.company_id !== ctx.company_id) return false;
        if (filters?.job_id && record.job_id !== filters.job_id) return false;
        if (stageFilter && record.stage !== stageFilter) return false;
        if (
          filters?.owner_recruiter_id !== undefined &&
          (record.owner_recruiter_id ?? null) !== filters.owner_recruiter_id
        ) {
          return false;
        }
        return true;
      });
  } else {
    const query: Record<string, unknown> = { company_id: ctx.company_id };
    if (filters?.job_id) query.job_id = filters.job_id;
    if (stageFilter) query.stage = stageFilter;
    if (filters?.owner_recruiter_id !== undefined) {
      query.owner_recruiter_id = filters.owner_recruiter_id;
    }

    const db = await getMongoDb();
    await ensureParitySeed(db, ctx.company_id);
    const docs = await db
      .collection<ProcessRecord>('processes')
      .find(query, { projection: { _id: 0 } })
      .sort({ updated_at: -1, process_id: 1 })
      .toArray();
    records = docs.map((doc) => ProcessRecordSchema.parse(doc));
  }

  return records
    .map((record) =>
      ProcessListItemSchema.parse({
        ...toPublicProcess(record, now),
        ...capabilities,
      }),
    )
    .filter((item) => {
      if (filters?.sla_status && item.sla.sla_status !== filters.sla_status) return false;
      if (
        filters?.unresponsive !== undefined &&
        item.sla.is_unresponsive !== filters.unresponsive
      ) {
        return false;
      }
      return true;
    });
}

export async function getProcessById(
  ctx: RequestContext,
  processId: string,
): Promise<ProcessPublic & { can_undo: boolean; latest_movement: ProcessMovementPublic | null }> {
  let record: ProcessRecord;
  if (isMemoryStubMode()) {
    const found = ecosystemStore.processes.find((item) => item.process_id === processId);
    if (!found) {
      throw new ProcessNotFoundError(processId);
    }
    const candidate = buildStubProcessRecord(found);
    if (candidate.company_id !== ctx.company_id) {
      throw new ProcessNotFoundError(processId);
    }
    record = candidate;
  } else {
    const db = await getMongoDb();
    await ensureParitySeed(db, ctx.company_id);
    const doc = await db
      .collection<ProcessRecord>('processes')
      .findOne(
        { company_id: ctx.company_id, process_id: processId },
        { projection: { _id: 0 } },
      );
    if (!doc) {
      throw new ProcessNotFoundError(processId);
    }
    record = ProcessRecordSchema.parse(doc);
  }

  const latest = await getLatestMovementInternal(ctx, processId);
  const publicProcess = toPublicProcess(record);

  return {
    ...publicProcess,
    can_undo: canUndoMovement(record.version, latest),
    latest_movement: latest ? toPublicMovement(latest) : null,
  };
}

export async function listProcessMovements(
  ctx: RequestContext,
  processId: string,
  limit = 50,
): Promise<ProcessMovementPublic[]> {
  const safeLimit = Math.min(200, Math.max(1, Math.trunc(limit)));

  if (isMemoryStubMode()) {
    const found = ecosystemStore.processes.find((item) => item.process_id === processId);
    if (!found) {
      throw new ProcessNotFoundError(processId);
    }
    const meta = getStubProcessMeta(found.process_id);
    if (meta.company_id !== ctx.company_id) {
      throw new ProcessNotFoundError(processId);
    }
    return ecosystemStore.processMovements
      .map((doc) => ProcessMovementSchema.parse(doc))
      .filter(
        (item) => item.company_id === ctx.company_id && item.process_id === processId,
      )
      .sort((a, b) => b.process_version_after - a.process_version_after)
      .slice(0, safeLimit)
      .map(toPublicMovement);
  }

  const db = await getMongoDb();
  await ensureParitySeed(db, ctx.company_id);
  const processExists = await db
    .collection<ProcessRecord>('processes')
    .findOne(
      { company_id: ctx.company_id, process_id: processId },
      { projection: { _id: 0, process_id: 1 } },
    );
  if (!processExists) {
    throw new ProcessNotFoundError(processId);
  }

  const docs = await db
    .collection<ProcessMovement>('process_movements')
    .find(
      { company_id: ctx.company_id, process_id: processId },
      { projection: { _id: 0 } },
    )
    .sort({ process_version_after: -1 })
    .limit(safeLimit)
    .toArray();

  return docs.map((doc) => toPublicMovement(ProcessMovementSchema.parse(doc)));
}

export async function createProcess(
  ctx: RequestContext,
  input: ProcessCreateInput,
): Promise<ProcessPublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  const parsed = ProcessCreateInputSchema.parse(input);
  const displayName = sanitizeDisplayName(parsed.display_name);
  const sanitizedReason = sanitizeOptionalReason(parsed.reason);

  if (isTerminalStage(parsed.stage) && parsed.confirmed !== true) {
    throw new PipelineValidationError(
      'confirmation_required',
      'Confirmação explícita é obrigatória para criar processo em etapa definitiva (contratado/recusado).',
      'Reenvie a requisição com confirmed: true após confirmar a decisão.',
    );
  }

  const now = new Date().toISOString();
  const isTerminal = isTerminalStage(parsed.stage);

  const record: ProcessRecord = ProcessRecordSchema.parse({
    process_id: generateProcessId(),
    company_id: ctx.company_id,
    talent_id: parsed.talent_id,
    display_name: displayName,
    job_id: parsed.job_id,
    stage: parsed.stage,
    owner_recruiter_id: ctx.recruiter_id,
    version: 1,
    updated_at: now,
    created_at: now,
    stage_entered_at: now,
    last_activity_at: now,
    last_candidate_response_at: null,
    next_action: null,
    closed_at: isTerminal ? now : null,
    closed_reason: isTerminal ? sanitizedReason : null,
    previous_stage: null,
  });

  if (isMemoryStubMode()) {
    await assertReferencesNotOwnedByOtherTenant(ctx, record.talent_id, record.job_id);
    return withTransaction(async (session) => {
      ecosystemStore.processes.unshift({
        process_id: record.process_id,
        talent_id: record.talent_id,
        display_name: record.display_name,
        job_id: record.job_id,
        stage: record.stage,
      });
      setStubProcessMeta(record);
      await recordAuditEvent(
        {
          ctx,
          action: 'process.created',
          entity_type: 'process',
          entity_id: record.process_id,
          outcome: 'success',
          source: 'api',
          metadata: {
            job_id: record.job_id,
            talent_id: record.talent_id,
            stage: record.stage,
            version: record.version,
            confirmed: parsed.confirmed ?? false,
            has_reason: Boolean(sanitizedReason),
            reason_length: sanitizedReason?.length ?? 0,
          },
        },
        { session, critical: true },
      );
      return toPublicProcess(record);
    });
  }

  return withTransaction(async (session) => {
    await assertReferencesNotOwnedByOtherTenant(ctx, record.talent_id, record.job_id, session);
    const db = await getMongoDb();
    try {
      await db.collection<ProcessRecord>('processes').insertOne(record, { session });
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new ProcessConflictError(`Processo ${record.process_id} já existe.`);
      }
      throw error;
    }

    await recordAuditEvent(
      {
        ctx,
        action: 'process.created',
        entity_type: 'process',
        entity_id: record.process_id,
        outcome: 'success',
        source: 'api',
        metadata: {
          job_id: record.job_id,
          talent_id: record.talent_id,
          stage: record.stage,
          version: record.version,
          confirmed: parsed.confirmed ?? false,
          has_reason: Boolean(sanitizedReason),
          reason_length: sanitizedReason?.length ?? 0,
        },
      },
      { session, critical: true },
    );

    return toPublicProcess(record);
  });
}

export async function updateProcessStage(
  ctx: RequestContext,
  input: ProcessUpdateInput,
): Promise<ProcessPublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  const parsed = ProcessUpdateInputSchema.parse(input);
  const now = new Date().toISOString();

  if (isMemoryStubMode()) {
    return withTransaction(async (session) => {
      const process = ecosystemStore.processes.find(
        (item) => item.process_id === parsed.process_id,
      );
      if (!process) {
        throw new ProcessNotFoundError(parsed.process_id);
      }
      const existing = normalizeProcessRecord(buildStubProcessRecord(process));
      if (existing.company_id !== ctx.company_id) {
        throw new ProcessNotFoundError(parsed.process_id);
      }
      if (existing.version !== parsed.expected_version) {
        throw new ProcessConflictError(
          `Conflito de versão para o processo ${parsed.process_id}. Versão atual: ${existing.version}.`,
        );
      }

      if (existing.stage === parsed.stage) {
        return toPublicProcess(existing);
      }

      const sanitizedReason = sanitizeOptionalReason(parsed.reason);
      const fromTerminal = isTerminalStage(existing.stage);
      const toTerminal = isTerminalStage(parsed.stage);

      if (toTerminal && parsed.confirmed !== true) {
        throw new PipelineValidationError(
          'confirmation_required',
          'Confirmação explícita é obrigatória para mover o processo para etapa definitiva (contratado/recusado).',
          'Reenvie a requisição com confirmed: true após confirmar a decisão.',
        );
      }

      if (fromTerminal && !toTerminal) {
        if (ctx.role !== 'admin') {
          throw new AuthError(
            403,
            'forbidden',
            'Apenas administradores podem reabrir um processo encerrado.',
          );
        }
        if (parsed.confirmed !== true) {
          throw new PipelineValidationError(
            'confirmation_required',
            'Confirmação explícita é obrigatória para reabrir um processo encerrado.',
            'Reenvie a requisição com confirmed: true após confirmar a reabertura.',
          );
        }
      }

      const nextVersion = existing.version + 1;
      const isReopen = fromTerminal && !toTerminal;
      const updatedRecord: ProcessRecord = {
        ...existing,
        stage: parsed.stage,
        previous_stage: existing.stage,
        stage_entered_at: now,
        last_activity_at: now,
        updated_at: now,
        version: nextVersion,
        closed_at: toTerminal ? now : isReopen ? null : existing.closed_at,
        closed_reason: toTerminal
          ? sanitizedReason
          : isReopen
            ? null
            : existing.closed_reason,
      };

      const movement: ProcessMovement = ProcessMovementSchema.parse({
        movement_id: generateMovementId(),
        company_id: existing.company_id,
        process_id: existing.process_id,
        job_id: existing.job_id,
        talent_id: existing.talent_id,
        from_stage: existing.stage,
        to_stage: parsed.stage,
        from_stage_entered_at: existing.stage_entered_at,
        reason: sanitizedReason,
        confirmed: parsed.confirmed ?? false,
        is_undo: false,
        undone_movement_id: null,
        moved_by: ctx.recruiter_id,
        moved_at: now,
        process_version_after: nextVersion,
      });

      process.stage = parsed.stage;
      setStubProcessMeta(updatedRecord);
      ecosystemStore.processMovements.push(movement);

      await recordAuditEvent(
        {
          ctx,
          action: 'process.stage_updated',
          entity_type: 'process',
          entity_id: existing.process_id,
          outcome: 'success',
          source: 'api',
          metadata: {
            from_stage: existing.stage,
            to_stage: parsed.stage,
            version: nextVersion,
            confirmed: parsed.confirmed ?? false,
            is_reopen: isReopen,
            has_reason: Boolean(sanitizedReason),
            reason_length: sanitizedReason?.length ?? 0,
          },
        },
        { session, critical: true },
      );

      return toPublicProcess(updatedRecord);
    });
  }

  const db = await getMongoDb();
  await ensureParitySeed(db, ctx.company_id);

  return withTransaction(async (session) => {
    const collection = db.collection<ProcessRecord>('processes');
    const existingDoc = await collection.findOne(
      { company_id: ctx.company_id, process_id: parsed.process_id },
      { projection: { _id: 0 }, session },
    );

    if (!existingDoc) {
      throw new ProcessNotFoundError(parsed.process_id);
    }

    const existing = normalizeProcessRecord(ProcessRecordSchema.parse(existingDoc));

    if (existing.version !== parsed.expected_version) {
      throw new ProcessConflictError(
        `Conflito de versão para o processo ${parsed.process_id}. Versão atual: ${existing.version}.`,
      );
    }

    if (existing.stage === parsed.stage) {
      return toPublicProcess(existing);
    }

    const sanitizedReason = sanitizeOptionalReason(parsed.reason);
    const fromTerminal = isTerminalStage(existing.stage);
    const toTerminal = isTerminalStage(parsed.stage);

    if (toTerminal && parsed.confirmed !== true) {
      throw new PipelineValidationError(
        'confirmation_required',
        'Confirmação explícita é obrigatória para mover o processo para etapa definitiva (contratado/recusado).',
        'Reenvie a requisição com confirmed: true após confirmar a decisão.',
      );
    }

    if (fromTerminal && !toTerminal) {
      if (ctx.role !== 'admin') {
        throw new AuthError(
          403,
          'forbidden',
          'Apenas administradores podem reabrir um processo encerrado.',
        );
      }
      if (parsed.confirmed !== true) {
        throw new PipelineValidationError(
          'confirmation_required',
          'Confirmação explícita é obrigatória para reabrir um processo encerrado.',
          'Reenvie a requisição com confirmed: true após confirmar a reabertura.',
        );
      }
    }

    const isReopen = fromTerminal && !toTerminal;
    const setFields: Record<string, unknown> = {
      stage: parsed.stage,
      previous_stage: existing.stage,
      stage_entered_at: now,
      last_activity_at: now,
      updated_at: now,
      created_at: existing.created_at,
    };
    if (toTerminal) {
      setFields.closed_at = now;
      setFields.closed_reason = sanitizedReason;
    } else if (isReopen) {
      setFields.closed_at = null;
      setFields.closed_reason = null;
    }

    const updated = await collection.findOneAndUpdate(
      {
        company_id: ctx.company_id,
        process_id: parsed.process_id,
        version: existing.version,
      },
      {
        $set: setFields,
        $inc: {
          version: 1,
        },
      },
      {
        returnDocument: 'after',
        projection: { _id: 0 },
        session,
      },
    );

    if (!updated) {
      throw new ProcessConflictError(
        `Conflito de atualização concorrente para o processo ${parsed.process_id}.`,
      );
    }

    const parsedUpdated = ProcessRecordSchema.parse(updated);

    const movement: ProcessMovement = ProcessMovementSchema.parse({
      movement_id: generateMovementId(),
      company_id: existing.company_id,
      process_id: existing.process_id,
      job_id: existing.job_id,
      talent_id: existing.talent_id,
      from_stage: existing.stage,
      to_stage: parsedUpdated.stage,
      from_stage_entered_at: existing.stage_entered_at,
      reason: sanitizedReason,
      confirmed: parsed.confirmed ?? false,
      is_undo: false,
      undone_movement_id: null,
      moved_by: ctx.recruiter_id,
      moved_at: now,
      process_version_after: parsedUpdated.version,
    });

    await db.collection<ProcessMovement>('process_movements').insertOne(movement, { session });

    await recordAuditEvent(
      {
        ctx,
        action: 'process.stage_updated',
        entity_type: 'process',
        entity_id: parsedUpdated.process_id,
        outcome: 'success',
        source: 'api',
        metadata: {
          from_stage: existing.stage,
          to_stage: parsedUpdated.stage,
          version: parsedUpdated.version,
          confirmed: parsed.confirmed ?? false,
          is_reopen: isReopen,
          has_reason: Boolean(sanitizedReason),
          reason_length: sanitizedReason?.length ?? 0,
        },
      },
      { session, critical: true },
    );

    return toPublicProcess(parsedUpdated);
  });
}

export async function updateProcessDetails(
  ctx: RequestContext,
  processId: string,
  input: ProcessDetailUpdateInput,
): Promise<ProcessPublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  const parsed = ProcessDetailUpdateInputSchema.parse(input);
  const now = new Date().toISOString();

  const sanitizedNextAction =
    parsed.next_action === undefined
      ? undefined
      : parsed.next_action === null
        ? null
        : (() => {
            const safeTitle = assertSafePipelineText(
              parsed.next_action.title,
              'próxima ação',
            );
            if (!safeTitle) {
              throw new PipelineValidationError(
                'empty_after_sanitize',
                'O título da próxima ação não pode ficar vazio.',
                'Informe um texto objetivo sem apenas marcações HTML.',
              );
            }
            return {
              ...parsed.next_action,
              title: safeTitle,
            };
          })();

  const updatedFields: string[] = [];
  if (sanitizedNextAction !== undefined) updatedFields.push('next_action');
  if (parsed.owner_recruiter_id !== undefined) updatedFields.push('owner_recruiter_id');
  if (parsed.last_candidate_response_at !== undefined) {
    updatedFields.push('last_candidate_response_at');
  }

  if (isMemoryStubMode()) {
    return withTransaction(async (session) => {
      const process = ecosystemStore.processes.find((item) => item.process_id === processId);
      if (!process) {
        throw new ProcessNotFoundError(processId);
      }
      const existing = normalizeProcessRecord(buildStubProcessRecord(process));
      if (existing.company_id !== ctx.company_id) {
        throw new ProcessNotFoundError(processId);
      }
      if (
        parsed.expected_version !== undefined &&
        existing.version !== parsed.expected_version
      ) {
        throw new ProcessConflictError(
          `Conflito de versão para o processo ${processId}. Versão atual: ${existing.version}.`,
        );
      }

      const nextVersion = existing.version + 1;
      const updatedRecord: ProcessRecord = {
        ...existing,
        next_action:
          sanitizedNextAction !== undefined ? sanitizedNextAction : existing.next_action,
        owner_recruiter_id:
          parsed.owner_recruiter_id !== undefined
            ? parsed.owner_recruiter_id
            : existing.owner_recruiter_id,
        last_candidate_response_at:
          parsed.last_candidate_response_at !== undefined
            ? parsed.last_candidate_response_at
            : existing.last_candidate_response_at,
        last_activity_at: now,
        updated_at: now,
        version: nextVersion,
      };
      setStubProcessMeta(updatedRecord);

      await recordAuditEvent(
        {
          ctx,
          action: 'process.updated',
          entity_type: 'process',
          entity_id: existing.process_id,
          outcome: 'success',
          source: 'api',
          metadata: {
            version: nextVersion,
            updated_fields: updatedFields,
            has_next_action: updatedRecord.next_action !== null,
          },
        },
        { session, critical: true },
      );

      return toPublicProcess(updatedRecord);
    });
  }

  const db = await getMongoDb();
  await ensureParitySeed(db, ctx.company_id);

  return withTransaction(async (session) => {
    const collection = db.collection<ProcessRecord>('processes');
    const existingDoc = await collection.findOne(
      { company_id: ctx.company_id, process_id: processId },
      { projection: { _id: 0 }, session },
    );
    if (!existingDoc) {
      throw new ProcessNotFoundError(processId);
    }
    const existing = normalizeProcessRecord(ProcessRecordSchema.parse(existingDoc));

    if (
      parsed.expected_version !== undefined &&
      existing.version !== parsed.expected_version
    ) {
      throw new ProcessConflictError(
        `Conflito de versão para o processo ${processId}. Versão atual: ${existing.version}.`,
      );
    }

    const setFields: Record<string, unknown> = {
      created_at: existing.created_at,
      stage_entered_at: existing.stage_entered_at,
      last_activity_at: now,
      updated_at: now,
    };
    if (sanitizedNextAction !== undefined) {
      setFields.next_action = sanitizedNextAction;
    }
    if (parsed.owner_recruiter_id !== undefined) {
      setFields.owner_recruiter_id = parsed.owner_recruiter_id;
    }
    if (parsed.last_candidate_response_at !== undefined) {
      setFields.last_candidate_response_at = parsed.last_candidate_response_at;
    }

    const updated = await collection.findOneAndUpdate(
      {
        company_id: ctx.company_id,
        process_id: processId,
        version: existing.version,
      },
      {
        $set: setFields,
        $inc: { version: 1 },
      },
      {
        returnDocument: 'after',
        projection: { _id: 0 },
        session,
      },
    );
    if (!updated) {
      throw new ProcessConflictError(
        `Conflito de atualização concorrente para o processo ${processId}.`,
      );
    }

    const parsedUpdated = ProcessRecordSchema.parse(updated);

    await recordAuditEvent(
      {
        ctx,
        action: 'process.updated',
        entity_type: 'process',
        entity_id: parsedUpdated.process_id,
        outcome: 'success',
        source: 'api',
        metadata: {
          version: parsedUpdated.version,
          updated_fields: updatedFields,
          has_next_action: (parsedUpdated.next_action ?? null) !== null,
        },
      },
      { session, critical: true },
    );

    return toPublicProcess(parsedUpdated);
  });
}

export async function undoLastProcessMovement(
  ctx: RequestContext,
  processId: string,
  input: ProcessUndoInput,
): Promise<{ process: ProcessPublic; movement: ProcessMovementPublic }> {
  assertRole(ctx, ['admin', 'recruiter']);
  const parsed = ProcessUndoInputSchema.parse(input);
  const now = new Date().toISOString();

  if (isMemoryStubMode()) {
    return withTransaction(async (session) => {
      const process = ecosystemStore.processes.find((item) => item.process_id === processId);
      if (!process) {
        throw new ProcessNotFoundError(processId);
      }
      const existing = normalizeProcessRecord(buildStubProcessRecord(process));
      if (existing.company_id !== ctx.company_id) {
        throw new ProcessNotFoundError(processId);
      }
      if (existing.version !== parsed.expected_version) {
        throw new PipelineConflictError(
          'version_conflict',
          `Conflito de versão para desfazer movimentação do processo ${processId}. Versão atual: ${existing.version}.`,
        );
      }

      const latest =
        ecosystemStore.processMovements
          .map((doc) => ProcessMovementSchema.parse(doc))
          .filter(
            (item) => item.company_id === ctx.company_id && item.process_id === processId,
          )
          .sort((a, b) => b.process_version_after - a.process_version_after)[0] ?? null;
      if (!latest) {
        throw new PipelineConflictError(
          'no_movement_to_undo',
          'Não há movimentação disponível para desfazer neste processo.',
        );
      }
      if (latest.is_undo) {
        throw new PipelineConflictError(
          'already_undone',
          'A última movimentação já foi desfeita.',
        );
      }
      if (
        latest.from_stage === null ||
        isTerminalStage(latest.from_stage) ||
        isTerminalStage(latest.to_stage)
      ) {
        throw new PipelineConflictError(
          'terminal_stage_not_undoable',
          'Movimentações envolvendo etapas definitivas (contratado/recusado) não podem ser desfeitas por este fluxo.',
        );
      }
      if (existing.version !== latest.process_version_after) {
        throw new PipelineConflictError(
          'version_mismatch',
          'A versão atual do processo não corresponde à última movimentação registrada.',
        );
      }

      const nextVersion = existing.version + 1;
      const updatedRecord: ProcessRecord = {
        ...existing,
        stage: latest.from_stage,
        previous_stage: existing.stage,
        stage_entered_at: latest.from_stage_entered_at ?? now,
        last_activity_at: now,
        updated_at: now,
        closed_at: null,
        closed_reason: null,
        version: nextVersion,
      };

      const undoMovement: ProcessMovement = ProcessMovementSchema.parse({
        movement_id: generateMovementId(),
        company_id: existing.company_id,
        process_id: existing.process_id,
        job_id: existing.job_id,
        talent_id: existing.talent_id,
        from_stage: existing.stage,
        to_stage: latest.from_stage,
        from_stage_entered_at: existing.stage_entered_at,
        reason: null,
        confirmed: false,
        is_undo: true,
        undone_movement_id: latest.movement_id,
        moved_by: ctx.recruiter_id,
        moved_at: now,
        process_version_after: nextVersion,
      });

      process.stage = latest.from_stage;
      setStubProcessMeta(updatedRecord);
      ecosystemStore.processMovements.push(undoMovement);

      await recordAuditEvent(
        {
          ctx,
          action: 'process.movement_undone',
          entity_type: 'process',
          entity_id: existing.process_id,
          outcome: 'success',
          source: 'api',
          metadata: {
            from_stage: existing.stage,
            to_stage: latest.from_stage,
            undone_movement_id: latest.movement_id,
            movement_id: undoMovement.movement_id,
            version: nextVersion,
          },
        },
        { session, critical: true },
      );

      return {
        process: toPublicProcess(updatedRecord),
        movement: toPublicMovement(undoMovement),
      };
    });
  }

  const db = await getMongoDb();
  await ensureParitySeed(db, ctx.company_id);

  return withTransaction(async (session) => {
    const collection = db.collection<ProcessRecord>('processes');
    const existingDoc = await collection.findOne(
      { company_id: ctx.company_id, process_id: processId },
      { projection: { _id: 0 }, session },
    );
    if (!existingDoc) {
      throw new ProcessNotFoundError(processId);
    }
    const existing = normalizeProcessRecord(ProcessRecordSchema.parse(existingDoc));

    if (existing.version !== parsed.expected_version) {
      throw new PipelineConflictError(
        'version_conflict',
        `Conflito de versão para desfazer movimentação do processo ${processId}. Versão atual: ${existing.version}.`,
      );
    }

    const latest = await getLatestMovementInternal(ctx, processId, session);
    if (!latest) {
      throw new PipelineConflictError(
        'no_movement_to_undo',
        'Não há movimentação disponível para desfazer neste processo.',
      );
    }
    if (latest.is_undo) {
      throw new PipelineConflictError(
        'already_undone',
        'A última movimentação já foi desfeita.',
      );
    }
    if (
      latest.from_stage === null ||
      isTerminalStage(latest.from_stage) ||
      isTerminalStage(latest.to_stage)
    ) {
      throw new PipelineConflictError(
        'terminal_stage_not_undoable',
        'Movimentações envolvendo etapas definitivas (contratado/recusado) não podem ser desfeitas por este fluxo.',
      );
    }
    if (existing.version !== latest.process_version_after) {
      throw new PipelineConflictError(
        'version_mismatch',
        'A versão atual do processo não corresponde à última movimentação registrada.',
      );
    }

    const updated = await collection.findOneAndUpdate(
      {
        company_id: ctx.company_id,
        process_id: processId,
        version: existing.version,
      },
      {
        $set: {
          stage: latest.from_stage,
          previous_stage: existing.stage,
          stage_entered_at: latest.from_stage_entered_at ?? now,
          last_activity_at: now,
          updated_at: now,
          closed_at: null,
          closed_reason: null,
        },
        $inc: { version: 1 },
      },
      {
        returnDocument: 'after',
        projection: { _id: 0 },
        session,
      },
    );

    if (!updated) {
      throw new PipelineConflictError(
        'version_conflict',
        `Conflito de atualização concorrente para o processo ${processId}.`,
      );
    }

    const parsedUpdated = ProcessRecordSchema.parse(updated);

    const undoMovement: ProcessMovement = ProcessMovementSchema.parse({
      movement_id: generateMovementId(),
      company_id: existing.company_id,
      process_id: existing.process_id,
      job_id: existing.job_id,
      talent_id: existing.talent_id,
      from_stage: existing.stage,
      to_stage: latest.from_stage,
      from_stage_entered_at: existing.stage_entered_at,
      reason: null,
      confirmed: false,
      is_undo: true,
      undone_movement_id: latest.movement_id,
      moved_by: ctx.recruiter_id,
      moved_at: now,
      process_version_after: parsedUpdated.version,
    });

    await db.collection<ProcessMovement>('process_movements').insertOne(undoMovement, { session });

    await recordAuditEvent(
      {
        ctx,
        action: 'process.movement_undone',
        entity_type: 'process',
        entity_id: parsedUpdated.process_id,
        outcome: 'success',
        source: 'api',
        metadata: {
          from_stage: existing.stage,
          to_stage: latest.from_stage,
          undone_movement_id: latest.movement_id,
          movement_id: undoMovement.movement_id,
          version: parsedUpdated.version,
        },
      },
      { session, critical: true },
    );

    return {
      process: toPublicProcess(parsedUpdated),
      movement: toPublicMovement(undoMovement),
    };
  });
}
