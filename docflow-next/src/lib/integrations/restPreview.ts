import { createHash, randomUUID } from 'node:crypto';
import type { ClientSession, Filter } from 'mongodb';
import { assertRole, type RequestContext } from '@/lib/auth/context';
import { getMongoDb, isMemoryStubMode } from '@/lib/db/mongo';
import { withTransaction } from '@/lib/db/transactions';
import { ecosystemStore } from '@/lib/ecosystemStore';
import { classifyHeaderBlock } from '@/lib/imports/piiGuard';
import {
  FieldMappingEntrySchema,
  getFieldMappings,
  getIntegration,
  IntegrationConflictError,
  IntegrationNotFoundError,
  IntegrationValidationError,
  type FieldMappingEntry,
  type IntegrationPublic,
} from '@/lib/integrations';
import {
  evaluateRestRecords,
  type RestEvaluatedRecord,
  type RestExistingIdentity,
  type RestRecordsEvaluationResult,
} from '@/lib/integrations/restEvaluator';
import {
  acquireRestOperation,
  releaseRestOperation,
  requestRestOperationPage,
  type RestOperationHandle,
} from '@/lib/integrations/restOperations';
import {
  REST_LIMITS,
  REST_LOCAL_READINESS,
  RestCheckpointV1Schema,
  RestConfirmationBodySchema,
  RestCredentialBindingSchema,
  RestD7MetadataSchema,
  RestD7ReadinessSchema,
  RestJsonPointerSchema,
  RestOperationLeaseSchema,
  RestPreviewBindingSchema,
  RestPreviewPublicSchema,
  RestSourceStateSchema,
  RestStoredConfigSchema,
  type RestCheckpointV1,
  type RestCredentialBinding,
  type RestD7Metadata,
  type RestD7Readiness,
  type RestPreviewBinding,
  type RestPreviewPublic,
  type RestStoredConfig,
} from '@/lib/integrations/restSchemas';
import {
  computeRestConfigHash,
  loadRestIntegrationRuntime,
} from '@/lib/integrations/restService';
import type { RestTransport } from '@/lib/integrations/restTransport';
import { recordAuditEvent } from '@/lib/security/audit';

const PREVIEW_EXPIRY_MS = 15 * 60 * 1_000;

interface RestPreviewIntegrationDoc extends IntegrationPublic {
  company_id: string;
  updated_at: string;
  rest_config?: RestStoredConfig | null;
  rest_checkpoint_v1?: RestCheckpointV1 | null;
  rest_preview?: RestPreviewBinding | null;
  rest_operation_epoch?: number;
  rest_active_operation?: unknown;
  rest_readiness?: RestD7Readiness | null;
}

type MemoryRestPreviewIntegration = (typeof ecosystemStore.integrations)[number];
type RestPreviewIntegrationRecord =
  | MemoryRestPreviewIntegration
  | RestPreviewIntegrationDoc;

interface RestFieldMappingDoc {
  company_id: string;
  integration_id: string;
  source_field: string;
  target_field: FieldMappingEntry['target_field'];
  transform?: FieldMappingEntry['transform'];
  required: boolean;
  updated_at: string;
}

interface PrivateExternalIdentityDoc {
  company_id: string;
  source_id: string;
  source_talent_id: string;
  talent_id: string;
  content_hash: string | null;
  source_state?: string | null;
}

export interface CreateRestPreviewOptions {
  transport?: RestTransport;
}

function stableScalar(value: null | string | number | boolean): string {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new TypeError('REST preview value contains a non-serializable scalar.');
  }
  return serialized;
}

export function stableRestStringify(value: unknown): string {
  const ancestors = new Set<object>();

  const encode = (current: unknown): string => {
    if (current === null || typeof current === 'string' || typeof current === 'boolean') {
      return stableScalar(current);
    }
    if (typeof current === 'number') {
      if (!Number.isFinite(current)) {
        throw new TypeError('REST preview value contains a non-finite number.');
      }
      return stableScalar(current);
    }
    if (Array.isArray(current)) {
      if (ancestors.has(current)) {
        throw new TypeError('REST preview value contains a cyclic array.');
      }
      ancestors.add(current);
      try {
        return `[${current.map((item) => encode(item)).join(',')}]`;
      } finally {
        ancestors.delete(current);
      }
    }
    if (typeof current === 'object') {
      const prototype = Object.getPrototypeOf(current);
      if (prototype !== Object.prototype && prototype !== null) {
        throw new TypeError('REST preview value contains an unsupported object.');
      }
      if (ancestors.has(current)) {
        throw new TypeError('REST preview value contains a cyclic object.');
      }
      if (Object.getOwnPropertySymbols(current).length > 0) {
        throw new TypeError('REST preview value contains symbol properties.');
      }

      ancestors.add(current);
      try {
        const record = current as Record<string, unknown>;
        return `{${Object.keys(record)
          .sort()
          .map((key) => `${JSON.stringify(key)}:${encode(record[key])}`)
          .join(',')}}`;
      } finally {
        ancestors.delete(current);
      }
    }

    throw new TypeError('REST preview value contains a non-serializable value.');
  };

  return encode(value);
}

