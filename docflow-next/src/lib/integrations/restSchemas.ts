import { z } from 'zod';

export const REST_CONTRACT_VERSION = 'rest-v1' as const;
export const REST_D7_POLICY_VERSION = 'rest-d7-v1' as const;
export const REST_PURPOSE = 'sincronizar talentos para recrutamento operacional' as const;
export const REST_REVIEW_DAYS = 365 as const;

export const REST_LIMITS = {
  responseBodyBytes: 1024 * 1024,
  defaultPageSize: 50,
  maxPageSize: 100,
  maxPagesPerOperation: 10,
  maxRecordsPerRun: 1_000,
  maxPreviewPages: 1,
  maxPreviewRecords: 50,
  requestTimeoutMs: 8_000,
  maxAttempts: 3,
  operationDeadlineMs: 45_000,
  maxFilters: 20,
  maxCursorLength: 512,
  maxJsonPointerLength: 256,
  maxJsonPointerDepth: 16,
  maxJsonPointerSegmentLength: 64,
  maxCustomHeaders: 16,
  maxHeaderValueLength: 512,
  maxSecretLength: 8_192,
  retryAfterMaxMs: 5_000,
  rateLimitRequestsPerMinute: 30,
  rateLimitWindowMs: 60_000,
} as const;

export const REST_ACCEPTED_LIMITS = REST_LIMITS;

const DAY_MS = 86_400_000;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const SAFE_BASE64URL_SHA256_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const CURSOR_PATTERN = /^[A-Za-z0-9._~+/=-]+$/;
const QUERY_PARAMETER_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const SAFE_POINTER_SEGMENT_PATTERN = /^[A-Za-z0-9_.~-]{1,64}$/;
const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/;
const DANGEROUS_OBJECT_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const FORBIDDEN_HEADER_NAMES = new Set([
  'authorization',
  'connection',
  'content-length',
  'cookie',
  'expect',
  'forwarded',
  'host',
  'proxy-authorization',
  'set-cookie',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'x-real-ip',
]);
const PLACEHOLDER_VALUES = new Set([
  '-',
  'n/a',
  'na',
  'none',
  'null',
  'unknown',
  'placeholder',
  'sample',
  'example',
  'test',
  'todo',
  'tbd',
  'default',
  'system',
  'provider',
  'tenant',
  'desconhecido',
  'exemplo',
  'sistema',
  'provedor',
]);
const RESERVED_QUERY_PARAMETERS = new Set([
  'authorization',
  'proxy_authorization',
  'cookie',
  'host',
  'origin',
  'url',
  'uri',
  'path',
  'base_origin',
  'collection_path',
  'access_token',
  'api_key',
  'apikey',
  'token',
  'secret',
  'password',
  'credential',
  'signature',
]);

function issue(ctx: z.RefinementCtx, path: (string | number)[], message: string): void {
  ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
}

function isCanonicalIsoUtc(value: string): boolean {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{3}))?Z$/.exec(value);
  if (!match) {
    return false;
  }

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return false;
  }

  const canonical = match[2]
    ? parsed.toISOString()
    : parsed.toISOString().replace('.000Z', 'Z');
  return canonical === value;
}

function normalizedQueryName(value: string): string {
  return value.trim().toLowerCase().replace(/[.-]/g, '_');
}

function isReservedQueryName(value: string): boolean {
  const normalized = normalizedQueryName(value);
  return (
    RESERVED_QUERY_PARAMETERS.has(normalized) ||
    DANGEROUS_OBJECT_KEYS.has(normalized) ||
    /(^|_)(token|secret|password|credential|api_key|authorization)($|_)/.test(normalized)
  );
}

function isPlaceholder(value: string): boolean {
  return PLACEHOLDER_VALUES.has(value.trim().toLowerCase());
}

function isForbiddenRestHeaderName(value: string): boolean {
  const normalized = value.toLowerCase();
  return (
    FORBIDDEN_HEADER_NAMES.has(normalized) ||
    normalized === 'proxy' ||
    normalized.startsWith('proxy-') ||
    normalized === 'x-forwarded' ||
    normalized.startsWith('x-forwarded-')
  );
}

function safeJsonPointerSegments(value: string): string[] | null {
  if (!value.startsWith('/') || value.length > REST_LIMITS.maxJsonPointerLength) {
    return null;
  }

  const rawSegments = value.slice(1).split('/');
  if (
    rawSegments.length === 0 ||
    rawSegments.length > REST_LIMITS.maxJsonPointerDepth ||
    rawSegments.some((segment) => segment.length === 0)
  ) {
    return null;
  }

  const decoded: string[] = [];
  for (const rawSegment of rawSegments) {
    if (
      rawSegment.length > REST_LIMITS.maxJsonPointerSegmentLength ||
      !SAFE_POINTER_SEGMENT_PATTERN.test(rawSegment) ||
      /~(?![01])/.test(rawSegment)
    ) {
      return null;
    }

    const segment = rawSegment.replace(/~1/g, '/').replace(/~0/g, '~');
    if (
      !segment ||
      segment === '.' ||
      segment === '..' ||
      /^\d+$/.test(segment) ||
      DANGEROUS_OBJECT_KEYS.has(segment.toLowerCase())
    ) {
      return null;
    }

    decoded.push(segment);
  }

  return decoded;
}

export const RestIsoUtcTimestampSchema = z
  .string()
  .max(32)
  .refine(isCanonicalIsoUtc, 'Timestamp must be canonical ISO-8601 UTC.');
export type RestIsoUtcTimestamp = z.infer<typeof RestIsoUtcTimestampSchema>;

export const RestSha256Schema = z.string().regex(SHA256_PATTERN);
export type RestSha256 = z.infer<typeof RestSha256Schema>;

export const RestSafeRecordIdSchema = z.string().regex(SAFE_BASE64URL_SHA256_PATTERN);
export type RestSafeRecordId = z.infer<typeof RestSafeRecordIdSchema>;

export const RestHttpsOriginSchema = z
  .string()
  .min(8)
  .max(2_048)
  .superRefine((value, ctx) => {
    if (value !== value.trim() || /[\u0000-\u0020\u007f]/.test(value)) {
      issue(ctx, [], 'Origin must not contain whitespace or control characters.');
      return;
    }

    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      issue(ctx, [], 'Origin must be a valid absolute HTTPS URL.');
      return;
    }

    if (parsed.protocol !== 'https:') {
      issue(ctx, [], 'Origin protocol must be HTTPS.');
    }
    if (parsed.username || parsed.password || value.includes('@')) {
      issue(ctx, [], 'Origin must not contain userinfo or credentials.');
    }
    if (parsed.pathname !== '/') {
      issue(ctx, [], 'Origin must not contain a path.');
    }
    if (parsed.search || parsed.hash) {
      issue(ctx, [], 'Origin must not contain a query or fragment.');
    }
    if (!parsed.hostname || parsed.hostname.endsWith('.') || parsed.hostname.includes('*')) {
      issue(ctx, [], 'Origin hostname must be canonical and non-wildcard.');
    }
    if (/[^\x21-\x7e]/.test(value) || value.includes('\\') || value.includes('%')) {
      issue(ctx, [], 'Origin must use an unescaped ASCII host and authority.');
    }
    if (parsed.origin !== value) {
      issue(ctx, [], 'Origin must use its canonical HTTPS origin form without a trailing slash.');
    }
  });
