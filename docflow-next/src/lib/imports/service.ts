import { randomUUID } from 'node:crypto';
import type { AnyBulkWriteOperation, ClientSession } from 'mongodb';
import { z } from 'zod';
import { assertRole, type RequestContext } from '@/lib/auth/context';
import { getMongoDb, isMemoryStubMode } from '@/lib/db/mongo';
import { withTransaction } from '@/lib/db/transactions';
import { ecosystemStore } from '@/lib/ecosystemStore';
import { suggestColumnMappings } from '@/lib/imports/columnMatcher';
import {
  computeCanonicalContentHash,
  neutralizeFormula,
  normalizeExternalId,
  normalizeList,
  normalizeSeniority,
  sanitizeFilename,
  stripHtmlAndControlChars,
} from '@/lib/imports/normalize';
import { parseCsvBuffer } from '@/lib/imports/parser';
import {
  classifyHeaderBlock,
  scanCellForPii,
  screenTextForInjection,
} from '@/lib/imports/piiGuard';
import { computePreviewHash } from '@/lib/imports/previewHash';
import {
  DANGEROUS_PROTO_KEYS,
  IMPORT_LIMITS,
  ImportBatchStatusSchema,
  ImportCommitRequestSchema,
  ImportDelimiterSchema,
  ImportEncodingSchema,
  ImportMappingEntrySchema,
  ImportMappingRequestSchema,
  ImportPreviewSummarySchema,
  ImportRowActionSchema,
  ImportRowIssueSchema,
  ImportValidationError,
  ImportConflictError,
  ImportNotFoundError,
  NormalizedImportTalentSchema,
  type ImportBatchStatus,
  type ImportCommitRequest,
  type ImportDelimiter,
  type ImportEncoding,
  type ImportMappingEntry,
  type ImportMappingRequest,
  type ImportPreviewSummary,
  type ImportRowAction,
  type ImportRowIssue,
  type ImportTargetField,
  type NormalizedImportTalent,
} from '@/lib/imports/schemas';
import {
  findExternalIdentitiesBySourceIds,
  getFieldMappings,
  getIntegration,
  saveFieldMapping,
  SyncRunPublicSchema,
  type SyncItemStatus,
  type SyncRunPublic,
} from '@/lib/integrations';
import { recordAuditEvent } from '@/lib/security/audit';
import { redactString } from '@/lib/security/redact';
import {
  allocateTalentIdRange,
  registerStubTalentCompany,
  type Talent,
} from '@/lib/talents';

const BULK_CHUNK_SIZE = 500;
const SAMPLE_ROW_LIMIT = 5;
const DRAFT_STATUSES = new Set<ImportBatchStatus>(['uploaded', 'mapped', 'previewed']);

export const BlockedHeaderSchema = z.object({
  header: z.string(),
  reason: z.string(),
});

const ImportBatchFilenameSchema = z
  .string()
  .min(1)
  .transform((filename) => sanitizeFilename(filename));

export const ImportBatchPublicSchema = z.object({
  batch_id: z.string().min(1),
  integration_id: z.string().min(1),
  filename: ImportBatchFilenameSchema,
  encoding: ImportEncodingSchema,
  delimiter: ImportDelimiterSchema,
  file_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  status: ImportBatchStatusSchema,
  headers: z.array(z.string()),
  blocked_headers: z.array(BlockedHeaderSchema),
  applied_mapping: z.array(ImportMappingEntrySchema).nullable(),
  summary: ImportPreviewSummarySchema,
  preview_hash: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  sync_run_id: z.string().nullable(),
  total_rows: z.number().int().min(0),
  expires_at: z.string().nullable(),
  created_by: z.string().min(1),
  committed_by: z.string().nullable(),
  created_at: z.string().min(1),
  updated_at: z.string().min(1),
  committed_at: z.string().nullable(),
});
export type ImportBatchPublic = z.infer<typeof ImportBatchPublicSchema>;

export const ImportBatchUploadResultSchema = z.object({
  batch: ImportBatchPublicSchema,
  suggested_mappings: z.array(ImportMappingEntrySchema),
  blocked_headers: z.array(BlockedHeaderSchema),
  unmapped_headers: z.array(z.string()),
  sample_rows: z.array(z.record(z.string())),
});
export type ImportBatchUploadResult = z.infer<typeof ImportBatchUploadResultSchema>;

export const ImportBatchRowPublicSchema = z.object({
  row_number: z.number().int().min(1),
  external_id: z.string().nullable(),
  action: ImportRowActionSchema,
  reason_code: z.string().nullable(),
  matched_talent_id: z.string().nullable(),
  content_hash: z.string().nullable(),
  normalized: NormalizedImportTalentSchema.nullable(),
  pii_types: z.array(z.string()),
  issues: z.array(ImportRowIssueSchema),
});
export type ImportBatchRowPublic = z.infer<typeof ImportBatchRowPublicSchema>;

export const ImportCommitResultSchema = z.object({
  batch_id: z.string().min(1),
  sync_run: SyncRunPublicSchema,
  summary: ImportPreviewSummarySchema,
});
export type ImportCommitResult = z.infer<typeof ImportCommitResultSchema>;

interface ImportBatchDoc {
  batch_id: string;
  company_id: string;
  integration_id: string;
  filename: string;
  encoding: ImportEncoding;
  delimiter: ImportDelimiter;
  file_sha256: string;
  status: ImportBatchStatus;
  headers: string[];
  blocked_headers: Array<{ header: string; reason: string }>;
  sample_rows: Array<Record<string, string>>;
  applied_mapping: ImportMappingEntry[] | null;
  summary: ImportPreviewSummary;
  preview_hash: string | null;
  sync_run_id: string | null;
  total_rows: number;
  expires_at: Date | null;
  created_by: string;
  committed_by: string | null;
  commit_started_at?: string | null;
  created_at: string;
  updated_at: string;
  committed_at: string | null;
}

interface ImportBatchRowDoc {
  company_id: string;
  batch_id: string;
  integration_id: string;
  row_number: number;
  raw_sanitized: Record<string, string>;
  pii_flags: Record<string, string[]>;
  external_id: string | null;
  action: ImportRowAction;
  reason_code: string | null;
  matched_talent_id: string | null;
  content_hash: string | null;
  normalized: NormalizedImportTalent | null;
  pii_types: string[];
  issues: ImportRowIssue[];
  expires_at: Date | null;
}

interface TalentMongoDoc extends Talent {
  company_id: string;
}

interface ExternalIdentityMongoDoc {
  identity_id: string;
  company_id: string;
  talent_id: string;
  source_id: string;
  source_type: 'csv' | 'rest' | 'oauth' | 'webhook';
  source_talent_id: string;
  content_hash: string | null;
  created_at: string;
  updated_at: string;
}

interface SyncRunMongoDoc {
  sync_run_id: string;
  company_id: string;
  integration_id: string;
  status: 'completed';
  received: number;
  created: number;
  updated: number;
  ignored: number;
  duplicates: number;
  errors: number;
  triggered_by: string;
  started_at: string;
  finished_at: string;
}

interface SyncItemMongoDoc {
  item_id: string;
  company_id: string;
  sync_run_id: string;
  integration_id: string;
  source_record_id: string;
  talent_id: string | null;
  status: SyncItemStatus;
  content_hash: string | null;
  error_code: string | null;
  error_message: string | null;
  recorded_at: string;
}

function makeId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
}

