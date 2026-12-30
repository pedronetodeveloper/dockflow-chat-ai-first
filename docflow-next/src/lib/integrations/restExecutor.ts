import { createHash, randomUUID } from 'node:crypto';
import type { ClientSession, Filter } from 'mongodb';
import { ZodError } from 'zod';
import { assertRole, type RequestContext } from '@/lib/auth/context';
import { getMongoDb, isMemoryStubMode } from '@/lib/db/mongo';
import { withTransaction } from '@/lib/db/transactions';
import { ecosystemStore } from '@/lib/ecosystemStore';
import {
  FieldMappingEntrySchema,
  getFieldMappings,
  getIntegration,
  IntegrationConflictError,
  IntegrationNotFoundError,
  IntegrationValidationError,
  RestSyncRunPublicSchema,
  type FieldMappingEntry,
  type IntegrationPublic,
  type RestSyncRunPublic,
} from '@/lib/integrations';
import {
  RestClientError,
  type RestPageResult,
} from '@/lib/integrations/restClient';
import {
  evaluateRestRecords,
  type RestEvaluatedRecord,
  type RestRecordsEvaluationResult,
} from '@/lib/integrations/restEvaluator';
import {
  acquireRestOperation,
  releaseRestOperation,
  requestRestOperationPage,
  RestOperationBlockedError,
  RestOperationConflictError,
  RestOperationRateLimitError,
  type RestOperationHandle,
} from '@/lib/integrations/restOperations';
import {
  computeRestMappingHash,
  loadRestExistingIdentities,
  validateRestConfirmedPreviewForPage,
} from '@/lib/integrations/restPreview';
import {
  REST_D7_POLICY_VERSION,
  REST_LIMITS,
  REST_REVIEW_DAYS,
  RestCheckpointV1Schema,
  RestOperationLeaseSchema,
  RestPageEvidenceSchema,
  RestPreviewBindingSchema,
  RestPublicRunFieldsSchema,
  RestRunFieldsSchema,
  RestStoredConfigSchema,
  type RestCheckpointV1,
  type RestErrorClass,
  type RestExternalIdentityFields,
  type RestPageEvidence,
  type RestPreviewBinding,
  type RestRunFields,
  type RestStoredConfig,
  type RestSyncItemStatus,
} from '@/lib/integrations/restSchemas';
import { computeRestConfigHash } from '@/lib/integrations/restService';
import {
  RestTransportBlockedError,
  RestTransportTimeoutError,
  RestTransportError,
  type RestTransport,
} from '@/lib/integrations/restTransport';
import { recordAuditEvent } from '@/lib/security/audit';
import { safeLog } from '@/lib/security/redact';
import {
  allocateTalentIdRange,
  registerStubTalentCompany,
} from '@/lib/talents';

interface RestIntegrationDoc extends IntegrationPublic {
  company_id: string;
  updated_at: string;
  rest_config?: RestStoredConfig | null;
  rest_checkpoint_v1?: RestCheckpointV1 | null;
  rest_preview?: RestPreviewBinding | null;
  rest_operation_epoch?: number;
  rest_active_operation?: unknown;
}

type MemoryRestIntegration = (typeof ecosystemStore.integrations)[number];
type RestIntegrationRecord = MemoryRestIntegration | RestIntegrationDoc;

interface RestFieldMappingDoc {
  company_id: string;
  integration_id: string;
  source_field: string;
  target_field: FieldMappingEntry['target_field'];
  transform?: FieldMappingEntry['transform'];
  required: boolean;
  updated_at: string;
}

interface TalentDoc {
  company_id: string;
  talent_id: string;
  display_name: string;
  role: string;
  seniority: 'junior' | 'pleno' | 'senior' | 'staff';
  skills: string[];
  domains: string[];
  summary: string;
  availability: string;
  location: string;
  shortlisted: boolean;
  match_ats: number;
  source_updated_at?: string;
  sync_status?: 'synced' | 'new' | 'review';
  updated_at?: string;
}

interface RestExternalIdentityDoc extends RestExternalIdentityFields {
  identity_id: string;
  company_id: string;
  talent_id: string;
  source_id: string;
  source_type: 'rest';
  source_talent_id: string;
  content_hash: string | null;
  created_at: string;
  updated_at: string;
}

interface RestSyncRunDoc extends RestRunFields {
  sync_run_id: string;
  company_id: string;
  integration_id: string;
  rest_evidence_status: 'verified';
  triggered_by: string;
  started_at: string;
  finished_at: string | null;
  terminal_audit_pending?: boolean;
}

interface RestSyncItemDoc {
  item_id: string;
  company_id: string;
  sync_run_id: string;
  integration_id: string;
  source_record_id: string;
  talent_id: string | null;
  page_number: number;
  safe_record_id: string;
  attempt: number;
  status: RestSyncItemStatus;
  content_hash: string | null;
  error_code: string | null;
  error_message: string | null;
  recorded_at: string;
}

interface StartRestRunInput {
  operation: RestOperationHandle;
  configHash: string;
  mappingHash: string;
}

interface PageCommitInput {
  operation: RestOperationHandle;
  runId: string;
  integrationId: string;
  configHash: string;
  mappingHash: string;
  mappings: readonly FieldMappingEntry[];
  cursorBefore: string | null;
  updatedAtBefore: string | undefined;
  checkpointBefore: RestCheckpointV1 | null;
  page: RestPageResult;
  evaluation: RestRecordsEvaluationResult;
  pageNumber: number;
  pageStartedAt: Date;
}

interface LoadedRecordSet {
  record: RestIntegrationRecord;
  config: RestStoredConfig;
  configHash: string;
}

const DAY_MS = 86_400_000;

function makeId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
}

function fingerprintCursor(cursor: string | null): string | null {
  return cursor === null
    ? null
    : createHash('sha256').update(cursor, 'utf8').digest('hex');
}

function stableSafeRecordId(parts: readonly (string | number)[]): string {
  return createHash('sha256')
    .update(parts.map(String).join(':'), 'utf8')
    .digest('base64url');
}

function fixedErrorMessage(record: RestEvaluatedRecord): string | null {
  if (record.action === 'invalid' || record.action === 'pii_blocked') {
    return record.action === 'pii_blocked'
      ? 'The record was blocked by the privacy guard.'
      : 'The record did not pass validation.';
  }
  return null;
}

function fixedErrorCode(record: RestEvaluatedRecord): string | null {
  if (record.action !== 'invalid' && record.action !== 'pii_blocked') {
    return null;
  }
  return record.reason_code ?? 'row_error';
}

function itemStatus(action: RestEvaluatedRecord['action']): RestSyncItemStatus {
  switch (action) {
    case 'create':
      return 'created';
    case 'update':
      return 'updated';
    case 'ignored':
      return 'ignored';
    case 'duplicate':
      return 'duplicate';
    case 'invalid':
    case 'pii_blocked':
      return 'error';
    case 'deleted':
      return 'deleted';
    case 'reactivated':
      return 'reactivated';
  }
}

export class RestSyncExecutionError extends Error {
  readonly statusCode: 502 | 409 | 504 | 422 | 429;
  readonly code: string;
  readonly run_id: string | null;

  constructor(
    statusCode: 502 | 409 | 504 | 422 | 429,
    code: string,
    runId: string | null,
    cause?: unknown,
  ) {
    super('The REST synchronization could not be completed.', { cause });
    this.name = new.target.name;
    this.statusCode = statusCode;
    this.code = code;
    this.run_id = runId;
  }
}

export function isRestSyncExecutionError(error: unknown): error is RestSyncExecutionError {
  return error instanceof RestSyncExecutionError;
}

