import { GridFSBucket, MongoClient, type Db } from 'mongodb';
import { envFlag } from '@/lib/config';
import { runPendingMigrations } from '@/lib/db/migrations';
import { resetParitySeedFlag } from '@/lib/db/seed';

export class MongoConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MongoConfigurationError';
  }
}

interface MongoGlobalCache {
  __docflowMongoClientPromise?: Promise<MongoClient>;
  __docflowMongoIndexesPromise?: Map<string, Promise<void>>;
}

const globalForMongo = globalThis as typeof globalThis & MongoGlobalCache;

export function isMemoryStubMode(): boolean {
  const enabled = envFlag('DOCFLOW_MEMORY_STUB');
  if (enabled && process.env.NODE_ENV === 'production') {
    throw new MongoConfigurationError(
      'DOCFLOW_MEMORY_STUB is forbidden when NODE_ENV=production.',
    );
  }
  return enabled;
}

export async function ensureCoreIndexes(db: Db): Promise<void> {
  await Promise.all([
    db.collection('talents').createIndex({ company_id: 1, talent_id: 1 }, { unique: true }),
    db
      .collection('talents')
      .createIndex({ company_id: 1, shortlisted: 1, seniority: 1, talent_id: 1 }),
    db.collection('jobs').createIndex({ company_id: 1, job_id: 1 }, { unique: true }),
    db.collection('jobs').createIndex({ company_id: 1, status: 1, job_id: 1 }),
    db
      .collection('shortlist_notes')
      .createIndex({ company_id: 1, talent_id: 1 }, { unique: true }),
    db.collection('documents').createIndex({ company_id: 1, document_id: 1 }, { unique: true }),
    db.collection('documents').createIndex({ company_id: 1, sha256: 1 }, { unique: true }),
    db.collection('documents').createIndex({ company_id: 1, talent_id: 1, status: 1 }),
    db
      .collection('document_chunks')
      .createIndex({ company_id: 1, chunk_id: 1 }, { unique: true }),
    db
      .collection('document_chunks')
      .createIndex({ company_id: 1, document_id: 1, page: 1, chunk_index: 1 }),
    db.collection('document_chunks').createIndex({ company_id: 1, talent_id: 1 }),
    db.collection('document_access').createIndex({ company_id: 1, document_id: 1, ts: -1 }),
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
    db
      .collection('conversations')
      .createIndex({ company_id: 1, recruiter_id: 1, last_message_at: -1 }),
    db.collection('messages').createIndex({ company_id: 1, session_id: 1, created_at: -1 }),
    db.collection('match_results').createIndex({ company_id: 1, job_id: 1, created_at: -1 }),
    db
      .collection('match_results')
      .createIndex({ company_id: 1, session_id: 1, created_at: -1 }),
    db.collection('schema_migrations').createIndex({ version: 1 }, { unique: true }),
    db.collection('processes').createIndex({ company_id: 1, process_id: 1 }, { unique: true }),
    db.collection('processes').createIndex({ company_id: 1, job_id: 1, stage: 1 }),
    db.collection('processes').createIndex({ company_id: 1, talent_id: 1 }),
    db
      .collection('match_configs')
      .createIndex({ company_id: 1, job_id: 1, version: -1 }, { unique: true }),
    db.collection('match_configs').createIndex({ company_id: 1, job_id: 1, active: 1 }),
    db
      .collection('integrations')
      .createIndex({ company_id: 1, integration_id: 1 }, { unique: true }),
    db.collection('integrations').createIndex({ company_id: 1, status: 1, updated_at: -1 }),
    db.collection('integrations').createIndex({
      company_id: 1,
      source_type: 1,
      'rest_readiness.production_blocked': 1,
      updated_at: -1,
    }),
    db
      .collection('integration_field_mappings')
      .createIndex({ company_id: 1, integration_id: 1, source_field: 1 }, { unique: true }),
    db
      .collection('integration_sync_runs')
      .createIndex({ company_id: 1, sync_run_id: 1 }, { unique: true }),
    db
      .collection('integration_sync_runs')
      .createIndex({ company_id: 1, integration_id: 1, started_at: -1 }),
    db
      .collection('integration_sync_runs')
      .createIndex({ company_id: 1, integration_id: 1, run_kind: 1, started_at: -1 }),
    db
      .collection('integration_sync_items')
      .createIndex(
        { company_id: 1, sync_run_id: 1, source_record_id: 1 },
        { unique: true },
      ),
    db
      .collection('integration_sync_items')
      .createIndex({ company_id: 1, integration_id: 1, status: 1 }),
    db
      .collection('integration_sync_items')
      .createIndex({ company_id: 1, sync_run_id: 1, page_number: 1, recorded_at: 1 }),
    db
      .collection('talent_external_identities')
      .createIndex(
        { company_id: 1, source_id: 1, source_talent_id: 1 },
        { unique: true },
      ),
    db.collection('talent_external_identities').createIndex({ company_id: 1, talent_id: 1 }),
    db
      .collection('talent_external_identities')
      .createIndex({ company_id: 1, talent_id: 1, source_state: 1 }),
    db
      .collection('talent_external_identities')
      .createIndex({ company_id: 1, source_state: 1, retention_review_due_at: 1 }),
    db
      .collection('webhook_events')
      .createIndex({ company_id: 1, integration_id: 1, event_id: 1 }, { unique: true }),
    db.collection('webhook_events').createIndex({ company_id: 1, status: 1, received_at: -1 }),
    db
      .collection('integration_credentials')
      .createIndex({ company_id: 1, credential_id: 1 }, { unique: true }),
    db
      .collection('integration_credentials')
      .createIndex({ company_id: 1, integration_id: 1, revoked_at: 1 }),
    db.collection('audit_logs').createIndex({ audit_id: 1 }, { unique: true }),
    db.collection('audit_logs').createIndex({ company_id: 1, ts: -1 }),
    db
      .collection('audit_logs')
      .createIndex({ company_id: 1, entity_type: 1, entity_id: 1, ts: -1 }),
    db.collection('audit_logs').createIndex({ company_id: 1, action: 1, ts: -1 }),
    db.collection('artemis_traces').createIndex({ trace_id: 1 }, { unique: true }),
    db.collection('artemis_traces').createIndex({ company_id: 1, created_at: -1 }),
    db.collection('artemis_traces').createIndex({ expires_at: 1 }, { expireAfterSeconds: 0 }),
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
    db
      .collection('processes')
      .createIndex({ company_id: 1, owner_recruiter_id: 1, stage: 1 }),
    db
      .collection('processes')
      .createIndex({ company_id: 1, stage: 1, stage_entered_at: 1 }),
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
}

function getMongoUri(): string {
  const uri = process.env.MONGODB_URI?.trim();
  if (!uri) {
    if (isMemoryStubMode()) {
      throw new MongoConfigurationError(
        'MongoDB is disabled while DOCFLOW_MEMORY_STUB is enabled.',
      );
    }
    throw new MongoConfigurationError(
      'MONGODB_URI is required when DOCFLOW_MEMORY_STUB is not enabled.',
    );
  }
  return uri;
}

export async function getMongoClient(): Promise<MongoClient> {
  const uri = getMongoUri();

  if (!globalForMongo.__docflowMongoClientPromise) {
    const client = new MongoClient(uri);
    const connectPromise = client.connect().catch((err) => {
      globalForMongo.__docflowMongoClientPromise = undefined;
      globalForMongo.__docflowMongoIndexesPromise = undefined;
      throw err;
    });
    globalForMongo.__docflowMongoClientPromise = connectPromise;
    globalForMongo.__docflowMongoIndexesPromise = undefined;
  }

  return globalForMongo.__docflowMongoClientPromise;
}

export async function getMongoDb(): Promise<Db> {
  const uri = getMongoUri();
  const client = await getMongoClient();
  const dbName = process.env.MONGODB_DB?.trim() || 'docflow';
  const db = client.db(dbName);
  const indexKey = `${uri}::${dbName}`;

  if (!globalForMongo.__docflowMongoIndexesPromise) {
    globalForMongo.__docflowMongoIndexesPromise = new Map();
  }

  let indexesPromise = globalForMongo.__docflowMongoIndexesPromise.get(indexKey);
  if (!indexesPromise) {
    // Run additive backfill and drop legacy single-key unique indexes before ensuring compound indexes.
    indexesPromise = (async () => {
      await runPendingMigrations(db);
      await ensureCoreIndexes(db);
    })().catch((err) => {
      globalForMongo.__docflowMongoIndexesPromise?.delete(indexKey);
      throw err;
    });
    globalForMongo.__docflowMongoIndexesPromise.set(indexKey, indexesPromise);
  }

  await indexesPromise;
  return db;
}

export async function getGridFSBucket(bucketName = 'documents_pdf'): Promise<GridFSBucket> {
  const db = await getMongoDb();
  return new GridFSBucket(db, { bucketName });
}

export function resetMongoIndexesCache(): void {
  globalForMongo.__docflowMongoIndexesPromise = undefined;
}

export async function closeMongoClient(): Promise<void> {
  const clientPromise = globalForMongo.__docflowMongoClientPromise;
  globalForMongo.__docflowMongoClientPromise = undefined;
  globalForMongo.__docflowMongoIndexesPromise = undefined;
  resetParitySeedFlag();
  if (!clientPromise) {
    return;
  }
  try {
    const client = await clientPromise;
    await client.close();
  } catch {
    // Connection attempt failed before opening; cache is already cleared.
  }
}