function chunkArray<T>(items: readonly T[], size = BULK_CHUNK_SIZE): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function toExpiresDate(value: Date | string | null | undefined): Date | null {
  if (!value) {
    return null;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function isBatchExpired(doc: Pick<ImportBatchDoc, 'status' | 'expires_at'>, now = new Date()): boolean {
  if (doc.status === 'expired') {
    return true;
  }
  if (!DRAFT_STATUSES.has(doc.status)) {
    return false;
  }
  const expiresAt = toExpiresDate(doc.expires_at);
  return expiresAt !== null && expiresAt.getTime() <= now.getTime();
}

function emptySummary(totalRows: number): ImportPreviewSummary {
  return {
    total_rows: totalRows,
    create: 0,
    update: 0,
    duplicate: 0,
    ignored: totalRows,
    invalid: 0,
    pii_blocked: 0,
  };
}

function toPublicBatch(doc: ImportBatchDoc, statusOverride?: ImportBatchStatus): ImportBatchPublic {
  const expiresAt = toExpiresDate(doc.expires_at);
  return ImportBatchPublicSchema.parse({
    batch_id: doc.batch_id,
    integration_id: doc.integration_id,
    filename: sanitizeFilename(doc.filename),
    encoding: doc.encoding,
    delimiter: doc.delimiter,
    file_sha256: doc.file_sha256,
    status: statusOverride ?? doc.status,
    headers: [...doc.headers],
    blocked_headers: doc.blocked_headers.map((b) => ({ header: b.header, reason: b.reason })),
    applied_mapping: doc.applied_mapping ? doc.applied_mapping.map((m) => ({ ...m })) : null,
    summary: { ...doc.summary },
    preview_hash: doc.preview_hash,
    sync_run_id: doc.sync_run_id,
    total_rows: doc.total_rows,
    expires_at: expiresAt ? expiresAt.toISOString() : null,
    created_by: doc.created_by,
    committed_by: doc.committed_by,
    created_at: doc.created_at,
    updated_at: doc.updated_at,
    committed_at: doc.committed_at,
  });
}

function toPublicRow(doc: ImportBatchRowDoc): ImportBatchRowPublic {
  return ImportBatchRowPublicSchema.parse({
    row_number: doc.row_number,
    external_id: doc.external_id,
    action: doc.action,
    reason_code: doc.reason_code,
    matched_talent_id: doc.matched_talent_id,
    content_hash: doc.content_hash,
    normalized: doc.normalized
      ? {
          ...doc.normalized,
          skills: [...doc.normalized.skills],
          domains: [...doc.normalized.domains],
        }
      : null,
    pii_types: [...doc.pii_types],
    issues: doc.issues.map((issue) => ({ ...issue })),
  });
}

function collapseMarkupForPiiScan(value: string): string {
  return value
    .normalize('NFC')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]*>/g, '')
    .replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

function sanitizeCellForStaging(
  value: string,
): { sanitized: string; piiTypes: string[] } {
  const rawPii = scanCellForPii(value);
  const strippedPii = scanCellForPii(stripHtmlAndControlChars(value));
  const collapsedPii = scanCellForPii(collapseMarkupForPiiScan(value));
  const piiTypes = Array.from(new Set([...rawPii, ...strippedPii, ...collapsedPii]));
  if (piiTypes.length > 0) {
    return { sanitized: '', piiTypes };
  }
  return { sanitized: value, piiTypes: [] };
}

function sanitizeCellForSample(value: string, hasPii: boolean): string {
  if (hasPii) {
    return '[REDACTED_PII]';
  }
  const cleaned = stripHtmlAndControlChars(value);
  return neutralizeFormula(cleaned).slice(0, 160);
}

function mergeSuggestedMappings(
  headers: readonly string[],
  blockedHeaderSet: ReadonlySet<string>,
  savedMappings: readonly ImportMappingEntry[],
  heuristicSuggested: readonly ImportMappingEntry[],
): {
  suggested: ImportMappingEntry[];
  unmapped: string[];
} {
  const headerSet = new Set(headers);
  const usedSources = new Set<string>();
  const usedTargets = new Set<ImportTargetField>();
  const merged: ImportMappingEntry[] = [];

  for (const mapping of savedMappings) {
    if (
      !headerSet.has(mapping.source_field) ||
      blockedHeaderSet.has(mapping.source_field) ||
      classifyHeaderBlock(mapping.source_field).blocked ||
      usedSources.has(mapping.source_field) ||
      usedTargets.has(mapping.target_field)
    ) {
      continue;
    }
    usedSources.add(mapping.source_field);
    usedTargets.add(mapping.target_field);
    merged.push({ ...mapping });
  }

  for (const mapping of heuristicSuggested) {
    if (
      !headerSet.has(mapping.source_field) ||
      blockedHeaderSet.has(mapping.source_field) ||
      usedSources.has(mapping.source_field) ||
      usedTargets.has(mapping.target_field)
    ) {
      continue;
    }
    usedSources.add(mapping.source_field);
    usedTargets.add(mapping.target_field);
    merged.push({ ...mapping });
  }

  const unmapped = headers.filter(
    (header) => !blockedHeaderSet.has(header) && !usedSources.has(header),
  );

  return { suggested: merged, unmapped };
}

function buildSanitizedZodIssues(
  issues: readonly z.ZodIssue[],
  targetToSource: ReadonlyMap<ImportTargetField, ImportMappingEntry>,
): ImportRowIssue[] {
  return issues.slice(0, 10).map((issue) => {
    const rawKey = typeof issue.path[0] === 'string' ? issue.path[0] : null;
    const mappedSource =
      rawKey && targetToSource.has(rawKey as ImportTargetField)
        ? targetToSource.get(rawKey as ImportTargetField)!.source_field
        : rawKey;
    return {
      code: issue.code || 'validation_error',
      field: mappedSource,
      message: `Valor inválido para o campo ${rawKey ?? 'registro'}.`,
      severity: 'error',
    };
  });
}

function mapActionToSyncItemStatus(action: ImportRowAction): SyncItemStatus {
  switch (action) {
    case 'create':
      return 'created';
    case 'update':
      return 'updated';
    case 'duplicate':
      return 'duplicate';
    case 'ignored':
      return 'ignored';
    case 'invalid':
    case 'pii_blocked':
      return 'error';
  }
}

function buildSafeSyncItemMessage(row: ImportBatchRowDoc): string | null {
  if (row.action === 'pii_blocked') {
    const types = row.pii_types.length > 0 ? row.pii_types.join(', ') : 'pii';
    return redactString(`Bloqueado por detecção de PII (${types}).`, {
      redactPii: true,
    }).slice(0, 240);
  }
  const firstIssue = row.issues[0];
  if (!firstIssue) {
    return null;
  }
  return redactString(firstIssue.message, { redactPii: true }).slice(0, 240);
}

function buildSafeSourceRecordId(
  row: ImportBatchRowDoc,
  usedIds: Set<string>,
): string {
  const canUseExternalId =
    row.action !== 'pii_blocked' &&
    typeof row.external_id === 'string' &&
    row.external_id.length > 0 &&
    scanCellForPii(row.external_id).length === 0;

  const baseId = canUseExternalId ? row.external_id! : `ROW_${row.row_number}`;
  const candidate = usedIds.has(baseId) ? `${baseId}#ROW_${row.row_number}` : baseId;
  usedIds.add(candidate);
  return candidate;
}

export function resetStubImportBatches(): void {
  ecosystemStore.importBatches.length = 0;
  ecosystemStore.importBatchRows.length = 0;
}

export async function createImportBatch(
  ctx: RequestContext,
  integrationId: string,
  data: Uint8Array,
  meta: { filename: string; contentType: string },
): Promise<ImportBatchUploadResult> {
  assertRole(ctx, ['admin', 'recruiter']);
  await getIntegration(ctx, integrationId);

  const parsed = parseCsvBuffer(data, {
    filename: meta.filename,
    contentType: meta.contentType,
  });
  const safeFilename = sanitizeFilename(meta.filename);

  const { suggested: heuristicSuggested, blocked_headers } = suggestColumnMappings(
    parsed.headers,
  );
  const existingMappings = await getFieldMappings(ctx, integrationId);
  const blockedHeaderSet = new Set(blocked_headers.map((entry) => entry.header));

  const { suggested: suggestedMappings, unmapped: unmappedHeaders } = mergeSuggestedMappings(
    parsed.headers,
    blockedHeaderSet,
    existingMappings.mappings,
    heuristicSuggested,
  );

  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + IMPORT_LIMITS.stagingTtlMs);
  const batchId = makeId('BATCH');

  const sampleRows: Array<Record<string, string>> = [];
  const rowDocs: ImportBatchRowDoc[] = [];

  for (let i = 0; i < parsed.rows.length; i += 1) {
    const rawRow = parsed.rows[i]!;
    const rawSanitized: Record<string, string> = {};
    const piiFlags: Record<string, string[]> = {};
    const sampleRow: Record<string, string> | null = i < SAMPLE_ROW_LIMIT ? {} : null;

    for (const header of parsed.headers) {
      if (DANGEROUS_PROTO_KEYS.has(header.toLowerCase()) || blockedHeaderSet.has(header)) {
        // Blocked PII / protected-attribute / forbidden headers are dropped immediately and never persisted.
        continue;
      }

      const rawValue = Object.prototype.hasOwnProperty.call(rawRow, header)
        ? rawRow[header] ?? ''
        : '';
      const { sanitized, piiTypes } = sanitizeCellForStaging(rawValue);

      if (piiTypes.length > 0) {
        rawSanitized[header] = '';
        piiFlags[header] = piiTypes;
      } else {
        rawSanitized[header] = sanitized;
      }

      if (sampleRow) {
        sampleRow[header] = sanitizeCellForSample(sanitized, piiTypes.length > 0);
      }
    }

    if (sampleRow) {
      sampleRows.push(sampleRow);
    }

    rowDocs.push({
      company_id: ctx.company_id,
      batch_id: batchId,
      integration_id: integrationId,
      row_number: i + 1,
      raw_sanitized: rawSanitized,
      pii_flags: piiFlags,
      external_id: null,
      action: 'ignored',
      reason_code: 'awaiting_mapping',
      matched_talent_id: null,
      content_hash: null,
      normalized: null,
      pii_types: [],
      issues: [],
      expires_at: expiresAt,
    });
  }

  const batchDoc: ImportBatchDoc = {
    batch_id: batchId,
    company_id: ctx.company_id,
    integration_id: integrationId,
    filename: safeFilename,
    encoding: parsed.encoding,
    delimiter: parsed.delimiter,
    file_sha256: parsed.file_sha256,
    status: 'uploaded',
    headers: [...parsed.headers],
    blocked_headers: blocked_headers.map((entry) => ({
      header: entry.header,
      reason: entry.reason,
    })),
    sample_rows: sampleRows,
    applied_mapping: null,
    summary: emptySummary(rowDocs.length),
    preview_hash: null,
    sync_run_id: null,
    total_rows: rowDocs.length,
    expires_at: expiresAt,
    created_by: ctx.recruiter_id,
    committed_by: null,
    created_at: nowIso,
    updated_at: nowIso,
    committed_at: null,
  };

  if (isMemoryStubMode()) {
    await withTransaction(async (session) => {
      ecosystemStore.importBatches.unshift({
        ...batchDoc,
        headers: [...batchDoc.headers],
        blocked_headers: batchDoc.blocked_headers.map((b) => ({ ...b })),
        sample_rows: batchDoc.sample_rows.map((r) => ({ ...r })),
        summary: { ...batchDoc.summary },
      });
      for (const rowDoc of rowDocs) {
        ecosystemStore.importBatchRows.push({
          ...rowDoc,
          raw_sanitized: { ...rowDoc.raw_sanitized },
          pii_flags: { ...rowDoc.pii_flags },
          pii_types: [...rowDoc.pii_types],
          issues: [...rowDoc.issues],
        });
      }

      await recordAuditEvent(
        {
          ctx,
          action: 'import.batch_uploaded',
          entity_type: 'import_batch',
          entity_id: batchId,
          outcome: 'success',
          source: 'api',
          metadata: {
            integration_id: integrationId,
            batch_id: batchId,
            encoding: parsed.encoding,
            delimiter: parsed.delimiter,
            total_rows: rowDocs.length,
            blocked_headers_count: blocked_headers.length,
          },
        },
        { session, critical: true },
      );
    });
  } else {
    await withTransaction(async (session) => {
      const db = await getMongoDb();
      await db.collection<ImportBatchDoc>('import_batches').insertOne(batchDoc, { session });
      const rowsCol = db.collection<ImportBatchRowDoc>('import_batch_rows');
      for (const chunk of chunkArray(rowDocs)) {
        if (chunk.length > 0) {
          await rowsCol.insertMany(chunk, { session });
        }
      }

      await recordAuditEvent(
        {
          ctx,
          action: 'import.batch_uploaded',
          entity_type: 'import_batch',
          entity_id: batchId,
          outcome: 'success',
          source: 'api',
          metadata: {
            integration_id: integrationId,
            batch_id: batchId,
            encoding: parsed.encoding,
            delimiter: parsed.delimiter,
            total_rows: rowDocs.length,
            blocked_headers_count: blocked_headers.length,
          },
        },
        { session, critical: true },
      );
    });
  }

  return ImportBatchUploadResultSchema.parse({
    batch: toPublicBatch(batchDoc),
    suggested_mappings: suggestedMappings,
    blocked_headers,
    unmapped_headers: unmappedHeaders,
    sample_rows: sampleRows,
  });
}

