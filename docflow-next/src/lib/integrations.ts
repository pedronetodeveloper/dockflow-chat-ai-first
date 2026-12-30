import { createHash, randomUUID } from 'node:crypto';
import { MongoServerError, type ClientSession } from 'mongodb';
import { z } from 'zod';
import { assertRole, getDefaultCompanyId, type RequestContext } from '@/lib/auth/context';
import {
  captureMemoryValue,
  registerMemoryTransactionParticipant,
} from '@/lib/db/memoryTransactions';
import { getMongoDb, isMemoryStubMode } from '@/lib/db/mongo';
import { withTransaction } from '@/lib/db/transactions';
import { ecosystemStore } from '@/lib/ecosystemStore';
import { classifyHeaderBlock, scanCellForPii } from '@/lib/imports/piiGuard';
import {
  DANGEROUS_PROTO_KEYS,
  ImportTargetFieldSchema,
  ImportTransformSchema,
  type ImportTransform,
} from '@/lib/imports/schemas';
import { recordAuditEvent } from '@/lib/security/audit';
import { redactString, redactValue } from '@/lib/security/redact';
import {
  REST_D7_POLICY_VERSION,
  REST_LIMITS,
  REST_LOCAL_READINESS,
  RestErrorClassSchema,
  RestPageEvidenceSchema,
  RestRunKindSchema,
  RestRunStatusSchema,
  RestSha256Schema,
  RestPublicRunFieldsSchema,
  RestSyncItemLegacyPublicSchema,
  RestSyncItemPublicResultSchema,
  RestSyncItemPublicSchema,
  type RestCheckpointV1,
  type RestStoredConfig,
  type RestD7Readiness,
  type RestExternalIdentityFields,
  type RestOperationLease,
  type RestPageEvidence,
  type RestPreviewBinding,
  type RestRateWindow,
  type RestRunFields,
  type RestSyncItemFields,
  type RestSyncItemPublicResult,
  type RestSyncItemStatus,
} from '@/lib/integrations/restSchemas';

export const IntegrationSourceTypeSchema = z.enum(['csv', 'rest', 'oauth', 'webhook']);
export type IntegrationSourceType = z.infer<typeof IntegrationSourceTypeSchema>;

export const IntegrationStatusSchema = z.enum(['connected', 'paused', 'error']);
export type IntegrationStatus = z.infer<typeof IntegrationStatusSchema>;

export const IntegrationCreateInputSchema = z
  .object({
    display_name: z.string().trim().min(1).max(160),
    source_type: IntegrationSourceTypeSchema,
  })
  .strip();
export type IntegrationCreateInput = z.input<typeof IntegrationCreateInputSchema>;

export const IntegrationPublicSchema = z.object({
  integration_id: z.string().min(1),
  display_name: z.string().min(1),
  source_type: IntegrationSourceTypeSchema,
  status: IntegrationStatusSchema,
  last_sync_at: z.string().nullable(),
  next_sync_at: z.string().nullable(),
  imported: z.number().int().min(0),
  created: z.number().int().min(0),
  updated: z.number().int().min(0),
  ignored: z.number().int().min(0),
  errors: z.number().int().min(0),
});
export type IntegrationPublic = z.infer<typeof IntegrationPublicSchema>;

export const SyncRunStatusSchema = z.enum(['queued', 'running', 'completed', 'failed', 'cancelled']);
export type SyncRunStatus = z.infer<typeof SyncRunStatusSchema>;

export const SyncRunPublicSchema = z.object({
  run_id: z.string().min(1),
  integration_id: z.string().min(1),
  status: SyncRunStatusSchema,
  received: z.number().int().min(0),
  created: z.number().int().min(0),
  updated: z.number().int().min(0),
  ignored: z.number().int().min(0),
  duplicates: z.number().int().min(0),
  errors: z.number().int().min(0),
  started_at: z.string().min(1),
  finished_at: z.string().nullable(),
});
export type SyncRunPublic = z.infer<typeof SyncRunPublicSchema>;

export const RestSyncRunPublicSchema = z.object({
  run_id: z.string().min(1),
  integration_id: z.string().min(1),
  status: RestRunStatusSchema,
  received: z.number().int().min(0),
  created: z.number().int().min(0),
  updated: z.number().int().min(0),
  ignored: z.number().int().min(0),
  duplicates: z.number().int().min(0),
  errors: z.number().int().min(0),
  started_at: z.string().min(1),
  finished_at: z.string().nullable(),
  run_kind: RestRunKindSchema,
  cursor_before_fingerprint: RestSha256Schema.nullable(),
  cursor_after_fingerprint: RestSha256Schema.nullable(),
  completed_pages: z.number().int().min(0).max(REST_LIMITS.maxPagesPerOperation),
  attempt_count: z.number().int().min(0).max(REST_LIMITS.maxPagesPerOperation * REST_LIMITS.maxAttempts),
  deleted: z.number().int().min(0).max(REST_LIMITS.maxRecordsPerRun),
  reactivated: z.number().int().min(0).max(REST_LIMITS.maxRecordsPerRun),
  error_class: RestErrorClassSchema.nullable(),
  terminal_reason: z.string().regex(/^[a-z][a-z0-9_]{0,127}$/).nullable(),
  pages: z.array(RestPageEvidenceSchema).max(REST_LIMITS.maxPagesPerOperation),
  history_status: z.literal('verified'),
}).strict();

export const RestLegacySyncRunPublicSchema = SyncRunPublicSchema.extend({
  history_status: z.literal('legacy_unverified'),
  run_kind: z.literal('sync'),
  cursor_before_fingerprint: z.null().optional(),
  cursor_after_fingerprint: z.null().optional(),
  completed_pages: z.null().optional(),
  attempt_count: z.null().optional(),
  deleted: z.null().optional(),
  reactivated: z.null().optional(),
  error_class: z.null().optional(),
  terminal_reason: z.null().optional(),
  pages: z.array(z.never()).optional(),
}).strict();

export const RestSyncRunPublicResultSchema = z.discriminatedUnion('history_status', [
  RestSyncRunPublicSchema,
  RestLegacySyncRunPublicSchema,
]);
export type RestSyncRunPublic = z.infer<typeof RestSyncRunPublicResultSchema>;