export function sanitizeRestSyncErrorCode(error: unknown): string {
  if (error instanceof RestSyncExecutionError) return error.code;
  if (error instanceof RestTransportTimeoutError) return 'timeout';
  if (error instanceof RestTransportBlockedError) return 'transport_blocked';
  if (error instanceof RestOperationConflictError) return 'lease_conflict';
  if (error instanceof RestOperationBlockedError) return 'operation_blocked';
  if (error instanceof RestOperationRateLimitError) return 'rate_limit';
  if (error instanceof IntegrationConflictError) return 'configuration_conflict';
  if (error instanceof IntegrationValidationError || error instanceof ZodError) {
    return 'validation';
  }
  if (error instanceof RestClientError) {
    return error.code === 'pagination_contract' ? 'pagination_contract' : 'configuration';
  }
  if (error instanceof RestTransportError) {
    return error.code === 'ssrf' ? 'ssrf' : `transport_${error.code}`;
  }
  return 'internal';
}

function classifyRestSyncError(error: unknown): {
  statusCode: 502 | 409 | 504 | 422 | 429;
  code: string;
  errorClass: RestErrorClass;
  terminalReason: string;
} {
  const code = sanitizeRestSyncErrorCode(error);
  if (code === 'timeout') {
    return { statusCode: 504, code, errorClass: 'timeout', terminalReason: 'timeout' };
  }
  if (
    error instanceof RestOperationConflictError ||
    error instanceof IntegrationConflictError ||
    code === 'lease_conflict'
  ) {
    return {
      statusCode: 409,
      code,
      errorClass: 'lease',
      terminalReason: 'configuration_conflict',
    };
  }
  if (
    error instanceof IntegrationValidationError ||
    error instanceof ZodError ||
    error instanceof RestOperationBlockedError ||
    code === 'configuration' ||
    code === 'validation' ||
    code === 'operation_blocked' ||
    code === 'transport_blocked'
  ) {
    return {
      statusCode: 422,
      code,
      errorClass: code === 'transport_blocked' ? 'safety' : 'validation',
      terminalReason: 'validation_failed',
    };
  }
  if (code === 'pagination_contract') {
    return {
      statusCode: 502,
      code,
      errorClass: 'pagination_contract',
      terminalReason: 'pagination_contract',
    };
  }
  if (code === 'rate_limit') {
    return { statusCode: 429, code, errorClass: 'rate_limit', terminalReason: 'rate_limit' };
  }
  if (code === 'ssrf') {
    return { statusCode: 502, code, errorClass: 'ssrf', terminalReason: 'source_rejected' };
  }
  return {
    statusCode: 502,
    code,
    errorClass: 'transport',
    terminalReason: 'execution_failed',
  };
}

function assertAscendingValidRecords(records: readonly RestEvaluatedRecord[]): void {
  let previous: { updatedAt: string; externalId: string } | null = null;
  for (const record of records) {
    if (
      record.action === 'invalid' ||
      record.action === 'pii_blocked' ||
      record.action === 'duplicate' ||
      record.source_updated_at === null ||
      record.external_id === null
    ) {
      continue;
    }
    const tuple = {
      updatedAt: record.source_updated_at,
      externalId: record.external_id,
    };
    if (
      previous !== null &&
      (tuple.updatedAt < previous.updatedAt ||
        (tuple.updatedAt === previous.updatedAt && tuple.externalId < previous.externalId))
    ) {
      throw new IntegrationValidationError(
        'The REST source records are not in ascending source order.',
      );
    }
    previous = tuple;
  }
}

function compareWatermarkTuples(
  left: NonNullable<RestCheckpointV1['watermark']>,
  right: NonNullable<RestCheckpointV1['watermark']>,
): number {
  if (left.updated_at !== right.updated_at) {
    return left.updated_at < right.updated_at ? -1 : 1;
  }
  if (left.external_id !== right.external_id) {
    return left.external_id < right.external_id ? -1 : 1;
  }
  return 0;
}

function nextWatermark(
  records: readonly RestEvaluatedRecord[],
  fallback: RestCheckpointV1['watermark'],
  allowInclusiveReplay: boolean,
): RestCheckpointV1['watermark'] {
  let watermark = fallback;
  for (const record of records) {
    if (
      record.action === 'invalid' ||
      record.action === 'pii_blocked' ||
      record.action === 'duplicate' ||
      record.source_updated_at === null ||
      record.external_id === null
    ) {
      continue;
    }
    const tuple = {
      updated_at: record.source_updated_at,
      external_id: record.external_id,
    };
    if (watermark === null || compareWatermarkTuples(tuple, watermark) > 0) {
      watermark = tuple;
      continue;
    }
    if (compareWatermarkTuples(tuple, watermark) < 0 && !allowInclusiveReplay) {
      throw new IntegrationValidationError(
        'The REST source records are not in ascending source order.',
      );
    }
  }
  return watermark;
}

function parseCheckpoint(record: RestIntegrationRecord): RestCheckpointV1 | null {
  return record.rest_checkpoint_v1 == null
    ? null
    : RestCheckpointV1Schema.parse(record.rest_checkpoint_v1);
}

function parsePreview(record: RestIntegrationRecord): RestPreviewBinding | null {
  return record.rest_preview == null
    ? null
    : RestPreviewBindingSchema.parse(record.rest_preview);
}

function exactLeaseEquals(active: ReturnType<typeof RestOperationLeaseSchema.parse>, operation: RestOperationHandle): boolean {
  return (
    active.operation_id === operation.operation_id &&
    active.operation_kind === operation.operation_kind &&
    active.lease_epoch === operation.lease_epoch &&
    active.acquired_at === operation.acquired_at &&
    active.expires_at === operation.expires_at
  );
}

function requireExactOperation(
  record: RestIntegrationRecord,
  operation: RestOperationHandle,
  now: Date,
): void {
  const active = record.rest_active_operation == null
    ? null
    : RestOperationLeaseSchema.parse(record.rest_active_operation);
  if (
    record.rest_operation_epoch !== operation.lease_epoch ||
    active === null ||
    !exactLeaseEquals(active, operation) ||
    new Date(active.expires_at).getTime() <= now.getTime()
  ) {
    throw new IntegrationConflictError('The REST synchronization lost its operation lease.');
  }
}

function requireCheckpointWindow(
  checkpoint: RestCheckpointV1 | null,
  cursor: string | null,
  updatedAt: string | undefined,
): void {
  if (
    (checkpoint?.continuation_token ?? null) !== cursor ||
    (checkpoint?.watermark?.updated_at ?? undefined) !== updatedAt
  ) {
    throw new IntegrationConflictError('The REST checkpoint changed before commit.');
  }
}

function requireConfirmedPreview(
  record: RestIntegrationRecord,
  integrationId: string,
  ctx: RequestContext,
  configHash: string,
  mappingHash: string,
  now: Date,
): RestPreviewBinding {
  const preview = parsePreview(record);
  if (
    preview === null ||
    preview.company_id !== ctx.company_id ||
    preview.integration_id !== integrationId ||
    preview.status !== 'confirmed' ||
    preview.config_hash !== configHash ||
    preview.mapping_hash !== mappingHash ||
    new Date(preview.expires_at).getTime() <= now.getTime()
  ) {
    throw new IntegrationValidationError('The confirmed REST preview is unavailable.');
  }
  return preview;
}

async function loadIntegrationRecord(
  ctx: RequestContext,
  integrationId: string,
  session?: ClientSession,
): Promise<LoadedRecordSet> {
  let record: RestIntegrationRecord | null;
  if (isMemoryStubMode()) {
    record = ecosystemStore.integrations.find(
      (entry) => entry.integration_id === integrationId,
    ) ?? null;
  } else {
    const db = await getMongoDb();
    record = await db.collection<RestIntegrationDoc>('integrations').findOne(
      { company_id: ctx.company_id, integration_id: integrationId },
      { projection: { _id: 0 }, session },
    );
  }
  if (record === null) {
    throw new IntegrationNotFoundError(integrationId);
  }
  if (record.source_type !== 'rest' || record.status !== 'connected') {
    throw new IntegrationValidationError('The REST integration is not connected.');
  }
  const config = record.rest_config == null
    ? null
    : RestStoredConfigSchema.parse(record.rest_config);
  if (config === null) {
    throw new IntegrationValidationError('The REST integration is not configured.');
  }
  return { record, config, configHash: computeRestConfigHash(config) };
}