export function computeRestStableHash(value: unknown): string {
  return createHash('sha256').update(stableRestStringify(value), 'utf8').digest('hex');
}

function compareStrings(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function sortRestMappings(mappings: readonly FieldMappingEntry[]): FieldMappingEntry[] {
  return [...mappings].sort(
    (left, right) =>
      compareStrings(left.source_field, right.source_field) ||
      compareStrings(left.target_field, right.target_field) ||
      compareStrings(left.transform, right.transform),
  );
}

function invalidMappings(): never {
  throw new IntegrationValidationError('The REST field mappings are not valid.');
}

function parseRestMappings(value: unknown): FieldMappingEntry[] {
  let parsed: FieldMappingEntry[];
  try {
    if (!Array.isArray(value)) {
      return invalidMappings();
    }
    parsed = value.map((entry) => FieldMappingEntrySchema.parse(entry));
  } catch (error) {
    if (error instanceof IntegrationValidationError) {
      throw error;
    }
    return invalidMappings();
  }

  if (parsed.length === 0 || parsed.length > 100) {
    return invalidMappings();
  }

  const seenSources = new Set<string>();
  const seenTargets = new Set<string>();
  let externalIdMappings = 0;
  for (const mapping of parsed) {
    const header = classifyHeaderBlock(mapping.source_field);
    const pointer = mapping.source_field.startsWith('/')
      ? RestJsonPointerSchema.safeParse(mapping.source_field)
      : null;
    if (
      header.blocked ||
      pointer?.success === false ||
      seenSources.has(mapping.source_field) ||
      seenTargets.has(mapping.target_field)
    ) {
      return invalidMappings();
    }
    seenSources.add(mapping.source_field);
    seenTargets.add(mapping.target_field);
    if (mapping.target_field === 'external_id') {
      externalIdMappings += 1;
    }
  }

  if (externalIdMappings !== 1) {
    return invalidMappings();
  }
  return sortRestMappings(parsed);
}

export function computeRestMappingHash(mappings: unknown): string {
  return computeRestStableHash(parseRestMappings(mappings));
}

export function computeRestD7Hash(d7: RestD7Metadata): string {
  return computeRestStableHash(RestD7MetadataSchema.parse(d7));
}

export function computeRestCredentialBindingHash(
  binding: RestCredentialBinding | null,
): string {
  return computeRestStableHash(
    binding === null ? null : RestCredentialBindingSchema.parse(binding),
  );
}

function toPublicRestPreview(binding: RestPreviewBinding): RestPreviewPublic {
  return RestPreviewPublicSchema.parse({
    preview_id: binding.preview_id,
    integration_id: binding.integration_id,
    status: binding.status,
    preview_hash: binding.preview_hash,
    page_number: binding.page_number,
    counts: binding.counts,
    truncated: binding.truncated,
    created_at: binding.created_at,
    expires_at: binding.expires_at,
    confirmed_at: binding.confirmed_at,
    consumed_at: binding.consumed_at,
  });
}

function cursorFingerprint(cursor: string | null | undefined): string | null {
  return cursor == null ? null : createHash('sha256').update(cursor, 'utf8').digest('hex');
}

function canonicalHost(origin: string): string {
  return new URL(origin).host;
}

function requireRestSource(integration: IntegrationPublic): void {
  if (integration.source_type !== 'rest') {
    throw new IntegrationValidationError('Only REST integrations support preview operations.');
  }
}

async function loadPreviewRecord(
  ctx: RequestContext,
  integrationId: string,
  session?: ClientSession,
): Promise<RestPreviewIntegrationRecord> {
  if (isMemoryStubMode()) {
    const record = ecosystemStore.integrations.find(
      (entry) => entry.integration_id === integrationId,
    );
    if (!record) {
      throw new IntegrationNotFoundError(integrationId);
    }
    return record;
  }

  const db = await getMongoDb();
  const record = await db.collection<RestPreviewIntegrationDoc>('integrations').findOne(
    { company_id: ctx.company_id, integration_id: integrationId },
    { projection: { _id: 0 }, session },
  );
  if (!record) {
    throw new IntegrationNotFoundError(integrationId);
  }
  return record;
}

function parseRecordConfig(record: RestPreviewIntegrationRecord): RestStoredConfig {
  if (record.source_type !== 'rest' || record.status !== 'connected') {
    throw new IntegrationValidationError('The REST integration is not available for preview.');
  }
  RestD7ReadinessSchema.parse(record.rest_readiness ?? REST_LOCAL_READINESS);
  if (record.rest_config == null) {
    throw new IntegrationValidationError('The REST integration is not configured.');
  }
  return RestStoredConfigSchema.parse(record.rest_config);
}

function parseRecordCheckpoint(record: RestPreviewIntegrationRecord): RestCheckpointV1 | null {
  return record.rest_checkpoint_v1 == null
    ? null
    : RestCheckpointV1Schema.parse(record.rest_checkpoint_v1);
}

function parseRecordPreview(record: RestPreviewIntegrationRecord): RestPreviewBinding | null {
  return record.rest_preview == null
    ? null
    : RestPreviewBindingSchema.parse(record.rest_preview);
}

async function loadPrivateMappings(
  ctx: RequestContext,
  integrationId: string,
  session?: ClientSession,
): Promise<FieldMappingEntry[]> {
  if (isMemoryStubMode()) {
    const mappings = ecosystemStore.fieldMappings
      .filter(
        (entry) =>
          entry.company_id === ctx.company_id &&
          entry.integration_id === integrationId,
      )
      .map((entry) => ({
        source_field: entry.source_field,
        target_field: entry.target_field,
        transform: entry.transform,
        required: entry.required,
      }));
    return parseRestMappings(mappings);
  }

  const db = await getMongoDb();
  const docs = await db
    .collection<RestFieldMappingDoc>('integration_field_mappings')
    .find(
      { company_id: ctx.company_id, integration_id: integrationId },
      {
        projection: {
          _id: 0,
          source_field: 1,
          target_field: 1,
          transform: 1,
          required: 1,
        },
        session,
      },
    )
    .toArray();
  return parseRestMappings(docs);
}

function parsePrivateIdentity(doc: PrivateExternalIdentityDoc): RestExistingIdentity & {
  external_id: string;
} {
  if (
    typeof doc.talent_id !== 'string' ||
    typeof doc.source_talent_id !== 'string' ||
    (doc.content_hash !== null && typeof doc.content_hash !== 'string')
  ) {
    throw new IntegrationValidationError('A stored external identity is invalid.');
  }
  const sourceState = RestSourceStateSchema.parse(doc.source_state ?? 'active');
  return {
    external_id: doc.source_talent_id,
    talent_id: doc.talent_id,
    content_hash: doc.content_hash,
    source_state: sourceState,
  };
}

export async function loadRestExistingIdentities(
  ctx: RequestContext,
  integrationId: string,
  externalIds: readonly string[],
): Promise<Map<string, RestExistingIdentity>> {
  const uniqueIds = [...new Set(externalIds.filter((value) => value.length > 0))];
  const identities = new Map<string, RestExistingIdentity>();
  if (uniqueIds.length === 0) {
    return identities;
  }

  if (isMemoryStubMode()) {
    const idSet = new Set(uniqueIds);
    for (const rawEntry of ecosystemStore.externalIdentities) {
      const entry = rawEntry as unknown as PrivateExternalIdentityDoc;
      if (
        entry.company_id === ctx.company_id &&
        entry.source_id === integrationId &&
        idSet.has(entry.source_talent_id)
      ) {
        const identity = parsePrivateIdentity(entry);
        identities.set(identity.external_id, identity);
      }
    }
    return identities;
  }

  const db = await getMongoDb();
  const docs = await db
    .collection<PrivateExternalIdentityDoc>('talent_external_identities')
    .find(
      {
        company_id: ctx.company_id,
        source_id: integrationId,
        source_talent_id: { $in: uniqueIds },
      },
      {
        projection: {
          _id: 0,
          company_id: 1,
          source_id: 1,
          source_talent_id: 1,
          talent_id: 1,
          content_hash: 1,
          source_state: 1,
        },
      },
    )
    .toArray();
  for (const doc of docs) {
    const identity = parsePrivateIdentity(doc);
    identities.set(identity.external_id, identity);
  }
  return identities;
}

function assertAscendingSourceOrder(records: readonly RestEvaluatedRecord[]): void {
  let previous: { updatedAt: string; externalId: string } | null = null;
  for (const record of records) {
    if (record.source_updated_at === null || record.external_id === null) {
      continue;
    }
    const current = {
      updatedAt: record.source_updated_at,
      externalId: record.external_id,
    };
    if (
      previous !== null &&
      (current.updatedAt < previous.updatedAt ||
        (current.updatedAt === previous.updatedAt &&
          current.externalId < previous.externalId))
    ) {
      throw new IntegrationValidationError(
        'The REST source records are not in ascending source order.',
      );
    }
    previous = current;
  }
}

function exactLeaseEquals(
  active: ReturnType<typeof RestOperationLeaseSchema.parse>,
  operation: RestOperationHandle,
): boolean {
  return (
    active.operation_id === operation.operation_id &&
    active.operation_kind === operation.operation_kind &&
    active.lease_epoch === operation.lease_epoch &&
    active.acquired_at === operation.acquired_at &&
    active.expires_at === operation.expires_at
  );
}

function requireExactOperation(
  record: {
    rest_operation_epoch?: number;
    rest_active_operation?: unknown;
  },
  operation: RestOperationHandle,
  nowIso: string,
): void {
  const active =
    record.rest_active_operation == null
      ? null
      : RestOperationLeaseSchema.parse(record.rest_active_operation);
  if (
    record.rest_operation_epoch !== operation.lease_epoch ||
    active === null ||
    !exactLeaseEquals(active, operation) ||
    new Date(active.expires_at).getTime() <= new Date(nowIso).getTime()
  ) {
    throw new IntegrationConflictError('The REST preview operation no longer owns the lease.');
  }
}

function requireBoundCredential(config: RestStoredConfig): RestCredentialBinding {
  if (config.credential_binding === null) {
    throw new IntegrationValidationError('The REST credential binding is missing.');
  }
  return RestCredentialBindingSchema.parse(config.credential_binding);
}

function requireValidRestCredentialBinding(
  ctx: RequestContext,
  integrationId: string,
  config: RestStoredConfig,
  configHash: string,
): RestCredentialBinding {
  const binding = requireBoundCredential(config);
  const credential = config.credential;
  if (
    credential === null ||
    !credential.has_secret ||
    credential.revoked_at !== null ||
    binding.company_id !== ctx.company_id ||
    binding.integration_id !== integrationId ||
    binding.canonical_origin !== config.base_origin ||
    binding.config_revision !== configHash ||
    binding.credential_id !== credential.credential_id ||
    binding.credential_type !== credential.credential_type ||
    binding.bound_by !== config.d7.responsible_admin_id
  ) {
    throw new IntegrationConflictError('The REST credential binding changed.');
  }

  for (const header of config.custom_headers) {
    if (header.kind === 'secret' && header.credential_id !== binding.credential_id) {
      throw new IntegrationConflictError('The REST credential binding changed.');
    }
  }
  return binding;
}

function requireCurrentCheckpointWindow(
  checkpoint: RestCheckpointV1 | null,
  cursor: string | null,
  updatedAt: string | null | undefined,
): void {
  if (
    (checkpoint?.continuation_token ?? null) !== cursor ||
    (checkpoint?.watermark?.updated_at ?? null) !== (updatedAt ?? null)
  ) {
    throw new IntegrationConflictError('The REST checkpoint changed during preview.');
  }
}

function previewWindowHash(input: {
  canonicalOrigin: string;
  firstPageCursorFingerprint: string | null;
  watermarkUpdatedAt: string | null;
  nextCursorFingerprint: string | null;
  records: readonly Record<string, unknown>[];
}): string {
  return computeRestStableHash({
    canonical_origin: input.canonicalOrigin,
    first_page_cursor_fingerprint: input.firstPageCursorFingerprint,
    watermark_updated_at: input.watermarkUpdatedAt,
    next_cursor_fingerprint: input.nextCursorFingerprint,
    records: input.records,
  });
}

function computePreviewHash(input: {
  records: readonly RestEvaluatedRecord[];
  configHash: string;
  mappingHash: string;
  d7Hash: string;
  credentialBindingHash: string;
  sourceWindowHash: string;
  canonicalOrigin: string;
  firstPageCursorFingerprint: string | null;
  counts: RestPreviewBinding['counts'];
  truncated: boolean;
}): string {
  return computeRestStableHash({
    config_hash: input.configHash,
    mapping_hash: input.mappingHash,
    d7_hash: input.d7Hash,
    credential_binding_hash: input.credentialBindingHash,
    source_window_hash: input.sourceWindowHash,
    canonical_origin: input.canonicalOrigin,
    first_page_cursor_fingerprint: input.firstPageCursorFingerprint,
    page_number: 1,
    counts: input.counts,
    truncated: input.truncated,
    records: input.records.map((record) => ({
      row_number: record.row_number,
      action: record.action,
      reason_code: record.reason_code,
      external_id: record.external_id,
    })),
  });
}

export interface RestPreviewPageProof {
  evaluation: RestRecordsEvaluationResult;
  mappingHash: string;
  d7Hash: string;
  credentialBindingHash: string;
  sourceWindowHash: string;
  firstPageCursorFingerprint: string | null;
  previewHash: string;
  counts: RestPreviewBinding['counts'];
  truncated: boolean;
}

export async function buildRestPreviewPageProof(
  ctx: RequestContext,
  integrationId: string,
  config: RestStoredConfig,
  mappings: readonly FieldMappingEntry[],
  cursor: string | null,
  updatedAt: string | null | undefined,
  records: readonly Record<string, unknown>[],
  nextCursor: string | null,
  operationConfigHash?: string,
  expectedMappingHash?: string,
): Promise<RestPreviewPageProof> {
  const storedConfig = RestStoredConfigSchema.parse(config);
  const parsedMappings = parseRestMappings(mappings);
  const computedConfigHash = computeRestConfigHash(storedConfig);
  const mappingHash = computeRestMappingHash(parsedMappings);
  if (
    operationConfigHash !== undefined &&
    operationConfigHash !== computedConfigHash
  ) {
    throw new IntegrationConflictError('The REST operation configuration changed.');
  }
  if (expectedMappingHash !== undefined && expectedMappingHash !== mappingHash) {
    throw new IntegrationConflictError('The REST preview field mappings changed.');
  }

  const previewRecords = records.slice(0, REST_LIMITS.maxPreviewRecords);
  const firstEvaluation = evaluateRestRecords({
    companyId: ctx.company_id,
    integrationId,
    records: previewRecords,
    mappings: parsedMappings,
    config: storedConfig,
  });
  const externalIds = firstEvaluation.records.flatMap((record) =>
    record.external_id === null ? [] : [record.external_id],
  );
  const existingIdentities = await loadRestExistingIdentities(
    ctx,
    integrationId,
    externalIds,
  );
  const evaluation = evaluateRestRecords({
    companyId: ctx.company_id,
    integrationId,
    records: previewRecords,
    mappings: parsedMappings,
    config: storedConfig,
    existingIdentities,
  });
  assertAscendingSourceOrder(evaluation.records);

  const truncated =
    records.length > REST_LIMITS.maxPreviewRecords || nextCursor !== null;
  const firstPageCursorFingerprint = cursorFingerprint(cursor);
  const sourceWindowHash = previewWindowHash({
    canonicalOrigin: storedConfig.base_origin,
    firstPageCursorFingerprint,
    watermarkUpdatedAt: updatedAt ?? null,
    nextCursorFingerprint: cursorFingerprint(nextCursor),
    records: previewRecords,
  });
  const d7Hash = computeRestD7Hash(storedConfig.d7);
  const credentialBindingHash = computeRestCredentialBindingHash(
    requireValidRestCredentialBinding(
      ctx,
      integrationId,
      storedConfig,
      operationConfigHash ?? computedConfigHash,
    ),
  );
  const counts = evaluation.summary;
  const previewHash = computePreviewHash({
    records: evaluation.records,
    configHash: operationConfigHash ?? computedConfigHash,
    mappingHash,
    d7Hash,
    credentialBindingHash,
    sourceWindowHash,
    canonicalOrigin: storedConfig.base_origin,
    firstPageCursorFingerprint,
    counts,
    truncated,
  });

  return {
    evaluation,
    mappingHash,
    d7Hash,
    credentialBindingHash,
    sourceWindowHash,
    firstPageCursorFingerprint,
    previewHash,
    counts,
    truncated,
  };
}

export async function validateRestConfirmedPreviewForPage(
  ctx: RequestContext,
  integrationId: string,
  operation: RestOperationHandle,
  config: RestStoredConfig,
  mappings: readonly FieldMappingEntry[],
  cursor: string | null,
  updatedAt: string | null | undefined,
  records: readonly Record<string, unknown>[],
  nextCursor: string | null,
): Promise<{ proof: RestPreviewPageProof; binding: RestPreviewBinding }> {
  const runtime = await loadRestIntegrationRuntime(ctx, integrationId);
  const binding = runtime.preview;
  if (binding === null) {
    throw new IntegrationValidationError('The REST preview does not exist.');
  }
  if (
    binding.company_id !== ctx.company_id ||
    binding.integration_id !== integrationId ||
    binding.status !== 'confirmed'
  ) {
    throw new IntegrationValidationError('The REST preview is not confirmed.');
  }
  if (new Date(binding.expires_at).getTime() <= Date.now()) {
    throw new IntegrationValidationError('The REST preview has expired.');
  }

  const storedConfig = RestStoredConfigSchema.parse(config);
  const configHash = computeRestConfigHash(storedConfig);
  if (
    operation.company_id !== ctx.company_id ||
    operation.integration_id !== integrationId ||
    operation.config_hash !== configHash ||
    operation.canonical_host !== canonicalHost(storedConfig.base_origin) ||
    runtime.configHash !== configHash ||
    runtime.integration.integration_id !== integrationId ||
    runtime.integration.status !== 'connected'
  ) {
    throw new IntegrationConflictError('The REST operation configuration changed.');
  }
  requireExactOperation(
    {
      rest_operation_epoch: runtime.operationEpoch,
      rest_active_operation: runtime.activeOperation,
    },
    operation,
    new Date().toISOString(),
  );

  const runtimeCredentialBindingHash = computeRestCredentialBindingHash(
    requireValidRestCredentialBinding(
      ctx,
      integrationId,
      runtime.storedConfig,
      runtime.configHash,
    ),
  );
  const credentialBindingHash = computeRestCredentialBindingHash(
    requireValidRestCredentialBinding(
      ctx,
      integrationId,
      storedConfig,
      configHash,
    ),
  );
  if (
    runtime.storedConfig.base_origin !== storedConfig.base_origin ||
    runtimeCredentialBindingHash !== credentialBindingHash
  ) {
    throw new IntegrationConflictError('The REST credential binding changed.');
  }

  requireCurrentCheckpointWindow(runtime.checkpoint, cursor, updatedAt);
  const proof = await buildRestPreviewPageProof(
    ctx,
    integrationId,
    storedConfig,
    mappings,
    cursor,
    updatedAt,
    records,
    nextCursor,
    operation.config_hash,
  );

  const nowMs = Date.now();
  requireExactOperation(
    {
      rest_operation_epoch: runtime.operationEpoch,
      rest_active_operation: runtime.activeOperation,
    },
    operation,
    new Date(nowMs).toISOString(),
  );
  if (new Date(binding.expires_at).getTime() <= nowMs) {
    throw new IntegrationValidationError('The REST preview has expired.');
  }
  if (
    runtime.checkpoint !== null &&
    (runtime.checkpoint.config_hash !== operation.config_hash ||
      runtime.checkpoint.mapping_hash !== proof.mappingHash)
  ) {
    throw new IntegrationConflictError('The REST checkpoint binding changed.');
  }
  if (
    binding.preview_hash !== proof.previewHash ||
    binding.config_hash !== operation.config_hash ||
    binding.mapping_hash !== proof.mappingHash ||
    binding.d7_hash !== proof.d7Hash ||
    binding.credential_binding_hash !== proof.credentialBindingHash ||
    binding.source_window_hash !== proof.sourceWindowHash ||
    binding.canonical_origin !== storedConfig.base_origin ||
    binding.first_page_cursor_fingerprint !==
      proof.firstPageCursorFingerprint ||
    computeRestStableHash(binding.counts) !== computeRestStableHash(proof.counts) ||
    binding.truncated !== proof.truncated
  ) {
    throw new IntegrationValidationError(
      'The confirmed REST preview does not match this page.',
    );
  }

  return { proof, binding };
}

async function auditRestPreview(
  ctx: RequestContext,
  action: 'integration.rest_previewed' | 'integration.rest_preview_confirmed',
  integrationId: string,
  binding: RestPreviewBinding,
  session?: ClientSession,
): Promise<void> {
  await recordAuditEvent(
    {
      ctx,
      action,
      entity_type: 'integration',
      entity_id: integrationId,
      outcome: 'success',
      source: 'api',
      metadata: {
        config_hash: binding.config_hash,
        preview_hash: binding.preview_hash,
        canonical_host: canonicalHost(binding.canonical_origin),
        counts: binding.counts,
        truncated: binding.truncated,
      },
    },
    { session, critical: true },
  );
}

async function persistCreatedRestPreview(
  ctx: RequestContext,
  integrationId: string,
  operation: RestOperationHandle,
  draft: Omit<
    RestPreviewBinding,
    'preview_id' | 'created_at' | 'expires_at' | 'confirmed_at' | 'consumed_at'
  >,
  cursor: string | null,
  updatedAt: string | undefined,
): Promise<RestPreviewBinding> {
  return withTransaction(async (session) => {
    const record = await loadPreviewRecord(ctx, integrationId, session);
    const config = parseRecordConfig(record);
    const configHash = computeRestConfigHash(config);
    requireExactOperation(record, operation, new Date().toISOString());
    if (configHash !== operation.config_hash || configHash !== draft.config_hash) {
      throw new IntegrationConflictError('The REST configuration changed during preview.');
    }

    const checkpoint = parseRecordCheckpoint(record);
    requireCurrentCheckpointWindow(checkpoint, cursor, updatedAt);
    const mappings = await loadPrivateMappings(ctx, integrationId, session);
    const binding = requireBoundCredential(config);
    const mappingHash = computeRestMappingHash(mappings);
    const d7Hash = computeRestD7Hash(config.d7);
    const credentialBindingHash = computeRestCredentialBindingHash(binding);
    if (
      mappingHash !== draft.mapping_hash ||
      d7Hash !== draft.d7_hash ||
      credentialBindingHash !== draft.credential_binding_hash ||
      config.base_origin !== draft.canonical_origin
    ) {
      throw new IntegrationConflictError('The REST preview binding changed.');
    }
    const nextCheckpoint = checkpoint
      ? RestCheckpointV1Schema.parse({
          ...checkpoint,
          continuation_token:
            checkpoint.config_hash === configHash ? checkpoint.continuation_token : null,
          mapping_hash: mappingHash,
        })
      : null;

    const now = new Date();
    const preview = RestPreviewBindingSchema.parse({
      ...draft,
      preview_id: randomUUID(),
      created_at: now.toISOString(),
      expires_at: new Date(now.getTime() + PREVIEW_EXPIRY_MS).toISOString(),
      confirmed_at: null,
      consumed_at: null,
    });

    if (isMemoryStubMode()) {
      const memoryRecord = record as MemoryRestPreviewIntegration;
      memoryRecord.rest_preview = preview;
      memoryRecord.rest_checkpoint_v1 = nextCheckpoint;
    } else {
      const db = await getMongoDb();
      const filter: Filter<RestPreviewIntegrationDoc> = {
        company_id: ctx.company_id,
        integration_id: integrationId,
        source_type: 'rest',
        status: 'connected',
        rest_operation_epoch: operation.lease_epoch,
        'rest_active_operation.operation_id': operation.operation_id,
        'rest_active_operation.operation_kind': operation.operation_kind,
        'rest_active_operation.lease_epoch': operation.lease_epoch,
        'rest_active_operation.acquired_at': operation.acquired_at,
        'rest_active_operation.expires_at': operation.expires_at,
        'rest_config.credential_binding.config_revision': operation.config_hash,
      };
      const updated = await db.collection<RestPreviewIntegrationDoc>('integrations')
        .findOneAndUpdate(
          filter,
          {
            $set: {
              rest_preview: preview,
              rest_checkpoint_v1: nextCheckpoint,
              updated_at: now.toISOString(),
            },
          },
          { returnDocument: 'after', projection: { _id: 0 }, session },
        );
      if (!updated) {
        throw new IntegrationConflictError('The REST preview operation lost ownership.');
      }
    }

    await auditRestPreview(
      ctx,
      'integration.rest_previewed',
      integrationId,
      preview,
      session,
    );
    return preview;
  });
}

export async function createRestPreview(
  ctx: RequestContext,
  integrationId: string,
  options?: CreateRestPreviewOptions,
): Promise<RestPreviewPublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  const integration = await getIntegration(ctx, integrationId);
  requireRestSource(integration);
  const mappingState = await getFieldMappings(ctx, integrationId);
  const mappings = parseRestMappings(mappingState.mappings);
  const mappingHash = computeRestMappingHash(mappings);
  const operation = await acquireRestOperation(ctx, integrationId, 'preview');

  try {
    const runtime = await loadRestIntegrationRuntime(ctx, integrationId);
    if (runtime.configHash !== operation.config_hash) {
      throw new IntegrationConflictError('The REST operation configuration changed.');
    }
    const cursor = runtime.checkpoint?.continuation_token ?? null;
    const updatedAt = runtime.checkpoint?.watermark?.updated_at;
    const { config, page } = await requestRestOperationPage(
      ctx,
      integrationId,
      operation,
      { cursor, updatedAt, transport: options?.transport },
    );
    if (computeRestConfigHash(config) !== operation.config_hash) {
      throw new IntegrationConflictError('The REST operation configuration changed.');
    }

    const proof = await buildRestPreviewPageProof(
      ctx,
      integrationId,
      config,
      mappings,
      cursor,
      updatedAt,
      page.records,
      page.next_cursor,
      operation.config_hash,
      mappingHash,
    );

    const preview = await persistCreatedRestPreview(
      ctx,
      integrationId,
      operation,
      {
        company_id: ctx.company_id,
        integration_id: integrationId,
        status: 'staged',
        preview_hash: proof.previewHash,
        config_hash: operation.config_hash,
        mapping_hash: proof.mappingHash,
        d7_hash: proof.d7Hash,
        credential_binding_hash: proof.credentialBindingHash,
        source_window_hash: proof.sourceWindowHash,
        canonical_origin: config.base_origin,
        first_page_cursor_fingerprint: proof.firstPageCursorFingerprint,
        page_number: 1,
        counts: proof.counts,
        truncated: proof.truncated,
        created_by: ctx.recruiter_id,
      },
      cursor,
      updatedAt,
    );
    return toPublicRestPreview(preview);
  } finally {
    await releaseRestOperation(ctx, integrationId, operation);
  }
}