export type RestHttpsOrigin = z.infer<typeof RestHttpsOriginSchema>;
export const RestBaseOriginSchema = RestHttpsOriginSchema;

export const RestCollectionPathSchema = z
  .string()
  .min(1)
  .max(2_048)
  .superRefine((value, ctx) => {
    if (value !== value.trim() || /[\u0000-\u0020\u007f]/.test(value)) {
      issue(ctx, [], 'Collection path must not contain whitespace or control characters.');
      return;
    }
    if (!value.startsWith('/') || value.startsWith('//')) {
      issue(ctx, [], 'Collection path must be absolute and must not change origin.');
      return;
    }
    if (value.includes('\\') || value.includes('?') || value.includes('#')) {
      issue(ctx, [], 'Collection path must not contain backslashes, a query, or a fragment.');
      return;
    }

    let parsed: URL;
    try {
      parsed = new URL(value, 'https://rest.invalid');
    } catch {
      issue(ctx, [], 'Collection path must be a valid absolute path.');
      return;
    }

    if (
      parsed.origin !== 'https://rest.invalid' ||
      parsed.pathname !== value ||
      parsed.search ||
      parsed.hash
    ) {
      issue(ctx, [], 'Collection path must remain canonical and origin-bound.');
    }
  });
export type RestCollectionPath = z.infer<typeof RestCollectionPathSchema>;

export const RestJsonPointerSchema = z
  .string()
  .min(2)
  .max(REST_LIMITS.maxJsonPointerLength)
  .superRefine((value, ctx) => {
    if (safeJsonPointerSegments(value) === null) {
      issue(
        ctx,
        [],
        'JSON Pointer must contain only bounded safe object segments without arrays, wildcards, expressions, scripts, or prototype keys.',
      );
    }
  });
export type RestJsonPointer = z.infer<typeof RestJsonPointerSchema>;
export const RestSafeJsonPointerSchema = RestJsonPointerSchema;

export const RestQueryParameterNameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(QUERY_PARAMETER_PATTERN)
  .refine((value) => !isReservedQueryName(value), 'Query parameter name is reserved.');
export type RestQueryParameterName = z.infer<typeof RestQueryParameterNameSchema>;

export const RestScalarFilterValueSchema = z.union([
  z.string().min(1).max(512).refine((value) => !/[\u0000-\u001f\u007f]/.test(value)),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);
export type RestScalarFilterValue = z.infer<typeof RestScalarFilterValueSchema>;

export const RestScalarFiltersSchema = z
  .record(RestQueryParameterNameSchema, RestScalarFilterValueSchema)
  .superRefine((filters, ctx) => {
    const entries = Object.entries(filters);
    if (entries.length > REST_LIMITS.maxFilters) {
      issue(ctx, [], `Static filters are limited to ${REST_LIMITS.maxFilters}.`);
    }
    if (Object.keys(filters).some((name) => DANGEROUS_OBJECT_KEYS.has(name.toLowerCase()))) {
      issue(ctx, [], 'Static filters must not contain prototype keys.');
    }
  });
export type RestScalarFilters = z.infer<typeof RestScalarFiltersSchema>;
export const RestFiltersSchema = RestScalarFiltersSchema;

export const RestCursorTokenSchema = z
  .string()
  .min(1)
  .max(REST_LIMITS.maxCursorLength)
  .regex(CURSOR_PATTERN)
  .refine((value) => /[A-Za-z0-9]/.test(value), 'Cursor token must contain a token value.');
export type RestCursorToken = z.infer<typeof RestCursorTokenSchema>;

export const RestWatermarkSchema = z
  .object({
    updated_at: RestIsoUtcTimestampSchema,
    external_id: z.string().trim().min(1).max(256),
  })
  .strict();
export type RestWatermark = z.infer<typeof RestWatermarkSchema>;

export const RestPublicWatermarkV1Schema = z
  .object({
    updated_at: RestIsoUtcTimestampSchema,
    external_id_fingerprint: RestSha256Schema,
  })
  .strict();
export type RestPublicWatermarkV1 = z.infer<typeof RestPublicWatermarkV1Schema>;

export const RestRateWindowSchema = z
  .object({
    window_started_at: RestIsoUtcTimestampSchema,
    request_count: z.number().int().min(0).max(100_000),
    updated_at: RestIsoUtcTimestampSchema,
  })
  .strict();
export type RestRateWindow = z.infer<typeof RestRateWindowSchema>;

export const RestCheckpointV1Schema = z
  .object({
    watermark: RestWatermarkSchema.nullable(),
    continuation_token: RestCursorTokenSchema.nullable(),
    window_floor: RestIsoUtcTimestampSchema.nullable(),
    last_committed_page: z.number().int().min(0).max(REST_LIMITS.maxPagesPerOperation),
    config_hash: RestSha256Schema,
    mapping_hash: RestSha256Schema,
    last_committed_at: RestIsoUtcTimestampSchema.nullable(),
  })
  .strict();
export type RestCheckpointV1 = z.infer<typeof RestCheckpointV1Schema>;

export const RestCheckpointPublicV1Schema = z
  .object({
    watermark: RestPublicWatermarkV1Schema.nullable(),
    continuation_token_fingerprint: RestSha256Schema.nullable(),
    window_floor: RestIsoUtcTimestampSchema.nullable(),
    last_committed_page: z.number().int().min(0).max(REST_LIMITS.maxPagesPerOperation),
    config_hash: RestSha256Schema,
    mapping_hash: RestSha256Schema,
    last_committed_at: RestIsoUtcTimestampSchema.nullable(),
  })
  .strict();
export type RestCheckpointPublicV1 = z.infer<typeof RestCheckpointPublicV1Schema>;
export const RestCheckpointPublicSchema = RestCheckpointPublicV1Schema;
export const RestPublicCheckpointV1Schema = RestCheckpointPublicV1Schema;

export function createRestD7TextSchema(max: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !isPlaceholder(value), 'A real, explicit value is required.');
}

export const RestD7TextSchema = createRestD7TextSchema(240);

export const RestD7MetadataSchema = z
  .object({
    purpose: z.literal(REST_PURPOSE),
    consent_reference: createRestD7TextSchema(512),
    external_system_name: createRestD7TextSchema(160),
    external_system_tenant_id: createRestD7TextSchema(160),
    responsible_admin_id: z.string().trim().min(1).max(128),
    retention_review_days: z.literal(REST_REVIEW_DAYS),
    policy_version: z.literal(REST_D7_POLICY_VERSION),
  })
  .strict();
