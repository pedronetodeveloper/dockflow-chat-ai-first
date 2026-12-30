import { randomUUID } from 'node:crypto';
import type { ClientSession } from 'mongodb';
import { z } from 'zod';
import { assertRole, RoleSchema, type RequestContext } from '@/lib/auth/context';
import {
  captureMemoryValue,
  registerMemoryTransactionParticipant,
} from '@/lib/db/memoryTransactions';
import { getMongoDb, isMemoryStubMode } from '@/lib/db/mongo';
import { redactValue, safeLog } from '@/lib/security/redact';

const MAX_MEMORY_AUDIT_ENTRIES = 5000;

export const AuditOutcomeSchema = z.enum(['success', 'denied', 'error']);
export type AuditOutcome = z.infer<typeof AuditOutcomeSchema>;

export const AuditSourceSchema = z.enum(['api', 'agent_tool', 'migration', 'system']);
export type AuditSource = z.infer<typeof AuditSourceSchema>;

export const AuditLogEntrySchema = z.object({
  audit_id: z.string().min(1),
  company_id: z.string().min(1),
  recruiter_id: z.string().min(1),
  role: RoleSchema,
  action: z.string().min(1),
  entity_type: z.string().min(1),
  entity_id: z.string().nullable(),
  outcome: AuditOutcomeSchema,
  source: AuditSourceSchema,
  request_id: z.string().nullable(),
  metadata: z.record(z.unknown()),
  ts: z.string().min(1),
});
export type AuditLogEntry = z.infer<typeof AuditLogEntrySchema>;

export interface RecordAuditEventInput {
  ctx: RequestContext;
  action: string;
  entity_type: string;
  entity_id?: string | null;
  outcome: AuditOutcome;
  source: AuditSource;
  metadata?: Record<string, unknown>;
}

export interface ListAuditLogsFilters {
  entity_type?: string;
  entity_id?: string;
  action?: string;
  limit?: number;
  before?: string;
}

const memoryAuditLogs: AuditLogEntry[] = [];

registerMemoryTransactionParticipant('memoryAuditLogs', () =>
  captureMemoryValue(memoryAuditLogs),
);

function isStrictAuditEnabled(): boolean {
  const explicit = process.env.DOCFLOW_AUDIT_STRICT?.trim();
  if (explicit === '0') {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('DOCFLOW_AUDIT_STRICT=0 is forbidden when NODE_ENV=production.');
    }
    return false;
  }
  return true;
}

export async function recordAuditEvent(
  input: RecordAuditEventInput,
  options?: { session?: ClientSession; critical?: boolean },
): Promise<AuditLogEntry> {
  const redactedMeta = input.metadata
    ? (redactValue(input.metadata, { redactPii: true }) as Record<string, unknown>)
    : {};

  const entry: AuditLogEntry = AuditLogEntrySchema.parse({
    audit_id: randomUUID(),
    company_id: input.ctx.company_id,
    recruiter_id: input.ctx.recruiter_id,
    role: input.ctx.role,
    action: input.action,
    entity_type: input.entity_type,
    entity_id: input.entity_id ?? null,
    outcome: input.outcome,
    source: input.source,
    request_id: input.ctx.request_id ?? null,
    metadata: redactedMeta,
    ts: new Date().toISOString(),
  });

  if (isMemoryStubMode()) {
    memoryAuditLogs.push(entry);
    if (memoryAuditLogs.length > MAX_MEMORY_AUDIT_ENTRIES) {
      memoryAuditLogs.splice(0, memoryAuditLogs.length - MAX_MEMORY_AUDIT_ENTRIES);
    }
    return entry;
  }

  try {
    const db = await getMongoDb();
    await db
      .collection<AuditLogEntry>('audit_logs')
      .insertOne(entry, { session: options?.session });
  } catch (error) {
    const critical = options?.critical !== false;
    if (critical && isStrictAuditEnabled()) {
      throw error;
    }
    safeLog.error('audit_log_write_failed', {
      action: entry.action,
      entity_type: entry.entity_type,
      company_id: entry.company_id,
      error,
    });
  }

  return entry;
}

export async function listAuditLogs(
  ctx: RequestContext,
  filters?: ListAuditLogsFilters,
): Promise<AuditLogEntry[]> {
  assertRole(ctx, ['admin']);

  const limit = Math.min(200, Math.max(1, filters?.limit ?? 50));

  if (isMemoryStubMode()) {
    return memoryAuditLogs
      .filter((entry) => {
        if (entry.company_id !== ctx.company_id) return false;
        if (filters?.entity_type && entry.entity_type !== filters.entity_type) return false;
        if (filters?.entity_id && entry.entity_id !== filters.entity_id) return false;
        if (filters?.action && entry.action !== filters.action) return false;
        if (filters?.before && entry.ts >= filters.before) return false;
        return true;
      })
      .sort((a, b) => b.ts.localeCompare(a.ts))
      .slice(0, limit);
  }

  const query: Record<string, unknown> = { company_id: ctx.company_id };
  if (filters?.entity_type) query.entity_type = filters.entity_type;
  if (filters?.entity_id) query.entity_id = filters.entity_id;
  if (filters?.action) query.action = filters.action;
  if (filters?.before) query.ts = { $lt: filters.before };

  const db = await getMongoDb();
  const docs = await db
    .collection<AuditLogEntry>('audit_logs')
    .find(query, { projection: { _id: 0 } })
    .sort({ ts: -1 })
    .limit(limit)
    .toArray();

  return docs.map((doc) => AuditLogEntrySchema.parse(doc));
}

export function resetMemoryAuditLogs(): void {
  memoryAuditLogs.length = 0;
}
