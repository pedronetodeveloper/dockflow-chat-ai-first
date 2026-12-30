import type { ClientSession, MongoClient } from 'mongodb';
import {
  isMemoryStubMode,
  withMemoryTransaction,
} from '@/lib/db/memoryTransactions';
import { getMongoClient } from '@/lib/db/mongo';
import { safeLog } from '@/lib/security/redact';

export class MongoTransactionUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MongoTransactionUnavailableError';
  }
}

export type TransactionMode = 'required' | 'auto';

const topologySupportCache = new WeakMap<MongoClient, boolean>();
let warnedStandalone = false;

export function getTransactionMode(): TransactionMode {
  const raw = process.env.DOCFLOW_MONGO_TRANSACTIONS?.trim().toLowerCase();
  if (raw === 'auto') {
    return 'auto';
  }
  return 'required';
}

async function supportsTransactions(client: MongoClient): Promise<boolean> {
  const cached = topologySupportCache.get(client);
  if (cached !== undefined) {
    return cached;
  }

  const dbName = process.env.MONGODB_DB?.trim() || 'docflow';
  const hello = await client.db(dbName).admin().command({ hello: 1 });
  const supported = Boolean(hello.setName || hello.msg === 'isdbgrid');
  topologySupportCache.set(client, supported);
  return supported;
}

export async function withTransaction<T>(
  fn: (session: ClientSession | undefined) => Promise<T>,
): Promise<T> {
  if (isMemoryStubMode()) {
    return withMemoryTransaction(() => fn(undefined));
  }

  const client = await getMongoClient();
  const mode = getTransactionMode();
  const canTransact = await supportsTransactions(client);

  if (!canTransact) {
    if (mode === 'required') {
      throw new MongoTransactionUnavailableError(
        'MongoDB transactions are required (DOCFLOW_MONGO_TRANSACTIONS=required), but the connected deployment is standalone.',
      );
    }
    if (!warnedStandalone) {
      warnedStandalone = true;
      safeLog.warn('mongo_transactions_unavailable', {
        mode,
        detail: 'Running callback without transaction on standalone MongoDB.',
      });
    }
    return fn(undefined);
  }

  const session = client.startSession();
  try {
    let result!: T;
    await session.withTransaction(
      async () => {
        result = await fn(session);
      },
      {
        readConcern: { level: 'snapshot' },
        writeConcern: { w: 'majority' },
      },
    );
    return result;
  } finally {
    await session.endSession();
  }
}