export type RestD7Metadata = z.infer<typeof RestD7MetadataSchema>;

export const RestD7ReadinessSchema = z
  .object({
    implementation_mode: z.literal('local_fake_transport_only'),
    local_implementation_approved: z.literal(true),
    local_approval_date: z.literal('2026-12-25'),
    dpo_accepted: z.literal(false),
    external_egress_approved: z.literal(false),
    production_blocked: z.literal(true),
  })
  .strict();
export type RestD7Readiness = z.infer<typeof RestD7ReadinessSchema>;
export const REST_LOCAL_READINESS: Readonly<RestD7Readiness> = Object.freeze(
  RestD7ReadinessSchema.parse({
    implementation_mode: 'local_fake_transport_only',
    local_implementation_approved: true,
    local_approval_date: '2026-12-25',
    dpo_accepted: false,
    external_egress_approved: false,
    production_blocked: true,
  }),
);

const RestBoundedIdSchema = z
  .string()
  .min(1)
  .max(128)
  .refine(
    (value) => value === value.trim() && !CONTROL_CHARACTER_PATTERN.test(value),
    'Identifier must be a bounded nonblank value without control characters.',
  );

export const RestPreviewStatusSchema = z.enum([
  'staged',
  'confirmed',
  'consumed',
  'invalidated',
  'expired',
]);
export type RestPreviewStatus = z.infer<typeof RestPreviewStatusSchema>;

const REST_PREVIEW_CLASSIFICATION_COUNTERS = [
  'created',
  'updated',
  'ignored',
  'duplicates',
  'invalid',
  'pii_blocked',
  'deleted',
  'reactivated',
  'errors',
] as const;

export const RestPreviewCountsSchema = z
  .object({
    received: z.number().int().min(0).max(REST_LIMITS.maxPreviewRecords),
    created: z.number().int().min(0).max(REST_LIMITS.maxPreviewRecords),
    updated: z.number().int().min(0).max(REST_LIMITS.maxPreviewRecords),
    ignored: z.number().int().min(0).max(REST_LIMITS.maxPreviewRecords),
    duplicates: z.number().int().min(0).max(REST_LIMITS.maxPreviewRecords),
    invalid: z.number().int().min(0).max(REST_LIMITS.maxPreviewRecords),
    pii_blocked: z.number().int().min(0).max(REST_LIMITS.maxPreviewRecords),
    deleted: z.number().int().min(0).max(REST_LIMITS.maxPreviewRecords),
    reactivated: z.number().int().min(0).max(REST_LIMITS.maxPreviewRecords),
    errors: z.number().int().min(0).max(REST_LIMITS.maxPreviewRecords),
  })
  .strict()
  .superRefine((counts, ctx) => {
    if (counts.received > REST_LIMITS.maxPreviewRecords) {
      issue(ctx, ['received'], `Received records cannot exceed ${REST_LIMITS.maxPreviewRecords}.`);
    }

    const classified = REST_PREVIEW_CLASSIFICATION_COUNTERS.reduce(
      (total, counter) => total + counts[counter],
      0,
    );
    if (classified !== counts.received) {
      issue(ctx, ['received'], 'Preview classifications must equal received records.');
    }
  });
export type RestPreviewCounts = z.infer<typeof RestPreviewCountsSchema>;

interface RestPreviewLifecycleFields {
  status: RestPreviewStatus;
  created_at: RestIsoUtcTimestamp;
  expires_at: RestIsoUtcTimestamp;
  confirmed_at: RestIsoUtcTimestamp | null;
  consumed_at: RestIsoUtcTimestamp | null;
}

function refineRestPreviewLifecycle(
  preview: RestPreviewLifecycleFields,
  ctx: z.RefinementCtx,
): void {
  if (new Date(preview.expires_at).getTime() <= new Date(preview.created_at).getTime()) {
    issue(ctx, ['expires_at'], 'Preview expiry must be after creation.');
  }

  const requiresConfirmation = preview.status === 'confirmed' || preview.status === 'consumed';
  if (requiresConfirmation && preview.confirmed_at === null) {
    issue(ctx, ['confirmed_at'], 'Confirmed or consumed previews require a confirmation timestamp.');
  }

  if (preview.status === 'staged') {
    if (preview.confirmed_at !== null) {
      issue(ctx, ['confirmed_at'], 'Staged previews cannot have a confirmation timestamp.');
    }
    if (preview.consumed_at !== null) {
      issue(ctx, ['consumed_at'], 'Staged previews cannot have a consumption timestamp.');
    }
  }

  if (preview.status === 'consumed' && preview.consumed_at === null) {
    issue(ctx, ['consumed_at'], 'Consumed previews require a consumption timestamp.');
  } else if (preview.status !== 'consumed' && preview.consumed_at !== null) {
    issue(ctx, ['consumed_at'], 'Only consumed previews can have a consumption timestamp.');
  }
}

export const RestPreviewBindingSchema = z
  .object({
    preview_id: RestBoundedIdSchema,
    company_id: RestBoundedIdSchema,
    integration_id: RestBoundedIdSchema,
    status: RestPreviewStatusSchema,
    preview_hash: RestSha256Schema,
    config_hash: RestSha256Schema,
    mapping_hash: RestSha256Schema,
    d7_hash: RestSha256Schema,
    credential_binding_hash: RestSha256Schema,
    source_window_hash: RestSha256Schema,
    canonical_origin: RestHttpsOriginSchema,
    first_page_cursor_fingerprint: RestSha256Schema.nullable(),
    page_number: z.literal(1),
    counts: RestPreviewCountsSchema,
    truncated: z.boolean(),
    created_by: RestBoundedIdSchema,
    created_at: RestIsoUtcTimestampSchema,
    expires_at: RestIsoUtcTimestampSchema,
    confirmed_at: RestIsoUtcTimestampSchema.nullable(),
    consumed_at: RestIsoUtcTimestampSchema.nullable(),
  })
  .strict()
  .superRefine(refineRestPreviewLifecycle);
export type RestPreviewBinding = z.infer<typeof RestPreviewBindingSchema>;

export const RestPreviewPublicSchema = z
  .object({
    preview_id: RestBoundedIdSchema,
    integration_id: RestBoundedIdSchema,
    status: RestPreviewStatusSchema,
    preview_hash: RestSha256Schema,
    page_number: z.literal(1),
    counts: RestPreviewCountsSchema,
    truncated: z.boolean(),
    created_at: RestIsoUtcTimestampSchema,
    expires_at: RestIsoUtcTimestampSchema,
    confirmed_at: RestIsoUtcTimestampSchema.nullable(),
    consumed_at: RestIsoUtcTimestampSchema.nullable(),
  })
  .strict()
  .superRefine(refineRestPreviewLifecycle);
export type RestPreviewPublic = z.infer<typeof RestPreviewPublicSchema>;