export const ExternalIdentityInputSchema = z
  .object({
    talent_id: z.string().min(1),
    integration_id: z.string().min(1),
    source_type: IntegrationSourceTypeSchema,
    external_id: z.string().min(1).max(256),
    content_hash: z.string().optional(),
  })
  .strip();
export type ExternalIdentityInput = z.input<typeof ExternalIdentityInputSchema>;

export const ExternalIdentityPublicSchema = z.object({
  identity_id: z.string().min(1),
  talent_id: z.string().min(1),
  integration_id: z.string().min(1),
  source_type: IntegrationSourceTypeSchema,
  external_id: z.string().min(1),
  content_hash: z.string().nullable(),
  created_at: z.string().min(1),
  updated_at: z.string().min(1),
});
export type ExternalIdentityPublic = z.infer<typeof ExternalIdentityPublicSchema>;

export const SyncItemStatusSchema = z.enum(['created', 'updated', 'ignored', 'duplicate', 'error']);
export type SyncItemStatus = z.infer<typeof SyncItemStatusSchema>;

export const SyncItemInputSchema = z
  .object({
    run_id: z.string().min(1),
    integration_id: z.string().min(1),
    external_id: z.string().min(1).max(256),
    talent_id: z.string().nullable().optional(),
    status: SyncItemStatusSchema,
    content_hash: z.string().optional(),
    error_code: z.string().nullable().optional(),
    error_message: z.string().nullable().optional(),
  })
  .strip();
export type SyncItemInput = z.input<typeof SyncItemInputSchema>;

export const SyncItemPublicSchema = z.object({
  item_id: z.string().min(1),
  run_id: z.string().min(1),
  integration_id: z.string().min(1),
  external_id: z.string().min(1),
  talent_id: z.string().nullable(),
  status: SyncItemStatusSchema,
  content_hash: z.string().nullable(),
  error_code: z.string().nullable(),
  error_message: z.string().nullable(),
  recorded_at: z.string().min(1),
});
export type SyncItemPublic = z.infer<typeof SyncItemPublicSchema>;

export const WebhookEventStatusSchema = z.enum(['received', 'processed', 'ignored', 'failed']);
export type WebhookEventStatus = z.infer<typeof WebhookEventStatusSchema>;

export const WebhookEventInputSchema = z
  .object({
    integration_id: z.string().min(1),
    event_id: z.string().min(1).max(256),
    event_type: z.string().min(1).max(128),
    status: WebhookEventStatusSchema.default('received'),
    payload_hash: z.string().optional(),
    summary: z.record(z.unknown()).optional(),
  })
  .strip();
export type WebhookEventInput = z.input<typeof WebhookEventInputSchema>;

export const WebhookEventPublicSchema = z.object({
  webhook_event_id: z.string().min(1),
  integration_id: z.string().min(1),
  event_id: z.string().min(1),
  event_type: z.string().min(1),
  status: WebhookEventStatusSchema,
  payload_hash: z.string().nullable(),
  summary: z.record(z.unknown()),
  received_at: z.string().min(1),
});
export type WebhookEventPublic = z.infer<typeof WebhookEventPublicSchema>;

export const FieldMappingEntrySchema = z
  .object({
    source_field: z.string().trim().min(1).max(128),
    target_field: ImportTargetFieldSchema,
    transform: ImportTransformSchema.default('text'),
    required: z.boolean().default(false),
  })
  .strip();
export type FieldMappingEntry = z.infer<typeof FieldMappingEntrySchema>;

export const FieldMappingInputSchema = z.array(FieldMappingEntrySchema).max(100);
export type FieldMappingInput = z.input<typeof FieldMappingInputSchema>;

export const FieldMappingPublicSchema = z.object({
  integration_id: z.string().min(1),
  mappings: z.array(FieldMappingEntrySchema),
  updated_at: z.string().min(1),
});
export type FieldMappingPublic = z.infer<typeof FieldMappingPublicSchema>;

export class IntegrationNotFoundError extends Error {
  readonly statusCode = 404;

  constructor(public readonly integrationId: string) {
    super(`Integração ${integrationId} não encontrada.`);
    this.name = 'IntegrationNotFoundError';
  }
}

export class IntegrationConflictError extends Error {
  readonly statusCode = 409;

  constructor(message: string) {
    super(message);
    this.name = 'IntegrationConflictError';
  }
}

export class IntegrationValidationError extends Error {
  readonly statusCode = 422;

  constructor(message: string) {
    super(message);
    this.name = 'IntegrationValidationError';
  }
}

interface IntegrationDoc extends IntegrationPublic {
  company_id: string;
  created_by: string;
  created_at: string;
  updated_at: string;
  rest_config?: RestStoredConfig | null;
  rest_checkpoint_v1?: RestCheckpointV1 | null;
  rest_preview?: RestPreviewBinding | null;
  rest_operation_epoch?: number;
  rest_active_operation?: RestOperationLease | null;
  rest_rate_window?: RestRateWindow | null;
  rest_readiness?: RestD7Readiness | null;
}

// Matches canonical unique index { company_id: 1, sync_run_id: 1 } in db/mongo.ts.
interface SyncRunDoc {
  sync_run_id: string;
  company_id: string;
  integration_id: string;
  status: SyncRunStatus;
  rest_evidence_status?: 'verified' | 'legacy_unverified';
  run_kind?: RestRunFields['run_kind'];
  cursor_before?: RestRunFields['cursor_before'];
  cursor_after?: RestRunFields['cursor_after'];
  received: number;
  created: number;
  updated: number;
  ignored: number;
  duplicates: number;
  completed_pages?: RestRunFields['completed_pages'];
  attempt_count?: RestRunFields['attempt_count'];
  deleted?: RestRunFields['deleted'];
  reactivated?: RestRunFields['reactivated'];
  errors: number;
  error_class?: RestRunFields['error_class'];
  terminal_reason?: RestRunFields['terminal_reason'];
  pages: RestPageEvidence[];
  triggered_by: string;
  started_at: string;
  finished_at: string | null;
}

// Matches canonical unique index { company_id: 1, sync_run_id: 1, source_record_id: 1 } in db/mongo.ts.
interface SyncItemDoc {
  item_id: string;
  company_id: string;
  sync_run_id: string;
  integration_id: string;
  source_record_id: string;
  talent_id: string | null;
  page_number?: RestSyncItemFields['page_number'] | null;
  safe_record_id?: RestSyncItemFields['safe_record_id'] | null;
  attempt?: RestSyncItemFields['attempt'] | null;
  status: RestSyncItemStatus;
  content_hash: string | null;
  error_code: string | null;
  error_message: string | null;
  recorded_at: string;
}