async function repairBatchFilename(
  ctx: RequestContext,
  integrationId: string,
  doc: ImportBatchDoc,
  session?: ClientSession,
): Promise<ImportBatchDoc> {
  const canonicalFilename = sanitizeFilename(doc.filename);
  if (doc.filename === canonicalFilename) {
    return doc;
  }

  if (isMemoryStubMode()) {
    const liveBatch = ecosystemStore.importBatches.find(
      (entry) =>
        entry.company_id === ctx.company_id &&
        entry.integration_id === integrationId &&
        entry.batch_id === doc.batch_id,
    );
    if (liveBatch) {
      liveBatch.filename = canonicalFilename;
    }
    doc.filename = canonicalFilename;
    return doc;
  }

  const db = await getMongoDb();
  await db.collection<ImportBatchDoc>('import_batches').updateOne(
    {
      company_id: ctx.company_id,
      integration_id: integrationId,
      batch_id: doc.batch_id,
      filename: { $ne: canonicalFilename },
    },
    { $set: { filename: canonicalFilename } },
    { session },
  );
  doc.filename = canonicalFilename;
  return doc;
}

async function fetchBatchDoc(
  ctx: RequestContext,
  integrationId: string,
  batchId: string,
  session?: ClientSession,
): Promise<ImportBatchDoc | null> {
  if (isMemoryStubMode()) {
    const found = ecosystemStore.importBatches.find(
      (entry) =>
        entry.company_id === ctx.company_id &&
        entry.integration_id === integrationId &&
        entry.batch_id === batchId,
    );
    return found
      ? repairBatchFilename(ctx, integrationId, found as unknown as ImportBatchDoc, session)
      : null;
  }

  const db = await getMongoDb();
  const found = await db
    .collection<ImportBatchDoc>('import_batches')
    .findOne(
      {
        company_id: ctx.company_id,
        integration_id: integrationId,
        batch_id: batchId,
      },
      { projection: { _id: 0 }, session },
    );
  return found ? repairBatchFilename(ctx, integrationId, found, session) : null;
}

async function fetchBatchRows(
  ctx: RequestContext,
  integrationId: string,
  batchId: string,
  session?: ClientSession,
): Promise<ImportBatchRowDoc[]> {
  if (isMemoryStubMode()) {
    return ecosystemStore.importBatchRows
      .filter(
        (entry) =>
          entry.company_id === ctx.company_id &&
          entry.integration_id === integrationId &&
          entry.batch_id === batchId,
      )
      .map((entry) => entry as unknown as ImportBatchRowDoc)
      .sort((a, b) => a.row_number - b.row_number);
  }

  const db = await getMongoDb();
  return db
    .collection<ImportBatchRowDoc>('import_batch_rows')
    .find(
      {
        company_id: ctx.company_id,
        integration_id: integrationId,
        batch_id: batchId,
      },
      { projection: { _id: 0 }, session },
    )
    .sort({ row_number: 1 })
    .toArray();
}

