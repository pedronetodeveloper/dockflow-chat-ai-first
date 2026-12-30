import { randomUUID } from 'node:crypto';
import type { ClientSession, Filter } from 'mongodb';
import { assertRole, type RequestContext } from '@/lib/auth/context';
import { getMongoDb, isMemoryStubMode } from '@/lib/db/mongo';
import { withTransaction } from '@/lib/db/transactions';
import { ecosystemStore } from '@/lib/ecosystemStore';
import {
  getIntegration,
  IntegrationNotFoundError,
  IntegrationValidationError,
  type IntegrationPublic,
} from '@/lib/integrations';
import { RestClientError, requestRestPage } from '@/lib/integrations/restClient';
import {
  computeRestConfigHash,
  loadRestIntegrationRuntime,
  type RestIntegrationRuntime,
} from '@/lib/integrations/restService';
import {
  REST_LIMITS,
  REST_LOCAL_READINESS,
  RestCredentialBindingSchema,
  RestD7ReadinessSchema,
  RestOperationKindSchema,
  RestOperationLeaseSchema,
  RestRateWindowSchema,
  RestStoredConfigSchema,
  type RestCredentialBinding,
  type RestD7Readiness,
  type RestOperationKind,
  type RestOperationLease,
  type RestRateWindow,
  type RestStoredConfig,
} from '@/lib/integrations/restSchemas';
import { getRestTransport } from '@/lib/integrations/restTransportRegistry';
import {
  RestTransportBlockedError,
  RestTransportError,
  type RestTransport,
  type RestTransportRequest,
} from '@/lib/integrations/restTransport';
import { recordAuditEvent } from '@/lib/security/audit';
import {
  CredentialDecryptionError,
  CredentialNotFoundError,
  CredentialsConfigurationError,
  decryptRestCredentialForOperation,
} from '@/lib/security/credentials';

interface RestIntegrationOperationDoc extends IntegrationPublic {
  company_id: string;
  rest_config?: RestStoredConfig | null;
  rest_operation_epoch?: number | null;
  rest_active_operation?: RestOperationLease | null;
  rest_rate_window?: RestRateWindow | null;
  rest_readiness?: RestD7Readiness | null;
}

type MemoryRestIntegration = (typeof ecosystemStore.integrations)[number];
type RestIntegrationOperationRecord = MemoryRestIntegration | RestIntegrationOperationDoc;

export interface RestOperationHandle extends RestOperationLease {
  company_id: string;
  integration_id: string;
  canonical_host: string;
  config_hash: string;
}

export interface RestResolvedOperationConnection {
  config: RestStoredConfig;
  auth: {
    credential_type: 'api_key' | 'bearer_token';
    secret: string;
  };
  resolvedHeaders: Record<string, string>;
}

export interface RestConnectionTestResult {
  received: number;
  has_next: boolean;
}

export class RestOperationRateLimitError extends Error {
  readonly statusCode = 429;
  readonly code = 'rest_rate_limit';

  constructor(
    readonly retryAfterMs: number = REST_LIMITS.rateLimitWindowMs,
  ) {
    super('The REST operation request budget is exhausted.');
    this.name = new.target.name;
  }
}

export class RestOperationConflictError extends Error {
  readonly statusCode = 409;
  readonly code = 'rest_operation_conflict';

  constructor() {
    super('Another REST operation owns this integration.');
    this.name = new.target.name;
  }
}

export class RestOperationBlockedError extends Error {
  readonly statusCode = 422;
  readonly code = 'rest_operation_blocked';

  constructor() {
    super('The REST operation is blocked by its local safety configuration.');
    this.name = new.target.name;
  }
}

function parseOperationEpoch(record: RestIntegrationOperationRecord): number {
  const value = record.rest_operation_epoch ?? 0;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RestOperationBlockedError();
  }
  return value;
}

function parseActiveOperation(record: RestIntegrationOperationRecord): RestOperationLease | null {
  return record.rest_active_operation == null
    ? null
    : RestOperationLeaseSchema.parse(record.rest_active_operation);
}

function parseRateWindow(record: RestIntegrationOperationRecord): RestRateWindow | null {
  return record.rest_rate_window == null
    ? null
    : RestRateWindowSchema.parse(record.rest_rate_window);
}

function parseStoredConfig(record: RestIntegrationOperationRecord): RestStoredConfig {
  if (record.rest_config == null) {
    throw new RestOperationBlockedError();
  }
  return RestStoredConfigSchema.parse(record.rest_config);
}

