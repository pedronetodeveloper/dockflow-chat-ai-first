import { MongoServerError } from 'mongodb';
import { AuthError, resolveImplicitContext, type RequestContext } from '@/lib/auth/context';
import { getMongoDb, isMemoryStubMode } from '@/lib/db/mongo';
import { withTransaction } from '@/lib/db/transactions';
import type { Shortlist } from '@/lib/agent/schemas';
import { maskText } from '@/lib/moderation';

export class SessionNotFoundError extends Error {
  readonly statusCode = 404;
  readonly code = 'not_found';

  constructor(message = 'Sessão não encontrada.') {
    super(message);
    this.name = 'SessionNotFoundError';
  }
}

/** @deprecated Dev/stub fallback only; never use as a production authorization default. */
export const DEFAULT_RECRUITER_ID = 'MR.ROBOT';

export interface StoredMessage {
  id: string;
  company_id: string;
  session_id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  created_at: string;
  shortlist?: Shortlist | null;
}

export interface StoredSession {
  company_id: string;
  session_id: string;
  recruiter_id: string;
  job_id: string | null;
  title: string;
  last_message_at: string;
  updated_at: string;
}

function isDuplicateKeyError(error: unknown): boolean {
  return error instanceof MongoServerError
    ? error.code === 11000
    : typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: unknown }).code === 11000;
}

// Explicit in-memory store used only when DOCFLOW_MEMORY_STUB=1
const memoryConversations = new Map<string, StoredSession>();
const memoryMessages = new Map<string, StoredMessage[]>();

export async function listSessions(
  params: {
    recruiterId?: string;
    limit?: number;
    before?: string | null;
  },
  ctx?: RequestContext,
): Promise<{ sessions: StoredSession[]; next_cursor: string | null }> {
  const resolvedCtx = ctx ?? resolveImplicitContext();
  if (params.recruiterId !== undefined && params.recruiterId !== resolvedCtx.recruiter_id) {
    throw new AuthError(403, 'forbidden', 'Não é permitido listar sessões de outro recrutador.');
  }
  const limit = Math.min(100, Math.max(1, params.limit ?? 20));

  if (isMemoryStubMode()) {
    let items = Array.from(memoryConversations.values())
      .filter(
        (s) =>
          s.company_id === resolvedCtx.company_id && s.recruiter_id === resolvedCtx.recruiter_id,
      )
      .sort((a, b) => b.last_message_at.localeCompare(a.last_message_at));
    if (params.before) {
      items = items.filter((s) => s.last_message_at < params.before!);
    }
    const page = items.slice(0, limit);
    const next_cursor = items.length > limit ? page[page.length - 1]!.last_message_at : null;
    return { sessions: page, next_cursor };
  }

  const db = await getMongoDb();
  const filter: Record<string, unknown> = {
    company_id: resolvedCtx.company_id,
    recruiter_id: resolvedCtx.recruiter_id,
  };
  if (params.before) {
    filter.last_message_at = { $lt: params.before };
  }

  const docs = await db
    .collection<StoredSession>('conversations')
    .find(filter, { projection: { _id: 0 } })
    .sort({ last_message_at: -1 })
    .limit(limit + 1)
    .toArray();

  const hasMore = docs.length > limit;
  const page = docs.slice(0, limit);
  const next_cursor = hasMore ? page[page.length - 1]!.last_message_at : null;
  return { sessions: page, next_cursor };
}

export async function getSessionMessages(
  sessionId: string,
  maxMessages = 40,
  ctx?: RequestContext,
): Promise<{ session: StoredSession | null; messages: StoredMessage[] }> {
  const resolvedCtx = ctx ?? resolveImplicitContext();

  if (isMemoryStubMode()) {
    const existing = memoryConversations.get(sessionId);
    if (
      !existing ||
      existing.company_id !== resolvedCtx.company_id ||
      existing.recruiter_id !== resolvedCtx.recruiter_id
    ) {
      return { session: null, messages: [] };
    }
    const msgs = (memoryMessages.get(sessionId) ?? [])
      .filter((m) => m.company_id === resolvedCtx.company_id)
      .slice(-maxMessages);
    return { session: existing, messages: msgs };
  }

  const db = await getMongoDb();
  const session = await db.collection<StoredSession>('conversations').findOne(
    {
      session_id: sessionId,
      company_id: resolvedCtx.company_id,
      recruiter_id: resolvedCtx.recruiter_id,
    },
    { projection: { _id: 0 } },
  );

  if (!session) {
    return { session: null, messages: [] };
  }

  const docs = await db
    .collection<StoredMessage>('messages')
    .find(
      { session_id: sessionId, company_id: resolvedCtx.company_id },
      { projection: { _id: 0 } },
    )
    .sort({ created_at: -1 })
    .limit(maxMessages)
    .toArray();

  return { session, messages: docs.reverse() };
}