export const RestProductionAcceptanceBlockedSchema = z
  .object({
    state: z.literal('blocked'),
    dpo_accepted: z.literal(false),
    external_egress_approved: z.literal(false),
    deployment_allowlist_approved: z.literal(false),
    production_blocked: z.literal(true),
    reason: z.enum(['dpo_and_egress_pending', 'deployment_validation_pending']),
    checked_at: RestIsoUtcTimestampSchema,
  })
  .strict();
export type RestProductionAcceptanceBlocked = z.infer<
  typeof RestProductionAcceptanceBlockedSchema
>;

export const RestProductionAcceptanceApprovedSchema = z
  .object({
    state: z.literal('approved'),
    dpo_accepted: z.literal(true),
    external_egress_approved: z.literal(true),
    deployment_allowlist_approved: z.literal(true),
    production_blocked: z.literal(false),
    evidence_reference: createRestD7TextSchema(512),
    accepted_by: RestBoundedIdSchema,
    accepted_at: RestIsoUtcTimestampSchema,
    allowlist_version: z.string().trim().min(1).max(128),
  })
  .strict();
export type RestProductionAcceptanceApproved = z.infer<
  typeof RestProductionAcceptanceApprovedSchema
>;

export const RestProductionAcceptanceSchema = z.discriminatedUnion('state', [
  RestProductionAcceptanceBlockedSchema,
  RestProductionAcceptanceApprovedSchema,
]);
export type RestProductionAcceptance = z.infer<typeof RestProductionAcceptanceSchema>;

const RestCredentialSecretSchema = z
  .string()
  .min(1)
  .max(REST_LIMITS.maxSecretLength)
  .refine((value) => value.trim().length > 0, 'Secret must not be blank.')
  .refine(
    (value) => !CONTROL_CHARACTER_PATTERN.test(value),
    'Secret must not contain control characters.',
  );
const RestCredentialScopeSchema = z
  .string()
  .min(1)
  .max(128)
  .refine(
    (value) => value === value.trim() && !CONTROL_CHARACTER_PATTERN.test(value),
    'Scope must be a bounded nonblank value without control characters.',
  );

export const RestCredentialTypeSchema = z.enum(['api_key', 'bearer_token']);
export type RestCredentialType = z.infer<typeof RestCredentialTypeSchema>;

export const RestHeaderNameSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(HEADER_NAME_PATTERN)
  .refine((value) => !isForbiddenRestHeaderName(value), 'Header name is reserved.');
export type RestHeaderName = z.infer<typeof RestHeaderNameSchema>;

export const RestCustomHeaderInputSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('literal'),
      name: RestHeaderNameSchema,
      value: z
        .string()
        .min(1)
        .max(REST_LIMITS.maxHeaderValueLength)
        .refine(
          (value) => !CONTROL_CHARACTER_PATTERN.test(value),
          'Header value must not contain control characters.',
        ),
    })
    .strict(),
  z
    .object({
      kind: z.literal('secret'),
      name: RestHeaderNameSchema,
      credential_id: RestBoundedIdSchema,
    })
    .strict(),
]);
export type RestCustomHeaderInput = z.infer<typeof RestCustomHeaderInputSchema>;

export const RestCustomHeaderPublicSchema = z
  .object({
    name: RestHeaderNameSchema,
    kind: z.enum(['literal', 'secret']),
    has_value: z.boolean(),
    value_fingerprint: RestSha256Schema.nullable(),
  })
  .strict()
  .superRefine((header, ctx) => {
    if (!header.has_value) {
      issue(ctx, ['has_value'], 'A public custom header must advertise a configured value.');
    }

    if (header.kind === 'literal' && header.value_fingerprint === null) {
      issue(
        ctx,
        ['value_fingerprint'],
        'A literal custom header requires a value fingerprint.',
      );
    }
    if (header.kind === 'secret' && header.value_fingerprint !== null) {
      issue(
        ctx,
        ['value_fingerprint'],
        'A secret custom header must not expose a secret-derived fingerprint.',
      );
    }
  });
export type RestCustomHeaderPublic = z.infer<typeof RestCustomHeaderPublicSchema>;

export const RestCustomHeadersPublicSchema = z
  .array(RestCustomHeaderPublicSchema)
  .max(REST_LIMITS.maxCustomHeaders)
  .superRefine((headers, ctx) => {
    const names = new Set<string>();
    for (const [index, header] of headers.entries()) {
      const normalizedName = header.name.toLowerCase();
      if (names.has(normalizedName)) {
        issue(ctx, [index, 'name'], 'Custom header names must be unique ignoring case.');
      } else {
        names.add(normalizedName);
      }
    }
  });
export type RestCustomHeadersPublic = z.infer<typeof RestCustomHeadersPublicSchema>;

export const RestCustomHeadersInputSchema = z
  .array(RestCustomHeaderInputSchema)
  .max(REST_LIMITS.maxCustomHeaders)
  .superRefine((headers, ctx) => {
    const names = new Set<string>();
    for (const [index, header] of headers.entries()) {
      const normalizedName = header.name.toLowerCase();
      if (names.has(normalizedName)) {
        issue(ctx, [index, 'name'], 'Custom header names must be unique ignoring case.');
      } else {
        names.add(normalizedName);
      }
    }
  });
export type RestCustomHeadersInput = z.infer<typeof RestCustomHeadersInputSchema>;

export const RestCredentialWriteInputSchema = z
  .object({
    credential_type: RestCredentialTypeSchema,
    secret: RestCredentialSecretSchema,
    scopes: z.array(RestCredentialScopeSchema).max(32),
  })
  .strict();
export type RestCredentialWriteInput = z.infer<typeof RestCredentialWriteInputSchema>;

export const RestCredentialRotateInputSchema = z
  .object({
    secret: RestCredentialSecretSchema,
  })
  .strict();
export type RestCredentialRotateInput = z.infer<typeof RestCredentialRotateInputSchema>;

export const RestCredentialBindingSchema = z
  .object({
    company_id: RestBoundedIdSchema,
    credential_id: RestBoundedIdSchema,
    integration_id: RestBoundedIdSchema,
    credential_type: RestCredentialTypeSchema,
    canonical_origin: RestHttpsOriginSchema,
    config_revision: RestSha256Schema,
    bound_at: RestIsoUtcTimestampSchema,
    bound_by: RestBoundedIdSchema,
  })
  .strict();
export type RestCredentialBinding = z.infer<typeof RestCredentialBindingSchema>;

export const RestRateLimitPolicySchema = z
  .object({
    requests_per_minute: z.literal(REST_LIMITS.rateLimitRequestsPerMinute),
    window_ms: z.literal(REST_LIMITS.rateLimitWindowMs),
  })
  .strict();
export type RestRateLimitPolicy = z.infer<typeof RestRateLimitPolicySchema>;