function canonicalHost(origin: string): string {
  return new URL(origin).host;
}

function exactLeaseEquals(left: RestOperationLease, right: RestOperationLease): boolean {
  return (
    left.operation_id === right.operation_id &&
    left.operation_kind === right.operation_kind &&
    left.lease_epoch === right.lease_epoch &&
    left.acquired_at === right.acquired_at &&
    left.expires_at === right.expires_at
  );
}

function leaseFromHandle(operation: RestOperationHandle): RestOperationLease {
  return RestOperationLeaseSchema.parse({
    operation_id: operation.operation_id,
    operation_kind: operation.operation_kind,
    lease_epoch: operation.lease_epoch,
    acquired_at: operation.acquired_at,
    expires_at: operation.expires_at,
  });
}

function assertOperationOwnership(
  ctx: RequestContext,
  integrationId: string,
  operation: RestOperationHandle,
): void {
  if (
    operation.company_id !== ctx.company_id ||
    operation.integration_id !== integrationId
  ) {
    throw new RestOperationConflictError();
  }
}

function requireOperationBinding(
  ctx: RequestContext,
  integrationId: string,
  config: RestStoredConfig,
  configHash: string,
): RestCredentialBinding {
  if (
    config.base_origin.length === 0 ||
    config.credential == null ||
    !config.credential.has_secret ||
    config.credential.revoked_at !== null
  ) {
    throw new RestOperationBlockedError();
  }

  const parsedBinding = RestCredentialBindingSchema.safeParse(config.credential_binding);
  if (!parsedBinding.success) {
    throw new RestOperationBlockedError();
  }
  const binding = parsedBinding.data;

  if (
    binding.company_id !== ctx.company_id ||
    binding.integration_id !== integrationId ||
    binding.canonical_origin !== config.base_origin ||
    binding.config_revision !== configHash ||
    binding.credential_id !== config.credential.credential_id ||
    binding.credential_type !== config.credential.credential_type ||
    binding.bound_by !== config.d7.responsible_admin_id
  ) {
    throw new RestOperationBlockedError();
  }

  for (const header of config.custom_headers) {
    if (
      header.kind === 'secret' &&
      header.credential_id !== binding.credential_id
    ) {
      throw new RestOperationBlockedError();
    }
  }

  return binding;
}

function requireRuntimeReady(
  ctx: RequestContext,
  integrationId: string,
  runtime: RestIntegrationRuntime,
): RestCredentialBinding {
  if (
    runtime.integration.integration_id !== integrationId ||
    runtime.integration.status !== 'connected'
  ) {
    throw new RestOperationBlockedError();
  }
  RestD7ReadinessSchema.parse(runtime.readiness ?? REST_LOCAL_READINESS);
  return requireOperationBinding(
    ctx,
    integrationId,
    runtime.storedConfig,
    runtime.configHash,
  );
}

async function loadOperationRecord(
  ctx: RequestContext,
  integrationId: string,
  session?: ClientSession,
): Promise<RestIntegrationOperationRecord> {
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
  const record = await db
    .collection<RestIntegrationOperationDoc>('integrations')
    .findOne(
      { company_id: ctx.company_id, integration_id: integrationId },
      { projection: { _id: 0 }, session },
    );
  if (!record) {
    throw new IntegrationNotFoundError(integrationId);
  }
  return record;
}

function requireRecordConfig(
  ctx: RequestContext,
  integrationId: string,
  record: RestIntegrationOperationRecord,
): { config: RestStoredConfig; configHash: string; binding: RestCredentialBinding } {
  if (record.source_type !== 'rest' || record.status !== 'connected') {
    throw new RestOperationBlockedError();
  }
  RestD7ReadinessSchema.parse(record.rest_readiness ?? REST_LOCAL_READINESS);
  const config = parseStoredConfig(record);
  const configHash = computeRestConfigHash(config);
  const binding = requireOperationBinding(ctx, integrationId, config, configHash);
  return { config, configHash, binding };
}