async function loadMappingsInTransaction(
  ctx: RequestContext,
  integrationId: string,
  session?: ClientSession,
): Promise<FieldMappingEntry[]> {
  let raw: unknown[];
  if (isMemoryStubMode()) {
    raw = ecosystemStore.fieldMappings.filter(
      (entry) =>
        entry.company_id === ctx.company_id &&
        entry.integration_id === integrationId,
    );
  } else {
    const db = await getMongoDb();
    raw = await db.collection<RestFieldMappingDoc>('integration_field_mappings').find(
      { company_id: ctx.company_id, integration_id: integrationId },
      { projection: { _id: 0 }, session },
    ).toArray();
  }
  return raw.map((entry) => FieldMappingEntrySchema.parse(entry)).sort(
    (left, right) => left.source_field.localeCompare(right.source_field, 'en'),
  );
}

function requireFencedState(
  ctx: RequestContext,
  integrationId: string,
  operation: RestOperationHandle,
  record: RestIntegrationRecord,
  configHash: string,
  mappingHash: string,
  now: Date,
): void {
  requireExactOperation(record, operation, now);
  const parsedConfig = RestStoredConfigSchema.parse(record.rest_config);
  if (
    operation.company_id !== ctx.company_id ||
    operation.integration_id !== integrationId ||
    operation.config_hash !== configHash ||
    computeRestConfigHash(parsedConfig) !== configHash
  ) {
    throw new IntegrationConflictError('The REST configuration changed during synchronization.');
  }
  requireConfirmedPreview(record, integrationId, ctx, configHash, mappingHash, now);
}

function restRunFields(run: RestSyncRunDoc): RestRunFields {
  return RestRunFieldsSchema.parse({
    run_kind: run.run_kind,
    status: run.status,
    cursor_before: run.cursor_before,
    cursor_after: run.cursor_after,
    completed_pages: run.completed_pages,
    attempt_count: run.attempt_count,
    received: run.received,
    created: run.created,
    updated: run.updated,
    ignored: run.ignored,
    duplicates: run.duplicates,
    deleted: run.deleted,
    reactivated: run.reactivated,
    errors: run.errors,
    error_class: run.error_class,
    terminal_reason: run.terminal_reason,
    pages: run.pages,
  });
}

function runSummaryFromPages(
  run: RestSyncRunDoc,
  pages: RestPageEvidence[],
): Pick<
  RestSyncRunDoc,
  | 'completed_pages'
  | 'attempt_count'
  | 'received'
  | 'created'
  | 'updated'
  | 'ignored'
  | 'duplicates'
  | 'deleted'
  | 'reactivated'
  | 'errors'
> {
  return {
    completed_pages: pages.filter((page) => page.status === 'completed').length,
    attempt_count: pages.reduce((total, page) => total + page.attempt_count, 0),
    received: pages.reduce((total, page) => total + page.received, 0),
    created: pages.reduce((total, page) => total + page.created, 0),
    updated: pages.reduce((total, page) => total + page.updated, 0),
    ignored: pages.reduce((total, page) => total + page.ignored, 0),
    duplicates: pages.reduce((total, page) => total + page.duplicates, 0),
    deleted: pages.reduce((total, page) => total + page.deleted, 0),
    reactivated: pages.reduce((total, page) => total + page.reactivated, 0),
    errors: pages.reduce((total, page) => total + page.errors, 0),
  };
}

function toPublicRun(run: RestSyncRunDoc): RestSyncRunPublic {
  const base = {
    run_id: run.sync_run_id,
    integration_id: run.integration_id,
    status: run.status,
    received: run.received,
    created: run.created,
    updated: run.updated,
    ignored: run.ignored,
    duplicates: run.duplicates,
    errors: run.errors,
    started_at: run.started_at,
    finished_at: run.finished_at,
  };
  const rest = RestPublicRunFieldsSchema.parse({
    run_kind: run.run_kind,
    status: run.status,
    cursor_before_fingerprint: fingerprintCursor(run.cursor_before),
    cursor_after_fingerprint: fingerprintCursor(run.cursor_after),
    completed_pages: run.completed_pages,
    attempt_count: run.attempt_count,
    received: run.received,
    created: run.created,
    updated: run.updated,
    ignored: run.ignored,
    duplicates: run.duplicates,
    deleted: run.deleted,
    reactivated: run.reactivated,
    errors: run.errors,
    error_class: run.error_class,
    terminal_reason: run.terminal_reason,
    pages: run.pages,
  });

  return RestSyncRunPublicSchema.parse({
    ...base,
    ...rest,
    history_status: 'verified',
  });
}

async function auditRestRun(
  ctx: RequestContext,
  action: string,
  integrationId: string,
  run: RestSyncRunDoc,
  session: ClientSession | undefined,
  metadata: Record<string, unknown>,
  outcome: 'success' | 'error',
): Promise<void> {
  await recordAuditEvent(
    {
      ctx,
      action,
      entity_type: 'integration',
      entity_id: integrationId,
      outcome,
      source: 'api',
      metadata: {
        run_id: run.sync_run_id,
        run_kind: run.run_kind,
        status: run.status,
        config_hash: metadata.config_hash,
        mapping_hash: metadata.mapping_hash,
        ...metadata,
      },
    },
    { session, critical: true },
  );
}

async function startRestRun(
  ctx: RequestContext,
  integrationId: string,
  input: StartRestRunInput,
): Promise<{ run: RestSyncRunDoc; checkpoint: RestCheckpointV1 | null }> {
  return withTransaction(async (session) => {
    const now = new Date();
    const nowIso = now.toISOString();
    const { record, configHash } = await loadIntegrationRecord(ctx, integrationId, session);
    const mappings = await loadMappingsInTransaction(ctx, integrationId, session);
    const mappingHash = computeRestMappingHash(mappings);
    if (configHash !== input.configHash || mappingHash !== input.mappingHash) {
      throw new IntegrationConflictError('The REST synchronization bindings changed.');
    }
    requireFencedState(
      ctx,
      integrationId,
      input.operation,
      record,
      configHash,
      mappingHash,
      now,
    );
    requireConfirmedPreview(record, integrationId, ctx, configHash, mappingHash, now);
    const checkpoint = parseCheckpoint(record);
    if (
      checkpoint !== null &&
      (checkpoint.config_hash !== configHash || checkpoint.mapping_hash !== mappingHash)
    ) {
      throw new IntegrationConflictError('The REST checkpoint binding changed.');
    }
    const run = RestRunFieldsSchema.parse({
      run_kind: 'sync',
      status: 'running',
      cursor_before: checkpoint?.continuation_token ?? null,
      cursor_after: checkpoint?.continuation_token ?? null,
      completed_pages: 0,
      attempt_count: 0,
      received: 0,
      created: 0,
      updated: 0,
      ignored: 0,
      duplicates: 0,
      deleted: 0,
      reactivated: 0,
      errors: 0,
      error_class: null,
      terminal_reason: null,
      pages: [],
    });
    const runDoc: RestSyncRunDoc = {
      ...run,
      sync_run_id: makeId('RUN'),
      company_id: ctx.company_id,
      integration_id: integrationId,
      rest_evidence_status: 'verified',
      triggered_by: ctx.recruiter_id,
      started_at: nowIso,
      finished_at: null,
    };

    if (isMemoryStubMode()) {
      ecosystemStore.syncRuns.unshift({ ...runDoc });
    } else {
      const db = await getMongoDb();
      await db.collection<RestSyncRunDoc>('integration_sync_runs').insertOne(runDoc, { session });
    }

    await auditRestRun(
      ctx,
      'integration.rest_sync_started',
      integrationId,
      runDoc,
      session,
      {
        config_hash: configHash,
        mapping_hash: mappingHash,
        cursor_before_fingerprint: fingerprintCursor(runDoc.cursor_before),
      },
      'success',
    );
    return { run: runDoc, checkpoint };
  });
}