export const RestRetryPolicySchema = z
  .object({
    max_attempts: z.literal(REST_LIMITS.maxAttempts),
    retry_after_max_ms: z.literal(REST_LIMITS.retryAfterMaxMs),
    request_timeout_ms: z.literal(REST_LIMITS.requestTimeoutMs),
  })
  .strict();
export type RestRetryPolicy = z.infer<typeof RestRetryPolicySchema>;

export const RestTransportPolicySchema = z
  .object({
    response_body_bytes: z.literal(REST_LIMITS.responseBodyBytes),
    max_page_size: z.literal(REST_LIMITS.maxPageSize),
    max_pages_per_operation: z.literal(REST_LIMITS.maxPagesPerOperation),
    max_records_per_run: z.literal(REST_LIMITS.maxRecordsPerRun),
    ...RestRetryPolicySchema.shape,
    ...RestRateLimitPolicySchema.shape,
  })
  .strict();
export type RestTransportPolicy = z.infer<typeof RestTransportPolicySchema>;

export const RestCredentialMetadataSchema = z
  .object({
    credential_id: z.string().min(1).max(128),
    credential_type: RestCredentialTypeSchema,
    has_secret: z.boolean(),
    key_version: z.string().min(1).max(64),
    rotated_at: RestIsoUtcTimestampSchema.nullable(),
    revoked_at: RestIsoUtcTimestampSchema.nullable(),
  })
  .strict();
export type RestCredentialMetadata = z.infer<typeof RestCredentialMetadataSchema>;
export const RestCredentialPublicMetadataSchema = RestCredentialMetadataSchema;
export const RestPublicCredentialMetadataSchema = RestCredentialMetadataSchema;

const REST_CONNECTION_SHAPE = {
  contract_version: z.literal(REST_CONTRACT_VERSION).default(REST_CONTRACT_VERSION),
  method: z.literal('GET').default('GET'),
  base_origin: RestHttpsOriginSchema,
  collection_path: RestCollectionPathSchema,
  items_path: RestJsonPointerSchema.default('/data'),
  next_cursor_path: RestJsonPointerSchema.default('/meta/next_cursor'),
  updated_at_path: RestJsonPointerSchema,
  deletion_path: RestJsonPointerSchema,
  custom_headers: RestCustomHeadersInputSchema.default([]),
  filters: RestScalarFiltersSchema.default({}),
  cursor_param: RestQueryParameterNameSchema.default('cursor'),
  page_size_param: RestQueryParameterNameSchema.default('limit'),
  updated_at_param: RestQueryParameterNameSchema.default('updated_at'),
  page_size: z
    .number()
    .int()
    .min(1)
    .max(REST_LIMITS.maxPageSize)
    .default(REST_LIMITS.defaultPageSize),
  request_timeout_ms: z
    .number()
    .int()
    .min(1)
    .max(REST_LIMITS.requestTimeoutMs)
    .default(REST_LIMITS.requestTimeoutMs),
  max_attempts: z
    .number()
    .int()
    .min(1)
    .max(REST_LIMITS.maxAttempts)
    .default(REST_LIMITS.maxAttempts),
} as const;

interface RestConnectionFields {
  filters: Record<string, RestScalarFilterValue>;
  cursor_param: string;
  page_size_param: string;
  updated_at_param: string;
}

function refineRestConnection(value: RestConnectionFields, ctx: z.RefinementCtx): void {
  const controls = [value.cursor_param, value.page_size_param, value.updated_at_param];
  const normalizedControls = controls.map(normalizedQueryName);

  if (new Set(normalizedControls).size !== normalizedControls.length) {
    issue(ctx, ['cursor_param'], 'Cursor, page-size, and updated-at parameter names must differ.');
  }

  for (const filterName of Object.keys(value.filters)) {
    if (normalizedControls.includes(normalizedQueryName(filterName))) {
      issue(ctx, ['filters', filterName], 'Static filters must not override REST query controls.');
    }
  }
}

export const RestConnectionConfigSchema = z
  .object(REST_CONNECTION_SHAPE)
  .strict()
  .superRefine(refineRestConnection);
export type RestConnectionConfigInput = z.input<typeof RestConnectionConfigSchema>;
export type RestConnectionConfig = z.infer<typeof RestConnectionConfigSchema>;

export const RestConfigInputSchema = z
  .object({
    ...REST_CONNECTION_SHAPE,
    d7: RestD7MetadataSchema,
  })
  .strict()
  .superRefine(refineRestConnection);
export type RestConfigInput = z.input<typeof RestConfigInputSchema>;
export type RestConfig = z.infer<typeof RestConfigInputSchema>;
export const RestConfigCreateInputSchema = RestConfigInputSchema;
export const RestConfigUpdateInputSchema = RestConfigInputSchema;

export const RestStoredConfigSchema = z
  .object({
    ...REST_CONNECTION_SHAPE,
    d7: RestD7MetadataSchema,
    credential_binding: RestCredentialBindingSchema.nullable(),
    credential: RestCredentialMetadataSchema.nullable(),
  })
  .strict()
  .superRefine(refineRestConnection);
export type RestStoredConfig = z.infer<typeof RestStoredConfigSchema>;

export const RestConfigPublicSchema = z
  .object({
    ...REST_CONNECTION_SHAPE,
    custom_headers: RestCustomHeadersPublicSchema.default([]),
    d7: RestD7MetadataSchema,
    readiness: RestD7ReadinessSchema,
    credential: RestCredentialMetadataSchema.nullable(),
    rest_checkpoint_v1: RestCheckpointPublicV1Schema.nullable(),
  })
  .strict()
  .superRefine(refineRestConnection);
export type RestConfigPublic = z.infer<typeof RestConfigPublicSchema>;
export const RestRedactedConfigSchema = RestConfigPublicSchema;
export const RestPublicConfigSchema = RestConfigPublicSchema;

export const RestConfigConfiguredPublicSchema = z
  .object({
    integration_id: RestBoundedIdSchema,
    configured: z.literal(true),
    config: RestConfigPublicSchema,
  })
  .strict();
export type RestConfigConfiguredPublic = z.infer<typeof RestConfigConfiguredPublicSchema>;

export const RestConfigUnconfiguredPublicSchema = z
  .object({
    integration_id: RestBoundedIdSchema,
    configured: z.literal(false),
    readiness: RestD7ReadinessSchema,
    config: z.null(),
  })
  .strict();
export type RestConfigUnconfiguredPublic = z.infer<typeof RestConfigUnconfiguredPublicSchema>;

export const RestConfigStatePublicSchema = z.discriminatedUnion('configured', [
  RestConfigConfiguredPublicSchema,
  RestConfigUnconfiguredPublicSchema,
]);
export type RestConfigStatePublic = z.infer<typeof RestConfigStatePublicSchema>;

export const RestSourceStateSchema = z.enum(['active', 'inactive']);
export type RestSourceState = z.infer<typeof RestSourceStateSchema>;

