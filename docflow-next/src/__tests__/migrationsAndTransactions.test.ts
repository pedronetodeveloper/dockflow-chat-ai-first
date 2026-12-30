import { createHash } from 'node:crypto';
import type { Db } from 'mongodb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ALL_MIGRATIONS,
  MigrationError,
  PHASE1_MIGRATIONS,
  PHASE2_MIGRATIONS,
  PHASE3_MIGRATIONS,
  PHASE4_MIGRATIONS,
  PHASE5_MIGRATIONS,
  runPendingMigrations,
} from '@/lib/db/migrations';
import * as mongoModule from '@/lib/db/mongo';
import {
  getTransactionMode,
  MongoTransactionUnavailableError,
  withTransaction,
} from '@/lib/db/transactions';
import { REST_LOCAL_READINESS } from '@/lib/integrations/restSchemas';

function createMockDb(options?: {
  dropIndexErrorCode?: number;
  initialMigrations?: Array<Record<string, unknown>>;
}) {
  const migrations = new Map<string, Record<string, unknown>>();
  for (const doc of options?.initialMigrations ?? []) {
    migrations.set(String(doc.version), { ...doc });
  }
  const createdIndexes: Array<{
    collection: string;
    spec: Record<string, unknown>;
    options?: Record<string, unknown>;
  }> = [];
  const droppedIndexes: Array<{ collection: string; indexName: string }> = [];
  const backfills: Array<{
    collection: string;
    filter: unknown;
    update: Record<string, unknown>;
  }> = [];

  const db = {
    collection(name: string) {
      if (name === 'schema_migrations') {
        return {
          createIndex: vi.fn(async () => `${name}_idx`),
          findOne: vi.fn(async (query: { version: string }) => {
            return migrations.get(query.version) ?? null;
          }),
          updateOne: vi.fn(
            async (
              query: { version: string },
              update: { $setOnInsert: Record<string, unknown> },
            ) => {
              if (!migrations.has(query.version)) {
                migrations.set(query.version, { ...update.$setOnInsert });
              }
              return { acknowledged: true };
            },
          ),
        };
      }

      return {
        updateMany: vi.fn(async (filter: unknown, update: Record<string, unknown>) => {
          backfills.push({ collection: name, filter, update });
          return { modifiedCount: 1 };
        }),
        dropIndex: vi.fn(async (indexName: string) => {
          droppedIndexes.push({ collection: name, indexName });
          if (options?.dropIndexErrorCode !== undefined) {
            const err = new Error('index error') as Error & { code?: number };
            err.code = options.dropIndexErrorCode;
            throw err;
          }
          return { ok: 1 };
        }),
        createIndex: vi.fn(
          async (spec: Record<string, unknown>, options?: Record<string, unknown>) => {
            createdIndexes.push({ collection: name, spec, options });
            return `${name}_idx`;
          },
        ),
      };
    },
  } as unknown as Db;

  return { db, migrations, createdIndexes, droppedIndexes, backfills };
}