function makePageEvidence(
  pageNumber: number,
  status: RestPageEvidence['status'],
  startedAt: Date,
  finishedAt: Date,
  cursorBefore: string | null,
  cursorAfter: string | null,
  attemptCount: number,
  counts: RestRecordsEvaluationResult['summary'] | null,
  errorClass: RestErrorClass | null,
  terminalReason: string | null,
): RestPageEvidence {
  return RestPageEvidenceSchema.parse({
    page_number: pageNumber,
    status,
    attempt_count: attemptCount,
    started_at: startedAt.toISOString(),
    finished_at: finishedAt.toISOString(),
    elapsed_ms: Math.max(0, Math.min(REST_LIMITS.operationDeadlineMs, finishedAt.getTime() - startedAt.getTime())),
    cursor_before_fingerprint: fingerprintCursor(cursorBefore),
    cursor_after_fingerprint: fingerprintCursor(cursorAfter),
    received: counts?.received ?? 0,
    created: counts?.created ?? 0,
    updated: counts?.updated ?? 0,
    ignored: counts?.ignored ?? 0,
    duplicates: counts?.duplicates ?? 0,
    deleted: counts?.deleted ?? 0,
    reactivated: counts?.reactivated ?? 0,
    errors: counts ? counts.invalid + counts.pii_blocked : 0,
    error_class: errorClass,
    terminal_reason: terminalReason,
  });
}

function canonicalSourceRecordId(record: RestEvaluatedRecord, pageNumber: number): string {
  return record.external_id === null
    ? stableSafeRecordId(['invalid', pageNumber, record.row_number])
    : `${record.external_id}:${pageNumber}:${record.row_number}`;
}

function makeSyncItem(
  ctx: RequestContext,
  integrationId: string,
  runId: string,
  pageNumber: number,
  attempt: number,
  record: RestEvaluatedRecord,
  recordedAt: string,
  talentId: string | null,
  configHash: string,
): RestSyncItemDoc {
  const safeRecordId = record.safe_record_id ?? stableSafeRecordId([
    runId,
    pageNumber,
    record.row_number,
    configHash,
  ]);
  return {
    item_id: makeId('SITEM'),
    company_id: ctx.company_id,
    sync_run_id: runId,
    integration_id: integrationId,
    source_record_id: canonicalSourceRecordId(record, pageNumber),
    talent_id: talentId,
    page_number: pageNumber,
    safe_record_id: safeRecordId,
    attempt,
    status: itemStatus(record.action),
    content_hash: record.content_hash,
    error_code: fixedErrorCode(record),
    error_message: fixedErrorMessage(record),
    recorded_at: recordedAt,
  };
}

function buildTalentWrite(record: RestEvaluatedRecord, talentId: string): TalentDoc {
  if (record.normalized === null || record.source_updated_at === null) {
    throw new IntegrationValidationError('A normalized REST talent is incomplete.');
  }
  return {
    company_id: '',
    talent_id: talentId,
    display_name: record.normalized.display_name,
    role: record.normalized.role,
    seniority: record.normalized.seniority,
    skills: [...record.normalized.skills],
    domains: [...record.normalized.domains],
    summary: record.normalized.summary,
    availability: record.normalized.availability,
    location: record.normalized.location,
    shortlisted: false,
    match_ats: 50,
    source_updated_at: record.source_updated_at,
    sync_status: 'synced',
  };
}

function applyTalentFields(target: TalentDoc, source: TalentDoc, updatedAt: string): void {
  target.display_name = source.display_name;
  target.role = source.role;
  target.seniority = source.seniority;
  target.skills = [...source.skills];
  target.domains = [...source.domains];
  target.summary = source.summary;
  target.availability = source.availability;
  target.location = source.location;
  target.source_updated_at = source.source_updated_at;
  target.sync_status = 'synced';
  target.updated_at = updatedAt;
}

function validateIdentityMutation(record: RestEvaluatedRecord): void {
  if (record.external_id === null || record.source_updated_at === null) {
    throw new IntegrationValidationError('The REST record identity is incomplete.');
  }
  if (
    record.action !== 'ignored' &&
    record.action !== 'deleted' &&
    record.action !== 'reactivated' &&
    record.action !== 'update' &&
    record.action !== 'create'
  ) {
    return;
  }
}

