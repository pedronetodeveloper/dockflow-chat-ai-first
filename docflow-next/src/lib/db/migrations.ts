import { createHash } from 'node:crypto';
import type { Db, Document } from 'mongodb';
import { getDefaultCompanyId, getDefaultRecruiterId } from '@/lib/auth/context';
import { REST_LOCAL_READINESS } from '@/lib/integrations/restSchemas';
import { safeLog } from '@/lib/security/redact';

export class MigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationError';
  }
}

export interface MigrationContext {
  defaultCompanyId: string;
  defaultRecruiterId: string;
}

export interface MigrationDefinition {
  version: string;
  name: string;
  up(db: Db, ctx: MigrationContext): Promise<void>;
}

interface SchemaMigrationDoc {
  version: string;
  name: string;
  checksum: string;
  status: 'applied';
  applied_at: string;
  duration_ms: number;
}

function computeChecksum(version: string, name: string): string {
  return createHash('sha256').update(`${version}:${name}`, 'utf8').digest('hex');
}

function isIgnorableDropIndexError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  return code === 26 || code === 27;
}

async function safeDropIndex(db: Db, collectionName: string, indexName: string): Promise<void> {
  try {
    await db.collection(collectionName).dropIndex(indexName);
  } catch (error) {
    if (isIgnorableDropIndexError(error)) {
      return;
    }
    throw error;
  }
}

async function backfillMissingField(
  db: Db,
  collectionName: string,
  field: string,
  value: string,
): Promise<number> {
  const filter: Document = {
    $or: [{ [field]: { $exists: false } }, { [field]: null }],
  };
  const result = await db.collection(collectionName).updateMany(filter, {
    $set: { [field]: value },
  });
  return result.modifiedCount;
}

export const PHASE1_MIGRATIONS: ReadonlyArray<MigrationDefinition> = [
  {
    version: '001',
    name: '001_phase1_tenant_and_indexes',
    async up(db: Db, ctx: MigrationContext): Promise<void> {
      const companyCollections = [
        'talents',
        'jobs',
        'shortlist_notes',
        'documents',
        'document_chunks',
        'document_access',
        'conversations',
        'messages',
        'match_results',
      ];

      for (const collectionName of companyCollections) {
        await backfillMissingField(db, collectionName, 'company_id', ctx.defaultCompanyId);
      }

      await backfillMissingField(
        db,
        'documents_pdf.files',
        'metadata.company_id',
        ctx.defaultCompanyId,
      );

      await backfillMissingField(db, 'shortlist_notes', 'recruiter_id', ctx.defaultRecruiterId);
      await backfillMissingField(db, 'document_access', 'recruiter_id', ctx.defaultRecruiterId);

      // Drop legacy single-key unique indexes before creating compound tenant-scoped equivalents.
      await Promise.all([
        safeDropIndex(db, 'talents', 'talent_id_1'),
        safeDropIndex(db, 'jobs', 'job_id_1'),
        safeDropIndex(db, 'shortlist_notes', 'talent_id_1'),
        safeDropIndex(db, 'documents', 'document_id_1'),
        safeDropIndex(db, 'documents', 'sha256_1'),
        safeDropIndex(db, 'document_chunks', 'chunk_id_1'),
        safeDropIndex(db, 'documents_pdf.files', 'metadata.document_id_1'),
        safeDropIndex(db, 'conversations', 'session_id_1'),
      ]);

      await Promise.all([
        db.collection('talents').createIndex({ company_id: 1, talent_id: 1 }, { unique: true }),
        db.collection('jobs').createIndex({ company_id: 1, job_id: 1 }, { unique: true }),
        db
          .collection('shortlist_notes')
          .createIndex({ company_id: 1, talent_id: 1 }, { unique: true }),
        db
          .collection('documents')
          .createIndex({ company_id: 1, document_id: 1 }, { unique: true }),
        db.collection('documents').createIndex({ company_id: 1, sha256: 1 }, { unique: true }),
        db
          .collection('document_chunks')
          .createIndex({ company_id: 1, chunk_id: 1 }, { unique: true }),
        db
          .collection('documents_pdf.files')
          .createIndex(
            { 'metadata.company_id': 1, 'metadata.document_id': 1 },
            { unique: true },
          ),
        db
          .collection('conversations')
          .createIndex({ company_id: 1, session_id: 1 }, { unique: true }),
        db.collection('conversations').createIndex({ session_id: 1 }),
      ]);
    },
  },
];