// Matches canonical unique index { company_id: 1, source_id: 1, source_talent_id: 1 } in db/mongo.ts.
interface ExternalIdentityDoc extends Partial<RestExternalIdentityFields> {
  identity_id: string;
  company_id: string;
  talent_id: string;
  source_id: string;
  source_type: IntegrationSourceType;
  source_talent_id: string;
  content_hash: string | null;
  created_at: string;
  updated_at: string;
}

interface WebhookEventDoc {
  webhook_event_id: string;
  company_id: string;
  integration_id: string;
  event_id: string;
  event_type: string;
  status: WebhookEventStatus;
  payload_hash: string | null;
  summary: Record<string, unknown>;
  received_at: string;
}

interface FieldMappingDoc {
  company_id: string;
  integration_id: string;
  source_field: string;
  target_field: string;
  transform?: ImportTransform;
  required: boolean;
  updated_at: string;
}

const DAY_MS = 86_400_000;
const stubIntegrationOwners = new Map<string, string>();

registerMemoryTransactionParticipant('stubIntegrationOwners', () =>
  captureMemoryValue(stubIntegrationOwners),
);

function isDuplicateKeyError(error: unknown): boolean {
  return error instanceof MongoServerError
    ? error.code === 11000
    : typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: unknown }).code === 11000;
}

function getStubIntegrationOwner(integrationId: string): string {
  return stubIntegrationOwners.get(integrationId) ?? getDefaultCompanyId();
}

export function resetStubIntegrationOwners(): void {
  stubIntegrationOwners.clear();
}

function makeId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
}

function toPublicIntegration(doc: IntegrationDoc): IntegrationPublic {
  return IntegrationPublicSchema.parse({
    integration_id: doc.integration_id,
    display_name: doc.display_name,
    source_type: doc.source_type,
    status: doc.status,
    last_sync_at: doc.last_sync_at,
    next_sync_at: doc.next_sync_at,
    imported: doc.imported,
    created: doc.created,
    updated: doc.updated,
    ignored: doc.ignored,
    errors: doc.errors,
  });
}

function toPublicSyncRun(doc: SyncRunDoc): SyncRunPublic {
  return SyncRunPublicSchema.parse({
    run_id: doc.sync_run_id,
    integration_id: doc.integration_id,
    status: doc.status,
    received: doc.received,
    created: doc.created,
    updated: doc.updated,
    ignored: doc.ignored,
    duplicates: doc.duplicates,
    errors: doc.errors,
    started_at: doc.started_at,
    finished_at: doc.finished_at,
  });
}

function toPublicRestSyncRun(doc: SyncRunDoc): RestSyncRunPublic {
  const base = toPublicSyncRun(doc);
  const legacy = (): RestSyncRunPublic =>
    RestLegacySyncRunPublicSchema.parse({
      ...base,
      history_status: 'legacy_unverified',
      run_kind: 'sync',
      cursor_before_fingerprint: null,
      cursor_after_fingerprint: null,
      completed_pages: null,
      attempt_count: null,
      deleted: null,
      reactivated: null,
      error_class: null,
      terminal_reason: null,
      pages: [],
    });
  const hasRequiredEvidence = [
    doc.run_kind,
    doc.cursor_before,
    doc.cursor_after,
    doc.completed_pages,
    doc.attempt_count,
    doc.received,
    doc.created,
    doc.updated,
    doc.ignored,
    doc.duplicates,
    doc.deleted,
    doc.reactivated,
    doc.errors,
    doc.error_class,
    doc.terminal_reason,
    doc.pages,
  ].every((value) => value !== undefined);

  if (doc.rest_evidence_status !== 'verified' || !hasRequiredEvidence) {
    return legacy();
  }

  const rest = RestPublicRunFieldsSchema.safeParse({
    run_kind: doc.run_kind,
    status: doc.status,
    cursor_before_fingerprint:
      typeof doc.cursor_before === 'string'
        ? createHash('sha256').update(doc.cursor_before).digest('hex')
        : null,
    cursor_after_fingerprint:
      typeof doc.cursor_after === 'string'
        ? createHash('sha256').update(doc.cursor_after).digest('hex')
        : null,
    completed_pages: doc.completed_pages,
    attempt_count: doc.attempt_count,
    received: doc.received,
    created: doc.created,
    updated: doc.updated,
    ignored: doc.ignored,
    duplicates: doc.duplicates,
    deleted: doc.deleted,
    reactivated: doc.reactivated,
    errors: doc.errors,
    error_class: doc.error_class,
    terminal_reason: doc.terminal_reason,
    pages: doc.pages,
  });
  if (!rest.success) {
    return legacy();
  }

  return RestSyncRunPublicSchema.parse({
    ...base,
    ...rest.data,
    history_status: 'verified',
  });
}

function toPublicSyncItem(doc: SyncItemDoc): SyncItemPublic {
  return SyncItemPublicSchema.parse({
    item_id: doc.item_id,
    run_id: doc.sync_run_id,
    integration_id: doc.integration_id,
    external_id: doc.source_record_id,
    talent_id: doc.talent_id,
    status: doc.status,
    content_hash: doc.content_hash,
    error_code: doc.error_code,
    error_message: doc.error_message,
    recorded_at: doc.recorded_at,
  });
}

function toPublicRestSyncItem(doc: SyncItemDoc): RestSyncItemPublicResult {
  const isLegacyEvidence =
    doc.page_number == null && doc.safe_record_id == null && doc.attempt == null;
  const publicItem = {
    item_id: doc.item_id,
    run_id: doc.sync_run_id,
    integration_id: doc.integration_id,
    talent_id: doc.talent_id,
    page_number: doc.page_number ?? null,
    safe_record_id: doc.safe_record_id ?? null,
    attempt: doc.attempt ?? null,
    status: doc.status,
    content_hash: doc.content_hash,
    error_code: doc.error_code,
    error_message: doc.error_message,
    recorded_at: doc.recorded_at,
  };

  return RestSyncItemPublicResultSchema.parse(
    isLegacyEvidence
      ? RestSyncItemLegacyPublicSchema.parse(publicItem)
      : RestSyncItemPublicSchema.parse(publicItem),
  );
}