async function acquireMongoOperation(
  ctx: RequestContext,
  integrationId: string,
  session: ClientSession | undefined,
  record: RestIntegrationOperationDoc,
  lease: RestOperationLease,
): Promise<void> {
  const db = await getMongoDb();
  const filter: Filter<RestIntegrationOperationDoc> = {
    company_id: ctx.company_id,
    integration_id: integrationId,
    source_type: 'rest',
    status: 'connected',
    rest_operation_epoch: record.rest_operation_epoch ?? null,
    rest_active_operation: record.rest_active_operation ?? null,
    'rest_config.credential_binding.config_revision':
      record.rest_config?.credential_binding?.config_revision,
  };
  const updated = await db
    .collection<RestIntegrationOperationDoc>('integrations')
    .findOneAndUpdate(
      filter,
      {
        $set: {
          rest_operation_epoch: lease.lease_epoch,
          rest_active_operation: lease,
        },
      },
      { returnDocument: 'after', projection: { _id: 0 }, session },
    );
  if (!updated) {
    throw new RestOperationConflictError();
  }
}

export async function acquireRestOperation(
  ctx: RequestContext,
  integrationId: string,
  operationKind: RestOperationKind,
): Promise<RestOperationHandle> {
  const kind = RestOperationKindSchema.parse(operationKind);
  const runtime = await loadRestIntegrationRuntime(ctx, integrationId);
  requireRuntimeReady(ctx, integrationId, runtime);

  return withTransaction(async (session) => {
    const record = await loadOperationRecord(ctx, integrationId, session);
    const { config, configHash } = requireRecordConfig(ctx, integrationId, record);
    if (configHash !== runtime.configHash) {
      throw new RestOperationConflictError();
    }

    const nowMs = Date.now();
    const activeOperation = parseActiveOperation(record);
    if (
      activeOperation !== null &&
      new Date(activeOperation.expires_at).getTime() > nowMs
    ) {
      throw new RestOperationConflictError();
    }

    const currentEpoch = parseOperationEpoch(record);
    if (currentEpoch === Number.MAX_SAFE_INTEGER) {
      throw new RestOperationBlockedError();
    }
    const lease = RestOperationLeaseSchema.parse({
      operation_id: randomUUID(),
      operation_kind: kind,
      lease_epoch: currentEpoch + 1,
      acquired_at: new Date(nowMs).toISOString(),
      expires_at: new Date(nowMs + REST_LIMITS.operationDeadlineMs).toISOString(),
    });

    if (isMemoryStubMode()) {
      const memoryRecord = record as MemoryRestIntegration;
      memoryRecord.rest_operation_epoch = lease.lease_epoch;
      memoryRecord.rest_active_operation = lease;
    } else {
      await acquireMongoOperation(
        ctx,
        integrationId,
        session,
        record as RestIntegrationOperationDoc,
        lease,
      );
    }

    return {
      ...lease,
      company_id: ctx.company_id,
      integration_id: integrationId,
      canonical_host: canonicalHost(config.base_origin),
      config_hash: configHash,
    };
  });
}

async function reserveMongoOperationAttempt(
  ctx: RequestContext,
  integrationId: string,
  session: ClientSession | undefined,
  record: RestIntegrationOperationDoc,
  operation: RestOperationLease,
  nextRateWindow: RestRateWindow,
  nowIso: string,
): Promise<void> {
  const db = await getMongoDb();
  const filter: Filter<RestIntegrationOperationDoc> = {
    company_id: ctx.company_id,
    integration_id: integrationId,
    source_type: 'rest',
    status: 'connected',
    rest_operation_epoch: operation.lease_epoch,
    'rest_active_operation.operation_id': operation.operation_id,
    'rest_active_operation.operation_kind': operation.operation_kind,
    'rest_active_operation.lease_epoch': operation.lease_epoch,
    'rest_active_operation.expires_at': { $gt: nowIso },
    rest_rate_window: record.rest_rate_window ?? null,
    'rest_config.credential_binding.config_revision':
      record.rest_config?.credential_binding?.config_revision,
  };
  const updated = await db
    .collection<RestIntegrationOperationDoc>('integrations')
    .findOneAndUpdate(
      filter,
      { $set: { rest_rate_window: nextRateWindow } },
      { returnDocument: 'after', projection: { _id: 0 }, session },
    );
  if (!updated) {
    throw new RestOperationConflictError();
  }
}