function requireConfirmablePreview(
  preview: RestPreviewBinding,
  inputHash: string,
  ctx: RequestContext,
  integrationId: string,
  config: RestStoredConfig,
  mappingHash: string,
  checkpoint: RestCheckpointV1 | null,
  nowMs: number,
): RestPreviewBinding {
  if (
    preview.company_id !== ctx.company_id ||
    preview.integration_id !== integrationId ||
    preview.status !== 'staged'
  ) {
    throw new IntegrationValidationError('The REST preview is not confirmable.');
  }
  if (new Date(preview.expires_at).getTime() <= nowMs) {
    throw new IntegrationValidationError('The REST preview has expired.');
  }
  if (preview.preview_hash !== inputHash) {
    throw new IntegrationValidationError('The REST preview confirmation does not match.');
  }
  const binding = requireBoundCredential(config);
  const configHash = computeRestConfigHash(config);
  const d7Hash = computeRestD7Hash(config.d7);
  const credentialBindingHash = computeRestCredentialBindingHash(binding);
  if (
    preview.config_hash !== configHash ||
    preview.mapping_hash !== mappingHash ||
    preview.d7_hash !== d7Hash ||
    preview.credential_binding_hash !== credentialBindingHash ||
    preview.canonical_origin !== config.base_origin ||
    preview.first_page_cursor_fingerprint !==
      cursorFingerprint(checkpoint?.continuation_token ?? null)
  ) {
    throw new IntegrationValidationError('The REST preview binding is stale.');
  }
  return preview;
}