function toPublicExternalIdentity(doc: ExternalIdentityDoc): ExternalIdentityPublic {
  return ExternalIdentityPublicSchema.parse({
    identity_id: doc.identity_id,
    talent_id: doc.talent_id,
    integration_id: doc.source_id,
    source_type: doc.source_type,
    external_id: doc.source_talent_id,
    content_hash: doc.content_hash,
    created_at: doc.created_at,
    updated_at: doc.updated_at,
  });
}

function toPublicWebhookEvent(doc: WebhookEventDoc): WebhookEventPublic {
  return WebhookEventPublicSchema.parse({
    webhook_event_id: doc.webhook_event_id,
    integration_id: doc.integration_id,
    event_id: doc.event_id,
    event_type: doc.event_type,
    status: doc.status,
    payload_hash: doc.payload_hash,
    summary: doc.summary,
    received_at: doc.received_at,
  });
}

export async function listIntegrations(ctx: RequestContext): Promise<IntegrationPublic[]> {
  if (isMemoryStubMode()) {
    return ecosystemStore.integrations
      .filter((item) => getStubIntegrationOwner(item.integration_id) === ctx.company_id)
      .map((item) => IntegrationPublicSchema.parse(item));
  }

  const db = await getMongoDb();
  const docs = await db
    .collection<IntegrationDoc>('integrations')
    .find({ company_id: ctx.company_id }, { projection: { _id: 0 } })
    .sort({ updated_at: -1, integration_id: 1 })
    .toArray();

  return docs.map(toPublicIntegration);
}

export async function getIntegration(
  ctx: RequestContext,
  integrationId: string,
): Promise<IntegrationPublic> {
  if (isMemoryStubMode()) {
    const item = ecosystemStore.integrations.find(
      (entry) =>
        entry.integration_id === integrationId &&
        getStubIntegrationOwner(entry.integration_id) === ctx.company_id,
    );
    if (!item) {
      throw new IntegrationNotFoundError(integrationId);
    }
    return IntegrationPublicSchema.parse(item);
  }

  const db = await getMongoDb();
  const doc = await db
    .collection<IntegrationDoc>('integrations')
    .findOne(
      { company_id: ctx.company_id, integration_id: integrationId },
      { projection: { _id: 0 } },
    );

  if (!doc) {
    throw new IntegrationNotFoundError(integrationId);
  }

  return toPublicIntegration(doc);
}

export async function createIntegration(
  ctx: RequestContext,
  input: IntegrationCreateInput,
): Promise<IntegrationPublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  const parsed = IntegrationCreateInputSchema.parse(input);
  const now = new Date();
  const nowIso = now.toISOString();
  const nextSyncAt = new Date(now.getTime() + DAY_MS).toISOString();
  const restState =
    parsed.source_type === 'rest'
      ? {
          rest_config: null,
          rest_checkpoint_v1: null,
          rest_preview: null,
          rest_operation_epoch: 0,
          rest_active_operation: null,
          rest_rate_window: null,
          rest_readiness: { ...REST_LOCAL_READINESS },
        }
      : undefined;

  const doc: IntegrationDoc = {
    integration_id: makeId('INT'),
    company_id: ctx.company_id,
    display_name: parsed.display_name,
    source_type: parsed.source_type,
    status: 'connected',
    last_sync_at: null,
    next_sync_at: restState ? null : nextSyncAt,
    imported: 0,
    created: 0,
    updated: 0,
    ignored: 0,
    errors: 0,
    created_by: ctx.recruiter_id,
    created_at: nowIso,
    updated_at: nowIso,
    ...(restState ?? {}),
  };

  if (isMemoryStubMode()) {
    return withTransaction(async (session) => {
      const publicItem = toPublicIntegration(doc);
      stubIntegrationOwners.set(doc.integration_id, ctx.company_id);
      ecosystemStore.integrations.unshift({ ...publicItem, ...(restState ?? {}) });
      await recordAuditEvent(
        {
          ctx,
          action: 'integration.created',
          entity_type: 'integration',
          entity_id: doc.integration_id,
          outcome: 'success',
          source: 'api',
          metadata: {
            display_name: doc.display_name,
            source_type: doc.source_type,
          },
        },
        { session, critical: true },
      );
      return publicItem;
    });
  }

  return withTransaction(async (session) => {
    const db = await getMongoDb();
    try {
      await db.collection<IntegrationDoc>('integrations').insertOne(doc, { session });
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new IntegrationConflictError(`Integração ${doc.integration_id} já existe.`);
      }
      throw error;
    }

    await recordAuditEvent(
      {
        ctx,
        action: 'integration.created',
        entity_type: 'integration',
        entity_id: doc.integration_id,
        outcome: 'success',
        source: 'api',
        metadata: {
          display_name: doc.display_name,
          source_type: doc.source_type,
        },
      },
      { session, critical: true },
    );

    return toPublicIntegration(doc);
  });
}

export async function pauseIntegration(
  ctx: RequestContext,
  integrationId: string,
): Promise<IntegrationPublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  const nowIso = new Date().toISOString();

  if (isMemoryStubMode()) {
    return withTransaction(async (session) => {
      const item = ecosystemStore.integrations.find(
        (entry) =>
          entry.integration_id === integrationId &&
          getStubIntegrationOwner(entry.integration_id) === ctx.company_id,
      );
      if (!item) {
        throw new IntegrationNotFoundError(integrationId);
      }
      const previousStatus = item.status;
      item.status = 'paused';
      await recordAuditEvent(
        {
          ctx,
          action: 'integration.paused',
          entity_type: 'integration',
          entity_id: integrationId,
          outcome: 'success',
          source: 'api',
          metadata: {
            from_status: previousStatus,
            to_status: 'paused',
          },
        },
        { session, critical: true },
      );
      return IntegrationPublicSchema.parse(item);
    });
  }

  return withTransaction(async (session) => {
    const db = await getMongoDb();
    const collection = db.collection<IntegrationDoc>('integrations');
    const existing = await collection.findOne(
      { company_id: ctx.company_id, integration_id: integrationId },
      { projection: { _id: 0 }, session },
    );
    if (!existing) {
      throw new IntegrationNotFoundError(integrationId);
    }

    const updated = await collection.findOneAndUpdate(
      { company_id: ctx.company_id, integration_id: integrationId },
      { $set: { status: 'paused', updated_at: nowIso } },
      { returnDocument: 'after', projection: { _id: 0 }, session },
    );
    if (!updated) {
      throw new IntegrationNotFoundError(integrationId);
    }

    await recordAuditEvent(
      {
        ctx,
        action: 'integration.paused',
        entity_type: 'integration',
        entity_id: integrationId,
        outcome: 'success',
        source: 'api',
        metadata: {
          from_status: existing.status,
          to_status: 'paused',
        },
      },
      { session, critical: true },
    );

    return toPublicIntegration(updated);
  });
}