export async function mapAndPreviewImportBatch(
  ctx: RequestContext,
  integrationId: string,
  batchId: string,
  input: ImportMappingRequest,
  options?: { fileBuffer?: Uint8Array; filename?: string; contentType?: string },
): Promise<ImportBatchPublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  await getIntegration(ctx, integrationId);

  const parsed = ImportMappingRequestSchema.parse(input);
  const batch = await fetchBatchDoc(ctx, integrationId, batchId);
  if (!batch) {
    throw new ImportNotFoundError('batch_not_found', `Lote ${batchId} não encontrado.`);
  }

  if (isBatchExpired(batch)) {
    throw new ImportConflictError('batch_expired', `O lote ${batchId} expirou.`);
  }

  if (!DRAFT_STATUSES.has(batch.status)) {
    throw new ImportConflictError(
      'invalid_batch_state',
      `O lote ${batchId} não pode ser remapeado no status ${batch.status}.`,
    );
  }

  const headerSet = new Set(batch.headers);
  const seenSources = new Set<string>();
  const seenTargets = new Set<ImportTargetField>();
  const targetToSource = new Map<ImportTargetField, ImportMappingEntry>();

  for (const entry of parsed.mappings) {
    if (DANGEROUS_PROTO_KEYS.has(entry.source_field.toLowerCase())) {
      throw new ImportValidationError(
        'forbidden_header',
        'O mapeamento contém um cabeçalho reservado ou proibido.',
      );
    }

    const blockCheck = classifyHeaderBlock(entry.source_field);
    if (blockCheck.blocked) {
      throw new ImportValidationError(
        'blocked_header',
        `A coluna ${entry.source_field} é bloqueada (${blockCheck.reason ?? 'forbidden_header'}).`,
      );
    }

    if (!headerSet.has(entry.source_field)) {
      throw new ImportValidationError(
        'unknown_header',
        `A coluna ${entry.source_field} não existe no arquivo CSV enviado.`,
      );
    }

    if (seenSources.has(entry.source_field)) {
      throw new ImportValidationError(
        'duplicate_source_field',
        `Coluna de origem duplicada no mapeamento: ${entry.source_field}.`,
      );
    }
    seenSources.add(entry.source_field);

    if (seenTargets.has(entry.target_field)) {
      throw new ImportValidationError(
        'duplicate_target_field',
        `Campo de destino duplicado no mapeamento: ${entry.target_field}.`,
      );
    }
    seenTargets.add(entry.target_field);
    targetToSource.set(entry.target_field, entry);
  }

  const externalIdMapping = targetToSource.get('external_id');
  if (!externalIdMapping) {
    throw new ImportValidationError(
      'missing_external_id_mapping',
      'É obrigatório mapear uma coluna para external_id.',
    );
  }

  let freshRows: Array<Record<string, string>> | null = null;
  if (options?.fileBuffer) {
    const reparsed = parseCsvBuffer(options.fileBuffer, {
      filename: options.filename ?? sanitizeFilename(batch.filename),
      contentType: options.contentType ?? 'text/csv',
    });
    if (reparsed.file_sha256 !== batch.file_sha256) {
      throw new ImportConflictError(
        'file_hash_mismatch',
        'O arquivo reenviado não corresponde ao lote original.',
      );
    }
    freshRows = reparsed.rows;
  }

  const stagedRows = await fetchBatchRows(ctx, integrationId, batchId);

  interface EvaluatedRowState {
    row_number: number;
    external_id: string | null;
    action: ImportRowAction;
    reason_code: string | null;
    matched_talent_id: string | null;
    content_hash: string | null;
    normalized: NormalizedImportTalent | null;
    pii_types: string[];
    issues: ImportRowIssue[];
    needsIdentityLookup: boolean;
  }

  const seenExternalIds = new Set<string>();
  const evaluated: EvaluatedRowState[] = [];
  const candidateExternalIds: string[] = [];

  for (let i = 0; i < stagedRows.length; i += 1) {
    const staged = stagedRows[i]!;
    const freshRow = freshRows ? freshRows[staged.row_number - 1] ?? {} : null;

    const piiTypeSet = new Set<string>();
    let firstPiiField: string | null = null;
    for (const mapping of parsed.mappings) {
      const flagged = staged.pii_flags?.[mapping.source_field];
      if (flagged && flagged.length > 0) {
        if (!firstPiiField) firstPiiField = mapping.source_field;
        for (const t of flagged) piiTypeSet.add(t);
      }
      const rawVal = freshRow
        ? Object.prototype.hasOwnProperty.call(freshRow, mapping.source_field)
          ? freshRow[mapping.source_field] ?? ''
          : ''
        : Object.prototype.hasOwnProperty.call(staged.raw_sanitized, mapping.source_field)
          ? staged.raw_sanitized[mapping.source_field] ?? ''
          : '';
      if (freshRow) {
        const scanned = scanCellForPii(rawVal);
        if (scanned.length > 0) {
          if (!firstPiiField) firstPiiField = mapping.source_field;
          for (const t of scanned) piiTypeSet.add(t);
        }
      }
      const strippedVal = stripHtmlAndControlChars(rawVal);
      const collapsedVal = collapseMarkupForPiiScan(rawVal);
      const postStripPii = Array.from(
        new Set([...scanCellForPii(strippedVal), ...scanCellForPii(collapsedVal)]),
      );
      if (postStripPii.length > 0) {
        if (!firstPiiField) firstPiiField = mapping.source_field;
        for (const t of postStripPii) piiTypeSet.add(t);
      }
    }

    if (piiTypeSet.size > 0) {
      evaluated.push({
        row_number: staged.row_number,
        external_id: null,
        action: 'pii_blocked',
        reason_code: 'pii_detected',
        matched_talent_id: null,
        content_hash: null,
        normalized: null,
        pii_types: Array.from(piiTypeSet).sort(),
        issues: [
          {
            code: 'pii_detected',
            field: firstPiiField,
            message: 'Dado pessoal (PII) detectado e bloqueado na linha.',
            severity: 'error',
          },
        ],
        needsIdentityLookup: false,
      });
      continue;
    }

    const getCell = (sourceField: string): string => {
      if (freshRow) {
        return Object.prototype.hasOwnProperty.call(freshRow, sourceField)
          ? freshRow[sourceField] ?? ''
          : '';
      }
      return Object.prototype.hasOwnProperty.call(staged.raw_sanitized, sourceField)
        ? staged.raw_sanitized[sourceField] ?? ''
        : '';
    };

    const rawExternalId = getCell(externalIdMapping.source_field);
    const extIdPii = scanCellForPii(rawExternalId);
    if (extIdPii.length > 0) {
      evaluated.push({
        row_number: staged.row_number,
        external_id: null,
        action: 'pii_blocked',
        reason_code: 'pii_detected',
        matched_talent_id: null,
        content_hash: null,
        normalized: null,
        pii_types: Array.from(new Set(extIdPii)).sort(),
        issues: [
          {
            code: 'pii_detected',
            field: externalIdMapping.source_field,
            message: 'Dado pessoal (PII) detectado no identificador externo.',
            severity: 'error',
          },
        ],
        needsIdentityLookup: false,
      });
      continue;
    }

    const normalizedExternalId = normalizeExternalId(rawExternalId);
    if (!normalizedExternalId) {
      evaluated.push({
        row_number: staged.row_number,
        external_id: null,
        action: 'invalid',
        reason_code: 'invalid_external_id',
        matched_talent_id: null,
        content_hash: null,
        normalized: null,
        pii_types: [],
        issues: [
          {
            code: 'invalid_external_id',
            field: externalIdMapping.source_field,
            message: 'Identificador externo ausente ou inválido.',
            severity: 'error',
          },
        ],
        needsIdentityLookup: false,
      });
      continue;
    }

    if (seenExternalIds.has(normalizedExternalId)) {
      evaluated.push({
        row_number: staged.row_number,
        external_id: normalizedExternalId,
        action: 'duplicate',
        reason_code: 'intra_file_duplicate',
        matched_talent_id: null,
        content_hash: null,
        normalized: null,
        pii_types: [],
        issues: [
          {
            code: 'intra_file_duplicate',
            field: externalIdMapping.source_field,
            message: 'Identificador externo duplicado no mesmo arquivo.',
            severity: 'warning',
          },
        ],
        needsIdentityLookup: false,
      });
      continue;
    }
    seenExternalIds.add(normalizedExternalId);

    const rowIssues: ImportRowIssue[] = [];

    const readTextField = (target: ImportTargetField): string => {
      const mapping = targetToSource.get(target);
      if (!mapping) return '';
      return neutralizeFormula(stripHtmlAndControlChars(getCell(mapping.source_field)));
    };

    const readListField = (target: ImportTargetField): string[] => {
      const mapping = targetToSource.get(target);
      if (!mapping) return [];
      return normalizeList(getCell(mapping.source_field)).map((item) => neutralizeFormula(item));
    };

    const displayName = readTextField('display_name');
    const role = readTextField('role');
    const seniorityMapping = targetToSource.get('seniority');
    const rawSeniority = seniorityMapping ? getCell(seniorityMapping.source_field) : '';
    const seniority = normalizeSeniority(rawSeniority);
    const skills = readListField('skills');
    const domains = readListField('domains');
    const summary = readTextField('summary');
    const availability = readTextField('availability');
    const location = readTextField('location');

    if (!seniority) {
      rowIssues.push({
        code: 'invalid_seniority',
        field: seniorityMapping?.source_field ?? 'seniority',
        message: 'Senioridade ausente ou inválida (use junior, pleno, senior ou staff).',
        severity: 'error',
      });
    }

    for (const mapping of parsed.mappings) {
      if (!mapping.required || mapping.target_field === 'external_id') {
        continue;
      }
      const missing =
        (mapping.target_field === 'display_name' && !displayName) ||
        (mapping.target_field === 'role' && !role) ||
        (mapping.target_field === 'seniority' && !seniority) ||
        (mapping.target_field === 'skills' && skills.length === 0) ||
        (mapping.target_field === 'domains' && domains.length === 0) ||
        (mapping.target_field === 'summary' && !summary) ||
        (mapping.target_field === 'availability' && !availability) ||
        (mapping.target_field === 'location' && !location);
      if (missing) {
        rowIssues.push({
          code: 'required_field_missing',
          field: mapping.source_field,
          message: `Campo obrigatório ausente: ${mapping.source_field}.`,
          severity: 'error',
        });
      }
    }

    if (rowIssues.length > 0 || !seniority) {
      evaluated.push({
        row_number: staged.row_number,
        external_id: normalizedExternalId,
        action: 'invalid',
        reason_code: rowIssues[0]?.code ?? 'invalid_row',
        matched_talent_id: null,
        content_hash: null,
        normalized: null,
        pii_types: [],
        issues: rowIssues,
        needsIdentityLookup: false,
      });
      continue;
    }

    const candidateTalent = NormalizedImportTalentSchema.safeParse({
      display_name: displayName,
      role,
      seniority,
      skills,
      domains,
      summary,
      availability,
      location,
    });

    if (!candidateTalent.success) {
      evaluated.push({
        row_number: staged.row_number,
        external_id: normalizedExternalId,
        action: 'invalid',
        reason_code: 'schema_validation_failed',
        matched_talent_id: null,
        content_hash: null,
        normalized: null,
        pii_types: [],
        issues: buildSanitizedZodIssues(candidateTalent.error.issues, targetToSource),
        needsIdentityLookup: false,
      });
      continue;
    }

    const normalized = candidateTalent.data;
    const textFieldsToScreen: Record<string, string> = {
      display_name: normalized.display_name,
      role: normalized.role,
      summary: normalized.summary,
      availability: normalized.availability,
      location: normalized.location,
      skills: normalized.skills.join(', '),
      domains: normalized.domains.join(', '),
    };

    const injectionCheck = await screenTextForInjection(textFieldsToScreen);
    if (injectionCheck.blocked) {
      evaluated.push({
        row_number: staged.row_number,
        external_id: normalizedExternalId,
        action: 'invalid',
        reason_code: injectionCheck.code ?? 'content_policy_blocked',
        matched_talent_id: null,
        content_hash: null,
        normalized: null,
        pii_types: [],
        issues: [
          {
            code: 'content_policy_blocked',
            field: null,
            message: 'Conteúdo bloqueado pelas políticas de segurança.',
            severity: 'error',
          },
        ],
        needsIdentityLookup: false,
      });
      continue;
    }

    const contentHash = computeCanonicalContentHash(normalized);
    candidateExternalIds.push(normalizedExternalId);

    evaluated.push({
      row_number: staged.row_number,
      external_id: normalizedExternalId,
      action: 'create',
      reason_code: null,
      matched_talent_id: null,
      content_hash: contentHash,
      normalized,
      pii_types: [],
      issues: [],
      needsIdentityLookup: true,
    });
  }

  const existingIdentities = await findExternalIdentitiesBySourceIds(
    ctx,
    integrationId,
    candidateExternalIds,
  );

  const summary: ImportPreviewSummary = {
    total_rows: evaluated.length,
    create: 0,
    update: 0,
    duplicate: 0,
    ignored: 0,
    invalid: 0,
    pii_blocked: 0,
  };

  for (const row of evaluated) {
    if (row.needsIdentityLookup && row.external_id && row.content_hash) {
      const existing = existingIdentities.get(row.external_id);
      if (!existing) {
        row.action = 'create';
        row.reason_code = 'new_external_id';
        row.matched_talent_id = null;
      } else if (existing.content_hash === row.content_hash) {
        row.action = 'duplicate';
        row.reason_code = 'unchanged_content_hash';
        row.matched_talent_id = existing.talent_id;
        row.issues.push({
          code: 'unchanged_content_hash',
          field: externalIdMapping.source_field,
          message: 'Registro idêntico já importado anteriormente.',
          severity: 'warning',
        });
      } else {
        row.action = 'update';
        row.reason_code = 'content_hash_changed';
        row.matched_talent_id = existing.talent_id;
      }
    }

    summary[row.action] += 1;
  }

  const previewHash = computePreviewHash({
    batch_id: batch.batch_id,
    company_id: ctx.company_id,
    integration_id: integrationId,
    file_sha256: batch.file_sha256,
    mappings: parsed.mappings,
    rows: evaluated.map((row) => ({
      row_number: row.row_number,
      external_id: row.external_id,
      action: row.action,
      content_hash: row.content_hash,
      matched_talent_id: row.matched_talent_id,
    })),
  });

  const nowIso = new Date().toISOString();
  const pickMappedRaw = (raw: Record<string, string>): Record<string, string> => {
    const filtered: Record<string, string> = {};
    for (const sourceField of seenSources) {
      if (Object.prototype.hasOwnProperty.call(raw, sourceField)) {
        filtered[sourceField] = raw[sourceField]!;
      }
    }
    return filtered;
  };

  if (isMemoryStubMode()) {
    const publicBatch = await withTransaction(async (session) => {
      const liveBatch = ecosystemStore.importBatches.find(
        (entry) =>
          entry.company_id === ctx.company_id &&
          entry.integration_id === integrationId &&
          entry.batch_id === batchId,
      ) as unknown as ImportBatchDoc | undefined;

      if (!liveBatch) {
        throw new ImportNotFoundError('batch_not_found', `Lote ${batchId} não encontrado.`);
      }
      if (isBatchExpired(liveBatch)) {
        throw new ImportConflictError('batch_expired', `O lote ${batchId} expirou.`);
      }
      if (!DRAFT_STATUSES.has(liveBatch.status)) {
        throw new ImportConflictError(
          'invalid_batch_state',
          `O lote ${batchId} não pode ser remapeado no status ${liveBatch.status}.`,
        );
      }

      const rowByNumber = new Map<number, ImportBatchRowDoc>();
      for (const entry of ecosystemStore.importBatchRows) {
        if (
          entry.company_id === ctx.company_id &&
          entry.integration_id === integrationId &&
          entry.batch_id === batchId
        ) {
          const doc = entry as unknown as ImportBatchRowDoc;
          rowByNumber.set(doc.row_number, doc);
        }
      }

      for (const state of evaluated) {
        const doc = rowByNumber.get(state.row_number);
        if (!doc) continue;
        doc.raw_sanitized = pickMappedRaw(doc.raw_sanitized);
        doc.external_id = state.external_id;
        doc.action = state.action;
        doc.reason_code = state.reason_code;
        doc.matched_talent_id = state.matched_talent_id;
        doc.content_hash = state.content_hash;
        doc.normalized = state.normalized
          ? {
              ...state.normalized,
              skills: [...state.normalized.skills],
              domains: [...state.normalized.domains],
            }
          : null;
        doc.pii_types = [...state.pii_types];
        doc.issues = state.issues.map((issue) => ({ ...issue }));
      }

      liveBatch.status = 'previewed';
      liveBatch.applied_mapping = parsed.mappings.map((m) => ({ ...m }));
      liveBatch.summary = { ...summary };
      liveBatch.preview_hash = previewHash;
      liveBatch.updated_at = nowIso;

      await recordAuditEvent(
        {
          ctx,
          action: 'import.batch_mapped',
          entity_type: 'import_batch',
          entity_id: batchId,
          outcome: 'success',
          source: 'api',
          metadata: {
            integration_id: integrationId,
            batch_id: batchId,
            preview_hash: previewHash,
            ...summary,
          },
        },
        { session, critical: true },
      );

      if (summary.pii_blocked > 0) {
        await recordAuditEvent(
          {
            ctx,
            action: 'import.pii_blocked',
            entity_type: 'import_batch',
            entity_id: batchId,
            outcome: 'success',
            source: 'api',
            metadata: {
              integration_id: integrationId,
              batch_id: batchId,
              pii_blocked_count: summary.pii_blocked,
            },
          },
          { session, critical: true },
        );
      }

      return toPublicBatch(liveBatch);
    });

    if (parsed.persist_to_integration) {
      await saveFieldMapping(ctx, integrationId, parsed.mappings);
    }

    return publicBatch;
  }

  const publicBatch = await withTransaction(async (session) => {
    const db = await getMongoDb();
    const batchesCol = db.collection<ImportBatchDoc>('import_batches');
    const rowsCol = db.collection<ImportBatchRowDoc>('import_batch_rows');

    const updatedBatch = await batchesCol.findOneAndUpdate(
      {
        company_id: ctx.company_id,
        integration_id: integrationId,
        batch_id: batchId,
        status: { $in: ['uploaded', 'mapped', 'previewed'] },
        expires_at: { $gt: new Date() },
      },
      {
        $set: {
          status: 'previewed',
          applied_mapping: parsed.mappings,
          summary,
          preview_hash: previewHash,
          updated_at: nowIso,
        },
      },
      { returnDocument: 'after', projection: { _id: 0 }, session },
    );

    if (!updatedBatch) {
      const current = await fetchBatchDoc(ctx, integrationId, batchId, session);
      if (!current) {
        throw new ImportNotFoundError('batch_not_found', `Lote ${batchId} não encontrado.`);
      }
      if (isBatchExpired(current)) {
        throw new ImportConflictError('batch_expired', `O lote ${batchId} expirou.`);
      }
      throw new ImportConflictError(
        'invalid_batch_state',
        `O lote ${batchId} não pode ser remapeado no status ${current.status}.`,
      );
    }

    const stagedByRowNumber = new Map<number, ImportBatchRowDoc>();
    for (const staged of stagedRows) {
      stagedByRowNumber.set(staged.row_number, staged);
    }

    const rowOps: AnyBulkWriteOperation<ImportBatchRowDoc>[] = evaluated.map((state) => {
      const staged = stagedByRowNumber.get(state.row_number);
      return {
        updateOne: {
          filter: {
            company_id: ctx.company_id,
            batch_id: batchId,
            row_number: state.row_number,
          },
          update: {
            $set: {
              raw_sanitized: staged ? pickMappedRaw(staged.raw_sanitized) : {},
              external_id: state.external_id,
              action: state.action,
              reason_code: state.reason_code,
              matched_talent_id: state.matched_talent_id,
              content_hash: state.content_hash,
              normalized: state.normalized,
              pii_types: state.pii_types,
              issues: state.issues,
            },
          },
        },
      };
    });

    for (const chunk of chunkArray(rowOps)) {
      if (chunk.length > 0) {
        await rowsCol.bulkWrite(chunk, { session, ordered: true });
      }
    }

    await recordAuditEvent(
      {
        ctx,
        action: 'import.batch_mapped',
        entity_type: 'import_batch',
        entity_id: batchId,
        outcome: 'success',
        source: 'api',
        metadata: {
          integration_id: integrationId,
          batch_id: batchId,
          preview_hash: previewHash,
          ...summary,
        },
      },
      { session, critical: true },
    );

    if (summary.pii_blocked > 0) {
      await recordAuditEvent(
        {
          ctx,
          action: 'import.pii_blocked',
          entity_type: 'import_batch',
          entity_id: batchId,
          outcome: 'success',
          source: 'api',
          metadata: {
            integration_id: integrationId,
            batch_id: batchId,
            pii_blocked_count: summary.pii_blocked,
          },
        },
        { session, critical: true },
      );
    }

    return toPublicBatch(updatedBatch);
  });

  if (parsed.persist_to_integration) {
    await saveFieldMapping(ctx, integrationId, parsed.mappings);
  }

  return publicBatch;
}