export async function confirmRestPreview(
  ctx: RequestContext,
  integrationId: string,
  input: unknown,
): Promise<RestPreviewPublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  const parsed = RestConfirmationBodySchema.parse(input);
  const integration = await getIntegration(ctx, integrationId);
  requireRestSource(integration);

  return withTransaction(async (session) => {
    const record = await loadPreviewRecord(ctx, integrationId, session);
    const config = parseRecordConfig(record);
    const preview = parseRecordPreview(record);
    if (preview === null) {
      throw new IntegrationValidationError('The REST preview does not exist.');
    }
    const mappings = await loadPrivateMappings(ctx, integrationId, session);
    const mappingHash = computeRestMappingHash(mappings);
    const checkpoint = parseRecordCheckpoint(record);
    const now = new Date();
    const current = requireConfirmablePreview(
      preview,
      parsed.preview_hash,
      ctx,
      integrationId,
      config,
      mappingHash,
      checkpoint,
      now.getTime(),
    );
    const confirmed = RestPreviewBindingSchema.parse({
      ...current,
      status: 'confirmed',
      confirmed_at: now.toISOString(),
    });

    if (isMemoryStubMode()) {
      (record as MemoryRestPreviewIntegration).rest_preview = confirmed;
    } else {
      const db = await getMongoDb();
      const filter: Filter<RestPreviewIntegrationDoc> = {
        company_id: ctx.company_id,
        integration_id: integrationId,
        source_type: 'rest',
        status: 'connected',
        'rest_config.credential_binding.config_revision': confirmed.config_hash,
        'rest_preview.preview_id': current.preview_id,
        'rest_preview.company_id': ctx.company_id,
        'rest_preview.integration_id': integrationId,
        'rest_preview.status': 'staged',
        'rest_preview.preview_hash': parsed.preview_hash,
        'rest_preview.config_hash': current.config_hash,
        'rest_preview.mapping_hash': current.mapping_hash,
        'rest_preview.d7_hash': current.d7_hash,
        'rest_preview.credential_binding_hash': current.credential_binding_hash,
        'rest_preview.source_window_hash': current.source_window_hash,
        'rest_preview.canonical_origin': current.canonical_origin,
        'rest_preview.first_page_cursor_fingerprint':
          current.first_page_cursor_fingerprint,
      };
      const updated = await db.collection<RestPreviewIntegrationDoc>('integrations')
        .findOneAndUpdate(
          filter,
          { $set: { rest_preview: confirmed, updated_at: now.toISOString() } },
          { returnDocument: 'after', projection: { _id: 0 }, session },
        );
      if (!updated) {
        throw new IntegrationConflictError('The REST preview changed before confirmation.');
      }
    }

    await auditRestPreview(
      ctx,
      'integration.rest_preview_confirmed',
      integrationId,
      confirmed,
      session,
    );
    return toPublicRestPreview(confirmed);
  });
}

export async function getRestPreview(
  ctx: RequestContext,
  integrationId: string,
): Promise<RestPreviewPublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  const integration = await getIntegration(ctx, integrationId);
  requireRestSource(integration);
  const record = await loadPreviewRecord(ctx, integrationId);
  const preview = parseRecordPreview(record);
  if (preview === null) {
    throw new IntegrationValidationError('The REST preview does not exist.');
  }
  return toPublicRestPreview(preview);
}

export const previewRestIntegration = createRestPreview;
export const confirmRestIntegration = confirmRestPreview;
export const confirmRestIntegrationPreview = confirmRestPreview;