export async function resumeIntegration(
  ctx: RequestContext,
  integrationId: string,
): Promise<IntegrationPublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  const now = new Date();
  const nowIso = now.toISOString();

  if (isMemoryStubMode()) {
    return withTransaction(async (session) => {
      const item = ecosystemStore.integrations.find(
        (entry) =>
          entry.integration_id === integrationId &&
          getStubIntegrationOwner(entry.integration_id) === ctx.company_id,
      );
      if (!item) {
        throw new IntegrationNotFoundError(integrationId);
      }
      if (
        item.source_type === 'rest' &&
        item.rest_active_operation &&
        new Date(item.rest_active_operation.expires_at).getTime() > now.getTime()
      ) {
        throw new IntegrationConflictError(
          `A integração ${integrationId} possui uma operação REST ativa.`,
        );
      }

      const previousStatus = item.status;
      item.status = 'connected';
      await recordAuditEvent(
        {
          ctx,
          action: 'integration.resumed',
          entity_type: 'integration',
          entity_id: integrationId,
          outcome: 'success',
          source: 'api',
          metadata: {
            from_status: previousStatus,
            to_status: 'connected',
          },
        },
        { session, critical: true },
      );
      return IntegrationPublicSchema.parse(item);
    });
  }

  return withTransaction(async (session) => {
    const db = await getMongoDb();
    const collection = db.collection<IntegrationDoc>('integrations');
    const existing = await collection.findOne(
      { company_id: ctx.company_id, integration_id: integrationId },
      { projection: { _id: 0 }, session },
    );
    if (!existing) {
      throw new IntegrationNotFoundError(integrationId);
    }
    if (
      existing.source_type === 'rest' &&
      existing.rest_active_operation &&
      new Date(existing.rest_active_operation.expires_at).getTime() > now.getTime()
    ) {
      throw new IntegrationConflictError(
        `A integração ${integrationId} possui uma operação REST ativa.`,
      );
    }

    const updated = await collection.findOneAndUpdate(
      { company_id: ctx.company_id, integration_id: integrationId },
      { $set: { status: 'connected', updated_at: nowIso } },
      { returnDocument: 'after', projection: { _id: 0 }, session },
    );
    if (!updated) {
      throw new IntegrationNotFoundError(integrationId);
    }

    await recordAuditEvent(
      {
        ctx,
        action: 'integration.resumed',
        entity_type: 'integration',
        entity_id: integrationId,
        outcome: 'success',
        source: 'api',
        metadata: {
          from_status: existing.status,
          to_status: 'connected',
        },
      },
      { session, critical: true },
    );

    return toPublicIntegration(updated);
  });
}

export async function triggerIntegrationSync(
  ctx: RequestContext,
  integrationId: string,
): Promise<SyncRunPublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  const now = new Date();
  const nowIso = now.toISOString();
  const nextSyncAt = new Date(now.getTime() + DAY_MS).toISOString();

  const runDoc: SyncRunDoc = {
    sync_run_id: makeId('RUN'),
    company_id: ctx.company_id,
    integration_id: integrationId,
    status: 'completed',
    run_kind: 'sync',
    cursor_before: null,
    cursor_after: null,
    received: 0,
    created: 0,
    updated: 0,
    ignored: 0,
    duplicates: 0,
    completed_pages: 0,
    attempt_count: 0,
    deleted: 0,
    reactivated: 0,
    errors: 0,
    error_class: null,
    terminal_reason: null,
    pages: [],
    triggered_by: ctx.recruiter_id,
    started_at: nowIso,
    finished_at: nowIso,
  };

  if (isMemoryStubMode()) {
    return withTransaction(async (session) => {
      const item = ecosystemStore.integrations.find(
        (entry) =>
          entry.integration_id === integrationId &&
          getStubIntegrationOwner(entry.integration_id) === ctx.company_id,
      );
      if (!item) {
        throw new IntegrationNotFoundError(integrationId);
      }
      if (item.source_type !== 'csv') {
        throw new IntegrationValidationError(
          'Sincronização real ainda não implementada para o tipo de origem.',
        );
      }

      ecosystemStore.syncRuns.unshift({ ...runDoc });
      item.last_sync_at = nowIso;
      item.next_sync_at = nextSyncAt;

      await recordAuditEvent(
        {
          ctx,
          action: 'integration.synced',
          entity_type: 'integration',
          entity_id: integrationId,
          outcome: 'success',
          source: 'api',
          metadata: {
            run_id: runDoc.sync_run_id,
            status: runDoc.status,
            received: runDoc.received,
            created: runDoc.created,
            updated: runDoc.updated,
            ignored: runDoc.ignored,
            duplicates: runDoc.duplicates,
            errors: runDoc.errors,
          },
        },
        { session, critical: true },
      );

      return toPublicSyncRun(runDoc);
    });
  }

  return withTransaction(async (session) => {
    const db = await getMongoDb();
    const integrationsCol = db.collection<IntegrationDoc>('integrations');
    const existing = await integrationsCol.findOne(
      { company_id: ctx.company_id, integration_id: integrationId },
      { projection: { _id: 0 }, session },
    );
    if (!existing) {
      throw new IntegrationNotFoundError(integrationId);
    }
    if (existing.source_type !== 'csv') {
      throw new IntegrationValidationError(
        'Sincronização real ainda não implementada para o tipo de origem.',
      );
    }

    await db.collection<SyncRunDoc>('integration_sync_runs').insertOne(runDoc, { session });
    await integrationsCol.updateOne(
      { company_id: ctx.company_id, integration_id: integrationId },
      {
        $set: {
          last_sync_at: nowIso,
          next_sync_at: nextSyncAt,
          updated_at: nowIso,
        },
      },
      { session },
    );

    await recordAuditEvent(
      {
        ctx,
        action: 'integration.synced',
        entity_type: 'integration',
        entity_id: integrationId,
        outcome: 'success',
        source: 'api',
        metadata: {
          run_id: runDoc.sync_run_id,
          status: runDoc.status,
          received: runDoc.received,
          created: runDoc.created,
          updated: runDoc.updated,
          ignored: runDoc.ignored,
          duplicates: runDoc.duplicates,
          errors: runDoc.errors,
        },
      },
      { session, critical: true },
    );

    return toPublicSyncRun(runDoc);
  });
}

