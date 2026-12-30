import type { Collection } from 'mongodb';
import {
  getMongoDb,
  isMemoryStubMode,
  MongoConfigurationError,
} from '@/lib/db/mongo';
import { getModerationConfig } from '@/lib/moderation/config';
import type { ModerationDecision, ModerationStage } from '@/lib/moderation/decision';

export interface ModerationAuditEvent {
  sessionId: string;
  stage: ModerationStage;
  action: ModerationDecision['action'];
  category: ModerationDecision['category'];
  code: string | null;
  providerId: string;
  fallbackReason: string | null;
  latencyMs: number;
  createdAt: Date;
}

let ttlIndexPromise: Promise<string> | null = null;

async function getAuditCollection(): Promise<Collection<ModerationAuditEvent> | null> {
  if (isMemoryStubMode()) {
    return null;
  }

  const db = await getMongoDb();
  const collection = db.collection<ModerationAuditEvent>('moderation_audit');

  if (!ttlIndexPromise) {
    const rawTtl = getModerationConfig().auditTtlDays;
    const ttlDays = Number.isFinite(rawTtl) && rawTtl > 0 ? Math.trunc(rawTtl) : 90;
    ttlIndexPromise = collection
      .createIndex(
        { createdAt: 1 },
        { expireAfterSeconds: ttlDays * 86400 },
      )
      .catch((err) => {
        ttlIndexPromise = null;
        throw err;
      });
  }

  await ttlIndexPromise;

  return collection;
}

export async function recordModerationAudit(
  sessionId: string,
  stage: ModerationStage,
  decision: ModerationDecision,
): Promise<void> {
  const config = getModerationConfig();
  if (config.stub) return;

  try {
    const collection = await getAuditCollection();
    if (!collection) return;

    await collection.insertOne({
      sessionId,
      stage,
      action: decision.action,
      category: decision.category,
      code: decision.code,
      providerId: decision.providerId,
      fallbackReason: decision.fallbackReason,
      latencyMs: decision.latencyMs,
      createdAt: new Date(),
    });
  } catch (error) {
    if (error instanceof MongoConfigurationError) {
      throw error;
    }
    // Audit failure must never break the chat turn
  }
}