export const PHASE2_MIGRATIONS: ReadonlyArray<MigrationDefinition> = [
  {
    version: '002',
    name: '002_phase2_import_staging',
    async up(db: Db): Promise<void> {
      await Promise.all([
        db
          .collection('import_batches')
          .createIndex({ company_id: 1, batch_id: 1 }, { unique: true }),
        db
          .collection('import_batches')
          .createIndex({ company_id: 1, integration_id: 1, created_at: -1 }),
        db
          .collection('import_batches')
          .createIndex({ expires_at: 1 }, { expireAfterSeconds: 0 }),
        db
          .collection('import_batch_rows')
          .createIndex({ company_id: 1, batch_id: 1, row_number: 1 }, { unique: true }),
        db
          .collection('import_batch_rows')
          .createIndex({ company_id: 1, batch_id: 1, action: 1, row_number: 1 }),
        db
          .collection('import_batch_rows')
          .createIndex({ expires_at: 1 }, { expireAfterSeconds: 0 }),
      ]);
    },
  },
];

export const PHASE3_MIGRATIONS: ReadonlyArray<MigrationDefinition> = [
  {
    version: '003',
    name: '003_phase3_explainable_matches',
    async up(db: Db): Promise<void> {
      await Promise.all([
        db
          .collection('match_rankings')
          .createIndex({ company_id: 1, ranking_id: 1 }, { unique: true }),
        db
          .collection('match_rankings')
          .createIndex(
            { company_id: 1, job_id: 1, ranking_version: -1 },
            { unique: true },
          ),
        db
          .collection('match_rankings')
          .createIndex({ company_id: 1, job_id: 1, applied_at: -1 }),
        db
          .collection('match_ranking_items')
          .createIndex(
            { company_id: 1, ranking_id: 1, talent_id: 1 },
            { unique: true },
          ),
        db
          .collection('match_ranking_items')
          .createIndex({ company_id: 1, job_id: 1, ranking_version: -1, rank: 1 }),
        db
          .collection('match_ranking_items')
          .createIndex({ company_id: 1, talent_id: 1, ranking_version: -1 }),
        db
          .collection('match_presets')
          .createIndex({ company_id: 1, preset_id: 1 }, { unique: true }),
        db
          .collection('match_presets')
          .createIndex({ company_id: 1, slug: 1 }, { unique: true }),
        db
          .collection('match_presets')
          .createIndex({ company_id: 1, is_archived: 1, is_default: 1, updated_at: -1 }),
        db
          .collection('match_batch_applies')
          .createIndex({ company_id: 1, preview_hash: 1 }, { unique: true }),
        db
          .collection('match_batch_applies')
          .createIndex({ company_id: 1, preset_id: 1, applied_at: -1 }),
      ]);
    },
  },
];