export async function listSyncRuns(
  ctx: RequestContext,
  integrationId: string,
  limit = 50,
): Promise<Array<SyncRunPublic | RestSyncRunPublic>> {
  const integration = await getIntegration(ctx, integrationId);
  const boundedLimit = Math.min(200, Math.max(1, Math.floor(limit)));
  const toPublicRun =
    integration.source_type === 'rest' ? toPublicRestSyncRun : toPublicSyncRun;

  if (isMemoryStubMode()) {
    return ecosystemStore.syncRuns
      .filter(
        (entry) =>
          entry.company_id === ctx.company_id && entry.integration_id === integrationId,
      )
      .sort((a, b) => String(b.started_at ?? '').localeCompare(String(a.started_at ?? '')))
      .slice(0, boundedLimit)
      .map((entry) => toPublicRun(entry as unknown as SyncRunDoc));
  }

  const db = await getMongoDb();
  const docs = await db
    .collection<SyncRunDoc>('integration_sync_runs')
    .find(
      { company_id: ctx.company_id, integration_id: integrationId },
      { projection: { _id: 0 } },
    )
    .sort({ started_at: -1 })
    .limit(boundedLimit)
    .toArray();

  return docs.map(toPublicRun);
}

export async function registerExternalIdentity(
  ctx: RequestContext,
  input: ExternalIdentityInput,
  options?: { session?: ClientSession },
): Promise<ExternalIdentityPublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  const parsed = ExternalIdentityInputSchema.parse(input);
  const nowIso = new Date().toISOString();

  const doc: ExternalIdentityDoc = {
    identity_id: makeId('EXT'),
    company_id: ctx.company_id,
    talent_id: parsed.talent_id,
    source_id: parsed.integration_id,
    source_type: parsed.source_type,
    source_talent_id: parsed.external_id,
    content_hash: parsed.content_hash ?? null,
    source_state: 'active',
    source_updated_at: null,
    inactive_at: null,
    inactive_reason: null,
    reactivated_at: null,
    retention_review_due_at: null,
    policy_version: REST_D7_POLICY_VERSION,
    created_at: nowIso,
    updated_at: nowIso,
  };

  if (isMemoryStubMode()) {
    const duplicate = ecosystemStore.externalIdentities.some(
      (entry) =>
        entry.company_id === ctx.company_id &&
        entry.source_id === doc.source_id &&
        entry.source_talent_id === doc.source_talent_id,
    );
    if (duplicate) {
      throw new IntegrationConflictError(
        `Identidade externa duplicada para integração ${parsed.integration_id} e external_id ${parsed.external_id}.`,
      );
    }
    ecosystemStore.externalIdentities.push({ ...doc });
    return toPublicExternalIdentity(doc);
  }

  const db = await getMongoDb();
  try {
    await db
      .collection<ExternalIdentityDoc>('talent_external_identities')
      .insertOne(doc, { session: options?.session });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new IntegrationConflictError(
        `Identidade externa duplicada para integração ${parsed.integration_id} e external_id ${parsed.external_id}.`,
      );
    }
    throw error;
  }

  return toPublicExternalIdentity(doc);
}

export async function recordSyncItem(
  ctx: RequestContext,
  input: SyncItemInput,
  options?: { session?: ClientSession },
): Promise<SyncItemPublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  const parsed = SyncItemInputSchema.parse(input);
  const integration = await getIntegration(ctx, parsed.integration_id);
  if (integration.source_type !== 'csv') {
    throw new IntegrationValidationError(
      'Registro de itens pelo caminho CSV é permitido apenas para integrações CSV.',
    );
  }

  if (scanCellForPii(parsed.external_id).length > 0) {
    throw new IntegrationValidationError('external_id não pode conter PII.');
  }

  let sanitizedErrorMessage: string | null = null;
  if (parsed.error_message) {
    const redacted = redactString(parsed.error_message, { redactPii: true });
    const extendedPii = scanCellForPii(redacted);
    sanitizedErrorMessage = (
      extendedPii.length > 0
        ? `Conteúdo sanitizado (${extendedPii.join(', ')})`
        : redacted
    ).slice(0, 240);
  }
  const nowIso = new Date().toISOString();

  const doc: SyncItemDoc = {
    item_id: makeId('SITEM'),
    company_id: ctx.company_id,
    sync_run_id: parsed.run_id,
    integration_id: parsed.integration_id,
    source_record_id: parsed.external_id,
    talent_id: parsed.talent_id ?? null,
    page_number: null,
    safe_record_id: null,
    attempt: null,
    status: parsed.status,
    content_hash: parsed.content_hash ?? null,
    error_code: parsed.error_code ?? null,
    error_message: sanitizedErrorMessage,
    recorded_at: nowIso,
  };

  if (isMemoryStubMode()) {
    const duplicate = ecosystemStore.syncItems.some(
      (entry) =>
        entry.company_id === ctx.company_id &&
        entry.sync_run_id === doc.sync_run_id &&
        entry.source_record_id === doc.source_record_id,
    );
    if (duplicate) {
      throw new IntegrationConflictError(
        `Item de sincronização duplicado para execução ${parsed.run_id} e external_id ${parsed.external_id}.`,
      );
    }
    ecosystemStore.syncItems.push({ ...doc });
    return toPublicSyncItem(doc);
  }

  const db = await getMongoDb();
  try {
    await db
      .collection<SyncItemDoc>('integration_sync_items')
      .insertOne(doc, { session: options?.session });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new IntegrationConflictError(
        `Item de sincronização duplicado para execução ${parsed.run_id} e external_id ${parsed.external_id}.`,
      );
    }
    throw error;
  }

  return toPublicSyncItem(doc);
}

