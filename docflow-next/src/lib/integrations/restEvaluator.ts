import { createHash } from 'node:crypto';
import { z } from 'zod';
import { classifyHeaderBlock, scanCellForPii } from '@/lib/imports/piiGuard';
import {
  computeCanonicalContentHash,
  neutralizeFormula,
  normalizeExternalId,
  normalizeList,
  normalizeSeniority,
  stripHtmlAndControlChars,
} from '@/lib/imports/normalize';
import {
  NormalizedImportTalentSchema,
  type ImportTargetField,
  type NormalizedImportTalent,
} from '@/lib/imports/schemas';
import {
  FieldMappingEntrySchema,
  type FieldMappingEntry,
} from '@/lib/integrations';
import {
  hasInjection,
  hasPolicyViolation,
  hasSecret,
} from '@/lib/moderation/backends/regex';
import { readRestJsonPointer } from '@/lib/integrations/restClient';
import {
  RestIsoUtcTimestampSchema,
  RestJsonPointerSchema,
  RestPreviewCountsSchema,
  type RestConnectionConfig,
  type RestPreviewCounts,
  type RestSourceState,
} from '@/lib/integrations/restSchemas';

const MAX_RECORD_DEPTH = 8;
const MAX_RECORD_NODES = 1_000;
const MAX_SCALAR_LENGTH = 4_000;

const SAFE_ISSUE_FIELD_PATTERN = /^[A-Za-z0-9_.\-/~]+$/;

export type RestEvaluationAction =
  | 'create'
  | 'update'
  | 'ignored'
  | 'duplicate'
  | 'invalid'
  | 'pii_blocked'
  | 'deleted'
  | 'reactivated';

export interface RestExistingIdentity {
  talent_id: string;
  external_id?: string;
  content_hash: string | null;
  source_state: RestSourceState;
}

export interface RestEvaluationIssue {
  code: string;
  field: string | null;
  target?: ImportTargetField;
}

export interface RestEvaluatedRecord {
  row_number: number;
  action: RestEvaluationAction;
  reason_code: string | null;
  external_id: string | null;
  talent_id: string | null;
  source_updated_at: string | null;
  content_hash: string | null;
  normalized: NormalizedImportTalent | null;
  pii_types: string[];
  issues: RestEvaluationIssue[];
  safe_record_id: string | null;
  is_deleted: boolean;
}

export type RestEvaluationSummary = RestPreviewCounts;

export interface RestRecordEvaluationInput {
  companyId: string;
  integrationId: string;
  rowNumber?: number;
  record: unknown;
  mappings: unknown;
  config: Pick<RestConnectionConfig, 'updated_at_path' | 'deletion_path'>;
  existingIdentity?: RestExistingIdentity | null;
  seenExternalIds?: Set<string>;
}

export type EvaluateRestRecordInput = RestRecordEvaluationInput;

export interface RestRecordsEvaluationInput {
  companyId: string;
  integrationId: string;
  records: readonly unknown[];
  mappings: unknown;
  config: Pick<RestConnectionConfig, 'updated_at_path' | 'deletion_path'>;
  existingIdentities?:
    | ReadonlyMap<string, RestExistingIdentity>
    | Readonly<Record<string, RestExistingIdentity | undefined>>
    | readonly (RestExistingIdentity | null | undefined)[];
}

export type EvaluateRestRecordsInput = RestRecordsEvaluationInput;

export interface RestRecordsEvaluationResult {
  records: RestEvaluatedRecord[];
  summary: RestEvaluationSummary;
}

interface MappingParseResult {
  ok: boolean;
  mappings: FieldMappingEntry[];
  externalIdMapping: FieldMappingEntry | null;
  issue: RestEvaluationIssue | null;
  action: 'invalid' | 'pii_blocked';
  reasonCode: string | null;
}

interface RecordInspection {
  structureBlocked: boolean;
  piiBlocked: boolean;
  policyBlocked: boolean;
  piiTypes: string[];
  issues: RestEvaluationIssue[];
}

interface ExtractionResult {
  ok: boolean;
  missing: boolean;
  value: string | null;
}