export async function listImportBatches(
  ctx: RequestContext,
  integrationId: string,
  limit = 50,
): Promise<ImportBatchPublic[]> {
  assertRole(ctx, ['admin', 'recruiter']);
  await getIntegration(ctx, integrationId);
  const boundedLimit = Math.min(200, Math.max(1, Math.floor(limit)));
  const now = new Date();

  if (isMemoryStubMode()) {
    const docs = ecosystemStore.importBatches
      .filter(
        (entry) =>
          entry.company_id === ctx.company_id && entry.integration_id === integrationId,
      )
      .map((entry) => entry as unknown as ImportBatchDoc)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, boundedLimit);
    for (const doc of docs) {
      await repairBatchFilename(ctx, integrationId, doc);
    }
    return docs.map((doc) =>
      toPublicBatch(doc, isBatchExpired(doc, now) ? 'expired' : undefined),
    );
  }

  const db = await getMongoDb();
  const docs = await db
    .collection<ImportBatchDoc>('import_batches')
    .find(
      { company_id: ctx.company_id, integration_id: integrationId },
      { projection: { _id: 0 } },
    )
    .sort({ created_at: -1 })
    .limit(boundedLimit)
    .toArray();
  for (const doc of docs) {
    await repairBatchFilename(ctx, integrationId, doc);
  }

  return docs.map((doc) => toPublicBatch(doc, isBatchExpired(doc, now) ? 'expired' : undefined));
}

