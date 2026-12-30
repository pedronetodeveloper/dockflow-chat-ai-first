import { createHash } from 'node:crypto';
import type { ClientSession } from 'mongodb';
import { z } from 'zod';
import { assertRole, AuthError, type RequestContext } from '@/lib/auth/context';
import { getMongoDb, isMemoryStubMode } from '@/lib/db/mongo';
import { withTransaction } from '@/lib/db/transactions';
import { ecosystemStore } from '@/lib/ecosystemStore';
import {
  getIntegration,
  IntegrationNotFoundError,
  IntegrationValidationError,
  type IntegrationPublic,
} from '@/lib/integrations';
import {
  REST_LOCAL_READINESS,
  RestCheckpointPublicV1Schema,
  RestCheckpointV1Schema,
  RestConfigInputSchema,
  RestConfigStatePublicSchema,
  RestCredentialBindingSchema,
  RestCredentialMetadataSchema,
  RestCredentialRotateInputSchema,
  RestCredentialWriteInputSchema,
  RestD7MetadataSchema,
  RestD7ReadinessSchema,
  RestOperationLeaseSchema,
  RestPreviewBindingSchema,
  RestRateWindowSchema,
  RestStoredConfigSchema,
  type RestCheckpointV1,
  type RestConfig,
  type RestConfigStatePublic,
  type RestCredentialMetadata,
  type RestCredentialWriteInput,
  type RestD7Readiness,
  type RestOperationLease,
  type RestPreviewBinding,
  type RestRateWindow,
  type RestStoredConfig,
} from '@/lib/integrations/restSchemas';
import { recordAuditEvent } from '@/lib/security/audit';
import {
  revokeCredential,
  rotateCredential,
  storeCredential,
  type CredentialPublic,
} from '@/lib/security/credentials';