describe('migrations and transactions', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('applies ALL_MIGRATIONS (001, 002, 003, 004, and 005) once, records SHA-256 checksums, and skips on re-run', async () => {
    const mock = createMockDb();
    const expectedChecksum001 = createHash('sha256')
      .update(
        `${PHASE1_MIGRATIONS[0]!.version}:${PHASE1_MIGRATIONS[0]!.name}`,
        'utf8',
      )
      .digest('hex');
    const expectedChecksum002 = createHash('sha256')
      .update(
        `${PHASE2_MIGRATIONS[0]!.version}:${PHASE2_MIGRATIONS[0]!.name}`,
        'utf8',
      )
      .digest('hex');
    const expectedChecksum003 = createHash('sha256')
      .update(
        `${PHASE3_MIGRATIONS[0]!.version}:${PHASE3_MIGRATIONS[0]!.name}`,
        'utf8',
      )
      .digest('hex');
    const expectedChecksum004 = createHash('sha256')
      .update(
        `${PHASE4_MIGRATIONS[0]!.version}:${PHASE4_MIGRATIONS[0]!.name}`,
        'utf8',
      )
      .digest('hex');
    const expectedChecksum005 = createHash('sha256')
      .update(
        `${PHASE5_MIGRATIONS[0]!.version}:${PHASE5_MIGRATIONS[0]!.name}`,
        'utf8',
      )
      .digest('hex');

    expect(ALL_MIGRATIONS.map((m) => m.version)).toEqual(['001', '002', '003', '004', '005']);

    const first = await runPendingMigrations(mock.db, {
      defaultCompanyId: 'default',
      defaultRecruiterId: 'MR.ROBOT',
    });
    expect(first).toEqual({ applied: ['001', '002', '003', '004', '005'], skipped: [] });

    const recorded001 = mock.migrations.get('001');
    expect(recorded001).toMatchObject({
      version: '001',
      name: '001_phase1_tenant_and_indexes',
      checksum: expectedChecksum001,
      status: 'applied',
    });
    const recorded002 = mock.migrations.get('002');
    expect(recorded002).toMatchObject({
      version: '002',
      name: '002_phase2_import_staging',
      checksum: expectedChecksum002,
      status: 'applied',
    });
    const recorded003 = mock.migrations.get('003');
    expect(recorded003).toMatchObject({
      version: '003',
      name: '003_phase3_explainable_matches',
      checksum: expectedChecksum003,
      status: 'applied',
    });
    const recorded004 = mock.migrations.get('004');
    expect(recorded004).toMatchObject({
      version: '004',
      name: '004_phase4_operational_pipeline',
      checksum: expectedChecksum004,
      status: 'applied',
    });
    const recorded005 = mock.migrations.get('005');
    expect(recorded005).toMatchObject({
      version: '005',
      name: PHASE5_MIGRATIONS[0]!.name,
      checksum: expectedChecksum005,
      status: 'applied',
    });
    expect(mock.backfills.length).toBeGreaterThan(0);
    expect(mock.createdIndexes.length).toBeGreaterThan(0);

    const second = await runPendingMigrations(mock.db, {
      defaultCompanyId: 'default',
      defaultRecruiterId: 'MR.ROBOT',
    });
    expect(second).toEqual({ applied: [], skipped: ['001', '002', '003', '004', '005'] });
  });

  it('creates TTL indexes on import_batches and import_batch_rows in PHASE2_MIGRATIONS', async () => {
    const mock = createMockDb();
    await PHASE2_MIGRATIONS[0]!.up(mock.db, {
      defaultCompanyId: 'default',
      defaultRecruiterId: 'MR.ROBOT',
    });

    expect(mock.createdIndexes).toContainEqual({
      collection: 'import_batches',
      spec: { expires_at: 1 },
      options: { expireAfterSeconds: 0 },
    });
    expect(mock.createdIndexes).toContainEqual({
      collection: 'import_batch_rows',
      spec: { expires_at: 1 },
      options: { expireAfterSeconds: 0 },
    });
  });

  it('creates tenant-scoped indexes on match_rankings, match_ranking_items, match_presets, and match_batch_applies in PHASE3_MIGRATIONS', async () => {
    const mock = createMockDb();
    await PHASE3_MIGRATIONS[0]!.up(mock.db, {
      defaultCompanyId: 'default',
      defaultRecruiterId: 'MR.ROBOT',
    });

    expect(mock.createdIndexes).toContainEqual({
      collection: 'match_rankings',
      spec: { company_id: 1, ranking_id: 1 },
      options: { unique: true },
    });
    expect(mock.createdIndexes).toContainEqual({
      collection: 'match_rankings',
      spec: { company_id: 1, job_id: 1, ranking_version: -1 },
      options: { unique: true },
    });
    expect(mock.createdIndexes).toContainEqual({
      collection: 'match_rankings',
      spec: { company_id: 1, job_id: 1, applied_at: -1 },
      options: undefined,
    });
    expect(mock.createdIndexes).toContainEqual({
      collection: 'match_ranking_items',
      spec: { company_id: 1, ranking_id: 1, talent_id: 1 },
      options: { unique: true },
    });
    expect(mock.createdIndexes).toContainEqual({
      collection: 'match_ranking_items',
      spec: { company_id: 1, job_id: 1, ranking_version: -1, rank: 1 },
      options: undefined,
    });
    expect(mock.createdIndexes).toContainEqual({
      collection: 'match_ranking_items',
      spec: { company_id: 1, talent_id: 1, ranking_version: -1 },
      options: undefined,
    });
    expect(mock.createdIndexes).toContainEqual({
      collection: 'match_presets',
      spec: { company_id: 1, preset_id: 1 },
      options: { unique: true },
    });
    expect(mock.createdIndexes).toContainEqual({
      collection: 'match_presets',
      spec: { company_id: 1, slug: 1 },
      options: { unique: true },
    });
    expect(mock.createdIndexes).toContainEqual({
      collection: 'match_presets',
      spec: { company_id: 1, is_archived: 1, is_default: 1, updated_at: -1 },
      options: undefined,
    });
    expect(mock.createdIndexes).toContainEqual({
      collection: 'match_batch_applies',
      spec: { company_id: 1, preview_hash: 1 },
      options: { unique: true },
    });
    expect(mock.createdIndexes).toContainEqual({
      collection: 'match_batch_applies',
      spec: { company_id: 1, preset_id: 1, applied_at: -1 },
      options: undefined,
    });
  });

  it('creates tenant-scoped indexes on processes, process_movements, process_notes, process_tasks, process_interviews, and process_notifications in PHASE4_MIGRATIONS', async () => {
    const mock = createMockDb();
    await PHASE4_MIGRATIONS[0]!.up(mock.db, {
      defaultCompanyId: 'default',
      defaultRecruiterId: 'MR.ROBOT',
    });

    expect(mock.backfills.some((entry) => entry.collection === 'processes')).toBe(true);

    expect(mock.createdIndexes).toContainEqual({
      collection: 'processes',
      spec: { company_id: 1, owner_recruiter_id: 1, stage: 1 },
      options: undefined,
    });
    expect(mock.createdIndexes).toContainEqual({
      collection: 'processes',
      spec: { company_id: 1, stage: 1, stage_entered_at: 1 },
      options: undefined,
    });
    expect(mock.createdIndexes).toContainEqual({
      collection: 'process_movements',
      spec: { company_id: 1, movement_id: 1 },
      options: { unique: true },
    });
    expect(mock.createdIndexes).toContainEqual({
      collection: 'process_movements',
      spec: { company_id: 1, process_id: 1, moved_at: -1 },
      options: undefined,
    });
    expect(mock.createdIndexes).toContainEqual({
      collection: 'process_movements',
      spec: { company_id: 1, process_id: 1, process_version_after: -1 },
      options: undefined,
    });
    expect(mock.createdIndexes).toContainEqual({
      collection: 'process_movements',
      spec: { company_id: 1, job_id: 1, moved_at: -1 },
      options: undefined,
    });
    expect(mock.createdIndexes).toContainEqual({
      collection: 'process_notes',
      spec: { company_id: 1, note_id: 1 },
      options: { unique: true },
    });
    expect(mock.createdIndexes).toContainEqual({
      collection: 'process_notes',
      spec: { company_id: 1, process_id: 1, created_at: -1 },
      options: undefined,
    });
    expect(mock.createdIndexes).toContainEqual({
      collection: 'process_tasks',
      spec: { company_id: 1, task_id: 1 },
      options: { unique: true },
    });
    expect(mock.createdIndexes).toContainEqual({
      collection: 'process_tasks',
      spec: { company_id: 1, process_id: 1, status: 1, due_at: 1 },
      options: undefined,
    });
    expect(mock.createdIndexes).toContainEqual({
      collection: 'process_tasks',
      spec: { company_id: 1, assignee_id: 1, status: 1, due_at: 1 },
      options: undefined,
    });
    expect(mock.createdIndexes).toContainEqual({
      collection: 'process_interviews',
      spec: { company_id: 1, interview_id: 1 },
      options: { unique: true },
    });
    expect(mock.createdIndexes).toContainEqual({
      collection: 'process_interviews',
      spec: { company_id: 1, process_id: 1, scheduled_at: 1 },
      options: undefined,
    });
    expect(mock.createdIndexes).toContainEqual({
      collection: 'process_interviews',
      spec: { company_id: 1, scheduled_at: 1, status: 1 },
      options: undefined,
    });
    expect(mock.createdIndexes).toContainEqual({
      collection: 'process_notifications',
      spec: { company_id: 1, notification_id: 1 },
      options: { unique: true },
    });
    expect(mock.createdIndexes).toContainEqual({
      collection: 'process_notifications',
      spec: { company_id: 1, dedupe_key: 1 },
      options: { unique: true },
    });
    expect(mock.createdIndexes).toContainEqual({
      collection: 'process_notifications',
      spec: {
        company_id: 1,
        recipient_id: 1,
        status: 1,
        created_at: -1,
      },
      options: undefined,
    });
  });

  it('backfills additive REST state and creates only the documented non-TTL PHASE5 indexes', async () => {
    const mock = createMockDb();
    const ctx = {
      defaultCompanyId: 'default',
      defaultRecruiterId: 'MR.ROBOT',
    };

    await PHASE5_MIGRATIONS[0]!.up(mock.db, ctx);

    expect(mock.backfills.map(({ collection }) => collection)).toEqual([
      'integrations',
      'talent_external_identities',
      'integration_sync_runs',
      'integration_sync_items',
    ]);

    const integrationsBackfill = mock.backfills.find(
      ({ collection }) => collection === 'integrations',
    );
    expect(integrationsBackfill).toBeDefined();

    const integrationFilter = integrationsBackfill!.filter as {
      source_type: string;
      $or: Array<Record<string, unknown>>;
    };
    expect(integrationFilter.source_type).toBe('rest');
    expect(integrationFilter.$or).toContainEqual({ rest_preview: { $exists: false } });
    expect(integrationFilter.$or).toContainEqual({ rest_preview: null });
    expect(integrationFilter.$or).toContainEqual({ rest_operation_epoch: { $exists: false } });
    expect(integrationFilter.$or).toContainEqual({ rest_operation_epoch: null });
    expect(integrationFilter.$or).toContainEqual({
      'rest_readiness.local_approval_date': { $exists: false },
    });
    expect(integrationFilter.$or).toContainEqual({
      'rest_readiness.policy_version': { $exists: true },
    });

    const [integrationStage] = integrationsBackfill!.update as unknown as Array<{
      $set: Record<string, unknown>;
    }>;
    expect(integrationStage).toBeDefined();

    const restConfig = integrationStage!.$set.rest_config as {
      $ifNull: [string, unknown];
    };
    const restReadiness = integrationStage!.$set.rest_readiness as {
      $literal: Record<string, unknown>;
    };

    expect(restConfig.$ifNull).toEqual(['$rest_config', null]);
    expect(integrationStage!.$set.rest_preview).toEqual({
      $ifNull: ['$rest_preview', null],
    });
    expect(integrationStage!.$set.rest_operation_epoch).toEqual({
      $ifNull: ['$rest_operation_epoch', 0],
    });
    expect(restReadiness).toEqual({ $literal: REST_LOCAL_READINESS });
    expect(restReadiness.$literal).not.toHaveProperty('policy_version');

    const externalIdentitiesBackfill = mock.backfills.find(
      ({ collection }) => collection === 'talent_external_identities',
    );
    expect(externalIdentitiesBackfill).toBeDefined();
    const [externalIdentityStage] = externalIdentitiesBackfill!.update as unknown as Array<{
      $set: Record<string, unknown>;
    }>;
    const sourceUpdatedAt = externalIdentityStage!.$set.source_updated_at as {
      $ifNull: [string, unknown];
    };
    expect(sourceUpdatedAt.$ifNull).toEqual(['$source_updated_at', null]);
    expect(sourceUpdatedAt.$ifNull).not.toContain('$updated_at');

    const syncRunsBackfill = mock.backfills.find(
      ({ collection }) => collection === 'integration_sync_runs',
    );
    expect(syncRunsBackfill).toBeDefined();
    const syncRunFilter = syncRunsBackfill!.filter as {
      $or: Array<Record<string, unknown>>;
    };
    expect(syncRunFilter.$or).toContainEqual({
      rest_evidence_status: { $exists: false },
    });
    const [syncRunStage] = syncRunsBackfill!.update as unknown as Array<{
      $set: Record<string, unknown>;
    }>;
    expect(syncRunStage!.$set.rest_evidence_status).toEqual({
      $ifNull: ['$rest_evidence_status', 'legacy_unverified'],
    });

    for (const placeholderField of [
      'credential_id',
      'credential_type',
      'consent_reference',
      'external_system_name',
      'external_system_tenant_id',
      'responsible_admin_id',
    ]) {
      expect(integrationStage!.$set).not.toHaveProperty(placeholderField);
    }

    expect(mock.createdIndexes).toHaveLength(5);
    expect(mock.createdIndexes).toEqual(
      expect.arrayContaining([
        {
          collection: 'integrations',
          spec: {
            company_id: 1,
            source_type: 1,
            'rest_readiness.production_blocked': 1,
            updated_at: -1,
          },
          options: undefined,
        },
        {
          collection: 'integration_sync_runs',
          spec: {
            company_id: 1,
            integration_id: 1,
            run_kind: 1,
            started_at: -1,
          },
          options: undefined,
        },
        {
          collection: 'integration_sync_items',
          spec: {
            company_id: 1,
            sync_run_id: 1,
            page_number: 1,
            recorded_at: 1,
          },
          options: undefined,
        },
        {
          collection: 'talent_external_identities',
          spec: {
            company_id: 1,
            talent_id: 1,
            source_state: 1,
          },
          options: undefined,
        },
        {
          collection: 'talent_external_identities',
          spec: {
            company_id: 1,
            source_state: 1,
            retention_review_due_at: 1,
          },
          options: undefined,
        },
      ]),
    );
    expect(
      mock.createdIndexes.some(
        ({ options }) => options !== undefined && 'expireAfterSeconds' in options,
      ),
    ).toBe(false);
  });

  it('fails closed with MigrationError when an applied migration checksum is tampered', async () => {
    const mock = createMockDb({
      initialMigrations: [
        {
          version: '001',
          name: '001_phase1_tenant_and_indexes',
          checksum: 'tampered-checksum',
          status: 'applied',
        },
      ],
    });

    await expect(runPendingMigrations(mock.db)).rejects.toBeInstanceOf(MigrationError);
  });

  it('ignores error codes 27 (IndexNotFound) and 26 (NamespaceNotFound) when dropping legacy indexes', async () => {
    const missingIndex = createMockDb({ dropIndexErrorCode: 27 });
    await expect(runPendingMigrations(missingIndex.db)).resolves.toEqual({
      applied: ['001', '002', '003', '004', '005'],
      skipped: [],
    });

    const missingNamespace = createMockDb({ dropIndexErrorCode: 26 });
    await expect(runPendingMigrations(missingNamespace.db)).resolves.toEqual({
      applied: ['001', '002', '003', '004', '005'],
      skipped: [],
    });
  });

  it('parses transaction mode and fails closed to required on unknown values', () => {
    vi.stubEnv('DOCFLOW_MONGO_TRANSACTIONS', '');
    expect(getTransactionMode()).toBe('required');

    vi.stubEnv('DOCFLOW_MONGO_TRANSACTIONS', 'required');
    expect(getTransactionMode()).toBe('required');

    vi.stubEnv('DOCFLOW_MONGO_TRANSACTIONS', 'auto');
    expect(getTransactionMode()).toBe('auto');

    vi.stubEnv('DOCFLOW_MONGO_TRANSACTIONS', 'invalid_mode');
    expect(getTransactionMode()).toBe('required');
  });

  it('throws MongoTransactionUnavailableError on standalone MongoDB when mode is required', async () => {
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '');
    vi.stubEnv('DOCFLOW_MONGO_TRANSACTIONS', 'required');

    const standaloneClient = {
      db: () => ({
        admin: () => ({
          command: vi.fn(async () => ({ ok: 1 })),
        }),
      }),
      startSession: vi.fn(),
    };

    vi.spyOn(mongoModule, 'getMongoClient').mockResolvedValue(
      standaloneClient as unknown as Awaited<ReturnType<typeof mongoModule.getMongoClient>>,
    );

    await expect(withTransaction(async () => 'should-not-run')).rejects.toBeInstanceOf(
      MongoTransactionUnavailableError,
    );
    expect(standaloneClient.startSession).not.toHaveBeenCalled();
  });
});