export const RestInactiveReasonSchema = z.enum(['source_deleted', 'consent_withdrawn']);
export type RestInactiveReason = z.infer<typeof RestInactiveReasonSchema>;

export const RestExternalIdentityFieldsSchema = z
  .object({
    source_state: RestSourceStateSchema,
    source_updated_at: RestIsoUtcTimestampSchema.nullable(),
    inactive_at: RestIsoUtcTimestampSchema.nullable(),
    inactive_reason: RestInactiveReasonSchema.nullable(),
    reactivated_at: RestIsoUtcTimestampSchema.nullable(),
    retention_review_due_at: RestIsoUtcTimestampSchema.nullable(),
    policy_version: z.literal(REST_D7_POLICY_VERSION),
  })
  .strict()
  .superRefine((identity, ctx) => {
    if (identity.source_state === 'active') {
      if (identity.inactive_at !== null) {
        issue(ctx, ['inactive_at'], 'Active source identity must not have an inactivity timestamp.');
      }
      if (identity.inactive_reason !== null) {
        issue(ctx, ['inactive_reason'], 'Active source identity must not have an inactivity reason.');
      }
      if (identity.retention_review_due_at !== null) {
        issue(
          ctx,
          ['retention_review_due_at'],
          'Active source identity must not have an inactive retention review date.',
        );
      }
      return;
    }

    if (identity.inactive_at === null) {
      issue(ctx, ['inactive_at'], 'Inactive source identity requires an inactivity timestamp.');
    }
    if (identity.inactive_reason === null) {
      issue(ctx, ['inactive_reason'], 'Inactive source identity requires a sanitized reason.');
    }
    if (identity.retention_review_due_at === null) {
      issue(ctx, ['retention_review_due_at'], 'Inactive source identity requires a review date.');
    }
    if (identity.reactivated_at !== null) {
      issue(ctx, ['reactivated_at'], 'Inactive source identity cannot be reactivated at the same state.');
    }
    if (identity.inactive_at && identity.retention_review_due_at) {
      const expected = new Date(identity.inactive_at).getTime() + REST_REVIEW_DAYS * DAY_MS;
      if (new Date(identity.retention_review_due_at).getTime() !== expected) {
        issue(
          ctx,
          ['retention_review_due_at'],
          `Review date must be exactly ${REST_REVIEW_DAYS} days after inactivity.`,
        );
      }
    }
  });
export type RestExternalIdentityFields = z.infer<typeof RestExternalIdentityFieldsSchema>;
export const RestIdentityFieldsSchema = RestExternalIdentityFieldsSchema;

export const RestPageStatusSchema = z.enum(['completed', 'failed', 'timeout']);
export type RestPageStatus = z.infer<typeof RestPageStatusSchema>;

export const RestErrorClassSchema = z.enum([
  'authentication',
  'audit',
  'configuration',
  'database',
  'deadline',
  'lease',
  'operation_cap',
  'pagination_contract',
  'rate_limit',
  'safety',
  'source',
  'ssrf',
  'throttling',
  'timeout',
  'transport',
  'validation',
]);
export type RestErrorClass = z.infer<typeof RestErrorClassSchema>;

const RestReasonCodeSchema = z.string().regex(/^[a-z][a-z0-9_]{0,127}$/);
const RestPageCursorFieldsShape = {
  cursor_before_fingerprint: RestSha256Schema.nullable(),
  cursor_after_fingerprint: RestSha256Schema.nullable(),
};
const REST_CLASSIFICATION_COUNTERS = [
  'created',
  'updated',
  'ignored',
  'duplicates',
  'deleted',
  'reactivated',
  'errors',
] as const;

export const RestPageEvidenceSchema = z
  .object({
    page_number: z.number().int().min(1).max(REST_LIMITS.maxPagesPerOperation),
    status: RestPageStatusSchema,
    attempt_count: z.number().int().min(1).max(REST_LIMITS.maxAttempts),
    started_at: RestIsoUtcTimestampSchema,
    finished_at: RestIsoUtcTimestampSchema.nullable(),
    elapsed_ms: z.number().int().min(0).max(REST_LIMITS.operationDeadlineMs),
    ...RestPageCursorFieldsShape,
    received: z.number().int().min(0).max(REST_LIMITS.maxPageSize),
    created: z.number().int().min(0).max(REST_LIMITS.maxPageSize),
    updated: z.number().int().min(0).max(REST_LIMITS.maxPageSize),
    ignored: z.number().int().min(0).max(REST_LIMITS.maxPageSize),
    duplicates: z.number().int().min(0).max(REST_LIMITS.maxPageSize),
    deleted: z.number().int().min(0).max(REST_LIMITS.maxPageSize),
    reactivated: z.number().int().min(0).max(REST_LIMITS.maxPageSize),
    errors: z.number().int().min(0).max(REST_LIMITS.maxPageSize),
    error_class: RestErrorClassSchema.nullable(),
    terminal_reason: RestReasonCodeSchema.nullable(),
  })
  .strict()
  .superRefine((page, ctx) => {
    if (page.finished_at !== null) {
      if (new Date(page.started_at).getTime() > new Date(page.finished_at).getTime()) {
        issue(ctx, ['finished_at'], 'Page finish timestamp must not precede its start timestamp.');
      }
    }

    if (page.status === 'completed') {
      if (page.finished_at === null) {
        issue(ctx, ['finished_at'], 'Completed page requires a finish timestamp.');
      }
      if (page.error_class !== null) {
        issue(ctx, ['error_class'], 'Completed page must not have an error class.');
      }
      if (page.terminal_reason !== null) {
        issue(ctx, ['terminal_reason'], 'Completed page must not have a terminal reason.');
      }

      const classified = REST_CLASSIFICATION_COUNTERS.reduce(
        (total, counter) => total + page[counter],
        0,
      );
      if (classified !== page.received) {
        issue(ctx, ['received'], 'Completed page classifications must equal received records.');
      }
      return;
    }

    if (page.finished_at === null) {
      issue(ctx, ['finished_at'], 'Failed or timed-out page requires a finish timestamp.');
    }
    if (page.error_class === null) {
      issue(ctx, ['error_class'], 'Failed or timed-out page requires an error class.');
    }
    if (page.terminal_reason === null) {
      issue(ctx, ['terminal_reason'], 'Failed or timed-out page requires a terminal reason.');
    }
    if (page.status === 'timeout' && page.error_class !== 'timeout') {
      issue(ctx, ['error_class'], 'Timed-out page must use the timeout error class.');
    }
    for (const counter of REST_CLASSIFICATION_COUNTERS) {
      if (page[counter] !== 0) {
        issue(ctx, [counter], 'Failed or timed-out page cannot contain durable classifications.');
      }
    }
  });
export type RestPageEvidence = z.infer<typeof RestPageEvidenceSchema>;
export const RestPublicPageEvidenceSchema = RestPageEvidenceSchema;

export const RestRunKindSchema = z.enum(['test', 'preview', 'sync']);
export type RestRunKind = z.infer<typeof RestRunKindSchema>;

