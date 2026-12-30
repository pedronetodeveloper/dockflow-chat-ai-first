import { z } from 'zod';

export const IMPORT_LIMITS = {
  maxBytes: 10 * 1024 * 1024,
  defaultMaxRows: 1_000,
  hardMaxRows: 5_000,
  maxColumns: 100,
  maxCellLength: 4_000,
  parseTimeoutMs: 10_000,
  stagingTtlMs: 24 * 60 * 60 * 1_000,
} as const;

export function getConfiguredMaxRows(): number {
  const raw = process.env.DOCFLOW_IMPORT_MAX_ROWS?.trim();
  if (!raw || !/^-?\d+$/.test(raw)) {
    return IMPORT_LIMITS.defaultMaxRows;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed)) {
    return IMPORT_LIMITS.defaultMaxRows;
  }
  return Math.min(IMPORT_LIMITS.hardMaxRows, Math.max(1, parsed));
}

export const DANGEROUS_PROTO_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

export const ImportIntegrationOptionSchema = z.object({
  integration_id: z.string().min(1),
  display_name: z.string().min(1),
  source_type: z.enum(['csv', 'rest', 'oauth', 'webhook']),
  status: z.enum(['connected', 'paused', 'error']),
});
export type ImportIntegrationOption = z.infer<typeof ImportIntegrationOptionSchema>;

export const ImportSha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
export type ImportSha256 = z.infer<typeof ImportSha256Schema>;

export const ImportFileFormatSchema = z.enum(['csv']);
export type ImportFileFormat = z.infer<typeof ImportFileFormatSchema>;

export const ImportEncodingSchema = z.enum([
  'utf-8-bom',
  'utf-8',
  'utf-16le',
  'utf-16be',
  'windows-1252',
]);
export type ImportEncoding = z.infer<typeof ImportEncodingSchema>;

export const ImportDelimiterSchema = z.enum([',', ';', '\t']);
export type ImportDelimiter = z.infer<typeof ImportDelimiterSchema>;

export const ImportBatchStatusSchema = z.enum([
  'uploaded',
  'mapped',
  'previewed',
  'committing',
  'committed',
  'cancelled',
  'expired',
]);
export type ImportBatchStatus = z.infer<typeof ImportBatchStatusSchema>;

export const ImportTargetFieldSchema = z.enum([
  'external_id',
  'display_name',
  'role',
  'seniority',
  'skills',
  'domains',
  'summary',
  'availability',
  'location',
]);
export type ImportTargetField = z.infer<typeof ImportTargetFieldSchema>;

export const ImportTransformSchema = z.enum(['text', 'list', 'seniority_enum']);
export type ImportTransform = z.infer<typeof ImportTransformSchema>;

export const ImportRowActionSchema = z.enum([
  'create',
  'update',
  'duplicate',
  'ignored',
  'invalid',
  'pii_blocked',
]);
export type ImportRowAction = z.infer<typeof ImportRowActionSchema>;

export const ImportMappingEntrySchema = z
  .object({
    source_field: z.string().trim().min(1).max(128),
    target_field: ImportTargetFieldSchema,
    transform: ImportTransformSchema.default('text'),
    required: z.boolean().default(false),
  })
  .strict();
export type ImportMappingEntry = z.infer<typeof ImportMappingEntrySchema>;

export const ImportMappingRequestSchema = z
  .object({
    mappings: z.array(ImportMappingEntrySchema).min(1).max(50),
    persist_to_integration: z.boolean().default(true),
  })
  .strict();
export type ImportMappingRequest = z.infer<typeof ImportMappingRequestSchema>;

export const ImportCommitRequestSchema = z
  .object({
    confirmed: z.literal(true),
    preview_hash: ImportSha256Schema,
  })
  .strict();
export type ImportCommitRequest = z.infer<typeof ImportCommitRequestSchema>;

export const ImportRowIssueSchema = z.object({
  code: z.string().min(1).max(64),
  field: z.string().max(128).nullable(),
  message: z.string().max(240),
  severity: z.enum(['error', 'warning']),
});
export type ImportRowIssue = z.infer<typeof ImportRowIssueSchema>;

export const ImportPreviewSummarySchema = z.object({
  total_rows: z.number().int().min(0),
  create: z.number().int().min(0),
  update: z.number().int().min(0),
  duplicate: z.number().int().min(0),
  ignored: z.number().int().min(0),
  invalid: z.number().int().min(0),
  pii_blocked: z.number().int().min(0),
});
export type ImportPreviewSummary = z.infer<typeof ImportPreviewSummarySchema>;

export const NormalizedImportTalentSchema = z.object({
  display_name: z.string().min(1).max(160),
  role: z.string().min(1).max(160),
  seniority: z.enum(['junior', 'pleno', 'senior', 'staff']),
  skills: z.array(z.string().min(1).max(80)).max(32),
  domains: z.array(z.string().min(1).max(80)).max(32),
  summary: z.string().max(2000),
  availability: z.string().max(120),
  location: z.string().max(160),
});
export type NormalizedImportTalent = z.infer<typeof NormalizedImportTalentSchema>;