export const PHASE4_MIGRATIONS: ReadonlyArray<MigrationDefinition> = [
  {
    version: '004',
    name: '004_phase4_operational_pipeline',
    async up(db: Db): Promise<void> {
      const processesCol = db.collection('processes');
      if (typeof processesCol.updateMany === 'function') {
        await processesCol.updateMany(
          {
            $or: [
              { created_at: { $exists: false } },
              { created_at: null },
              { stage_entered_at: { $exists: false } },
              { stage_entered_at: null },
              { last_activity_at: { $exists: false } },
              { last_activity_at: null },
              { last_candidate_response_at: { $exists: false } },
              { next_action: { $exists: false } },
              { closed_at: { $exists: false } },
              { closed_reason: { $exists: false } },
              { previous_stage: { $exists: false } },
            ],
          },
          [
            {
              $set: {
                created_at: { $ifNull: ['$created_at', '$updated_at'] },
                stage_entered_at: { $ifNull: ['$stage_entered_at', '$updated_at'] },
                last_activity_at: { $ifNull: ['$last_activity_at', '$updated_at'] },
                last_candidate_response_at: { $ifNull: ['$last_candidate_response_at', null] },
                next_action: { $ifNull: ['$next_action', null] },
                closed_reason: { $ifNull: ['$closed_reason', null] },
                previous_stage: { $ifNull: ['$previous_stage', null] },
                closed_at: {
                  $cond: [
                    {
                      $and: [
                        { $eq: [{ $ifNull: ['$closed_at', null] }, null] },
                        { $in: ['$stage', ['contratado', 'recusado']] },
                      ],
                    },
                    '$updated_at',
                    { $ifNull: ['$closed_at', null] },
                  ],
                },
              },
            },
          ],
        );
      }

      await Promise.all([
        processesCol.createIndex({ company_id: 1, owner_recruiter_id: 1, stage: 1 }),
        processesCol.createIndex({ company_id: 1, stage: 1, stage_entered_at: 1 }),
        db
          .collection('process_movements')
          .createIndex({ company_id: 1, movement_id: 1 }, { unique: true }),
        db
          .collection('process_movements')
          .createIndex({ company_id: 1, process_id: 1, moved_at: -1 }),
        db
          .collection('process_movements')
          .createIndex({ company_id: 1, process_id: 1, process_version_after: -1 }),
        db
          .collection('process_movements')
          .createIndex({ company_id: 1, job_id: 1, moved_at: -1 }),
        db
          .collection('process_notes')
          .createIndex({ company_id: 1, note_id: 1 }, { unique: true }),
        db
          .collection('process_notes')
          .createIndex({ company_id: 1, process_id: 1, created_at: -1 }),
        db
          .collection('process_tasks')
          .createIndex({ company_id: 1, task_id: 1 }, { unique: true }),
        db
          .collection('process_tasks')
          .createIndex({ company_id: 1, process_id: 1, status: 1, due_at: 1 }),
        db
          .collection('process_tasks')
          .createIndex({ company_id: 1, assignee_id: 1, status: 1, due_at: 1 }),
        db
          .collection('process_interviews')
          .createIndex({ company_id: 1, interview_id: 1 }, { unique: true }),
        db
          .collection('process_interviews')
          .createIndex({ company_id: 1, process_id: 1, scheduled_at: 1 }),
        db
          .collection('process_interviews')
          .createIndex({ company_id: 1, scheduled_at: 1, status: 1 }),
        db
          .collection('process_notifications')
          .createIndex({ company_id: 1, notification_id: 1 }, { unique: true }),
        db
          .collection('process_notifications')
          .createIndex({ company_id: 1, dedupe_key: 1 }, { unique: true }),
        db
          .collection('process_notifications')
          .createIndex({
            company_id: 1,
            recipient_id: 1,
            status: 1,
            created_at: -1,
          }),
      ]);
    },
  },
];