export async function getImportBatch(
  ctx: RequestContext,
  integrationId: string,
  batchId: string,
): Promise<ImportBatchPublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  await getIntegration(ctx, integrationId);

  const doc = await fetchBatchDoc(ctx, integrationId, batchId);
  if (!doc) {
    throw new ImportNotFoundError('batch_not_found', `Lote ${batchId} não encontrado.`);
  }

  if (isBatchExpired(doc) && doc.status !== 'expired') {
    const nowIso = new Date().toISOString();
    if (isMemoryStubMode()) {
      doc.status = 'expired';
      doc.updated_at = nowIso;
    } else {
      const db = await getMongoDb();
      await db.collection<ImportBatchDoc>('import_batches').updateOne(
        {
          company_id: ctx.company_id,
          integration_id: integrationId,
          batch_id: batchId,
          status: { $in: ['uploaded', 'mapped', 'previewed'] },
        },
        { $set: { status: 'expired', updated_at: nowIso } },
      );
    }
    return toPublicBatch(doc, 'expired');
  }

  return toPublicBatch(doc);
}

export async function listImportBatchRows(
  ctx: RequestContext,
  integrationId: string,
  batchId: string,
  options?: { action?: ImportRowAction; page?: number; limit?: number },
): Promise<{ rows: ImportBatchRowPublic[]; total: number; page: number; limit: number }> {
  assertRole(ctx, ['admin', 'recruiter']);
  await getIntegration(ctx, integrationId);

  const batch = await fetchBatchDoc(ctx, integrationId, batchId);
  if (!batch) {
    throw new ImportNotFoundError('batch_not_found', `Lote ${batchId} não encontrado.`);
  }

  const page = Math.max(1, Math.floor(options?.page ?? 1));
  const limit = Math.min(100, Math.max(1, Math.floor(options?.limit ?? 50)));
  const skip = (page - 1) * limit;
  const actionFilter = options?.action;

  if (isMemoryStubMode()) {
    const matched = ecosystemStore.importBatchRows
      .filter((entry) => {
        if (
          entry.company_id !== ctx.company_id ||
          entry.integration_id !== integrationId ||
          entry.batch_id !== batchId
        ) {
          return false;
        }
        if (actionFilter && entry.action !== actionFilter) {
          return false;
        }
        return true;
      })
      .map((entry) => entry as unknown as ImportBatchRowDoc)
      .sort((a, b) => a.row_number - b.row_number);

    return {
      rows: matched.slice(skip, skip + limit).map(toPublicRow),
      total: matched.length,
      page,
      limit,
    };
  }

  const db = await getMongoDb();
  const rowsCol = db.collection<ImportBatchRowDoc>('import_batch_rows');
  const filter: Record<string, unknown> = {
    company_id: ctx.company_id,
    integration_id: integrationId,
    batch_id: batchId,
  };
  if (actionFilter) {
    filter.action = actionFilter;
  }

  const [total, docs] = await Promise.all([
    rowsCol.countDocuments(filter),
    rowsCol
      .find(filter, { projection: { _id: 0, company_id: 0, raw_sanitized: 0, pii_flags: 0 } })
      .sort({ row_number: 1 })
      .skip(skip)
      .limit(limit)
      .toArray(),
  ]);

  return {
    rows: docs.map(toPublicRow),
    total,
    page,
    limit,
  };
}

function throwBatchLockConflict(
  batchId: string,
  current: ImportBatchDoc | null,
  expectedPreviewHash: string,
): never {
  if (!current) {
    throw new ImportNotFoundError('batch_not_found', `Lote ${batchId} não encontrado.`);
  }
  if (current.status === 'committed') {
    throw new ImportConflictError('already_committed', `O lote ${batchId} já foi confirmado.`);
  }
  if (current.status === 'committing') {
    throw new ImportConflictError(
      'commit_in_progress',
      `O lote ${batchId} já está sendo confirmado.`,
    );
  }
  if (current.status === 'cancelled') {
    throw new ImportConflictError('batch_cancelled', `O lote ${batchId} foi cancelado.`);
  }
  if (isBatchExpired(current)) {
    throw new ImportConflictError('batch_expired', `O lote ${batchId} expirou.`);
  }
  if (current.status !== 'previewed') {
    throw new ImportConflictError(
      'invalid_batch_state',
      `O lote ${batchId} precisa estar em prévia antes da confirmação (status atual: ${current.status}).`,
    );
  }
  if (current.preview_hash !== expectedPreviewHash) {
    throw new ImportConflictError(
      'preview_hash_mismatch',
      'O hash de prévia enviado não corresponde à prévia atual do lote.',
    );
  }
  throw new ImportConflictError(
    'invalid_batch_state',
    `Não foi possível bloquear o lote ${batchId} para confirmação.`,
  );
}