interface RestIntegrationDoc extends IntegrationPublic {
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

type MemoryIntegration = (typeof ecosystemStore.integrations)[number];
type RestIntegrationRecord = MemoryIntegration | RestIntegrationDoc;

export interface RestIntegrationRuntime {
  integration: IntegrationPublic;
  storedConfig: RestStoredConfig;
  configHash: string;
  checkpoint: RestCheckpointV1 | null;
  preview: RestPreviewBinding | null;
  activeOperation: RestOperationLease | null;
  rateWindow: RestRateWindow | null;
  operationEpoch: number;
  readiness: RestD7Readiness;
}

const RestOperationEpochSchema = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER);

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function stableJsonScalar(value: null | string | number | boolean): string {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new TypeError('REST configuration contains a non-serializable scalar.');
  }
  return serialized;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return stableJsonScalar(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError('REST configuration contains a non-finite number.');
    }
    return stableJsonScalar(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError('REST configuration contains an unsupported object.');
    }

    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
      .join(',')}}`;
  }

  throw new TypeError('REST configuration contains a non-serializable value.');
}

function normalizeRestConfig(config: RestConfig | RestStoredConfig): RestConfig {
  const configRecord: Record<string, unknown> = { ...config };
  delete configRecord.credential_binding;
  delete configRecord.credential;
  return RestConfigInputSchema.parse(configRecord);
}

export function computeRestConfigHash(config: RestConfig | RestStoredConfig): string {
  return sha256(stableStringify(normalizeRestConfig(config)));
}

function parseStoredConfig(record: RestIntegrationRecord): RestStoredConfig | null {
  return record.rest_config == null ? null : RestStoredConfigSchema.parse(record.rest_config);
}

function parseStoredCheckpoint(record: RestIntegrationRecord): RestCheckpointV1 | null {
  return record.rest_checkpoint_v1 == null
    ? null
    : RestCheckpointV1Schema.parse(record.rest_checkpoint_v1);
}

export function resetRestContinuation(
  checkpoint: RestCheckpointV1 | null,
  nextConfigHash: string,
): RestCheckpointV1 | null {
  if (!checkpoint) {
    return null;
  }

  return RestCheckpointV1Schema.parse({
    ...checkpoint,
    continuation_token: null,
    config_hash: nextConfigHash,
  });
}

function parseStoredPreview(record: RestIntegrationRecord): RestPreviewBinding | null {
  return record.rest_preview == null
    ? null
    : RestPreviewBindingSchema.parse(record.rest_preview);
}

function parseActiveOperation(record: RestIntegrationRecord): RestOperationLease | null {
  return record.rest_active_operation == null
    ? null
    : RestOperationLeaseSchema.parse(record.rest_active_operation);
}

function parseRateWindow(record: RestIntegrationRecord): RestRateWindow | null {
  return record.rest_rate_window == null
    ? null
    : RestRateWindowSchema.parse(record.rest_rate_window);
}

function parseOperationEpoch(record: RestIntegrationRecord): number {
  return RestOperationEpochSchema.parse(record.rest_operation_epoch ?? 0);
}

function parseReadiness(record: RestIntegrationRecord): RestD7Readiness {
  return RestD7ReadinessSchema.parse(record.rest_readiness ?? REST_LOCAL_READINESS);
}

function requireRestSource(sourceType: IntegrationPublic['source_type']): void {
  if (sourceType !== 'rest') {
    throw new IntegrationValidationError('Only REST integrations support this operation.');
  }
}

async function requireRestIntegration(
  ctx: RequestContext,
  integrationId: string,
): Promise<IntegrationPublic> {
  const integration = await getIntegration(ctx, integrationId);
  requireRestSource(integration.source_type);
  return integration;
}

async function loadRestIntegrationRecord(
  ctx: RequestContext,
  integrationId: string,
  session?: ClientSession,
): Promise<RestIntegrationRecord> {
  if (isMemoryStubMode()) {
    const item = ecosystemStore.integrations.find(
      (entry) => entry.integration_id === integrationId,
    );
    if (!item) {
      throw new IntegrationNotFoundError(integrationId);
    }
    return item;
  }

  const db = await getMongoDb();
  const record = await db.collection<RestIntegrationDoc>('integrations').findOne(
    { company_id: ctx.company_id, integration_id: integrationId },
    { projection: { _id: 0 }, session },
  );
  if (!record) {
    throw new IntegrationNotFoundError(integrationId);
  }
  return record;
}

function requireConfiguredRestRecord(record: RestIntegrationRecord): RestStoredConfig {
  requireRestSource(record.source_type);
  const storedConfig = parseStoredConfig(record);
  if (!storedConfig) {
    throw new IntegrationValidationError('The REST integration is not configured.');
  }
  return storedConfig;
}

function toPublicRestCheckpoint(checkpoint: RestCheckpointV1 | null) {
  if (!checkpoint) {
    return null;
  }

  return RestCheckpointPublicV1Schema.parse({
    watermark: checkpoint.watermark
      ? {
          updated_at: checkpoint.watermark.updated_at,
          external_id_fingerprint: sha256(checkpoint.watermark.external_id),
        }
      : null,
    continuation_token_fingerprint: checkpoint.continuation_token
      ? sha256(checkpoint.continuation_token)
      : null,
    window_floor: checkpoint.window_floor,
    last_committed_page: checkpoint.last_committed_page,
    config_hash: checkpoint.config_hash,
    mapping_hash: checkpoint.mapping_hash,
    last_committed_at: checkpoint.last_committed_at,
  });
}

function toPublicRestState(record: RestIntegrationRecord): RestConfigStatePublic {
  const storedConfig = parseStoredConfig(record);
  const readiness = parseReadiness(record);
  if (!storedConfig) {
    return RestConfigStatePublicSchema.parse({
      integration_id: record.integration_id,
      configured: false,
      readiness,
      config: null,
    });
  }

  const config = normalizeRestConfig(storedConfig);
  const checkpoint = parseStoredCheckpoint(record);
  return RestConfigStatePublicSchema.parse({
    integration_id: record.integration_id,
    configured: true,
    config: {
      ...config,
      custom_headers: storedConfig.custom_headers.map((header) => ({
        name: header.name,
        kind: header.kind,
        has_value: true,
        value_fingerprint: header.kind === 'literal' ? sha256(header.value) : null,
      })),
      readiness,
      credential: storedConfig.credential,
      rest_checkpoint_v1: toPublicRestCheckpoint(checkpoint),
    },
  });
}

async function persistRestState(
  ctx: RequestContext,
  integrationId: string,
  record: RestIntegrationRecord,
  storedConfig: RestStoredConfig,
  checkpoint: RestCheckpointV1 | null,
  session?: ClientSession,
): Promise<RestIntegrationRecord> {
  if (isMemoryStubMode()) {
    const memoryRecord = record as MemoryIntegration;
    memoryRecord.rest_config = storedConfig;
    memoryRecord.rest_checkpoint_v1 = checkpoint;
    memoryRecord.rest_preview = null;
    return memoryRecord;
  }

  const db = await getMongoDb();
  const updated = await db.collection<RestIntegrationDoc>('integrations').findOneAndUpdate(
    { company_id: ctx.company_id, integration_id: integrationId },
    {
      $set: {
        rest_config: storedConfig,
        rest_checkpoint_v1: checkpoint,
        rest_preview: null,
        updated_at: new Date().toISOString(),
      },
    },
    { returnDocument: 'after', projection: { _id: 0 }, session },
  );
  if (!updated) {
    throw new IntegrationNotFoundError(integrationId);
  }
  return updated;
}

function canonicalHost(baseOrigin: string): string {
  return new URL(baseOrigin).host;
}

async function auditRestMutation(
  ctx: RequestContext,
  action: string,
  integrationId: string,
  config: RestConfig,
  metadata: Record<string, unknown>,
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
        source_type: 'rest',
        canonical_host: canonicalHost(config.base_origin),
        config_hash: computeRestConfigHash(config),
        ...metadata,
      },
    },
    { session, critical: true },
  );
}

function toRestCredentialMetadata(credential: CredentialPublic): RestCredentialMetadata {
  return RestCredentialMetadataSchema.parse({
    credential_id: credential.credential_id,
    credential_type: credential.credential_type,
    has_secret: credential.has_secret,
    key_version: credential.key_version,
    rotated_at: credential.rotated_at,
    revoked_at: credential.revoked_at,
  });
}

function requireBoundCredential(
  config: RestStoredConfig,
  credentialId: string,
) {
  const binding = config.credential_binding;
  if (!binding || binding.credential_id !== credentialId) {
    throw new IntegrationValidationError('The credential is not bound to this REST integration.');
  }
  return binding;
}

function assertSingleSecretHeaderCredentialReference(config: RestStoredConfig): void {
  const credentialIds = new Set(
    config.custom_headers
      .filter((header) => header.kind === 'secret')
      .map((header) => header.credential_id),
  );
  if (credentialIds.size > 1) {
    throw new IntegrationValidationError(
      'Secret custom headers must reference a single REST credential.',
    );
  }
}

function requireExactRestOwner(ctx: RequestContext, config: RestStoredConfig): void {
  if (config.d7.responsible_admin_id !== ctx.recruiter_id) {
    throw new IntegrationValidationError(
      'The authenticated administrator must own this REST integration.',
    );
  }
}

export async function getRestIntegrationState(
  ctx: RequestContext,
  integrationId: string,
): Promise<RestConfigStatePublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  await requireRestIntegration(ctx, integrationId);
  const record = await loadRestIntegrationRecord(ctx, integrationId);
  requireRestSource(record.source_type);
  return toPublicRestState(record);
}

export async function getRestConfig(
  ctx: RequestContext,
  integrationId: string,
): Promise<RestConfigStatePublic> {
  return getRestIntegrationState(ctx, integrationId);
}

export async function getRestStoredConfig(
  ctx: RequestContext,
  integrationId: string,
): Promise<RestStoredConfig | null> {
  assertRole(ctx, ['admin', 'recruiter']);
  await requireRestIntegration(ctx, integrationId);
  const record = await loadRestIntegrationRecord(ctx, integrationId);
  requireRestSource(record.source_type);
  return parseStoredConfig(record);
}

export async function loadRestIntegrationRuntime(
  ctx: RequestContext,
  integrationId: string,
): Promise<RestIntegrationRuntime> {
  assertRole(ctx, ['admin', 'recruiter']);
  const integration = await requireRestIntegration(ctx, integrationId);
  const record = await loadRestIntegrationRecord(ctx, integrationId);
  const storedConfig = requireConfiguredRestRecord(record);
  return {
    integration,
    storedConfig,
    configHash: computeRestConfigHash(storedConfig),
    checkpoint: parseStoredCheckpoint(record),
    preview: parseStoredPreview(record),
    activeOperation: parseActiveOperation(record),
    rateWindow: parseRateWindow(record),
    operationEpoch: parseOperationEpoch(record),
    readiness: parseReadiness(record),
  };
}

export async function saveRestConfig(
  ctx: RequestContext,
  integrationId: string,
  input: unknown,
): Promise<RestConfigStatePublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  await requireRestIntegration(ctx, integrationId);
  const rawInputIncludesCustomHeaders =
    input !== null &&
    typeof input === 'object' &&
    Object.getPrototypeOf(input) === Object.prototype &&
    Object.prototype.hasOwnProperty.call(input, 'custom_headers');
  const parsedInput = RestConfigInputSchema.parse(input);

  return withTransaction(async (session) => {
    const record = await loadRestIntegrationRecord(ctx, integrationId, session);
    requireRestSource(record.source_type);
    const existing = parseStoredConfig(record);
    const parsed = rawInputIncludesCustomHeaders || existing === null
      ? parsedInput
      : { ...parsedInput, custom_headers: existing.custom_headers };

    if (existing === null) {
      if (ctx.role !== 'admin') {
        throw new AuthError(
          403,
          'forbidden',
          'Only an administrator can configure a REST integration for the first time.',
        );
      }
      if (parsed.d7.responsible_admin_id !== ctx.recruiter_id) {
        throw new IntegrationValidationError(
          'The responsible administrator must match the authenticated administrator.',
        );
      }
    } else {
      if (parsed.d7.responsible_admin_id !== existing.d7.responsible_admin_id) {
        throw new IntegrationValidationError(
          'The REST integration owner cannot be changed while saving configuration.',
        );
      }
      if (ctx.role === 'admin') {
        requireExactRestOwner(ctx, existing);
      }
    }

    const configHash = computeRestConfigHash(parsed);
    const secretCredentialIds = new Set(
      parsed.custom_headers
        .filter((header) => header.kind === 'secret')
        .map((header) => header.credential_id),
    );
    const existingCredentialBinding = existing?.credential_binding ?? null;
    const originChanged = existing !== null && existing.base_origin !== parsed.base_origin;

    if (originChanged && ctx.role !== 'admin') {
      throw new IntegrationValidationError(
        'Only an administrator can change a REST integration origin.',
      );
    }
    if (
      existingCredentialBinding &&
      existingCredentialBinding.bound_by !== existing?.d7.responsible_admin_id
    ) {
      throw new IntegrationValidationError(
        'The credential binding must be owned by the responsible administrator.',
      );
    }
    if (
      existingCredentialBinding &&
      existingCredentialBinding.canonical_origin !== existing?.base_origin
    ) {
      throw new IntegrationValidationError(
        'The credential binding origin does not match the stored REST integration origin.',
      );
    }
    if (
      secretCredentialIds.size > 0 &&
      (!existingCredentialBinding ||
        [...secretCredentialIds].some(
          (credentialId) => credentialId !== existingCredentialBinding.credential_id,
        ))
    ) {
      throw new IntegrationValidationError(
        'Secret custom headers must reference the credential bound to this REST integration.',
      );
    }

    const configChanged = existing === null || computeRestConfigHash(existing) !== configHash;
    const credentialBinding =
      existingCredentialBinding !== null && !originChanged
        ? RestCredentialBindingSchema.parse({
            ...existingCredentialBinding,
            config_revision: configHash,
          })
        : null;
    const storedConfig = RestStoredConfigSchema.parse({
      ...parsed,
      credential_binding: credentialBinding,
      credential: credentialBinding ? existing?.credential ?? null : null,
    });
    const existingCheckpoint = parseStoredCheckpoint(record);
    const checkpoint = configChanged
      ? resetRestContinuation(existingCheckpoint, computeRestConfigHash(storedConfig))
      : existingCheckpoint;
    const updated = await persistRestState(
      ctx,
      integrationId,
      record,
      storedConfig,
      checkpoint,
      session,
    );
    const state = toPublicRestState(updated);

    await auditRestMutation(
      ctx,
      'integration.rest_configured',
      integrationId,
      parsed,
      {
        config_changed: configChanged,
        origin_changed: originChanged,
        checkpoint_invalidated: configChanged,
        credential_unbound: originChanged && existingCredentialBinding !== null,
      },
      session,
    );

    return state;
  });
}

export async function assignRestOwner(
  ctx: RequestContext,
  integrationId: string,
  responsibleAdminId: string,
): Promise<RestConfigStatePublic> {
  assertRole(ctx, ['admin']);
  await requireRestIntegration(ctx, integrationId);
  const ownerId = RestD7MetadataSchema.shape.responsible_admin_id.parse(responsibleAdminId);
  if (responsibleAdminId !== ctx.recruiter_id || ownerId !== ctx.recruiter_id) {
    throw new IntegrationValidationError(
      'The responsible administrator must match the authenticated administrator.',
    );
  }

  return withTransaction(async (session) => {
    const record = await loadRestIntegrationRecord(ctx, integrationId, session);
    const existing = requireConfiguredRestRecord(record);
    requireExactRestOwner(ctx, existing);
    const config = normalizeRestConfig(existing);
    const ownerChanged = config.d7.responsible_admin_id !== ownerId;
    const nextConfig: RestConfig = RestConfigInputSchema.parse({
      ...config,
      d7: {
        ...config.d7,
        responsible_admin_id: ownerId,
      },
    });
    const storedConfig = RestStoredConfigSchema.parse({
      ...nextConfig,
      credential_binding: ownerChanged ? null : existing.credential_binding,
      credential: ownerChanged ? null : existing.credential,
    });
    const existingCheckpoint = parseStoredCheckpoint(record);
    const checkpoint = ownerChanged
      ? resetRestContinuation(existingCheckpoint, computeRestConfigHash(storedConfig))
      : existingCheckpoint;
    const updated = await persistRestState(
      ctx,
      integrationId,
      record,
      storedConfig,
      checkpoint,
      session,
    );
    const state = toPublicRestState(updated);

    await auditRestMutation(
      ctx,
      'integration.rest_owner_assigned',
      integrationId,
      nextConfig,
      {
        owner_changed: ownerChanged,
        checkpoint_invalidated: ownerChanged,
        credential_unbound: ownerChanged && existing.credential_binding !== null,
      },
      session,
    );

    return state;
  });
}

export async function storeRestCredential(
  ctx: RequestContext,
  integrationId: string,
  input: unknown,
): Promise<RestCredentialMetadata> {
  assertRole(ctx, ['admin']);
  await requireRestIntegration(ctx, integrationId);
  const parsed: RestCredentialWriteInput = RestCredentialWriteInputSchema.parse(input);

  return withTransaction(async (session) => {
    const record = await loadRestIntegrationRecord(ctx, integrationId, session);
    const existing = requireConfiguredRestRecord(record);
    requireExactRestOwner(ctx, existing);
    assertSingleSecretHeaderCredentialReference(existing);
    const now = new Date().toISOString();
    const credential = await storeCredential(
      ctx,
      {
        integration_id: integrationId,
        credential_type: parsed.credential_type,
        secret: parsed.secret,
        scopes: parsed.scopes,
      },
      { session },
    );
    const metadata = toRestCredentialMetadata(credential);
    const baseConfig = normalizeRestConfig(existing);
    const config = RestConfigInputSchema.parse({
      ...baseConfig,
      custom_headers: baseConfig.custom_headers.map((header) =>
        header.kind === 'secret'
          ? { ...header, credential_id: metadata.credential_id }
          : header,
      ),
    });
    const credentialBinding = RestCredentialBindingSchema.parse({
      company_id: ctx.company_id,
      credential_id: metadata.credential_id,
      integration_id: integrationId,
      credential_type: metadata.credential_type,
      canonical_origin: config.base_origin,
      config_revision: computeRestConfigHash(config),
      bound_at: now,
      bound_by: ctx.recruiter_id,
    });
    const storedConfig = RestStoredConfigSchema.parse({
      ...config,
      credential_binding: credentialBinding,
      credential: metadata,
    });
    const checkpoint = resetRestContinuation(
      parseStoredCheckpoint(record),
      computeRestConfigHash(storedConfig),
    );

    await persistRestState(ctx, integrationId, record, storedConfig, checkpoint, session);
    await auditRestMutation(
      ctx,
      'integration.rest_credential_stored',
      integrationId,
      config,
      { credential_type: metadata.credential_type },
      session,
    );

    return metadata;
  });
}

export async function rotateRestCredential(
  ctx: RequestContext,
  integrationId: string,
  credentialId: string,
  input: unknown,
): Promise<RestCredentialMetadata> {
  assertRole(ctx, ['admin']);
  await requireRestIntegration(ctx, integrationId);
  const parsedCredentialId = RestCredentialBindingSchema.shape.credential_id.parse(credentialId);
  const parsed = RestCredentialRotateInputSchema.parse(input);

  return withTransaction(async (session) => {
    const record = await loadRestIntegrationRecord(ctx, integrationId, session);
    const existing = requireConfiguredRestRecord(record);
    requireExactRestOwner(ctx, existing);
    const binding = requireBoundCredential(existing, parsedCredentialId);
    if (binding.bound_by !== existing.d7.responsible_admin_id) {
      throw new IntegrationValidationError(
        'The credential binding must be owned by the responsible administrator.',
      );
    }
    const credential = await rotateCredential(
      ctx,
      integrationId,
      parsedCredentialId,
      parsed.secret,
      { session },
    );
    const metadata = toRestCredentialMetadata(credential);
    const config = normalizeRestConfig(existing);
    const nextBinding = RestCredentialBindingSchema.parse({
      ...binding,
      bound_at: new Date().toISOString(),
      bound_by: ctx.recruiter_id,
    });
    const storedConfig = RestStoredConfigSchema.parse({
      ...config,
      credential_binding: nextBinding,
      credential: metadata,
    });
    const checkpoint = resetRestContinuation(
      parseStoredCheckpoint(record),
      computeRestConfigHash(storedConfig),
    );

    await persistRestState(ctx, integrationId, record, storedConfig, checkpoint, session);
    await auditRestMutation(
      ctx,
      'integration.rest_credential_rotated',
      integrationId,
      config,
      { credential_type: metadata.credential_type },
      session,
    );

    return metadata;
  });
}

export async function revokeRestCredential(
  ctx: RequestContext,
  integrationId: string,
  credentialId: string,
): Promise<RestCredentialMetadata> {
  assertRole(ctx, ['admin']);
  await requireRestIntegration(ctx, integrationId);
  const parsedCredentialId = RestCredentialBindingSchema.shape.credential_id.parse(credentialId);

  return withTransaction(async (session) => {
    const record = await loadRestIntegrationRecord(ctx, integrationId, session);
    const existing = requireConfiguredRestRecord(record);
    requireExactRestOwner(ctx, existing);
    const binding = requireBoundCredential(existing, parsedCredentialId);
    if (binding.bound_by !== existing.d7.responsible_admin_id) {
      throw new IntegrationValidationError(
        'The credential binding must be owned by the responsible administrator.',
      );
    }
    const credential = await revokeCredential(ctx, integrationId, parsedCredentialId, {
      session,
    });
    const metadata = toRestCredentialMetadata(credential);
    const config = normalizeRestConfig(existing);
    const storedConfig = RestStoredConfigSchema.parse({
      ...config,
      credential_binding: null,
      credential: null,
    });
    const checkpoint = resetRestContinuation(
      parseStoredCheckpoint(record),
      computeRestConfigHash(storedConfig),
    );

    await persistRestState(ctx, integrationId, record, storedConfig, checkpoint, session);
    await auditRestMutation(
      ctx,
      'integration.rest_credential_revoked',
      integrationId,
      config,
      { credential_type: metadata.credential_type },
      session,
    );

    return metadata;
  });
}