async function commitRestPage(
  ctx: RequestContext,
  integrationId: string,
  input: PageCommitInput,
): Promise<{ run: RestSyncRunDoc; checkpoint: RestCheckpointV1; page: RestPageEvidence }> {
  return withTransaction(async (session) => {
    const now = new Date();
    const nowIso = now.toISOString();
    const { record: integration, configHash } = await loadIntegrationRecord(
      ctx,
      integrationId,
      session,
    );
    const mappings = await loadMappingsInTransaction(ctx, integrationId, session);
    const mappingHash = computeRestMappingHash(mappings);
    if (
      configHash !== input.configHash ||
      mappingHash !== input.mappingHash ||
      mappingHash !== computeRestMappingHash(input.mappings)
    ) {
      throw new IntegrationConflictError('The REST page bindings changed before commit.');
    }
    requireFencedState(
      ctx,
      integrationId,
      input.operation,
      integration,
      configHash,
      mappingHash,
      now,
    );
    const checkpoint = parseCheckpoint(integration);
    if (JSON.stringify(checkpoint) !== JSON.stringify(input.checkpointBefore)) {
      throw new IntegrationConflictError('The REST checkpoint changed before commit.');
    }
    requireCheckpointWindow(checkpoint, input.cursorBefore, input.updatedAtBefore);
    if (
      checkpoint !== null &&
      (checkpoint.config_hash !== configHash || checkpoint.mapping_hash !== mappingHash)
    ) {
      throw new IntegrationConflictError('The REST checkpoint binding changed before commit.');
    }

    let run: RestSyncRunDoc;
    if (isMemoryStubMode()) {
      const stored = ecosystemStore.syncRuns.find(
        (entry) =>
          entry.company_id === ctx.company_id &&
          entry.integration_id === integrationId &&
          entry.sync_run_id === input.runId,
      ) as unknown as RestSyncRunDoc | undefined;
      if (stored === undefined) {
        throw new IntegrationConflictError('The REST synchronization run is unavailable.');
      }
      run = stored;
    } else {
      const db = await getMongoDb();
      const stored = await db.collection<RestSyncRunDoc>('integration_sync_runs').findOne(
        { company_id: ctx.company_id, integration_id: integrationId, sync_run_id: input.runId },
        { projection: { _id: 0 }, session },
      );
      if (stored === null) {
        throw new IntegrationConflictError('The REST synchronization run is unavailable.');
      }
      run = stored;
    }
    if (
      run.status !== 'running' ||
      run.pages.length !== input.pageNumber - 1 ||
      run.cursor_after !== input.cursorBefore
    ) {
      throw new IntegrationConflictError('The REST synchronization run changed before commit.');
    }

    const createRecords = input.evaluation.records.filter((record) => record.action === 'create');
    const allocatedIds = await allocateTalentIdRange(ctx, createRecords.length, { session });
    const talentIdByRow = new Map<number, string>();
    for (let index = 0; index < createRecords.length; index += 1) {
      talentIdByRow.set(createRecords[index]!.row_number, allocatedIds[index]!);
    }

    const syncItems: RestSyncItemDoc[] = [];
    if (isMemoryStubMode()) {
      for (const evaluated of input.evaluation.records) {
        const talentId = talentIdByRow.get(evaluated.row_number) ?? evaluated.talent_id;
        if (evaluated.action === 'create') {
          validateIdentityMutation(evaluated);
          const talent = buildTalentWrite(evaluated, talentId!);
          talent.company_id = ctx.company_id;
          talent.updated_at = nowIso;
          ecosystemStore.talents.push(talent as (typeof ecosystemStore.talents)[number]);
          registerStubTalentCompany(talentId!, ctx.company_id);
          ecosystemStore.externalIdentities.push({
            identity_id: makeId('EXT'),
            company_id: ctx.company_id,
            talent_id: talentId,
            source_id: integrationId,
            source_type: 'rest',
            source_talent_id: evaluated.external_id,
            content_hash: evaluated.content_hash,
            source_state: 'active',
            source_updated_at: evaluated.source_updated_at,
            inactive_at: null,
            inactive_reason: null,
            reactivated_at: null,
            retention_review_due_at: null,
            policy_version: REST_D7_POLICY_VERSION,
            created_at: nowIso,
            updated_at: nowIso,
          });
        } else if (evaluated.action === 'update' || evaluated.action === 'reactivated') {
          validateIdentityMutation(evaluated);
          const talent = ecosystemStore.talents.find((item) => item.talent_id === evaluated.talent_id);
          if (talent === undefined) {
            throw new IntegrationConflictError('The REST target talent disappeared.');
          }
          const updated = buildTalentWrite(evaluated, evaluated.talent_id!);
          applyTalentFields(talent as TalentDoc, updated, nowIso);
          const identity = ecosystemStore.externalIdentities.find(
            (entry) =>
              entry.company_id === ctx.company_id &&
              entry.source_id === integrationId &&
              entry.source_talent_id === evaluated.external_id,
          );
          if (
            identity === undefined ||
            identity.source_state !== (evaluated.action === 'reactivated' ? 'inactive' : 'active')
          ) {
            throw new IntegrationConflictError('The REST external identity changed before commit.');
          }
          identity.content_hash = evaluated.content_hash;
          identity.source_updated_at = evaluated.source_updated_at;
          identity.source_state = 'active';
          identity.inactive_at = null;
          identity.inactive_reason = null;
          identity.retention_review_due_at = null;
          if (evaluated.action === 'reactivated') {
            identity.reactivated_at = nowIso;
          }
          identity.policy_version = REST_D7_POLICY_VERSION;
          identity.updated_at = nowIso;
        } else if (evaluated.action === 'deleted') {
          validateIdentityMutation(evaluated);
          const identity = ecosystemStore.externalIdentities.find(
            (entry) =>
              entry.company_id === ctx.company_id &&
              entry.source_id === integrationId &&
              entry.source_talent_id === evaluated.external_id,
          );
          if (identity === undefined || identity.source_state !== 'active') {
            throw new IntegrationConflictError('The REST external identity changed before commit.');
          }
          identity.source_state = 'inactive';
          identity.source_updated_at = evaluated.source_updated_at;
          identity.inactive_at = nowIso;
          identity.inactive_reason = 'source_deleted';
          identity.reactivated_at = null;
          identity.retention_review_due_at = new Date(now.getTime() + REST_REVIEW_DAYS * DAY_MS).toISOString();
          identity.policy_version = REST_D7_POLICY_VERSION;
          identity.updated_at = nowIso;
        } else if (evaluated.action === 'ignored' && evaluated.external_id !== null) {
          const identity = ecosystemStore.externalIdentities.find(
            (entry) =>
              entry.company_id === ctx.company_id &&
              entry.source_id === integrationId &&
              entry.source_talent_id === evaluated.external_id,
          );
          if (identity === undefined) {
            if (evaluated.talent_id !== null) {
              throw new IntegrationConflictError('The REST external identity disappeared.');
            }
          } else {
            identity.source_updated_at = evaluated.source_updated_at;
            identity.updated_at = nowIso;
          }
        }
        syncItems.push(makeSyncItem(
          ctx,
          integrationId,
          input.runId,
          input.pageNumber,
          input.page.attempt_count,
          evaluated,
          nowIso,
          talentId,
          configHash,
        ));
      }
    } else {
      const db = await getMongoDb();
      const talentsCol = db.collection<TalentDoc>('talents');
      const identitiesCol = db.collection<RestExternalIdentityDoc>('talent_external_identities');
      for (const evaluated of input.evaluation.records) {
        const talentId = talentIdByRow.get(evaluated.row_number) ?? evaluated.talent_id;
        if (evaluated.action === 'create') {
          validateIdentityMutation(evaluated);
          const talent = buildTalentWrite(evaluated, talentId!);
          talent.company_id = ctx.company_id;
          talent.updated_at = nowIso;
          await talentsCol.insertOne(talent, { session });
          await identitiesCol.insertOne({
            identity_id: makeId('EXT'),
            company_id: ctx.company_id,
            talent_id: talentId!,
            source_id: integrationId,
            source_type: 'rest',
            source_talent_id: evaluated.external_id!,
            content_hash: evaluated.content_hash!,
            source_state: 'active',
            source_updated_at: evaluated.source_updated_at!,
            inactive_at: null,
            inactive_reason: null,
            reactivated_at: null,
            retention_review_due_at: null,
            policy_version: REST_D7_POLICY_VERSION,
            created_at: nowIso,
            updated_at: nowIso,
          }, { session });
        } else if (evaluated.action === 'update' || evaluated.action === 'reactivated') {
          validateIdentityMutation(evaluated);
          const talent = buildTalentWrite(evaluated, evaluated.talent_id!);
          const talentResult = await talentsCol.updateOne(
            { company_id: ctx.company_id, talent_id: evaluated.talent_id! },
            { $set: {
              display_name: talent.display_name,
              role: talent.role,
              seniority: talent.seniority,
              skills: talent.skills,
              domains: talent.domains,
              summary: talent.summary,
              availability: talent.availability,
              location: talent.location,
              source_updated_at: talent.source_updated_at!,
              sync_status: 'synced',
              updated_at: nowIso,
            } },
            { session },
          );
          if (talentResult.matchedCount !== 1) {
            throw new IntegrationConflictError('The REST target talent disappeared.');
          }
          const identityResult = await identitiesCol.updateOne(
            {
              company_id: ctx.company_id,
              source_id: integrationId,
              source_talent_id: evaluated.external_id!,
              talent_id: evaluated.talent_id!,
              source_state: evaluated.action === 'reactivated' ? 'inactive' : 'active',
            },
            { $set: {
              content_hash: evaluated.content_hash!,
              source_updated_at: evaluated.source_updated_at!,
              source_state: 'active',
              inactive_at: null,
              inactive_reason: null,
              retention_review_due_at: null,
              ...(evaluated.action === 'reactivated' ? { reactivated_at: nowIso } : {}),
              policy_version: REST_D7_POLICY_VERSION,
              updated_at: nowIso,
            } },
            { session },
          );
          if (identityResult.matchedCount !== 1) {
            throw new IntegrationConflictError('The REST external identity disappeared.');
          }
        } else if (evaluated.action === 'deleted') {
          validateIdentityMutation(evaluated);
          const identityResult = await identitiesCol.updateOne(
            {
              company_id: ctx.company_id,
              source_id: integrationId,
              source_talent_id: evaluated.external_id!,
              talent_id: evaluated.talent_id!,
              source_state: 'active',
            },
            { $set: {
              source_updated_at: evaluated.source_updated_at!,
              source_state: 'inactive',
              inactive_at: nowIso,
              inactive_reason: 'source_deleted',
              reactivated_at: null,
              retention_review_due_at: new Date(now.getTime() + REST_REVIEW_DAYS * DAY_MS).toISOString(),
              policy_version: REST_D7_POLICY_VERSION,
              updated_at: nowIso,
            } },
            { session },
          );
          if (identityResult.matchedCount !== 1) {
            throw new IntegrationConflictError('The REST external identity changed before commit.');
          }
        } else if (evaluated.action === 'ignored' && evaluated.external_id !== null) {
          const identityResult = await identitiesCol.updateOne(
            {
              company_id: ctx.company_id,
              source_id: integrationId,
              source_talent_id: evaluated.external_id,
            },
            { $set: {
              source_updated_at: evaluated.source_updated_at,
              updated_at: nowIso,
            } },
            { session },
          );
          if (evaluated.talent_id !== null && identityResult.matchedCount !== 1) {
            throw new IntegrationConflictError('The REST external identity disappeared.');
          }
        }
        syncItems.push(makeSyncItem(
          ctx,
          integrationId,
          input.runId,
          input.pageNumber,
          input.page.attempt_count,
          evaluated,
          nowIso,
          talentId,
          configHash,
        ));
      }
    }

    const counts = input.evaluation.summary;
    const evidence = makePageEvidence(
      input.pageNumber,
      'completed',
      input.pageStartedAt,
      now,
      input.cursorBefore,
      input.page.next_cursor,
      input.page.attempt_count,
      counts,
      null,
      null,
    );
    const pages = [...run.pages, evidence];
    const summary = runSummaryFromPages(run, pages);
    const nextRun: RestSyncRunDoc = RestRunFieldsSchema.parse({
      ...restRunFields(run),
      cursor_after: input.page.next_cursor,
      pages,
      ...summary,
    }) as RestSyncRunDoc;
    Object.assign(nextRun, {
      sync_run_id: run.sync_run_id,
      company_id: run.company_id,
      integration_id: run.integration_id,
      triggered_by: run.triggered_by,
      started_at: run.started_at,
      finished_at: run.finished_at,
    });
    const nextCheckpoint = RestCheckpointV1Schema.parse({
      watermark: nextWatermark(
        input.evaluation.records,
        checkpoint?.watermark ?? null,
        input.pageNumber === 1 && input.cursorBefore === null,
      ),
      continuation_token: input.page.next_cursor,
      window_floor: checkpoint?.window_floor ?? null,
      last_committed_page: input.pageNumber,
      config_hash: configHash,
      mapping_hash: mappingHash,
      last_committed_at: nowIso,
    });

    if (isMemoryStubMode()) {
      ecosystemStore.syncItems.push(...syncItems.map((item) => ({ ...item })));
      Object.assign(run, nextRun);
      const liveIntegration = integration as MemoryRestIntegration;
      liveIntegration.rest_checkpoint_v1 = nextCheckpoint;
      liveIntegration.imported += counts.created + counts.updated + counts.reactivated;
      liveIntegration.created += counts.created;
      liveIntegration.updated += counts.updated + counts.reactivated;
      liveIntegration.ignored += counts.ignored + counts.duplicates;
      liveIntegration.errors += counts.invalid + counts.pii_blocked;
      liveIntegration.last_sync_at = nowIso;
    } else {
      const db = await getMongoDb();
      if (syncItems.length > 0) {
        await db.collection<RestSyncItemDoc>('integration_sync_items').insertMany(syncItems, { session });
      }
      const runResult = await db.collection<RestSyncRunDoc>('integration_sync_runs').findOneAndUpdate(
        {
          company_id: ctx.company_id,
          integration_id: integrationId,
          sync_run_id: input.runId,
          status: 'running',
          pages: run.pages,
          cursor_after: input.cursorBefore,
        },
        { $set: {
          cursor_after: nextRun.cursor_after,
          completed_pages: nextRun.completed_pages,
          attempt_count: nextRun.attempt_count,
          received: nextRun.received,
          created: nextRun.created,
          updated: nextRun.updated,
          ignored: nextRun.ignored,
          duplicates: nextRun.duplicates,
          deleted: nextRun.deleted,
          reactivated: nextRun.reactivated,
          errors: nextRun.errors,
          pages: nextRun.pages,
        } },
        { returnDocument: 'after', projection: { _id: 0 }, session },
      );
      if (runResult === null) {
        throw new IntegrationConflictError('The REST synchronization run lost its commit fence.');
      }
      const integrationFilter: Filter<RestIntegrationDoc> = {
        company_id: ctx.company_id,
        integration_id: integrationId,
        source_type: 'rest',
        status: 'connected',
        rest_operation_epoch: input.operation.lease_epoch,
        'rest_active_operation.operation_id': input.operation.operation_id,
        'rest_active_operation.operation_kind': input.operation.operation_kind,
        'rest_active_operation.lease_epoch': input.operation.lease_epoch,
        'rest_config.credential_binding.config_revision': configHash,
        rest_checkpoint_v1: checkpoint,
      };
      const integrationResult = await db.collection<RestIntegrationDoc>('integrations').findOneAndUpdate(
        integrationFilter,
        {
          $set: {
            rest_checkpoint_v1: nextCheckpoint,
            last_sync_at: nowIso,
            updated_at: nowIso,
          },
          $inc: {
            imported: counts.created + counts.updated + counts.reactivated,
            created: counts.created,
            updated: counts.updated + counts.reactivated,
            ignored: counts.ignored + counts.duplicates,
            errors: counts.invalid + counts.pii_blocked,
          },
        },
        { returnDocument: 'after', projection: { _id: 0 }, session },
      );
      if (integrationResult === null) {
        throw new IntegrationConflictError('The REST checkpoint lost its commit fence.');
      }
    }

    await auditRestRun(
      ctx,
      'integration.rest_sync_page_committed',
      integrationId,
      nextRun,
      session,
      {
        config_hash: configHash,
        mapping_hash: mappingHash,
        page_number: input.pageNumber,
        received: counts.received,
        created: counts.created,
        updated: counts.updated,
        ignored: counts.ignored,
        duplicates: counts.duplicates,
        deleted: counts.deleted,
        reactivated: counts.reactivated,
        errors: counts.invalid + counts.pii_blocked,
        cursor_before_fingerprint: evidence.cursor_before_fingerprint,
        cursor_after_fingerprint: evidence.cursor_after_fingerprint,
      },
      'success',
    );
    return { run: nextRun, checkpoint: nextCheckpoint, page: evidence };
  });
}