export async function appendTurnToLtm(
  params: {
    sessionId: string;
    recruiterId?: string;
    jobId?: string | null;
    userMessage: string;
    assistantReply: string;
    shortlist?: Shortlist | null;
  },
  ctx?: RequestContext,
): Promise<void> {
  const resolvedCtx = ctx ?? resolveImplicitContext();
  if (params.recruiterId !== undefined && params.recruiterId !== resolvedCtx.recruiter_id) {
    throw new AuthError(403, 'forbidden', 'Não é permitido gravar em sessão de outro recrutador.');
  }

  const now = new Date().toISOString();
  const maskedUserMessage = maskText(params.userMessage);
  const maskedAssistantReply = maskText(params.assistantReply);
  const sessionDoc: StoredSession = {
    company_id: resolvedCtx.company_id,
    session_id: params.sessionId,
    recruiter_id: resolvedCtx.recruiter_id,
    job_id: params.jobId ?? null,
    title: maskedUserMessage.slice(0, 80) || 'Nova conversa',
    last_message_at: now,
    updated_at: now,
  };

  const newMessages: StoredMessage[] = [
    {
      id: crypto.randomUUID(),
      company_id: resolvedCtx.company_id,
      session_id: params.sessionId,
      role: 'user',
      content: maskedUserMessage,
      created_at: now,
    },
    {
      id: crypto.randomUUID(),
      company_id: resolvedCtx.company_id,
      session_id: params.sessionId,
      role: 'assistant',
      content: maskedAssistantReply,
      created_at: new Date(Date.now() + 1).toISOString(),
      shortlist: params.shortlist ?? null,
    },
  ];

  if (isMemoryStubMode()) {
    const existing = memoryConversations.get(params.sessionId);
    if (
      existing &&
      (existing.company_id !== resolvedCtx.company_id ||
        existing.recruiter_id !== resolvedCtx.recruiter_id)
    ) {
      throw new AuthError(403, 'forbidden', 'Sessão pertence a outro recrutador ou empresa.');
    }
    memoryConversations.set(params.sessionId, {
      ...sessionDoc,
      company_id: existing?.company_id ?? resolvedCtx.company_id,
      recruiter_id: existing?.recruiter_id ?? resolvedCtx.recruiter_id,
      title: existing?.title ?? sessionDoc.title,
    });
    const list = memoryMessages.get(params.sessionId) ?? [];
    list.push(...newMessages);
    memoryMessages.set(params.sessionId, list);
    return;
  }

  const db = await getMongoDb();
  const conversations = db.collection<StoredSession>('conversations');

  await withTransaction(async (session) => {
    const existing = await conversations.findOne(
      { session_id: params.sessionId },
      { projection: { _id: 0, company_id: 1, recruiter_id: 1 }, session },
    );
    if (
      existing &&
      (existing.company_id !== resolvedCtx.company_id ||
        existing.recruiter_id !== resolvedCtx.recruiter_id)
    ) {
      throw new AuthError(403, 'forbidden', 'Sessão pertence a outro recrutador ou empresa.');
    }

    try {
      await conversations.updateOne(
        {
          company_id: resolvedCtx.company_id,
          session_id: params.sessionId,
          recruiter_id: resolvedCtx.recruiter_id,
        },
        {
          $set: {
            job_id: params.jobId ?? null,
            last_message_at: now,
            updated_at: now,
          },
          $setOnInsert: {
            company_id: resolvedCtx.company_id,
            session_id: params.sessionId,
            recruiter_id: resolvedCtx.recruiter_id,
            title: sessionDoc.title,
          },
        },
        { upsert: true, session },
      );
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new AuthError(403, 'forbidden', 'Sessão pertence a outro recrutador ou empresa.');
      }
      throw error;
    }

    await db.collection<StoredMessage>('messages').insertMany(newMessages, { session });

    if (params.shortlist && params.shortlist.candidates.length > 0) {
      await db.collection('match_results').insertOne(
        {
          company_id: resolvedCtx.company_id,
          session_id: params.sessionId,
          job_id: params.shortlist.job_id,
          candidates: params.shortlist.candidates,
          created_at: now,
        },
        { session },
      );
    }
  });
}

export async function assertSessionOwnership(
  sessionId: string,
  ctx?: RequestContext,
  options?: { notFoundStatus?: 403 | 404 },
): Promise<void> {
  const resolvedCtx = ctx ?? resolveImplicitContext();
  const status = options?.notFoundStatus ?? 403;

  const existing = isMemoryStubMode()
    ? memoryConversations.get(sessionId)
    : await (await getMongoDb())
        .collection<StoredSession>('conversations')
        .findOne(
          { session_id: sessionId },
          { projection: { _id: 0, company_id: 1, recruiter_id: 1 } },
        );

  if (!existing) {
    return;
  }

  if (
    existing.company_id !== resolvedCtx.company_id ||
    existing.recruiter_id !== resolvedCtx.recruiter_id
  ) {
    if (status === 404) {
      throw new SessionNotFoundError('Sessão não encontrada.');
    }
    throw new AuthError(403, 'forbidden', 'Sessão pertence a outro recrutador ou empresa.');
  }
}

export function resetMemoryLtm(): void {
  memoryConversations.clear();
  memoryMessages.clear();
}