export const PHASE5_MIGRATIONS: ReadonlyArray<MigrationDefinition> = [
  {
    version: '005',
    name: '005_phase5_incremental_rest',
    async up(db: Db): Promise<void> {
      const integrationsCol = db.collection('integrations');
      if (typeof integrationsCol.updateMany === 'function') {
        await integrationsCol.updateMany(
          {
            source_type: 'rest',
            $or: [
              { rest_config: { $exists: false } },
              { rest_config: null },
              { rest_checkpoint_v1: { $exists: false } },
              { rest_checkpoint_v1: null },
              { rest_preview: { $exists: false } },
              { rest_preview: null },
              { rest_operation_epoch: { $exists: false } },
              { rest_operation_epoch: null },
              { rest_active_operation: { $exists: false } },
              { rest_active_operation: null },
              { rest_rate_window: { $exists: false } },
              { rest_rate_window: null },
              { rest_readiness: { $exists: false } },
              { rest_readiness: null },
              { 'rest_readiness.local_approval_date': { $exists: false } },
              { 'rest_readiness.policy_version': { $exists: true } },
            ],
          },
          [
            {
              $set: {
                rest_config: { $ifNull: ['$rest_config', null] },
                rest_checkpoint_v1: { $ifNull: ['$rest_checkpoint_v1', null] },
                rest_preview: { $ifNull: ['$rest_preview', null] },
                rest_operation_epoch: { $ifNull: ['$rest_operation_epoch', 0] },
                rest_active_operation: { $ifNull: ['$rest_active_operation', null] },
                rest_rate_window: { $ifNull: ['$rest_rate_window', null] },
                rest_readiness: { $literal: REST_LOCAL_READINESS },
              },
            },
          ],
        );
      }

      const externalIdentitiesCol = db.collection('talent_external_identities');
      if (typeof externalIdentitiesCol.updateMany === 'function') {
        await externalIdentitiesCol.updateMany(
          {
            $or: [
              { source_state: { $exists: false } },
              { source_state: null },
              { source_updated_at: { $exists: false } },
              { source_updated_at: null },
              { inactive_at: { $exists: false } },
              { inactive_at: null },
              { inactive_reason: { $exists: false } },
              { inactive_reason: null },
              { reactivated_at: { $exists: false } },
              { reactivated_at: null },
              { retention_review_due_at: { $exists: false } },
              { retention_review_due_at: null },
              { policy_version: { $exists: false } },
              { policy_version: null },
            ],
          },
          [
            {
              $set: {
                source_state: { $ifNull: ['$source_state', 'active'] },
                source_updated_at: { $ifNull: ['$source_updated_at', null] },
                inactive_at: { $ifNull: ['$inactive_at', null] },
                inactive_reason: { $ifNull: ['$inactive_reason', null] },
                reactivated_at: { $ifNull: ['$reactivated_at', null] },
                retention_review_due_at: {
                  $ifNull: ['$retention_review_due_at', null],
                },
                policy_version: { $ifNull: ['$policy_version', 'rest-d7-v1'] },
              },
            },
          ],
        );
      }

      const syncRunsCol = db.collection('integration_sync_runs');
      if (typeof syncRunsCol.updateMany === 'function') {
        await syncRunsCol.updateMany(
          {
            $or: [
              { rest_evidence_status: { $exists: false } },
              { run_kind: { $exists: false } },
              { run_kind: null },
              { cursor_before: { $exists: false } },
              { cursor_before: null },
              { cursor_after: { $exists: false } },
              { cursor_after: null },
              { completed_pages: { $exists: false } },
              { completed_pages: null },
              { attempt_count: { $exists: false } },
              { attempt_count: null },
              { deleted: { $exists: false } },
              { deleted: null },
              { reactivated: { $exists: false } },
              { reactivated: null },
              { error_class: { $exists: false } },
              { error_class: null },
              { terminal_reason: { $exists: false } },
              { terminal_reason: null },
              { pages: { $exists: false } },
              { pages: null },
            ],
          },
          [
            {
              $set: {
                rest_evidence_status: {
                  $ifNull: ['$rest_evidence_status', 'legacy_unverified'],
                },
                run_kind: { $ifNull: ['$run_kind', 'sync'] },
                cursor_before: { $ifNull: ['$cursor_before', null] },
                cursor_after: { $ifNull: ['$cursor_after', null] },
                completed_pages: { $ifNull: ['$completed_pages', 0] },
                attempt_count: { $ifNull: ['$attempt_count', 0] },
                deleted: { $ifNull: ['$deleted', 0] },
                reactivated: { $ifNull: ['$reactivated', 0] },
                error_class: { $ifNull: ['$error_class', null] },
                terminal_reason: { $ifNull: ['$terminal_reason', null] },
                pages: { $ifNull: ['$pages', []] },
              },
            },
          ],
        );
      }

      const syncItemsCol = db.collection('integration_sync_items');
      if (typeof syncItemsCol.updateMany === 'function') {
        await syncItemsCol.updateMany(
          {
            $or: [
              { page_number: { $exists: false } },
              { page_number: null },
              { safe_record_id: { $exists: false } },
              { safe_record_id: null },
              { attempt: { $exists: false } },
              { attempt: null },
            ],
          },
          [
            {
              $set: {
                page_number: { $ifNull: ['$page_number', null] },
                safe_record_id: { $ifNull: ['$safe_record_id', null] },
                attempt: { $ifNull: ['$attempt', null] },
              },
            },
          ],
        );
      }

      await Promise.all([
        integrationsCol.createIndex({
          company_id: 1,
          source_type: 1,
          'rest_readiness.production_blocked': 1,
          updated_at: -1,
        }),
        syncRunsCol.createIndex({
          company_id: 1,
          integration_id: 1,
          run_kind: 1,
          started_at: -1,
        }),
        syncItemsCol.createIndex({
          company_id: 1,
          sync_run_id: 1,
          page_number: 1,
          recorded_at: 1,
        }),
        externalIdentitiesCol.createIndex({
          company_id: 1,
          talent_id: 1,
          source_state: 1,
        }),
        externalIdentitiesCol.createIndex({
          company_id: 1,
          source_state: 1,
          retention_review_due_at: 1,
        }),
      ]);
    },
  },
];