async function finalizeRestRun(
  ctx: RequestContext,
  integrationId: string,
  operation: RestOperationHandle,
  runId: string,
  configHash: string,
  mappingHash: string,
  terminal: 'success' | 'cap',
): Promise<RestSyncRunDoc> {
  return withTransaction(async (session) => {
    const now = new Date();
    const nowIso = now.toISOString();
    const { record: integration } = await loadIntegrationRecord(ctx, integrationId, session);
    const mappings = await loadMappingsInTransaction(ctx, integrationId, session);
    if (computeRestMappingHash(mappings) !== mappingHash) {
      throw new IntegrationConflictError('The REST mappings changed during finalization.');
    }
    requireFencedState(ctx, integrationId, operation, integration, configHash, mappingHash, now);
    const run = await loadRun(ctx, integrationId, runId, session);
    if (run.status !== 'running' || run.pages.length === 0) {
      throw new IntegrationConflictError('The REST synchronization run cannot be finalized.');
    }
    const checkpoint = parseCheckpoint(integration);
    if (
      checkpoint === null ||
      checkpoint.config_hash !== configHash ||
      checkpoint.mapping_hash !== mappingHash ||
      checkpoint.last_committed_page !== run.pages.length
    ) {
      throw new IntegrationConflictError('The REST checkpoint cannot be finalized.');
    }

    const finalRun = RestRunFieldsSchema.parse({
      ...restRunFields(run),
      status: terminal === 'success' ? 'completed' : 'failed',
      error_class: terminal === 'cap' ? 'operation_cap' : null,
      terminal_reason: terminal === 'cap' ? 'operation_cap' : null,
    }) as RestSyncRunDoc;
    Object.assign(finalRun, {
      sync_run_id: run.sync_run_id,
      company_id: run.company_id,
      integration_id: run.integration_id,
      triggered_by: run.triggered_by,
      started_at: run.started_at,
      finished_at: nowIso,
    });

    if (isMemoryStubMode()) {
      Object.assign(run, finalRun);
      if (terminal === 'success') {
        const liveIntegration = integration as MemoryRestIntegration;
        const preview = requireConfirmedPreview(
          integration,
          integrationId,
          ctx,
          configHash,
          mappingHash,
          now,
        );
        liveIntegration.rest_preview = RestPreviewBindingSchema.parse({
          ...preview,
          status: 'consumed',
          consumed_at: nowIso,
        });
        liveIntegration.rest_checkpoint_v1 = RestCheckpointV1Schema.parse({
          ...checkpoint,
          continuation_token: null,
        });
        liveIntegration.last_sync_at = nowIso;
        liveIntegration.next_sync_at = null;
      }
    } else {
      const db = await getMongoDb();
      const runResult = await db.collection<RestSyncRunDoc>('integration_sync_runs').findOneAndUpdate(
        {
          company_id: ctx.company_id,
          integration_id: integrationId,
          sync_run_id: runId,
          status: 'running',
          pages: run.pages,
        },
        { $set: {
          status: finalRun.status,
          finished_at: nowIso,
          error_class: finalRun.error_class,
          terminal_reason: finalRun.terminal_reason,
        } },
        { returnDocument: 'after', projection: { _id: 0 }, session },
      );
      if (runResult === null) {
        throw new IntegrationConflictError('The REST synchronization run lost finalization ownership.');
      }
      if (terminal === 'success') {
        const preview = requireConfirmedPreview(
          integration,
          integrationId,
          ctx,
          configHash,
          mappingHash,
          now,
        );
        const consumed = RestPreviewBindingSchema.parse({
          ...preview,
          status: 'consumed',
          consumed_at: nowIso,
        });
        const integrationResult = await db.collection<RestIntegrationDoc>('integrations').findOneAndUpdate(
          {
            company_id: ctx.company_id,
            integration_id: integrationId,
            source_type: 'rest',
            status: 'connected',
            rest_operation_epoch: operation.lease_epoch,
            'rest_active_operation.operation_id': operation.operation_id,
            'rest_active_operation.operation_kind': operation.operation_kind,
            'rest_active_operation.lease_epoch': operation.lease_epoch,
            rest_preview: preview,
            rest_checkpoint_v1: checkpoint,
          },
          { $set: {
            rest_preview: consumed,
            rest_checkpoint_v1: RestCheckpointV1Schema.parse({
              ...checkpoint,
              continuation_token: null,
            }),
            last_sync_at: nowIso,
            next_sync_at: null,
            updated_at: nowIso,
          } },
          { returnDocument: 'after', projection: { _id: 0 }, session },
        );
        if (integrationResult === null) {
          throw new IntegrationConflictError('The REST preview lost finalization ownership.');
        }
      }
    }

    await auditRestRun(
      ctx,
      terminal === 'success' ? 'integration.rest_synced' : 'integration.rest_sync_capped',
      integrationId,
      finalRun,
      session,
      {
        config_hash: configHash,
        mapping_hash: mappingHash,
        completed_pages: finalRun.completed_pages,
        received: finalRun.received,
        created: finalRun.created,
        updated: finalRun.updated,
        ignored: finalRun.ignored,
        duplicates: finalRun.duplicates,
        deleted: finalRun.deleted,
        reactivated: finalRun.reactivated,
        errors: finalRun.errors,
        terminal_reason: finalRun.terminal_reason,
      },
      terminal === 'success' ? 'success' : 'error',
    );
    return finalRun;
  });
}