export const ImportBlockedHeaderSchema = z.object({
  header: z.string(),
  reason: z.string(),
});

export const ImportBatchClientSchema = z
  .object({
    batch_id: z.string().min(1),
    integration_id: z.string().min(1),
    filename: z.string().min(1),
    encoding: ImportEncodingSchema,
    delimiter: ImportDelimiterSchema,
    file_sha256: ImportSha256Schema,
    status: ImportBatchStatusSchema,
    headers: z.array(z.string()),
    blocked_headers: z.array(ImportBlockedHeaderSchema),
    applied_mapping: z.array(ImportMappingEntrySchema).nullable(),
    summary: ImportPreviewSummarySchema,
    preview_hash: ImportSha256Schema.nullable(),
    sync_run_id: z.string().nullable(),
    total_rows: z.number().int().min(0),
    expires_at: z.string().nullable(),
    created_by: z.string().min(1),
    committed_by: z.string().nullable(),
    created_at: z.string().min(1),
    updated_at: z.string().min(1),
    committed_at: z.string().nullable(),
  })
  .strict();
export type ImportBatchClient = z.infer<typeof ImportBatchClientSchema>;

export const ImportBatchUploadResultClientSchema = z
  .object({
    batch: ImportBatchClientSchema,
    suggested_mappings: z.array(ImportMappingEntrySchema),
    blocked_headers: z.array(ImportBlockedHeaderSchema),
    unmapped_headers: z.array(z.string()),
    sample_rows: z.array(z.record(z.string())),
  })
  .strict();
export type ImportBatchUploadResultClient = z.infer<
  typeof ImportBatchUploadResultClientSchema
>;

export const ImportPreviewRowSchema = z
  .object({
    row_number: z.number().int().min(1),
    external_id: z.string().nullable(),
    action: ImportRowActionSchema,
    reason_code: z.string().nullable(),
    matched_talent_id: z.string().nullable(),
    content_hash: z.string().nullable(),
    normalized: NormalizedImportTalentSchema.nullable(),
    pii_types: z.array(z.string()),
    issues: z.array(ImportRowIssueSchema),
  })
  .strict()
  .superRefine((row, context) => {
    if (
      row.action === 'pii_blocked' &&
      (row.external_id !== null ||
        row.matched_talent_id !== null ||
        row.content_hash !== null ||
        row.normalized !== null)
    ) {
      context.addIssue({
        code: 'custom',
        path: [],
        message: 'Linhas com PII bloqueada não podem expor dados de origem ou normalizados.',
      });
    }
  });
export type ImportPreviewRow = z.infer<typeof ImportPreviewRowSchema>;

export const ImportRowsPageClientSchema = z
  .object({
    integration_id: z.string().min(1),
    batch_id: z.string().min(1),
    rows: z.array(ImportPreviewRowSchema),
    total: z.number().int().min(0),
    page: z.number().int().min(1),
    limit: z.number().int().min(1).max(100),
  })
  .strict();
export type ImportRowsPageClient = z.infer<typeof ImportRowsPageClientSchema>;

export const ImportSyncRunClientSchema = z
  .object({
    run_id: z.string().min(1),
    integration_id: z.string().min(1),
    status: z.enum(['queued', 'running', 'completed', 'failed', 'cancelled']),
    received: z.number().int().min(0),
    created: z.number().int().min(0),
    updated: z.number().int().min(0),
    ignored: z.number().int().min(0),
    duplicates: z.number().int().min(0),
    errors: z.number().int().min(0),
    started_at: z.string().min(1),
    finished_at: z.string().nullable(),
  })
  .strict();

export const ImportCommitResultClientSchema = z
  .object({
    batch_id: z.string().min(1),
    sync_run: ImportSyncRunClientSchema,
    summary: ImportPreviewSummarySchema,
  })
  .strict();
export type ImportCommitResultClient = z.infer<typeof ImportCommitResultClientSchema>;

export class ImportError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'ImportError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export class ImportPayloadTooLargeError extends ImportError {
  constructor(code: string, message: string) {
    super(413, code, message);
    this.name = 'ImportPayloadTooLargeError';
  }
}

export class ImportUnsupportedMediaTypeError extends ImportError {
  constructor(code: string, message: string) {
    super(415, code, message);
    this.name = 'ImportUnsupportedMediaTypeError';
  }
}

export class ImportValidationError extends ImportError {
  constructor(code: string, message: string) {
    super(422, code, message);
    this.name = 'ImportValidationError';
  }
}

export class ImportConflictError extends ImportError {
  constructor(code: string, message: string) {
    super(409, code, message);
    this.name = 'ImportConflictError';
  }
}

export class ImportNotFoundError extends ImportError {
  constructor(code: string, message: string) {
    super(404, code, message);
    this.name = 'ImportNotFoundError';
  }
}