export async function recordWebhookEvent(
  ctx: RequestContext,
  input: WebhookEventInput,
  options?: { session?: ClientSession },
): Promise<WebhookEventPublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  const parsed = WebhookEventInputSchema.parse(input);
  const nowIso = new Date().toISOString();
  const redactedSummary = parsed.summary
    ? (redactValue(parsed.summary, { redactPii: true }) as Record<string, unknown>)
    : {};

  const doc: WebhookEventDoc = {
    webhook_event_id: makeId('WHK'),
    company_id: ctx.company_id,
    integration_id: parsed.integration_id,
    event_id: parsed.event_id,
    event_type: parsed.event_type,
    status: parsed.status,
    payload_hash: parsed.payload_hash ?? null,
    summary: redactedSummary,
    received_at: nowIso,
  };

  if (isMemoryStubMode()) {
    const duplicate = ecosystemStore.webhookEvents.some(
      (entry) =>
        entry.company_id === ctx.company_id &&
        entry.integration_id === doc.integration_id &&
        entry.event_id === doc.event_id,
    );
    if (duplicate) {
      throw new IntegrationConflictError(
        `Evento de webhook duplicado para integração ${parsed.integration_id} e event_id ${parsed.event_id}.`,
      );
    }
    ecosystemStore.webhookEvents.push({ ...doc });
    return toPublicWebhookEvent(doc);
  }

  const db = await getMongoDb();
  try {
    await db
      .collection<WebhookEventDoc>('webhook_events')
      .insertOne(doc, { session: options?.session });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new IntegrationConflictError(
        `Evento de webhook duplicado para integração ${parsed.integration_id} e event_id ${parsed.event_id}.`,
      );
    }
    throw error;
  }

  return toPublicWebhookEvent(doc);
}

export async function saveFieldMapping(
  ctx: RequestContext,
  integrationId: string,
  mappings: FieldMappingInput,
): Promise<FieldMappingPublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  const parsed = FieldMappingInputSchema.parse(mappings);
  const seenSources = new Set<string>();
  const seenTargets = new Set<string>();

  for (const entry of parsed) {
    if (DANGEROUS_PROTO_KEYS.has(entry.source_field.toLowerCase())) {
      throw new IntegrationValidationError(
        `Campo de origem reservado/proibido no mapeamento: ${entry.source_field}.`,
      );
    }

    const blockCheck = classifyHeaderBlock(entry.source_field);
    if (blockCheck.blocked) {
      throw new IntegrationValidationError(
        `Campo de origem bloqueado (${blockCheck.reason ?? 'forbidden_header'}): ${entry.source_field}.`,
      );
    }

    if (seenSources.has(entry.source_field)) {
      throw new IntegrationConflictError(
        `Campo de origem duplicado no mapeamento: ${entry.source_field}.`,
      );
    }
    seenSources.add(entry.source_field);

    if (seenTargets.has(entry.target_field)) {
      throw new IntegrationConflictError(
        `Campo de destino duplicado no mapeamento: ${entry.target_field}.`,
      );
    }
    seenTargets.add(entry.target_field);
  }

  const sortedMappings = [...parsed].sort((a, b) =>
    a.source_field.localeCompare(b.source_field, 'en'),
  );
  const nowIso = new Date().toISOString();
  const docs: FieldMappingDoc[] = sortedMappings.map((entry) => ({
    company_id: ctx.company_id,
    integration_id: integrationId,
    source_field: entry.source_field,
    target_field: entry.target_field,
    transform: entry.transform,
    required: entry.required,
    updated_at: nowIso,
  }));

  if (isMemoryStubMode()) {
    return withTransaction(async (session) => {
      const integration = ecosystemStore.integrations.find(
        (entry) =>
          entry.integration_id === integrationId &&
          getStubIntegrationOwner(entry.integration_id) === ctx.company_id,
      );
      if (!integration) {
        throw new IntegrationNotFoundError(integrationId);
      }

      for (let i = ecosystemStore.fieldMappings.length - 1; i >= 0; i -= 1) {
        const entry = ecosystemStore.fieldMappings[i];
        if (
          entry?.company_id === ctx.company_id &&
          entry?.integration_id === integrationId
        ) {
          ecosystemStore.fieldMappings.splice(i, 1);
        }
      }
      for (const doc of docs) {
        ecosystemStore.fieldMappings.push({ ...doc });
      }
      if (integration.source_type === 'rest') {
        Object.assign(integration, {
          rest_preview: null,
          updated_at: nowIso,
        });
      }

      await recordAuditEvent(
        {
          ctx,
          action: 'integration.field_mappings_updated',
          entity_type: 'integration',
          entity_id: integrationId,
          outcome: 'success',
          source: 'api',
          metadata: { mapping_count: docs.length },
        },
        { session, critical: true },
      );

      return FieldMappingPublicSchema.parse({
        integration_id: integrationId,
        mappings: sortedMappings,
        updated_at: nowIso,
      });
    });
  }

  return withTransaction(async (session) => {
    const db = await getMongoDb();
    const exists = await db
      .collection<IntegrationDoc>('integrations')
      .findOne(
        { company_id: ctx.company_id, integration_id: integrationId },
        { projection: { _id: 0, integration_id: 1, source_type: 1 }, session },
      );
    if (!exists) {
      throw new IntegrationNotFoundError(integrationId);
    }

    const col = db.collection<FieldMappingDoc>('integration_field_mappings');
    await col.deleteMany(
      { company_id: ctx.company_id, integration_id: integrationId },
      { session },
    );
    if (docs.length > 0) {
      try {
        await col.insertMany(docs, { session });
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          throw new IntegrationConflictError(
            `Conflito ao salvar mapeamento de campos para ${integrationId}.`,
          );
        }
        throw error;
      }
    }

    if (exists.source_type === 'rest') {
      await db.collection<IntegrationDoc>('integrations').updateOne(
        {
          company_id: ctx.company_id,
          integration_id: integrationId,
          source_type: 'rest',
        },
        { $set: { rest_preview: null, updated_at: nowIso } },
        { session },
      );
    }

    await recordAuditEvent(
      {
        ctx,
        action: 'integration.field_mappings_updated',
        entity_type: 'integration',
        entity_id: integrationId,
        outcome: 'success',
        source: 'api',
        metadata: { mapping_count: docs.length },
      },
      { session, critical: true },
    );

    return FieldMappingPublicSchema.parse({
      integration_id: integrationId,
      mappings: sortedMappings,
      updated_at: nowIso,
    });
  });
}