interface EvaluationContext {
  existingIdentity?: RestExistingIdentity | null;
  resolveExistingIdentity?: (externalId: string) => RestExistingIdentity | null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function safeIssueField(sourceField: string): string | null {
  if (
    sourceField.length === 0 ||
    sourceField.length > 128 ||
    !SAFE_ISSUE_FIELD_PATTERN.test(sourceField) ||
    classifyHeaderBlock(sourceField).blocked ||
    scanCellForPii(sourceField).length > 0 ||
    hasInjection(sourceField) ||
    hasPolicyViolation(sourceField) ||
    hasSecret(sourceField)
  ) {
    return null;
  }
  if (sourceField.startsWith('/') && !RestJsonPointerSchema.safeParse(sourceField).success) {
    return null;
  }
  return sourceField;
}

function makeIssue(
  code: string,
  field: string | null = null,
  target?: ImportTargetField,
): RestEvaluationIssue {
  return target === undefined ? { code, field } : { code, field, target };
}

function deduplicateIssues(issues: RestEvaluationIssue[]): RestEvaluationIssue[] {
  const seen = new Set<string>();
  return issues.filter((issue) => {
    const key = `${issue.code}:${issue.field ?? ''}:${issue.target ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function parseMappings(value: unknown): MappingParseResult {
  const parsed = z.array(FieldMappingEntrySchema).max(100).safeParse(value);
  if (!parsed.success) {
    return {
      ok: false,
      mappings: [],
      externalIdMapping: null,
      issue: makeIssue('invalid_mapping'),
      action: 'invalid',
      reasonCode: 'invalid_mapping',
    };
  }

  const seenSources = new Set<string>();
  const seenTargets = new Set<ImportTargetField>();
  let externalIdMapping: FieldMappingEntry | null = null;
  let externalIdCount = 0;

  for (const mapping of parsed.data) {
    const sourceBlock = classifyHeaderBlock(mapping.source_field);
    const pointerResult = mapping.source_field.startsWith('/')
      ? RestJsonPointerSchema.safeParse(mapping.source_field)
      : null;

    if (sourceBlock.blocked || pointerResult?.success === false) {
      const isPiiHeader =
        sourceBlock.reason === 'pii_header' ||
        sourceBlock.reason === 'protected_attribute_header';
      return {
        ok: false,
        mappings: [],
        externalIdMapping: null,
        issue: makeIssue(
          isPiiHeader ? 'blocked_source_field' : 'forbidden_source_field',
          null,
          mapping.target_field,
        ),
        action: isPiiHeader ? 'pii_blocked' : 'invalid',
        reasonCode: isPiiHeader
          ? sourceBlock.reason
          : pointerResult?.success === false
            ? 'invalid_source_field'
            : 'forbidden_source_field',
      };
    }

    if (seenSources.has(mapping.source_field)) {
      const field = safeIssueField(mapping.source_field);
      return {
        ok: false,
        mappings: [],
        externalIdMapping: null,
        issue: makeIssue('duplicate_source_field', field, mapping.target_field),
        action: 'invalid',
        reasonCode: 'duplicate_source_field',
      };
    }
    seenSources.add(mapping.source_field);

    if (seenTargets.has(mapping.target_field)) {
      const field = safeIssueField(mapping.source_field);
      return {
        ok: false,
        mappings: [],
        externalIdMapping: null,
        issue: makeIssue('duplicate_target_field', field, mapping.target_field),
        action: 'invalid',
        reasonCode: 'duplicate_target_field',
      };
    }
    seenTargets.add(mapping.target_field);

    if (mapping.target_field === 'external_id') {
      externalIdCount += 1;
      externalIdMapping = mapping;
    }
  }

  if (externalIdCount !== 1 || externalIdMapping === null) {
    return {
      ok: false,
      mappings: [],
      externalIdMapping: null,
      issue: makeIssue('missing_external_id_mapping', null, 'external_id'),
      action: 'invalid',
      reasonCode: 'missing_external_id_mapping',
    };
  }

  return {
    ok: true,
    mappings: parsed.data,
    externalIdMapping,
    issue: null,
    action: 'invalid',
    reasonCode: null,
  };
}

function inspectRecord(record: unknown): RecordInspection {
  const issues: RestEvaluationIssue[] = [];
  const piiTypes = new Set<string>();
  const seenObjects = new WeakSet<object>();
  let nodeCount = 0;
  let structureBlocked = !isPlainRecord(record);
  let piiBlocked = false;
  let policyBlocked = false;

  if (structureBlocked) {
    issues.push(makeIssue('unsafe_record_structure'));
    return {
      structureBlocked,
      piiBlocked,
      policyBlocked,
      piiTypes: [],
      issues,
    };
  }

  const stopForStructure = (): void => {
    if (!structureBlocked) {
      structureBlocked = true;
      issues.push(makeIssue('unsafe_record_structure'));
    }
  };

  const walk = (value: unknown, depth: number): void => {
    if (structureBlocked) return;

    nodeCount += 1;
    if (nodeCount > MAX_RECORD_NODES || depth > MAX_RECORD_DEPTH) {
      stopForStructure();
      return;
    }

    if (typeof value === 'string') {
      if (value.length > MAX_SCALAR_LENGTH) {
        stopForStructure();
        return;
      }
      for (const type of scanCellForPii(value)) {
        piiTypes.add(type);
        piiBlocked = true;
      }
      if (hasInjection(value) || hasPolicyViolation(value) || hasSecret(value)) {
        policyBlocked = true;
      }
      return;
    }

    if (typeof value === 'number') {
      if (!Number.isFinite(value)) stopForStructure();
      return;
    }

    if (typeof value === 'boolean' || value === null) return;

    if (typeof value !== 'object' || value === null) {
      stopForStructure();
      return;
    }

    if (seenObjects.has(value)) {
      stopForStructure();
      return;
    }
    seenObjects.add(value);

    const arrayValue = Array.isArray(value);
    if (!arrayValue) {
      const prototype = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null) {
        stopForStructure();
        return;
      }
    } else if (Object.getPrototypeOf(value) !== Array.prototype) {
      stopForStructure();
      return;
    }

    const symbolKeys = Object.getOwnPropertySymbols(value);
    if (symbolKeys.length > 0) {
      stopForStructure();
      return;
    }

    for (const key of Object.getOwnPropertyNames(value)) {
      if (arrayValue && key === 'length') continue;

      const headerBlock = classifyHeaderBlock(key);
      if (headerBlock.blocked) {
        if (headerBlock.reason === 'forbidden_header') {
          stopForStructure();
          return;
        }
        piiBlocked = true;
        issues.push(makeIssue(`${headerBlock.reason ?? 'blocked_header'}_blocked`));
      }

      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !('value' in descriptor)) {
        stopForStructure();
        return;
      }
      walk(descriptor.value, depth + 1);
      if (structureBlocked) return;
    }
  };

  walk(record, 0);

  if (piiBlocked) issues.push(makeIssue('pii_detected'));
  if (policyBlocked) issues.push(makeIssue('content_policy_blocked'));

  return {
    structureBlocked,
    piiBlocked,
    policyBlocked,
    piiTypes: Array.from(piiTypes).sort((a, b) => a.localeCompare(b, 'en')),
    issues: deduplicateIssues(issues),
  };
}

function readMappedRaw(
  record: Record<string, unknown>,
  mapping: FieldMappingEntry,
): unknown | undefined {
  if (mapping.source_field.startsWith('/')) {
    return readRestJsonPointer(record, mapping.source_field);
  }
  if (!Object.prototype.hasOwnProperty.call(record, mapping.source_field)) {
    return undefined;
  }
  return record[mapping.source_field];
}

function scalarToString(value: unknown): string | null {
  if (typeof value === 'string') {
    return value.length <= MAX_SCALAR_LENGTH ? value : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  return null;
}

function extractMappedValue(raw: unknown, mapping: FieldMappingEntry): ExtractionResult {
  if (raw === undefined || raw === null) {
    return { ok: true, missing: true, value: null };
  }

  if (Array.isArray(raw)) {
    if (mapping.transform !== 'list') {
      return { ok: false, missing: false, value: null };
    }
    const values: string[] = [];
    for (const item of raw) {
      if (item === null || typeof item === 'object' || Array.isArray(item)) {
        return { ok: false, missing: false, value: null };
      }
      const scalar = scalarToString(item);
      if (scalar === null || scalar.length > MAX_SCALAR_LENGTH) {
        return { ok: false, missing: false, value: null };
      }
      values.push(scalar);
    }
    const joined = values.join(', ');
    if (joined.length > MAX_SCALAR_LENGTH) {
      return { ok: false, missing: false, value: null };
    }
    return { ok: true, missing: false, value: joined };
  }

  const scalar = scalarToString(raw);
  if (scalar === null || scalar.length > MAX_SCALAR_LENGTH) {
    return { ok: false, missing: false, value: null };
  }
  return { ok: true, missing: false, value: scalar };
}

function issueField(mapping: FieldMappingEntry | undefined, fallback: string): string {
  return mapping ? safeIssueField(mapping.source_field) ?? fallback : fallback;
}

function createResult(
  rowNumber: number,
  action: RestEvaluationAction,
  reasonCode: string | null,
  overrides: Partial<RestEvaluatedRecord> = {},
): RestEvaluatedRecord {
  return {
    row_number: rowNumber,
    action,
    reason_code: reasonCode,
    external_id: null,
    talent_id: null,
    source_updated_at: null,
    content_hash: null,
    normalized: null,
    pii_types: [],
    issues: [],
    safe_record_id: null,
    is_deleted: false,
    ...overrides,
  };
}

export function computeRestSafeRecordId(
  companyId: string,
  integrationId: string,
  externalId: string,
): string {
  return createHash('sha256')
    .update(`${companyId}:${integrationId}:${externalId}`, 'utf8')
    .digest('base64url');
}

function invalidConfigResult(
  rowNumber: number,
  reasonCode: string,
  target?: ImportTargetField,
): RestEvaluatedRecord {
  return createResult(rowNumber, 'invalid', reasonCode, {
    issues: [makeIssue(reasonCode, null, target)],
  });
}

function evaluateRestRecordInternal(
  input: RestRecordEvaluationInput,
  context: EvaluationContext,
): RestEvaluatedRecord {
  const rowNumber = input.rowNumber ?? 1;
  const mappingResult = parseMappings(input.mappings);
  if (!mappingResult.ok) {
    return createResult(rowNumber, mappingResult.action, mappingResult.reasonCode, {
      issues: mappingResult.issue ? [mappingResult.issue] : [],
    });
  }

  const inspection = inspectRecord(input.record);
  if (inspection.structureBlocked) {
    return createResult(rowNumber, 'invalid', 'unsafe_record_structure', {
      pii_types: inspection.piiTypes,
      issues: inspection.issues,
    });
  }

  const record = input.record as Record<string, unknown>;
  const externalMapping = mappingResult.externalIdMapping as FieldMappingEntry;
  const externalExtraction = extractMappedValue(
    readMappedRaw(record, externalMapping),
    externalMapping,
  );
  const externalIssueField = safeIssueField(externalMapping.source_field);

  if (!externalExtraction.ok) {
    return createResult(rowNumber, 'invalid', 'invalid_external_id', {
      pii_types: inspection.piiTypes,
      issues: [
        makeIssue('invalid_external_id', externalIssueField, 'external_id'),
        ...inspection.issues,
      ],
    });
  }

  const rawExternalId = externalExtraction.value ?? '';
  const externalPiiTypes = scanCellForPii(rawExternalId);
  if (externalPiiTypes.length > 0) {
    return createResult(rowNumber, 'pii_blocked', 'pii_detected', {
      pii_types: Array.from(new Set([...inspection.piiTypes, ...externalPiiTypes])).sort(),
      issues: deduplicateIssues([
        makeIssue('pii_detected', externalIssueField, 'external_id'),
        ...inspection.issues,
      ]),
    });
  }

  const externalIdPolicyBlocked =
    hasInjection(rawExternalId) ||
    hasPolicyViolation(rawExternalId) ||
    hasSecret(rawExternalId);
  const externalId = normalizeExternalId(rawExternalId);
  if (!externalId) {
    return createResult(rowNumber, 'invalid', 'invalid_external_id', {
      pii_types: inspection.piiTypes,
      issues: deduplicateIssues([
        makeIssue('invalid_external_id', externalIssueField, 'external_id'),
        ...inspection.issues,
      ]),
    });
  }

  const safeRecordId = computeRestSafeRecordId(
    input.companyId,
    input.integrationId,
    externalId,
  );
  const externalOutput = externalIdPolicyBlocked ? null : externalId;
  const safeRecordIdOutput = externalIdPolicyBlocked ? null : safeRecordId;

  if (inspection.piiBlocked) {
    return createResult(rowNumber, 'pii_blocked', 'pii_detected', {
      external_id: externalOutput,
      safe_record_id: safeRecordIdOutput,
      pii_types: inspection.piiTypes,
      issues: inspection.issues,
    });
  }

  if (inspection.policyBlocked || externalIdPolicyBlocked) {
    return createResult(rowNumber, 'invalid', 'content_policy_blocked', {
      external_id: externalOutput,
      safe_record_id: safeRecordIdOutput,
      pii_types: inspection.piiTypes,
      issues: deduplicateIssues([
        makeIssue('content_policy_blocked'),
        ...inspection.issues,
      ]),
    });
  }

  const updatedAtPath = RestJsonPointerSchema.safeParse(input.config?.updated_at_path);
  if (!updatedAtPath.success) {
    return invalidConfigResult(rowNumber, 'invalid_updated_at_path');
  }
  const deletionPath = RestJsonPointerSchema.safeParse(input.config?.deletion_path);
  if (!deletionPath.success) {
    return invalidConfigResult(rowNumber, 'invalid_deletion_path');
  }

  const updatedAtValue = readRestJsonPointer(record, updatedAtPath.data);
  const sourceUpdatedAt = RestIsoUtcTimestampSchema.safeParse(updatedAtValue);
  if (!sourceUpdatedAt.success) {
    return createResult(rowNumber, 'invalid', 'invalid_source_updated_at', {
      external_id: externalId,
      safe_record_id: safeRecordId,
      issues: [makeIssue('invalid_source_updated_at', safeIssueField(updatedAtPath.data))],
    });
  }

  const deletionValue = readRestJsonPointer(record, deletionPath.data);
  const isDeleted = deletionValue === true;
  if (input.seenExternalIds?.has(externalId)) {
    return createResult(rowNumber, 'duplicate', 'intra_page_duplicate', {
      external_id: externalId,
      source_updated_at: sourceUpdatedAt.data,
      safe_record_id: safeRecordId,
      is_deleted: isDeleted,
      issues: [makeIssue('intra_page_duplicate', externalIssueField, 'external_id')],
    });
  }
  input.seenExternalIds?.add(externalId);

  const existing =
    context.existingIdentity !== undefined
      ? context.existingIdentity
      : context.resolveExistingIdentity?.(externalId) ?? null;

  if (isDeleted) {
    if (!existing) {
      return createResult(rowNumber, 'ignored', 'unknown_tombstone', {
        external_id: externalId,
        source_updated_at: sourceUpdatedAt.data,
        safe_record_id: safeRecordId,
        is_deleted: true,
      });
    }
    if (existing.source_state === 'inactive') {
      return createResult(rowNumber, 'ignored', 'already_inactive', {
        external_id: externalId,
        talent_id: existing.talent_id,
        source_updated_at: sourceUpdatedAt.data,
        safe_record_id: safeRecordId,
        is_deleted: true,
      });
    }
    return createResult(rowNumber, 'deleted', 'source_deleted', {
      external_id: externalId,
      talent_id: existing.talent_id,
      source_updated_at: sourceUpdatedAt.data,
      safe_record_id: safeRecordId,
      is_deleted: true,
    });
  }

  const targetToMapping = new Map<ImportTargetField, FieldMappingEntry>();
  for (const mapping of mappingResult.mappings) {
    targetToMapping.set(mapping.target_field, mapping);
  }

  const extracted = new Map<ImportTargetField, string>();
  const fieldIssues: RestEvaluationIssue[] = [];
  for (const mapping of mappingResult.mappings) {
    if (mapping.target_field === 'external_id') continue;
    const extraction = extractMappedValue(readMappedRaw(record, mapping), mapping);
    if (!extraction.ok) {
      fieldIssues.push(
        makeIssue(
          'invalid_field_value',
          safeIssueField(mapping.source_field) ?? mapping.target_field,
          mapping.target_field,
        ),
      );
      continue;
    }
    extracted.set(mapping.target_field, extraction.value ?? '');
  }

  if (fieldIssues.length > 0) {
    return createResult(rowNumber, 'invalid', fieldIssues[0]?.code ?? 'invalid_field_value', {
      external_id: externalId,
      source_updated_at: sourceUpdatedAt.data,
      safe_record_id: safeRecordId,
      issues: deduplicateIssues(fieldIssues),
    });
  }

  const normalizeText = (target: ImportTargetField): string =>
    neutralizeFormula(stripHtmlAndControlChars(extracted.get(target) ?? ''));
  const normalizeLists = (target: ImportTargetField): string[] =>
    normalizeList(extracted.get(target) ?? '').map((item) => neutralizeFormula(item));

  const displayName = normalizeText('display_name');
  const role = normalizeText('role');
  const seniority = normalizeSeniority(extracted.get('seniority') ?? '');
  const skills = normalizeLists('skills');
  const domains = normalizeLists('domains');
  const summary = normalizeText('summary');
  const availability = normalizeText('availability');
  const location = normalizeText('location');

  if (!seniority) {
    const mapping = targetToMapping.get('seniority');
    fieldIssues.push(
      makeIssue('invalid_seniority', issueField(mapping, 'seniority'), 'seniority'),
    );
  }

  const requiredByTarget: Record<ImportTargetField, boolean> = {
    external_id: true,
    display_name: displayName.length > 0,
    role: role.length > 0,
    seniority: seniority !== null,
    skills: skills.length > 0,
    domains: domains.length > 0,
    summary: summary.length > 0,
    availability: availability.length > 0,
    location: location.length > 0,
  };

  for (const mapping of mappingResult.mappings) {
    if (
      mapping.required &&
      mapping.target_field !== 'external_id' &&
      !requiredByTarget[mapping.target_field]
    ) {
      fieldIssues.push(
        makeIssue(
          'required_field_missing',
          issueField(mapping, mapping.target_field),
          mapping.target_field,
        ),
      );
    }
  }

  if (!displayName) {
    fieldIssues.push(makeIssue('required_field_missing', issueField(
      targetToMapping.get('display_name'),
      'display_name',
    ), 'display_name'));
  }
  if (!role) {
    fieldIssues.push(makeIssue('required_field_missing', issueField(
      targetToMapping.get('role'),
      'role',
    ), 'role'));
  }

  if (fieldIssues.length > 0 || seniority === null) {
    return createResult(rowNumber, 'invalid', fieldIssues[0]?.code ?? 'invalid_row', {
      external_id: externalId,
      source_updated_at: sourceUpdatedAt.data,
      safe_record_id: safeRecordId,
      issues: deduplicateIssues(fieldIssues),
    });
  }

  const normalizedResult = NormalizedImportTalentSchema.safeParse({
    display_name: displayName,
    role,
    seniority,
    skills,
    domains,
    summary,
    availability,
    location,
  });
  if (!normalizedResult.success) {
    const firstIssue = normalizedResult.error.issues[0];
    const target =
      typeof firstIssue?.path[0] === 'string' &&
      targetToMapping.has(firstIssue.path[0] as ImportTargetField)
        ? (firstIssue.path[0] as ImportTargetField)
        : undefined;
    return createResult(rowNumber, 'invalid', 'schema_validation_failed', {
      external_id: externalId,
      source_updated_at: sourceUpdatedAt.data,
      safe_record_id: safeRecordId,
      issues: [
        makeIssue(
          'schema_validation_failed',
          target
            ? issueField(targetToMapping.get(target), target)
            : null,
          target,
        ),
      ],
    });
  }

  const normalized = normalizedResult.data;
  const contentHash = computeCanonicalContentHash(normalized);

  if (!existing) {
    return createResult(rowNumber, 'create', 'new_external_id', {
      external_id: externalId,
      source_updated_at: sourceUpdatedAt.data,
      content_hash: contentHash,
      normalized,
      safe_record_id: safeRecordId,
    });
  }

  if (existing.source_state === 'inactive') {
    return createResult(rowNumber, 'reactivated', 'source_reactivated', {
      external_id: externalId,
      talent_id: existing.talent_id,
      source_updated_at: sourceUpdatedAt.data,
      content_hash: contentHash,
      normalized,
      safe_record_id: safeRecordId,
    });
  }

  if (existing.content_hash === contentHash) {
    return createResult(rowNumber, 'ignored', 'unchanged_content_hash', {
      external_id: externalId,
      talent_id: existing.talent_id,
      source_updated_at: sourceUpdatedAt.data,
      content_hash: contentHash,
      normalized,
      safe_record_id: safeRecordId,
    });
  }

  return createResult(rowNumber, 'update', 'content_hash_changed', {
    external_id: externalId,
    talent_id: existing.talent_id,
    source_updated_at: sourceUpdatedAt.data,
    content_hash: contentHash,
    normalized,
    safe_record_id: safeRecordId,
  });
}

export function evaluateRestRecord(input: RestRecordEvaluationInput): RestEvaluatedRecord {
  return evaluateRestRecordInternal(input, {
    existingIdentity: input.existingIdentity,
  });
}

function existingIdentityFromCollection(
  collection: RestRecordsEvaluationInput['existingIdentities'],
  externalId: string,
  rowIndex: number,
): RestExistingIdentity | null {
  if (!collection) return null;

  if (Array.isArray(collection)) {
    const byIndex = collection[rowIndex];
    if (byIndex) return byIndex;
    return (
      collection.find((identity) => identity?.external_id === externalId) ?? null
    );
  }

  if (collection instanceof Map) {
    return collection.get(externalId) ?? null;
  }

  return Object.prototype.hasOwnProperty.call(collection, externalId)
    ? (collection as Readonly<Record<string, RestExistingIdentity | undefined>>)[externalId] ?? null
    : null;
}

export function evaluateRestRecords(
  input: RestRecordsEvaluationInput,
): RestRecordsEvaluationResult {
  const seenExternalIds = new Set<string>();
  const records = input.records.map((record, index) =>
    evaluateRestRecordInternal(
      {
        companyId: input.companyId,
        integrationId: input.integrationId,
        rowNumber: index + 1,
        record,
        mappings: input.mappings,
        config: input.config,
        seenExternalIds,
      },
      {
        resolveExistingIdentity: (externalId) =>
          existingIdentityFromCollection(input.existingIdentities, externalId, index),
      },
    ),
  );

  const summaryInput: RestPreviewCounts = {
    received: records.length,
    created: 0,
    updated: 0,
    ignored: 0,
    duplicates: 0,
    invalid: 0,
    pii_blocked: 0,
    deleted: 0,
    reactivated: 0,
    errors: 0,
  };

  for (const record of records) {
    switch (record.action) {
      case 'create':
        summaryInput.created += 1;
        break;
      case 'update':
        summaryInput.updated += 1;
        break;
      case 'ignored':
        summaryInput.ignored += 1;
        break;
      case 'duplicate':
        summaryInput.duplicates += 1;
        break;
      case 'invalid':
        summaryInput.invalid += 1;
        break;
      case 'pii_blocked':
        summaryInput.pii_blocked += 1;
        break;
      case 'deleted':
        summaryInput.deleted += 1;
        break;
      case 'reactivated':
        summaryInput.reactivated += 1;
        break;
    }
  }

  return {
    records,
    summary: RestPreviewCountsSchema.parse(summaryInput),
  };
}