export const RestRunStatusSchema = z.enum(['running', 'completed', 'failed']);
export type RestRunStatus = z.infer<typeof RestRunStatusSchema>;

const REST_RUN_COUNTERS = ['received', ...REST_CLASSIFICATION_COUNTERS] as const;
interface RestRunIntegrityFields {
  status: RestRunStatus;
  completed_pages: number;
  attempt_count: number;
  received: number;
  created: number;
  updated: number;
  ignored: number;
  duplicates: number;
  deleted: number;
  reactivated: number;
  errors: number;
  error_class: RestErrorClass | null;
  terminal_reason: string | null;
  pages: RestPageEvidence[];
}

function refineRestRunIntegrity(run: RestRunIntegrityFields, ctx: z.RefinementCtx): void {
  const completedPages = run.pages.filter((page) => page.status === 'completed').length;
  if (run.completed_pages !== completedPages) {
    issue(ctx, ['completed_pages'], 'Completed page count must match completed page evidence.');
  }

  for (const [index, page] of run.pages.entries()) {
    if (page.page_number !== index + 1) {
      issue(ctx, ['pages', index, 'page_number'], 'Page numbers must be contiguous from one.');
    }
  }

  const totalAttempts = run.pages.reduce((total, page) => total + page.attempt_count, 0);
  if (run.attempt_count !== totalAttempts) {
    issue(ctx, ['attempt_count'], 'Run attempt count must equal the sum of page attempts.');
  }

  for (const counter of REST_RUN_COUNTERS) {
    const pageTotal = run.pages.reduce((total, page) => total + page[counter], 0);
    if (run[counter] !== pageTotal) {
      issue(ctx, [counter], `Run ${counter} must equal the sum across pages.`);
    }
  }

  if (run.status === 'completed') {
    if (run.pages.length === 0) {
      issue(ctx, ['pages'], 'Completed REST run requires at least one page.');
    }
    if (run.pages.some((page) => page.status !== 'completed')) {
      issue(ctx, ['pages'], 'Completed REST run cannot contain a failed or timed-out page.');
    }
    if (run.attempt_count < 1) {
      issue(ctx, ['attempt_count'], 'Completed REST run requires at least one attempt.');
    }
    if (run.error_class !== null) {
      issue(ctx, ['error_class'], 'Completed REST run must not have an error class.');
    }
    if (run.terminal_reason !== null) {
      issue(ctx, ['terminal_reason'], 'Completed REST run must not have a terminal reason.');
    }
    return;
  }

  if (run.status === 'failed') {
    if (run.error_class === null) {
      issue(ctx, ['error_class'], 'Failed REST run requires a sanitized error class.');
    }
    if (run.terminal_reason === null) {
      issue(ctx, ['terminal_reason'], 'Failed REST run requires a sanitized terminal reason.');
    }

    const retainsContinuation =
      run.terminal_reason === 'operation_cap' || run.terminal_reason === 'deadline';
    const isAuditRecovery =
      run.error_class === 'audit' && run.terminal_reason === 'audit_recovery_required';
    if (retainsContinuation || isAuditRecovery) {
      if (run.pages.length === 0) {
        issue(ctx, ['pages'], 'All-completed terminal failure requires at least one completed page.');
      } else if (run.pages.some((page) => page.status !== 'completed')) {
        issue(ctx, ['pages'], 'All-completed terminal failure may contain only completed pages.');
      }
    } else if (run.pages.length > 0) {
      const finalPage = run.pages[run.pages.length - 1];
      if (finalPage.status === 'completed') {
        issue(ctx, ['pages'], 'Failed REST run requires a failed or timed-out final page.');
      }
      if (run.pages.slice(0, -1).some((page) => page.status !== 'completed')) {
        issue(ctx, ['pages'], 'Only the final page of a failed REST run may be terminal.');
      }
    }
    return;
  }

  if (run.error_class !== null) {
    issue(ctx, ['error_class'], 'Running REST run must not have an error class.');
  }
  if (run.terminal_reason !== null) {
    issue(ctx, ['terminal_reason'], 'Running REST run must not have a terminal reason.');
  }
  if (run.pages.some((page) => page.status !== 'completed')) {
    issue(ctx, ['pages'], 'Running REST run may contain only completed pages.');
  }
}

export const RestRunFieldsSchema = z
  .object({
    run_kind: RestRunKindSchema,
    status: RestRunStatusSchema,
    cursor_before: RestCursorTokenSchema.nullable(),
    cursor_after: RestCursorTokenSchema.nullable(),
    completed_pages: z.number().int().min(0).max(REST_LIMITS.maxPagesPerOperation),
    attempt_count: z
      .number()
      .int()
      .min(0)
      .max(REST_LIMITS.maxPagesPerOperation * REST_LIMITS.maxAttempts),
    received: z.number().int().min(0).max(REST_LIMITS.maxRecordsPerRun),
    created: z.number().int().min(0).max(REST_LIMITS.maxRecordsPerRun),
    updated: z.number().int().min(0).max(REST_LIMITS.maxRecordsPerRun),
    ignored: z.number().int().min(0).max(REST_LIMITS.maxRecordsPerRun),
    duplicates: z.number().int().min(0).max(REST_LIMITS.maxRecordsPerRun),
    deleted: z.number().int().min(0).max(REST_LIMITS.maxRecordsPerRun),
    reactivated: z.number().int().min(0).max(REST_LIMITS.maxRecordsPerRun),
    errors: z.number().int().min(0).max(REST_LIMITS.maxRecordsPerRun),
    error_class: RestErrorClassSchema.nullable(),
    terminal_reason: RestReasonCodeSchema.nullable(),
    pages: z.array(RestPageEvidenceSchema).max(REST_LIMITS.maxPagesPerOperation),
  })
  .strict()
  .superRefine(refineRestRunIntegrity);
export type RestRunFields = z.infer<typeof RestRunFieldsSchema>;

export const RestPublicRunFieldsSchema = z
  .object({
    run_kind: RestRunKindSchema,
    status: RestRunStatusSchema,
    cursor_before_fingerprint: RestSha256Schema.nullable(),
    cursor_after_fingerprint: RestSha256Schema.nullable(),
    completed_pages: z.number().int().min(0).max(REST_LIMITS.maxPagesPerOperation),
    attempt_count: z
      .number()
      .int()
      .min(0)
      .max(REST_LIMITS.maxPagesPerOperation * REST_LIMITS.maxAttempts),
    received: z.number().int().min(0).max(REST_LIMITS.maxRecordsPerRun),
    created: z.number().int().min(0).max(REST_LIMITS.maxRecordsPerRun),
    updated: z.number().int().min(0).max(REST_LIMITS.maxRecordsPerRun),
    ignored: z.number().int().min(0).max(REST_LIMITS.maxRecordsPerRun),
    duplicates: z.number().int().min(0).max(REST_LIMITS.maxRecordsPerRun),
    deleted: z.number().int().min(0).max(REST_LIMITS.maxRecordsPerRun),
    reactivated: z.number().int().min(0).max(REST_LIMITS.maxRecordsPerRun),
    errors: z.number().int().min(0).max(REST_LIMITS.maxRecordsPerRun),
    error_class: RestErrorClassSchema.nullable(),
    terminal_reason: RestReasonCodeSchema.nullable(),
    pages: z.array(RestPageEvidenceSchema).max(REST_LIMITS.maxPagesPerOperation),
  })
  .strict()
  .superRefine(refineRestRunIntegrity);