export async function reserveRestOperationAttempt(
  ctx: RequestContext,
  integrationId: string,
  operationHandle: RestOperationHandle,
): Promise<void> {
  assertOperationOwnership(ctx, integrationId, operationHandle);
  const operation = leaseFromHandle(operationHandle);
  const runtime = await loadRestIntegrationRuntime(ctx, integrationId);
  requireRuntimeReady(ctx, integrationId, runtime);
  if (
    runtime.configHash !== operationHandle.config_hash ||
    canonicalHost(runtime.storedConfig.base_origin) !== operationHandle.canonical_host
  ) {
    throw new RestOperationConflictError();
  }

  await withTransaction(async (session) => {
    const record = await loadOperationRecord(ctx, integrationId, session);
    const { configHash } = requireRecordConfig(ctx, integrationId, record);
    const activeOperation = parseActiveOperation(record);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    if (
      configHash !== operationHandle.config_hash ||
      parseOperationEpoch(record) !== operation.lease_epoch ||
      activeOperation === null ||
      !exactLeaseEquals(activeOperation, operation) ||
      new Date(activeOperation.expires_at).getTime() <= nowMs
    ) {
      throw new RestOperationConflictError();
    }

    const currentWindow = parseRateWindow(record);
    const windowStartedMs = currentWindow
      ? new Date(currentWindow.window_started_at).getTime()
      : 0;
    const windowIsCurrent =
      currentWindow !== null &&
      nowMs >= windowStartedMs &&
      nowMs - windowStartedMs < REST_LIMITS.rateLimitWindowMs;
    const requestCount = windowIsCurrent ? currentWindow.request_count : 0;
    if (requestCount >= REST_LIMITS.rateLimitRequestsPerMinute) {
      throw new RestOperationRateLimitError(
        Math.max(0, REST_LIMITS.rateLimitWindowMs - (nowMs - windowStartedMs)),
      );
    }

    const nextRateWindow = RestRateWindowSchema.parse({
      window_started_at: windowIsCurrent
        ? currentWindow.window_started_at
        : nowIso,
      request_count: requestCount + 1,
      updated_at: nowIso,
    });

    if (isMemoryStubMode()) {
      (record as MemoryRestIntegration).rest_rate_window = nextRateWindow;
    } else {
      await reserveMongoOperationAttempt(
        ctx,
        integrationId,
        session,
        record as RestIntegrationOperationDoc,
        operation,
        nextRateWindow,
        nowIso,
      );
    }
  });
}

export async function releaseRestOperation(
  ctx: RequestContext,
  integrationId: string,
  operationHandle: RestOperationHandle,
): Promise<boolean> {
  assertRole(ctx, ['admin', 'recruiter']);
  assertOperationOwnership(ctx, integrationId, operationHandle);
  await getIntegration(ctx, integrationId);
  const operation = leaseFromHandle(operationHandle);

  return withTransaction(async (session) => {
    const record = await loadOperationRecord(ctx, integrationId, session);
    const activeOperation = parseActiveOperation(record);
    if (
      parseOperationEpoch(record) !== operation.lease_epoch ||
      activeOperation === null ||
      !exactLeaseEquals(activeOperation, operation)
    ) {
      return false;
    }

    if (isMemoryStubMode()) {
      (record as MemoryRestIntegration).rest_active_operation = null;
      return true;
    }

    const db = await getMongoDb();
    const filter: Filter<RestIntegrationOperationDoc> = {
      company_id: ctx.company_id,
      integration_id: integrationId,
      rest_operation_epoch: operation.lease_epoch,
      'rest_active_operation.operation_id': operation.operation_id,
      'rest_active_operation.operation_kind': operation.operation_kind,
      'rest_active_operation.lease_epoch': operation.lease_epoch,
    };
    const updated = await db
      .collection<RestIntegrationOperationDoc>('integrations')
      .findOneAndUpdate(
        filter,
        { $set: { rest_active_operation: null } },
        { returnDocument: 'after', projection: { _id: 0 }, session },
      );
    return updated !== null;
  });
}

export async function resolveRestOperationConnection(
  ctx: RequestContext,
  integrationId: string,
  operationHandle: RestOperationHandle,
): Promise<RestResolvedOperationConnection> {
  await reserveRestOperationAttempt(ctx, integrationId, operationHandle);

  const runtime = await loadRestIntegrationRuntime(ctx, integrationId);
  const binding = requireRuntimeReady(ctx, integrationId, runtime);
  if (
    runtime.configHash !== operationHandle.config_hash ||
    canonicalHost(runtime.storedConfig.base_origin) !== operationHandle.canonical_host
  ) {
    throw new RestOperationConflictError();
  }

  let decrypted: Awaited<ReturnType<typeof decryptRestCredentialForOperation>>;
  try {
    decrypted = await decryptRestCredentialForOperation(binding);
  } catch (error) {
    if (
      error instanceof CredentialNotFoundError ||
      error instanceof CredentialDecryptionError ||
      error instanceof CredentialsConfigurationError
    ) {
      throw new RestOperationBlockedError();
    }
    throw error;
  }
  if (decrypted.credential_type !== binding.credential_type) {
    throw new RestOperationBlockedError();
  }

  const resolvedHeaders: Record<string, string> = {};
  for (const header of runtime.storedConfig.custom_headers) {
    if (header.kind === 'secret') {
      resolvedHeaders[header.name] = decrypted.secret;
    }
  }

  return {
    config: runtime.storedConfig,
    auth: {
      credential_type: decrypted.credential_type,
      secret: decrypted.secret,
    },
    resolvedHeaders,
  };
}