async function loadRun(
  ctx: RequestContext,
  integrationId: string,
  runId: string,
  session?: ClientSession,
): Promise<RestSyncRunDoc> {
  if (isMemoryStubMode()) {
    const run = ecosystemStore.syncRuns.find(
      (entry) =>
        entry.company_id === ctx.company_id &&
        entry.integration_id === integrationId &&
        entry.sync_run_id === runId,
    ) as unknown as RestSyncRunDoc | undefined;
    if (run === undefined) {
      throw new IntegrationConflictError('The REST synchronization run is unavailable.');
    }
    return run;
  }
  const db = await getMongoDb();
  const run = await db.collection<RestSyncRunDoc>('integration_sync_runs').findOne(
    { company_id: ctx.company_id, integration_id: integrationId, sync_run_id: runId },
    { projection: { _id: 0 }, session },
  );
  if (run === null) {
    throw new IntegrationConflictError('The REST synchronization run is unavailable.');
  }
  return run;
}

async function markRestRunAuditRecovery(
  ctx: RequestContext,
  integrationId: string,
  runId: string,
  configHash: string,
  mappingHash: string,
): Promise<void> {
  const recovered = await withTransaction(async (session) => {
    const run = await loadRun(ctx, integrationId, runId, session);
    if (run.status !== 'running') return false;

    const nowIso = new Date().toISOString();
    const recoveredFields = RestRunFieldsSchema.parse({
      ...restRunFields(run),
      status: 'failed',
      error_class: 'audit',
      terminal_reason: 'audit_recovery_required',
    });

    if (isMemoryStubMode()) {
      Object.assign(run, recoveredFields, {
        terminal_audit_pending: true,
        finished_at: nowIso,
      });
    } else {
      const db = await getMongoDb();
      const result = await db.collection<RestSyncRunDoc>('integration_sync_runs').findOneAndUpdate(
        {
          company_id: ctx.company_id,
          integration_id: integrationId,
          sync_run_id: runId,
          status: 'running',
          pages: run.pages,
        },
        { $set: {
          status: recoveredFields.status,
          error_class: recoveredFields.error_class,
          terminal_reason: recoveredFields.terminal_reason,
          terminal_audit_pending: true,
          finished_at: nowIso,
        } },
        { returnDocument: 'after', projection: { _id: 0 }, session },
      );
      if (result === null) {
        throw new IntegrationConflictError('The REST synchronization audit recovery lost ownership.');
      }
    }

    return true;
  });

  if (recovered) {
    safeLog.error('integration.rest_sync_audit_recovery_required', {
      action: 'rest_sync_finalization_recovery',
      run_id: runId,
      config_hash: configHash,
      mapping_hash: mappingHash,
    });
  }
}