export const ALL_MIGRATIONS: ReadonlyArray<MigrationDefinition> = [
  ...PHASE1_MIGRATIONS,
  ...PHASE2_MIGRATIONS,
  ...PHASE3_MIGRATIONS,
  ...PHASE4_MIGRATIONS,
  ...PHASE5_MIGRATIONS,
];

export async function runPendingMigrations(
  db: Db,
  options?: { defaultCompanyId?: string; defaultRecruiterId?: string },
): Promise<{ applied: string[]; skipped: string[] }> {
  const ctx: MigrationContext = {
    defaultCompanyId: options?.defaultCompanyId?.trim() || getDefaultCompanyId(),
    defaultRecruiterId: options?.defaultRecruiterId?.trim() || getDefaultRecruiterId(),
  };

  const migrationsCollection = db.collection<SchemaMigrationDoc>('schema_migrations');
  await migrationsCollection.createIndex({ version: 1 }, { unique: true });

  const applied: string[] = [];
  const skipped: string[] = [];

  for (const migration of ALL_MIGRATIONS) {
    const expectedChecksum = computeChecksum(migration.version, migration.name);
    const existing = await migrationsCollection.findOne({ version: migration.version });

    if (existing && existing.status === 'applied') {
      if (existing.checksum !== expectedChecksum) {
        throw new MigrationError(
          `Migration checksum mismatch for version ${migration.version} (${migration.name}).`,
        );
      }
      skipped.push(migration.version);
      continue;
    }

    const startedAt = Date.now();
    await migration.up(db, ctx);
    const durationMs = Date.now() - startedAt;

    const record: SchemaMigrationDoc = {
      version: migration.version,
      name: migration.name,
      checksum: expectedChecksum,
      status: 'applied',
      applied_at: new Date().toISOString(),
      duration_ms: durationMs,
    };

    try {
      await migrationsCollection.updateOne(
        { version: migration.version },
        { $setOnInsert: record },
        { upsert: true },
      );
    } catch (error) {
      const winner = await migrationsCollection.findOne({ version: migration.version });
      if (winner && winner.checksum !== expectedChecksum) {
        throw new MigrationError(
          `Migration checksum mismatch for version ${migration.version} (${migration.name}).`,
        );
      }
      if (!winner) {
        throw error;
      }
    }

    safeLog.info('migration_applied', {
      version: migration.version,
      name: migration.name,
      duration_ms: durationMs,
    });
    applied.push(migration.version);
  }

  return { applied, skipped };
}