function createFencedRestTransport(
  ctx: RequestContext,
  integrationId: string,
  operationHandle: RestOperationHandle,
  underlying: RestTransport,
): RestTransport {
  let initialAttemptReserved = true;

  return {
    async request(input: RestTransportRequest) {
      if (initialAttemptReserved) {
        initialAttemptReserved = false;
      } else {
        await reserveRestOperationAttempt(ctx, integrationId, operationHandle);
      }
      return underlying.request(input);
    },
  };
}

export async function requestRestOperationPage(
  ctx: RequestContext,
  integrationId: string,
  operationHandle: RestOperationHandle,
  {
    cursor,
    updatedAt,
    transport,
  }: {
    cursor: string | null;
    updatedAt?: string | null;
    transport?: RestTransport;
  },
) {
  const connection = await resolveRestOperationConnection(
    ctx,
    integrationId,
    operationHandle,
  );
  const underlying = transport ?? getRestTransport();
  const page = await requestRestPage({
    config: connection.config,
    cursor,
    updatedAt: updatedAt ?? undefined,
    auth: connection.auth,
    resolvedHeaders: connection.resolvedHeaders,
    transport: createFencedRestTransport(
      ctx,
      integrationId,
      operationHandle,
      underlying,
    ),
  });

  return { config: connection.config, page };
}

function sanitizedOperationErrorCode(error: unknown): string {
  if (error instanceof RestTransportBlockedError) return 'transport_blocked';
  if (error instanceof RestOperationRateLimitError) return 'rate_limit';
  if (error instanceof RestOperationConflictError) return 'lease_conflict';
  if (error instanceof RestOperationBlockedError) return 'operation_blocked';
  if (error instanceof RestClientError) return error.code;
  if (error instanceof RestTransportError) return `transport_${error.code}`;
  if (
    error instanceof IntegrationValidationError ||
    error instanceof CredentialNotFoundError ||
    error instanceof CredentialDecryptionError ||
    error instanceof CredentialsConfigurationError
  ) {
    return 'configuration';
  }
  return 'internal';
}

async function auditRestConnectionTest(
  ctx: RequestContext,
  integrationId: string,
  operation: RestOperationHandle,
  outcome: 'success' | 'error',
  result: RestConnectionTestResult,
  error: unknown,
): Promise<void> {
  await recordAuditEvent(
    {
      ctx,
      action: 'integration.rest_connection_tested',
      entity_type: 'integration',
      entity_id: integrationId,
      outcome,
      source: 'api',
      metadata: {
        config_hash: operation.config_hash,
        canonical_host: operation.canonical_host,
        received: result.received,
        has_next: result.has_next,
        ...(outcome === 'error'
          ? { error_code: sanitizedOperationErrorCode(error) }
          : {}),
      },
    },
    { critical: true },
  );
}

export async function testRestConnection(
  ctx: RequestContext,
  integrationId: string,
): Promise<RestConnectionTestResult> {
  const operation = await acquireRestOperation(ctx, integrationId, 'test');

  try {
    let result: RestConnectionTestResult = { received: 0, has_next: false };
    let operationError: unknown;
    let failed = false;

    try {
      const { page } = await requestRestOperationPage(
        ctx,
        integrationId,
        operation,
        { cursor: null, updatedAt: null },
      );
      result = {
        received: page.records.length,
        has_next: page.next_cursor !== null,
      };
    } catch (error) {
      operationError = error;
      failed = true;
    }

    await auditRestConnectionTest(
      ctx,
      integrationId,
      operation,
      failed ? 'error' : 'success',
      result,
      failed ? operationError : undefined,
    );

    if (failed) {
      throw operationError;
    }
    return result;
  } finally {
    await releaseRestOperation(ctx, integrationId, operation);
  }
}
