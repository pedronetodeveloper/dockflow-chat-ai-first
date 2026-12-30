import { createHash } from 'node:crypto';
import type { ImportMappingEntry, ImportRowAction } from '@/lib/imports/schemas';

export interface PreviewHashRowInput {
  row_number: number;
  external_id: string | null;
  action: ImportRowAction;
  content_hash: string | null;
  matched_talent_id: string | null;
}

export interface PreviewHashInput {
  batch_id: string;
  company_id: string;
  integration_id: string;
  file_sha256: string;
  mappings: ImportMappingEntry[];
  rows: PreviewHashRowInput[];
}

export function computePreviewHash(input: PreviewHashInput): string {
  const sortedMappings = [...input.mappings]
    .map((m) => ({
      source_field: m.source_field,
      target_field: m.target_field,
      transform: m.transform,
      required: m.required,
    }))
    .sort((a, b) => {
      const bySource = a.source_field.localeCompare(b.source_field, 'en');
      if (bySource !== 0) return bySource;
      const byTarget = a.target_field.localeCompare(b.target_field, 'en');
      if (byTarget !== 0) return byTarget;
      return a.transform.localeCompare(b.transform, 'en');
    });

  const sortedRows = [...input.rows]
    .map((r) => ({
      row_number: r.row_number,
      external_id: r.external_id,
      action: r.action,
      content_hash: r.content_hash,
      matched_talent_id: r.matched_talent_id,
    }))
    .sort((a, b) => a.row_number - b.row_number);

  const canonical = {
    batch_id: input.batch_id,
    company_id: input.company_id,
    integration_id: input.integration_id,
    file_sha256: input.file_sha256,
    mappings: sortedMappings,
    rows: sortedRows,
  };

  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}