export type RestPublicRunFields = z.infer<typeof RestPublicRunFieldsSchema>;
export const RestSyncRunFieldsSchema = RestRunFieldsSchema;
export const RestPublicSyncRunFieldsSchema = RestPublicRunFieldsSchema;

export const RestSyncItemStatusSchema = z.enum([
  'created',
  'updated',
  'ignored',
  'duplicate',
  'error',
  'deleted',
  'reactivated',
]);
export type RestSyncItemStatus = z.infer<typeof RestSyncItemStatusSchema>;

export const RestSyncItemFieldsSchema = z
  .object({
    page_number: z.number().int().min(1).max(REST_LIMITS.maxPagesPerOperation),
    safe_record_id: RestSafeRecordIdSchema,
    attempt: z.number().int().min(1).max(REST_LIMITS.maxAttempts),
    status: RestSyncItemStatusSchema,
  })
  .strict();
export type RestSyncItemFields = z.infer<typeof RestSyncItemFieldsSchema>;

export const RestSyncItemPublicSchema = z
  .object({
    item_id: z.string().min(1),
    run_id: z.string().min(1),
    integration_id: z.string().min(1),
    talent_id: z.string().nullable(),
    page_number: z.number().int().min(1).max(REST_LIMITS.maxPagesPerOperation),
    safe_record_id: RestSafeRecordIdSchema,
    attempt: z.number().int().min(1).max(REST_LIMITS.maxAttempts),
    status: RestSyncItemStatusSchema,
    content_hash: RestSha256Schema.nullable(),
    error_code: RestReasonCodeSchema.nullable(),
    error_message: z.string().max(240).nullable(),
    recorded_at: RestIsoUtcTimestampSchema,
  })
  .strict();
export type RestSyncItemPublic = z.infer<typeof RestSyncItemPublicSchema>;

export const RestSyncItemLegacyPublicSchema = z
  .object({
    item_id: z.string().min(1),
    run_id: z.string().min(1),
    integration_id: z.string().min(1),
    talent_id: z.string().nullable(),
    page_number: z.null(),
    safe_record_id: z.null(),
    attempt: z.null(),
    status: RestSyncItemStatusSchema,
    content_hash: RestSha256Schema.nullable(),
    error_code: RestReasonCodeSchema.nullable(),
    error_message: z.string().max(240).nullable(),
    recorded_at: RestIsoUtcTimestampSchema,
  })
  .strict();
export type RestSyncItemLegacyPublic = z.infer<typeof RestSyncItemLegacyPublicSchema>;

export const RestSyncItemPublicResultSchema = z.union([
  RestSyncItemPublicSchema,
  RestSyncItemLegacyPublicSchema,
]);
export type RestSyncItemPublicResult = z.infer<typeof RestSyncItemPublicResultSchema>;

export const RestOperationKindSchema = z.enum(['test', 'preview', 'sync']);
export type RestOperationKind = z.infer<typeof RestOperationKindSchema>;

export const RestOperationLeaseSchema = z
  .object({
    operation_id: z.string().min(1).max(128),
    operation_kind: RestOperationKindSchema,
    lease_epoch: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    acquired_at: RestIsoUtcTimestampSchema,
    expires_at: RestIsoUtcTimestampSchema,
  })
  .strict()
  .superRefine((lease, ctx) => {
    const acquired = new Date(lease.acquired_at).getTime();
    const expires = new Date(lease.expires_at).getTime();
    const duration = expires - acquired;
    if (duration <= 0) {
      issue(ctx, ['expires_at'], 'Operation lease expiry must be after acquisition.');
    }
    if (duration > REST_LIMITS.operationDeadlineMs) {
      issue(
        ctx,
        ['expires_at'],
        `Operation lease cannot exceed ${REST_LIMITS.operationDeadlineMs} milliseconds.`,
      );
    }
  });
export type RestOperationLease = z.infer<typeof RestOperationLeaseSchema>;

export const RestConfirmationBodySchema = z
  .object({
    confirmed: z.literal(true),
    preview_hash: RestSha256Schema,
  })
  .strict();
export type RestConfirmationBody = z.infer<typeof RestConfirmationBodySchema>;
export const RestConfirmRequestSchema = RestConfirmationBodySchema;
export const RestConfirmationInputSchema = RestConfirmationBodySchema;

export const RestLimitsSchema = z
  .object({
    responseBodyBytes: z.literal(REST_LIMITS.responseBodyBytes),
    defaultPageSize: z.literal(REST_LIMITS.defaultPageSize),
    maxPageSize: z.literal(REST_LIMITS.maxPageSize),
    maxPagesPerOperation: z.literal(REST_LIMITS.maxPagesPerOperation),
    maxRecordsPerRun: z.literal(REST_LIMITS.maxRecordsPerRun),
    maxPreviewPages: z.literal(REST_LIMITS.maxPreviewPages),
    maxPreviewRecords: z.literal(REST_LIMITS.maxPreviewRecords),
    requestTimeoutMs: z.literal(REST_LIMITS.requestTimeoutMs),
    maxAttempts: z.literal(REST_LIMITS.maxAttempts),
    operationDeadlineMs: z.literal(REST_LIMITS.operationDeadlineMs),
    maxFilters: z.literal(REST_LIMITS.maxFilters),
    maxCursorLength: z.literal(REST_LIMITS.maxCursorLength),
    maxJsonPointerLength: z.literal(REST_LIMITS.maxJsonPointerLength),
    maxJsonPointerDepth: z.literal(REST_LIMITS.maxJsonPointerDepth),
    maxJsonPointerSegmentLength: z.literal(REST_LIMITS.maxJsonPointerSegmentLength),
    maxCustomHeaders: z.literal(REST_LIMITS.maxCustomHeaders),
    maxHeaderValueLength: z.literal(REST_LIMITS.maxHeaderValueLength),
    maxSecretLength: z.literal(REST_LIMITS.maxSecretLength),
    retryAfterMaxMs: z.literal(REST_LIMITS.retryAfterMaxMs),
    rateLimitRequestsPerMinute: z.literal(REST_LIMITS.rateLimitRequestsPerMinute),
    rateLimitWindowMs: z.literal(REST_LIMITS.rateLimitWindowMs),
  })
  .strict();
export type RestLimits = z.infer<typeof RestLimitsSchema>;