export async function commitImportBatch(
  ctx: RequestContext,
  integrationId: string,
  batchId: string,
  input: ImportCommitRequest,
): Promise<ImportCommitResult> {
  assertRole(ctx, ['admin', 'recruiter']);
  const integration = await getIntegration(ctx, integrationId);
  const parsed = ImportCommitRequestSchema.parse(input);
  const lockNow = new Date();
  const lockNowIso = lockNow.toISOString();

  if (isMemoryStubMode()) {
    const liveBatch = ecosystemStore.importBatches.find(
      (entry) =>
        entry.company_id === ctx.company_id &&
        entry.integration_id === integrationId &&
        entry.batch_id === batchId,
    ) as unknown as ImportBatchDoc | undefined;

    if (
      !liveBatch ||
      liveBatch.status !== 'previewed' ||
      isBatchExpired(liveBatch, lockNow) ||
      liveBatch.preview_hash !== parsed.preview_hash
    ) {
      throwBatchLockConflict(batchId, liveBatch ?? null, parsed.preview_hash);
    }

    liveBatch.status = 'committing';
    liveBatch.commit_started_at = lockNowIso;
    liveBatch.updated_at = lockNowIso;

    try {
      return await withTransaction(async (session) => {
        const rows = await fetchBatchRows(ctx, integrationId, batchId, session);
        const createRows: ImportBatchRowDoc[] = [];
        const updateRows: ImportBatchRowDoc[] = [];
        let ignoredCount = 0;
        let duplicateCount = 0;
        let errorCount = 0;

        for (const row of rows) {
          if (row.action === 'create') {
            if (!row.normalized || !row.external_id || !row.content_hash) {
              throw new ImportConflictError(
                'invalid_batch_state',
                `Linha ${row.row_number} marcada para criação está incompleta.`,
              );
            }
            createRows.push(row);
          } else if (row.action === 'update') {
            if (
              !row.normalized ||
              !row.external_id ||
              !row.content_hash ||
              !row.matched_talent_id
            ) {
              throw new ImportConflictError(
                'invalid_batch_state',
                `Linha ${row.row_number} marcada para atualização está incompleta.`,
              );
            }
            updateRows.push(row);
          } else if (row.action === 'duplicate') {
            duplicateCount += 1;
          } else if (row.action === 'ignored') {
            ignoredCount += 1;
          } else {
            errorCount += 1;
          }
        }

        const allocatedIds = await allocateTalentIdRange(ctx, createRows.length, { session });
        const commitIso = new Date().toISOString();
        const runId = makeId('RUN');
        const usedSourceRecordIds = new Set<string>();

        const summary: ImportPreviewSummary = {
          total_rows: rows.length,
          create: createRows.length,
          update: updateRows.length,
          duplicate: duplicateCount,
          ignored: ignoredCount,
          invalid: rows.filter((r) => r.action === 'invalid').length,
          pii_blocked: rows.filter((r) => r.action === 'pii_blocked').length,
        };

        const syncRunDoc: SyncRunMongoDoc = {
          sync_run_id: runId,
          company_id: ctx.company_id,
          integration_id: integrationId,
          status: 'completed',
          received: rows.length,
          created: createRows.length,
          updated: updateRows.length,
          ignored: ignoredCount,
          duplicates: duplicateCount,
          errors: errorCount,
          triggered_by: ctx.recruiter_id,
          started_at: commitIso,
          finished_at: commitIso,
        };

        for (const row of updateRows) {
          const talentId = row.matched_talent_id!;
          const existingTalent = ecosystemStore.talents.find(
            (t) => t.talent_id === talentId,
          );
          if (!existingTalent) {
            throw new ImportConflictError(
              'talent_missing_on_commit',
              `Talento ${talentId} (linha ${row.row_number}) não existe mais para atualização.`,
            );
          }
        }

        const assignedTalentIdByRow = new Map<number, string>();
        for (let i = 0; i < createRows.length; i += 1) {
          const row = createRows[i]!;
          const talentId = allocatedIds[i]!;
          const norm = row.normalized!;
          assignedTalentIdByRow.set(row.row_number, talentId);

          ecosystemStore.talents.push({
            talent_id: talentId,
            display_name: norm.display_name,
            role: norm.role,
            seniority: norm.seniority,
            skills: [...norm.skills],
            domains: [...norm.domains],
            summary: norm.summary,
            availability: norm.availability,
            location: norm.location,
            shortlisted: false,
            match_ats: 50,
          });
          registerStubTalentCompany(talentId, ctx.company_id);

          ecosystemStore.externalIdentities.push({
            identity_id: makeId('EXT'),
            company_id: ctx.company_id,
            talent_id: talentId,
            source_id: integrationId,
            source_type: integration.source_type,
            source_talent_id: row.external_id!,
            content_hash: row.content_hash!,
            created_at: commitIso,
            updated_at: commitIso,
          });
        }

        for (const row of updateRows) {
          const norm = row.normalized!;
          const talentId = row.matched_talent_id!;
          assignedTalentIdByRow.set(row.row_number, talentId);

          const existingTalent = ecosystemStore.talents.find(
            (t) => t.talent_id === talentId,
          );
          if (existingTalent) {
            existingTalent.display_name = norm.display_name;
            existingTalent.role = norm.role;
            existingTalent.seniority = norm.seniority;
            existingTalent.skills = [...norm.skills];
            existingTalent.domains = [...norm.domains];
            existingTalent.summary = norm.summary;
            existingTalent.availability = norm.availability;
            existingTalent.location = norm.location;
          }

          const existingIdentity = ecosystemStore.externalIdentities.find(
            (entry) =>
              entry.company_id === ctx.company_id &&
              entry.source_id === integrationId &&
              entry.source_talent_id === row.external_id,
          );
          if (existingIdentity) {
            existingIdentity.content_hash = row.content_hash!;
            existingIdentity.updated_at = commitIso;
          }
        }

        ecosystemStore.syncRuns.unshift({ ...syncRunDoc });

        for (const row of rows) {
          const syncItem: SyncItemMongoDoc = {
            item_id: makeId('SITEM'),
            company_id: ctx.company_id,
            sync_run_id: runId,
            integration_id: integrationId,
            source_record_id: buildSafeSourceRecordId(row, usedSourceRecordIds),
            talent_id: assignedTalentIdByRow.get(row.row_number) ?? row.matched_talent_id ?? null,
            status: mapActionToSyncItemStatus(row.action),
            content_hash: row.content_hash,
            error_code:
              row.action === 'invalid' || row.action === 'pii_blocked'
                ? row.reason_code ?? row.issues[0]?.code ?? 'row_error'
                : null,
            error_message:
              row.action === 'invalid' || row.action === 'pii_blocked'
                ? buildSafeSyncItemMessage(row)
                : null,
            recorded_at: commitIso,
          };
          ecosystemStore.syncItems.push({ ...syncItem });
        }

        const liveIntegration = ecosystemStore.integrations.find(
          (entry) => entry.integration_id === integrationId,
        );
        if (liveIntegration) {
          liveIntegration.imported += createRows.length + updateRows.length;
          liveIntegration.created += createRows.length;
          liveIntegration.updated += updateRows.length;
          liveIntegration.ignored += ignoredCount + duplicateCount;
          liveIntegration.errors += errorCount;
          liveIntegration.last_sync_at = commitIso;
        }

        liveBatch.status = 'committed';
        liveBatch.sync_run_id = runId;
        liveBatch.sample_rows = [];
        liveBatch.expires_at = null;
        liveBatch.committed_at = commitIso;
        liveBatch.committed_by = ctx.recruiter_id;
        liveBatch.updated_at = commitIso;
        liveBatch.summary = { ...summary };

        for (const entry of ecosystemStore.importBatchRows) {
          if (
            entry.company_id === ctx.company_id &&
            entry.integration_id === integrationId &&
            entry.batch_id === batchId
          ) {
            entry.raw_sanitized = {};
            entry.pii_flags = {};
          }
        }

        await recordAuditEvent(
          {
            ctx,
            action: 'import.batch_committed',
            entity_type: 'import_batch',
            entity_id: batchId,
            outcome: 'success',
            source: 'api',
            metadata: {
              integration_id: integrationId,
              batch_id: batchId,
              sync_run_id: runId,
              ...summary,
            },
          },
          { session, critical: true },
        );

        const runPublic: SyncRunPublic = SyncRunPublicSchema.parse({
          run_id: syncRunDoc.sync_run_id,
          integration_id: syncRunDoc.integration_id,
          status: syncRunDoc.status,
          received: syncRunDoc.received,
          created: syncRunDoc.created,
          updated: syncRunDoc.updated,
          ignored: syncRunDoc.ignored,
          duplicates: syncRunDoc.duplicates,
          errors: syncRunDoc.errors,
          started_at: syncRunDoc.started_at,
          finished_at: syncRunDoc.finished_at,
        });

        return ImportCommitResultSchema.parse({
          batch_id: batchId,
          sync_run: runPublic,
          summary,
        });
      });
    } catch (error) {
      if (liveBatch.status === 'committing') {
        liveBatch.status = 'previewed';
        liveBatch.commit_started_at = null;
        liveBatch.updated_at = new Date().toISOString();
      }
      throw error;
    }
  }

  const db = await getMongoDb();
  const batchesCol = db.collection<ImportBatchDoc>('import_batches');

  const locked = await batchesCol.findOneAndUpdate(
    {
      company_id: ctx.company_id,
      integration_id: integrationId,
      batch_id: batchId,
      status: 'previewed',
      expires_at: { $gt: lockNow },
      preview_hash: parsed.preview_hash,
    },
    {
      $set: {
        status: 'committing',
        commit_started_at: lockNowIso,
        updated_at: lockNowIso,
      },
    },
    { returnDocument: 'after', projection: { _id: 0 } },
  );

  if (!locked) {
    const current = await fetchBatchDoc(ctx, integrationId, batchId);
    throwBatchLockConflict(batchId, current, parsed.preview_hash);
  }

  try {
    return await withTransaction(async (session) => {
      const rows = await fetchBatchRows(ctx, integrationId, batchId, session);
      const createRows: ImportBatchRowDoc[] = [];
      const updateRows: ImportBatchRowDoc[] = [];
      let ignoredCount = 0;
      let duplicateCount = 0;
      let errorCount = 0;

      for (const row of rows) {
        if (row.action === 'create') {
          if (!row.normalized || !row.external_id || !row.content_hash) {
            throw new ImportConflictError(
              'invalid_batch_state',
              `Linha ${row.row_number} marcada para criação está incompleta.`,
            );
          }
          createRows.push(row);
        } else if (row.action === 'update') {
          if (
            !row.normalized ||
            !row.external_id ||
            !row.content_hash ||
            !row.matched_talent_id
          ) {
            throw new ImportConflictError(
              'invalid_batch_state',
              `Linha ${row.row_number} marcada para atualização está incompleta.`,
            );
          }
          updateRows.push(row);
        } else if (row.action === 'duplicate') {
          duplicateCount += 1;
        } else if (row.action === 'ignored') {
          ignoredCount += 1;
        } else {
          errorCount += 1;
        }
      }

      const allocatedIds = await allocateTalentIdRange(ctx, createRows.length, { session });
      const commitIso = new Date().toISOString();
      const runId = makeId('RUN');
      const usedSourceRecordIds = new Set<string>();

      const summary: ImportPreviewSummary = {
        total_rows: rows.length,
        create: createRows.length,
        update: updateRows.length,
        duplicate: duplicateCount,
        ignored: ignoredCount,
        invalid: rows.filter((r) => r.action === 'invalid').length,
        pii_blocked: rows.filter((r) => r.action === 'pii_blocked').length,
      };

      const talentOps: AnyBulkWriteOperation<TalentMongoDoc>[] = [];
      const identityOps: AnyBulkWriteOperation<ExternalIdentityMongoDoc>[] = [];
      const assignedTalentIdByRow = new Map<number, string>();

      for (let i = 0; i < createRows.length; i += 1) {
        const row = createRows[i]!;
        const talentId = allocatedIds[i]!;
        const norm = row.normalized!;
        assignedTalentIdByRow.set(row.row_number, talentId);

        talentOps.push({
          insertOne: {
            document: {
              company_id: ctx.company_id,
              talent_id: talentId,
              display_name: norm.display_name,
              role: norm.role,
              seniority: norm.seniority,
              skills: [...norm.skills],
              domains: [...norm.domains],
              summary: norm.summary,
              availability: norm.availability,
              location: norm.location,
              shortlisted: false,
              match_ats: 50,
            },
          },
        });

        identityOps.push({
          insertOne: {
            document: {
              identity_id: makeId('EXT'),
              company_id: ctx.company_id,
              talent_id: talentId,
              source_id: integrationId,
              source_type: integration.source_type,
              source_talent_id: row.external_id!,
              content_hash: row.content_hash!,
              created_at: commitIso,
              updated_at: commitIso,
            },
          },
        });
      }

      for (const row of updateRows) {
        const norm = row.normalized!;
        const talentId = row.matched_talent_id!;
        assignedTalentIdByRow.set(row.row_number, talentId);

        // Preserve shortlisted and match_ats on updates.
        talentOps.push({
          updateOne: {
            filter: { company_id: ctx.company_id, talent_id: talentId },
            update: {
              $set: {
                display_name: norm.display_name,
                role: norm.role,
                seniority: norm.seniority,
                skills: [...norm.skills],
                domains: [...norm.domains],
                summary: norm.summary,
                availability: norm.availability,
                location: norm.location,
              },
            },
          },
        });

        identityOps.push({
          updateOne: {
            filter: {
              company_id: ctx.company_id,
              source_id: integrationId,
              source_talent_id: row.external_id!,
            },
            update: {
              $set: {
                content_hash: row.content_hash!,
                updated_at: commitIso,
              },
            },
          },
        });
      }

      const talentsCol = db.collection<TalentMongoDoc>('talents');
      let matchedUpdateCount = 0;
      for (const chunk of chunkArray(talentOps)) {
        if (chunk.length > 0) {
          const result = await talentsCol.bulkWrite(chunk, { session, ordered: true });
          matchedUpdateCount += result.matchedCount;
        }
      }
      if (updateRows.length > 0 && matchedUpdateCount !== updateRows.length) {
        throw new ImportConflictError(
          'talent_missing_on_commit',
          'Um ou mais talentos alvo desapareceram antes da confirmação.',
        );
      }

      const identitiesCol = db.collection<ExternalIdentityMongoDoc>(
        'talent_external_identities',
      );
      for (const chunk of chunkArray(identityOps)) {
        if (chunk.length > 0) {
          await identitiesCol.bulkWrite(chunk, { session, ordered: true });
        }
      }

      const syncRunDoc: SyncRunMongoDoc = {
        sync_run_id: runId,
        company_id: ctx.company_id,
        integration_id: integrationId,
        status: 'completed',
        received: rows.length,
        created: createRows.length,
        updated: updateRows.length,
        ignored: ignoredCount,
        duplicates: duplicateCount,
        errors: errorCount,
        triggered_by: ctx.recruiter_id,
        started_at: commitIso,
        finished_at: commitIso,
      };

      await db
        .collection<SyncRunMongoDoc>('integration_sync_runs')
        .insertOne(syncRunDoc, { session });

      const syncItemDocs: SyncItemMongoDoc[] = rows.map((row) => ({
        item_id: makeId('SITEM'),
        company_id: ctx.company_id,
        sync_run_id: runId,
        integration_id: integrationId,
        source_record_id: buildSafeSourceRecordId(row, usedSourceRecordIds),
        talent_id: assignedTalentIdByRow.get(row.row_number) ?? row.matched_talent_id ?? null,
        status: mapActionToSyncItemStatus(row.action),
        content_hash: row.content_hash,
        error_code:
          row.action === 'invalid' || row.action === 'pii_blocked'
            ? row.reason_code ?? row.issues[0]?.code ?? 'row_error'
            : null,
        error_message:
          row.action === 'invalid' || row.action === 'pii_blocked'
            ? buildSafeSyncItemMessage(row)
            : null,
        recorded_at: commitIso,
      }));

      const syncItemsCol = db.collection<SyncItemMongoDoc>('integration_sync_items');
      for (const chunk of chunkArray(syncItemDocs)) {
        if (chunk.length > 0) {
          await syncItemsCol.insertMany(chunk, { session });
        }
      }

      await db.collection('integrations').updateOne(
        { company_id: ctx.company_id, integration_id: integrationId },
        {
          $inc: {
            imported: createRows.length + updateRows.length,
            created: createRows.length,
            updated: updateRows.length,
            ignored: ignoredCount + duplicateCount,
            errors: errorCount,
          },
          $set: {
            last_sync_at: commitIso,
            updated_at: commitIso,
          },
        },
        { session },
      );

      await batchesCol.updateOne(
        {
          company_id: ctx.company_id,
          integration_id: integrationId,
          batch_id: batchId,
          status: 'committing',
        },
        {
          $set: {
            status: 'committed',
            sync_run_id: runId,
            sample_rows: [],
            expires_at: null,
            committed_at: commitIso,
            committed_by: ctx.recruiter_id,
            updated_at: commitIso,
            summary,
          },
        },
        { session },
      );

      await db.collection<ImportBatchRowDoc>('import_batch_rows').updateMany(
        {
          company_id: ctx.company_id,
          integration_id: integrationId,
          batch_id: batchId,
        },
        {
          $set: {
            raw_sanitized: {},
            pii_flags: {},
          },
        },
        { session },
      );

      await recordAuditEvent(
        {
          ctx,
          action: 'import.batch_committed',
          entity_type: 'import_batch',
          entity_id: batchId,
          outcome: 'success',
          source: 'api',
          metadata: {
            integration_id: integrationId,
            batch_id: batchId,
            sync_run_id: runId,
            ...summary,
          },
        },
        { session, critical: true },
      );

      const runPublic: SyncRunPublic = SyncRunPublicSchema.parse({
        run_id: syncRunDoc.sync_run_id,
        integration_id: syncRunDoc.integration_id,
        status: syncRunDoc.status,
        received: syncRunDoc.received,
        created: syncRunDoc.created,
        updated: syncRunDoc.updated,
        ignored: syncRunDoc.ignored,
        duplicates: syncRunDoc.duplicates,
        errors: syncRunDoc.errors,
        started_at: syncRunDoc.started_at,
        finished_at: syncRunDoc.finished_at,
      });

      return ImportCommitResultSchema.parse({
        batch_id: batchId,
        sync_run: runPublic,
        summary,
      });
    });
  } catch (error) {
    // Revert lock outside the aborted transaction so the batch can be retried safely.
    await batchesCol.updateOne(
      {
        company_id: ctx.company_id,
        integration_id: integrationId,
        batch_id: batchId,
        status: 'committing',
      },
      {
        $set: {
          status: 'previewed',
          commit_started_at: null,
          updated_at: new Date().toISOString(),
        },
      },
    );
    throw error;
  }
}