async function finalizeFailedRun(
  ctx: RequestContext,
  integrationId: string,
  runId: string,
  configHash: string,
  mappingHash: string,
  pageNumber: number,
  pageStartedAt: Date,
  cursorBefore: string | null,
  attemptCount: number,
  classification: ReturnType<typeof classifyRestSyncError>,
): Promise<void> {
  await withTransaction(async (session) => {
    const now = new Date();
    const run = await loadRun(ctx, integrationId, runId, session);
    if (run.status !== 'running') return;
    const page = makePageEvidence(
      pageNumber,
      classification.errorClass === 'timeout' ? 'timeout' : 'failed',
      pageStartedAt,
      now,
      cursorBefore,
      null,
      Math.max(1, attemptCount),
      null,
      classification.errorClass,
      classification.terminalReason,
    );
    const pages = [...run.pages, page];
    const summary = runSummaryFromPages(run, pages);
    const failedRun = RestRunFieldsSchema.parse({
      ...restRunFields(run),
      ...summary,
      status: 'failed',
      error_class: classification.errorClass,
      terminal_reason: classification.terminalReason,
      pages,
    }) as RestSyncRunDoc;
    Object.assign(failedRun, {
      sync_run_id: run.sync_run_id,
      company_id: run.company_id,
      integration_id: run.integration_id,
      triggered_by: run.triggered_by,
      started_at: run.started_at,
      finished_at: now.toISOString(),
    });

    if (isMemoryStubMode()) {
      Object.assign(run, failedRun);
    } else {
      const db = await getMongoDb();
      const result = await db.collection<RestSyncRunDoc>('integration_sync_runs').findOneAndUpdate(
        {
          company_id: ctx.company_id,
          integration_id: integrationId,
          sync_run_id: runId,
          status: 'running',
          pages: run.pages,
        },
        { $set: {
          status: 'failed',
          completed_pages: failedRun.completed_pages,
          attempt_count: failedRun.attempt_count,
          received: failedRun.received,
          created: failedRun.created,
          updated: failedRun.updated,
          ignored: failedRun.ignored,
          duplicates: failedRun.duplicates,
          deleted: failedRun.deleted,
          reactivated: failedRun.reactivated,
          errors: failedRun.errors,
          error_class: failedRun.error_class,
          terminal_reason: failedRun.terminal_reason,
          pages: failedRun.pages,
          finished_at: failedRun.finished_at,
        } },
        { returnDocument: 'after', projection: { _id: 0 }, session },
      );
      if (result === null) {
        throw new IntegrationConflictError('The REST synchronization failed page could not be persisted.');
      }
    }

    await auditRestRun(
      ctx,
      'integration.rest_sync_failed',
      integrationId,
      failedRun,
      session,
      {
        config_hash: configHash,
        mapping_hash: mappingHash,
        page_number: pageNumber,
        error_code: classification.code,
        error_class: classification.errorClass,
        terminal_reason: classification.terminalReason,
      },
      'error',
    );
  });
}

async function evaluatePage(
  ctx: RequestContext,
  integrationId: string,
  config: RestStoredConfig,
  mappings: readonly FieldMappingEntry[],
  records: readonly Record<string, unknown>[],
): Promise<RestRecordsEvaluationResult> {
  const firstEvaluation = evaluateRestRecords({
    companyId: ctx.company_id,
    integrationId,
    records,
    mappings,
    config,
  });
  const externalIds = firstEvaluation.records.flatMap((record) =>
    record.external_id === null ? [] : [record.external_id],
  );
  const identities = await loadRestExistingIdentities(ctx, integrationId, externalIds);
  const evaluation = evaluateRestRecords({
    companyId: ctx.company_id,
    integrationId,
    records,
    mappings,
    config,
    existingIdentities: identities,
  });
  assertAscendingValidRecords(evaluation.records);
  return evaluation;
}

export async function executeRestSync(
  ctx: RequestContext,
  integrationId: string,
  options?: { transport?: RestTransport },
): Promise<RestSyncRunPublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  const integration = await getIntegration(ctx, integrationId);
  if (integration.source_type !== 'rest' || integration.status !== 'connected') {
    throw new RestSyncExecutionError(
      422,
      'operation_blocked',
      null,
      new IntegrationValidationError('The REST integration is not connected.'),
    );
  }
  const mappingState = await getFieldMappings(ctx, integrationId);
  const mappings = mappingState.mappings.map((entry) => FieldMappingEntrySchema.parse(entry));
  const mappingHash = computeRestMappingHash(mappings);
  let operation: RestOperationHandle | null = null;
  let runId: string | null = null;
  let configHash = '';

  try {
    operation = await acquireRestOperation(ctx, integrationId, 'sync');
    configHash = operation.config_hash;
    const start = await startRestRun(ctx, integrationId, {
      operation,
      configHash: operation.config_hash,
      mappingHash,
    });
    runId = start.run.sync_run_id;
    configHash = operation.config_hash;
    let cursor = start.run.cursor_before;
    let updatedAt = start.checkpoint?.watermark?.updated_at;
    let checkpoint = start.checkpoint;
    let lastRun = start.run;

    for (let pageIndex = 0; pageIndex < REST_LIMITS.maxPagesPerOperation; pageIndex += 1) {
      const pageNumber = pageIndex + 1;
      const pageStartedAt = new Date();
      let page: RestPageResult | null = null;
      try {
        const fetched = await requestRestOperationPage(
          ctx,
          integrationId,
          operation,
          { cursor, updatedAt, transport: options?.transport },
        );
        page = fetched.page;
        const pageConfigHash = computeRestConfigHash(fetched.config);
        if (pageConfigHash !== operation.config_hash) {
          throw new IntegrationConflictError('The REST configuration changed during the request.');
        }
        const isContinuationRetry = pageNumber === 1 &&
          cursor !== null &&
          checkpoint?.continuation_token === cursor;
        if (pageNumber === 1 && !isContinuationRetry) {
          await validateRestConfirmedPreviewForPage(
            ctx,
            integrationId,
            operation,
            fetched.config,
            mappings,
            cursor,
            updatedAt,
            page.records,
            page.next_cursor,
          );
        }
        const evaluation = await evaluatePage(
          ctx,
          integrationId,
          fetched.config,
          mappings,
          page.records,
        );
        const committed = await commitRestPage(ctx, integrationId, {
          operation,
          runId: start.run.sync_run_id,
          integrationId,
          configHash: operation.config_hash,
          mappingHash,
          mappings,
          cursorBefore: cursor,
          updatedAtBefore: updatedAt,
          checkpointBefore: checkpoint,
          page,
          evaluation,
          pageNumber,
          pageStartedAt,
        });
        lastRun = committed.run;
        checkpoint = committed.checkpoint;
        cursor = page.next_cursor;
        updatedAt = checkpoint.watermark?.updated_at;
        if (cursor === null) {
          const completed = await finalizeRestRun(
            ctx,
            integrationId,
            operation,
            start.run.sync_run_id,
            operation.config_hash,
            mappingHash,
            'success',
          );
          return toPublicRun(completed);
        }
      } catch (error) {
        const classification = classifyRestSyncError(error);
        try {
          await finalizeFailedRun(
            ctx,
            integrationId,
            start.run.sync_run_id,
            configHash,
            mappingHash,
            Math.max(pageNumber, lastRun.pages.length + 1),
            pageStartedAt,
            cursor,
            page?.attempt_count ?? 1,
            classification,
          );
        } catch (finalizationError) {
          try {
            await markRestRunAuditRecovery(
              ctx,
              integrationId,
              start.run.sync_run_id,
              configHash,
              mappingHash,
            );
          } catch {
            // Preserve the original finalization failure when audit recovery cannot be persisted.
          }
          throw new RestSyncExecutionError(
            classification.statusCode,
            'finalization_failed',
            start.run.sync_run_id,
            new AggregateError([error, finalizationError]),
          );
        }
        throw new RestSyncExecutionError(
          classification.statusCode,
          classification.code,
          start.run.sync_run_id,
          error,
        );
      }
    }

    try {
      await finalizeRestRun(
        ctx,
        integrationId,
        operation,
        start.run.sync_run_id,
        operation.config_hash,
        mappingHash,
        'cap',
      );
    } catch (finalizationError) {
      try {
        await markRestRunAuditRecovery(
          ctx,
          integrationId,
          start.run.sync_run_id,
          configHash,
          mappingHash,
        );
      } catch {
        // Preserve the original finalization failure when audit recovery cannot be persisted.
      }
      const finalizationClassification = classifyRestSyncError(finalizationError);
      throw new RestSyncExecutionError(
        finalizationClassification.statusCode,
        'finalization_failed',
        start.run.sync_run_id,
        new AggregateError([finalizationError]),
      );
    }
    throw new RestSyncExecutionError(
      409,
      'operation_cap',
      start.run.sync_run_id,
    );
  } catch (error) {
    if (error instanceof RestSyncExecutionError) throw error;
    const classification = classifyRestSyncError(error);
    throw new RestSyncExecutionError(
      classification.statusCode,
      classification.code,
      runId,
      error,
    );
  } finally {
    if (operation !== null) {
      await releaseRestOperation(ctx, integrationId, operation);
    }
  }
}