export async function getFieldMappings(
  ctx: RequestContext,
  integrationId: string,
): Promise<FieldMappingPublic> {
  await getIntegration(ctx, integrationId);

  if (isMemoryStubMode()) {
    const docs = ecosystemStore.fieldMappings
      .filter(
        (entry) =>
          entry.company_id === ctx.company_id && entry.integration_id === integrationId,
      )
      .map((entry) => entry as unknown as FieldMappingDoc)
      .sort((a, b) => a.source_field.localeCompare(b.source_field, 'en'));

    const updatedAt = docs.reduce(
      (latest, doc) => (doc.updated_at > latest ? doc.updated_at : latest),
      '',
    );

    return FieldMappingPublicSchema.parse({
      integration_id: integrationId,
      mappings: docs.map((doc) => ({
        source_field: doc.source_field,
        target_field: doc.target_field,
        transform: doc.transform,
        required: doc.required,
      })),
      updated_at: updatedAt || new Date().toISOString(),
    });
  }

  const db = await getMongoDb();
  const docs = await db
    .collection<FieldMappingDoc>('integration_field_mappings')
    .find(
      { company_id: ctx.company_id, integration_id: integrationId },
      { projection: { _id: 0 } },
    )
    .sort({ source_field: 1 })
    .toArray();

  const updatedAt = docs.reduce(
    (latest, doc) => (doc.updated_at > latest ? doc.updated_at : latest),
    '',
  );

  return FieldMappingPublicSchema.parse({
    integration_id: integrationId,
    mappings: docs.map((doc) => ({
      source_field: doc.source_field,
      target_field: doc.target_field,
      transform: doc.transform,
      required: doc.required,
    })),
    updated_at: updatedAt || new Date().toISOString(),
  });
}

export async function findExternalIdentitiesBySourceIds(
  ctx: RequestContext,
  integrationId: string,
  externalIds: readonly string[],
  options?: { session?: ClientSession },
): Promise<Map<string, ExternalIdentityPublic>> {
  const uniqueIds = Array.from(new Set(externalIds.filter((id) => id.length > 0)));
  const result = new Map<string, ExternalIdentityPublic>();
  if (uniqueIds.length === 0) {
    return result;
  }

  if (isMemoryStubMode()) {
    const idSet = new Set(uniqueIds);
    for (const entry of ecosystemStore.externalIdentities) {
      if (
        entry.company_id === ctx.company_id &&
        entry.source_id === integrationId &&
        typeof entry.source_talent_id === 'string' &&
        idSet.has(entry.source_talent_id)
      ) {
        const pub = toPublicExternalIdentity(entry as unknown as ExternalIdentityDoc);
        result.set(pub.external_id, pub);
      }
    }
    return result;
  }

  const db = await getMongoDb();
  const docs = await db
    .collection<ExternalIdentityDoc>('talent_external_identities')
    .find(
      {
        company_id: ctx.company_id,
        source_id: integrationId,
        source_talent_id: { $in: uniqueIds },
      },
      { projection: { _id: 0 }, session: options?.session },
    )
    .toArray();

  for (const doc of docs) {
    const pub = toPublicExternalIdentity(doc);
    result.set(pub.external_id, pub);
  }
  return result;
}

export async function updateExternalIdentityHash(
  ctx: RequestContext,
  integrationId: string,
  externalId: string,
  contentHash: string,
  options?: { session?: ClientSession },
): Promise<void> {
  const nowIso = new Date().toISOString();

  if (isMemoryStubMode()) {
    const entry = ecosystemStore.externalIdentities.find(
      (item) =>
        item.company_id === ctx.company_id &&
        item.source_id === integrationId &&
        item.source_talent_id === externalId,
    );
    if (entry) {
      entry.content_hash = contentHash;
      entry.updated_at = nowIso;
    }
    return;
  }

  const db = await getMongoDb();
  await db.collection<ExternalIdentityDoc>('talent_external_identities').updateOne(
    {
      company_id: ctx.company_id,
      source_id: integrationId,
      source_talent_id: externalId,
    },
    { $set: { content_hash: contentHash, updated_at: nowIso } },
    { session: options?.session },
  );
}

export async function getSyncRunWithItems(
  ctx: RequestContext,
  integrationId: string,
  runId: string,
  options?: { limit?: number },
): Promise<{
  run: SyncRunPublic | RestSyncRunPublic;
  items: Array<SyncItemPublic | RestSyncItemPublicResult>;
}> {
  const integration = await getIntegration(ctx, integrationId);
  const boundedLimit = Math.min(500, Math.max(1, Math.floor(options?.limit ?? 100)));
  const toPublicRun =
    integration.source_type === 'rest' ? toPublicRestSyncRun : toPublicSyncRun;
  const toPublicItem =
    integration.source_type === 'rest' ? toPublicRestSyncItem : toPublicSyncItem;

  if (isMemoryStubMode()) {
    const runDoc = ecosystemStore.syncRuns.find(
      (entry) =>
        entry.company_id === ctx.company_id &&
        entry.integration_id === integrationId &&
        entry.sync_run_id === runId,
    );
    if (!runDoc) {
      throw new IntegrationNotFoundError(`${integrationId}/runs/${runId}`);
    }

    const items = ecosystemStore.syncItems
      .filter(
        (entry) =>
          entry.company_id === ctx.company_id &&
          entry.integration_id === integrationId &&
          entry.sync_run_id === runId,
      )
      .slice(0, boundedLimit)
      .map((entry) => toPublicItem(entry as unknown as SyncItemDoc));

    return {
      run: toPublicRun(runDoc as unknown as SyncRunDoc),
      items,
    };
  }

  const db = await getMongoDb();
  const runDoc = await db
    .collection<SyncRunDoc>('integration_sync_runs')
    .findOne(
      {
        company_id: ctx.company_id,
        integration_id: integrationId,
        sync_run_id: runId,
      },
      { projection: { _id: 0 } },
    );

  if (!runDoc) {
    throw new IntegrationNotFoundError(`${integrationId}/runs/${runId}`);
  }

  const itemDocs = await db
    .collection<SyncItemDoc>('integration_sync_items')
    .find(
      {
        company_id: ctx.company_id,
        integration_id: integrationId,
        sync_run_id: runId,
      },
      { projection: { _id: 0 } },
    )
    .sort({ recorded_at: 1, item_id: 1 })
    .limit(boundedLimit)
    .toArray();

  return {
    run: toPublicRun(runDoc),
    items: itemDocs.map((doc) => toPublicItem(doc)),
  };
}