export async function cancelImportBatch(
  ctx: RequestContext,
  integrationId: string,
  batchId: string,
): Promise<ImportBatchPublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  await getIntegration(ctx, integrationId);
  const nowIso = new Date().toISOString();

  if (isMemoryStubMode()) {
    return withTransaction(async (session) => {
      const liveBatch = ecosystemStore.importBatches.find(
        (entry) =>
          entry.company_id === ctx.company_id &&
          entry.integration_id === integrationId &&
          entry.batch_id === batchId,
      ) as unknown as ImportBatchDoc | undefined;

      if (!liveBatch) {
        throw new ImportNotFoundError('batch_not_found', `Lote ${batchId} não encontrado.`);
      }
      if (!DRAFT_STATUSES.has(liveBatch.status)) {
        throw new ImportConflictError(
          'invalid_batch_state',
          `O lote ${batchId} não pode ser cancelado no status ${liveBatch.status}.`,
        );
      }

      liveBatch.status = 'cancelled';
      liveBatch.sample_rows = [];
      liveBatch.updated_at = nowIso;

      for (let i = ecosystemStore.importBatchRows.length - 1; i >= 0; i -= 1) {
        const entry = ecosystemStore.importBatchRows[i];
        if (
          entry?.company_id === ctx.company_id &&
          entry?.integration_id === integrationId &&
          entry?.batch_id === batchId
        ) {
          ecosystemStore.importBatchRows.splice(i, 1);
        }
      }

      await recordAuditEvent(
        {
          ctx,
          action: 'import.batch_cancelled',
          entity_type: 'import_batch',
          entity_id: batchId,
          outcome: 'success',
          source: 'api',
          metadata: {
            integration_id: integrationId,
            batch_id: batchId,
          },
        },
        { session, critical: true },
      );

      return toPublicBatch(liveBatch);
    });
  }

  return withTransaction(async (session) => {
    const db = await getMongoDb();
    const batchesCol = db.collection<ImportBatchDoc>('import_batches');

    const updated = await batchesCol.findOneAndUpdate(
      {
        company_id: ctx.company_id,
        integration_id: integrationId,
        batch_id: batchId,
        status: { $in: ['uploaded', 'mapped', 'previewed'] },
      },
      {
        $set: {
          status: 'cancelled',
          sample_rows: [],
          updated_at: nowIso,
        },
      },
      { returnDocument: 'after', projection: { _id: 0 }, session },
    );

    if (!updated) {
      const current = await fetchBatchDoc(ctx, integrationId, batchId, session);
      if (!current) {
        throw new ImportNotFoundError('batch_not_found', `Lote ${batchId} não encontrado.`);
      }
      throw new ImportConflictError(
        'invalid_batch_state',
        `O lote ${batchId} não pode ser cancelado no status ${current.status}.`,
      );
    }

    await db.collection<ImportBatchRowDoc>('import_batch_rows').deleteMany(
      {
        company_id: ctx.company_id,
        integration_id: integrationId,
        batch_id: batchId,
      },
      { session },
    );

    await recordAuditEvent(
      {
        ctx,
        action: 'import.batch_cancelled',
        entity_type: 'import_batch',
        entity_id: batchId,
        outcome: 'success',
        source: 'api',
        metadata: {
          integration_id: integrationId,
          batch_id: batchId,
        },
      },
      { session, critical: true },
    );

    return toPublicBatch(updated);
  });
}