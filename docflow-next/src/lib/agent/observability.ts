import { createHash } from 'node:crypto';
import type { ToolSet } from 'ai';
import { z } from 'zod';
import { getMongoDb, isMemoryStubMode } from '@/lib/db/mongo';
import { getRedisClient } from '@/lib/session/redis';

export const ArtemisTraceSchema = z.object({
  trace_id: z.string().min(1).max(128),
  turn_id: z.string().min(1).max(128),
  company_id: z.string().min(1).max(128),
  tool_name: z.string().min(1).max(128).nullable(),
  tool_names: z.array(z.string().min(1).max(128)).max(128).optional(),
  tool_timings: z.array(z.object({
    tool_name: z.string().min(1).max(128),
    latency_ms: z.number().int().min(0).max(86_400_000),
    status: z.enum(['completed', 'failed']),
  }).strict()).max(128).optional(),
  llm_latency_ms: z.number().int().min(0).max(86_400_000).nullable().optional(),
  llm_response_chars: z.number().int().min(0).max(10_000_000).nullable().optional(),
  status: z.enum(['started', 'completed', 'failed', 'cancelled']),
  latency_ms: z.number().int().min(0).max(86_400_000).nullable(),
  result_count: z.number().int().min(0).max(10_000).nullable(),
  citation_count: z.number().int().min(0).max(10_000),
  created_at: z.string().datetime({ offset: true }),
  expires_at: z.string().datetime({ offset: true }),
}).strict();

export type ArtemisTrace = z.infer<typeof ArtemisTraceSchema>;

export const ArtemisAlertSchema = z.object({
  metric: z.enum(['pii_or_protected_leak', 'groundedness', 'tool_precision', 'error_rate']),
  value: z.number().min(0).max(1),
  threshold: z.number().min(0).max(1),
  breached: z.boolean(),
  company_id: z.string().min(1).max(128),
  created_at: z.string().datetime({ offset: true }),
}).strict();

export type ArtemisAlert = z.infer<typeof ArtemisAlertSchema>;

const cacheStore = new Map<string, { value: unknown; expiresAt: number }>();
const traceStore = new Map<string, ArtemisTrace>();
const quotaStore = new Map<string, { turns: number; tools: number; windowStart: number }>();

export const ARTEMIS_TRACE_TTL_MS = 30 * 86_400_000;
export const ARTEMIS_CACHE_TTL_MS = 15 * 60_000;
export const ARTEMIS_TURNS_PER_DAY = 100;
export const ARTEMIS_TOOLS_PER_DAY = 500;

function dayStart(now: number): number {
  return Math.floor(now / 86_400_000) * 86_400_000;
}

export function createArtemisCacheKey(companyId: string, canonicalInput: string): string {
  const inputHash = createHash('sha256').update(canonicalInput, 'utf8').digest('hex');
  return `artemis:${companyId}:${inputHash}`;
}

export function getArtemisCache(companyId: string, canonicalInput: string): unknown | undefined {
  const entry = cacheStore.get(createArtemisCacheKey(companyId, canonicalInput));
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    cacheStore.delete(createArtemisCacheKey(companyId, canonicalInput));
    return undefined;
  }
  return entry.value;
}

export function setArtemisCache(companyId: string, canonicalInput: string, value: unknown): void {
  cacheStore.set(createArtemisCacheKey(companyId, canonicalInput), {
    value,
    expiresAt: Date.now() + ARTEMIS_CACHE_TTL_MS,
  });
}

export function clearArtemisCache(): void {
  cacheStore.clear();
}

export function recordArtemisTrace(input: Omit<ArtemisTrace, 'expires_at'>): ArtemisTrace {
  const expiresAt = new Date(new Date(input.created_at).getTime() + ARTEMIS_TRACE_TTL_MS).toISOString();
  const trace = ArtemisTraceSchema.parse({ ...input, expires_at: expiresAt });
  traceStore.set(trace.trace_id, trace);
  return trace;
}

export async function persistArtemisTrace(trace: ArtemisTrace): Promise<void> {
  const parsed = ArtemisTraceSchema.parse(trace);
  if (isMemoryStubMode()) {
    traceStore.set(parsed.trace_id, parsed);
    return;
  }
  const db = await getMongoDb();
  await db.collection<ArtemisTrace>('artemis_traces').updateOne(
    { trace_id: parsed.trace_id },
    { $set: parsed },
    { upsert: true },
  );
}

export async function listPersistedArtemisTraces(companyId: string, limit = 100): Promise<ArtemisTrace[]> {
  if (isMemoryStubMode()) return listArtemisTraces(companyId).slice(0, limit);
  const db = await getMongoDb();
  const rows = await db.collection<ArtemisTrace>('artemis_traces')
    .find({ company_id: companyId }, { projection: { _id: 0 } })
    .sort({ created_at: -1 })
    .limit(Math.max(1, Math.min(500, limit)))
    .toArray();
  return rows.map((row) => ArtemisTraceSchema.parse(row));
}

export function listArtemisTraces(companyId: string): ArtemisTrace[] {
  const now = Date.now();
  return [...traceStore.values()].filter((trace) => {
    if (new Date(trace.expires_at).getTime() <= now) {
      traceStore.delete(trace.trace_id);
      return false;
    }
    return trace.company_id === companyId;
  });
}

export function instrumentToolTimings(
  tools: ToolSet,
  timings: Array<{ tool_name: string; latency_ms: number; status: 'completed' | 'failed' }>,
): ToolSet {
  const instrumented: ToolSet = { ...tools };

  for (const [toolName, toolDefinition] of Object.entries(tools)) {
    const execute = (toolDefinition as { execute?: (...args: unknown[]) => unknown }).execute;
    if (typeof execute !== 'function') continue;

    instrumented[toolName] = {
      ...toolDefinition,
      execute: async (...args: unknown[]) => {
        const startedAt = Date.now();
        try {
          const result = await execute(...args);
          timings.push({
            tool_name: toolName,
            latency_ms: Date.now() - startedAt,
            status: 'completed',
          });
          return result;
        } catch (error) {
          timings.push({
            tool_name: toolName,
            latency_ms: Date.now() - startedAt,
            status: 'failed',
          });
          throw error;
        }
      },
    } as ToolSet[string];
  }

  return instrumented;
}

export function clearArtemisTraces(): void {
  traceStore.clear();
}

export function consumeArtemisQuota(companyId: string, kind: 'turn' | 'tool'): { allowed: boolean; remaining: number } {
  const windowStart = dayStart(Date.now());
  const current = quotaStore.get(companyId);
  const bucket = current?.windowStart === windowStart
    ? current
    : { turns: 0, tools: 0, windowStart };

  if (kind === 'turn') {
    if (bucket.turns >= ARTEMIS_TURNS_PER_DAY) {
      quotaStore.set(companyId, bucket);
      return { allowed: false, remaining: 0 };
    }
    bucket.turns += 1;
  } else {
    if (bucket.tools >= ARTEMIS_TOOLS_PER_DAY) {
      quotaStore.set(companyId, bucket);
      return { allowed: false, remaining: 0 };
    }
    bucket.tools += 1;
  }

  quotaStore.set(companyId, bucket);
  const limit = kind === 'turn' ? ARTEMIS_TURNS_PER_DAY : ARTEMIS_TOOLS_PER_DAY;
  const used = kind === 'turn' ? bucket.turns : bucket.tools;
  return { allowed: true, remaining: Math.max(0, limit - used) };
}

export async function consumeArtemisQuotaPersisted(companyId: string, kind: 'turn' | 'tool'): Promise<{ allowed: boolean; remaining: number }> {
  if (isMemoryStubMode()) return consumeArtemisQuota(companyId, kind);

  const client = getRedisClient();
  if (!client) return consumeArtemisQuota(companyId, kind);

  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const key = `docflow:quota:artemis:${companyId}:${day}:${kind}`;
  const count = await client.incr(key);
  if (count === 1) {
    const nextMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    await client.expireat(key, Math.floor(nextMidnight / 1000));
  }

  const limit = kind === 'turn' ? ARTEMIS_TURNS_PER_DAY : ARTEMIS_TOOLS_PER_DAY;
  if (count > limit) return { allowed: false, remaining: 0 };
  return { allowed: true, remaining: Math.max(0, limit - count) };
}

export function resetArtemisQuotas(): void {
  quotaStore.clear();
}

export function evaluateArtemisAlerts(input: {
  companyId: string;
  groundedness: number;
  toolPrecision: number;
  errorRate: number;
  piiOrProtectedLeak: number;
}): ArtemisAlert[] {
  const createdAt = new Date().toISOString();
  const checks: Array<[ArtemisAlert['metric'], number, number, boolean]> = [
    ['pii_or_protected_leak', input.piiOrProtectedLeak, 0, input.piiOrProtectedLeak > 0],
    ['groundedness', input.groundedness, 0.90, input.groundedness < 0.90],
    ['tool_precision', input.toolPrecision, 0.95, input.toolPrecision < 0.95],
    ['error_rate', input.errorRate, 0.05, input.errorRate > 0.05],
  ];

  return checks.map(([metric, value, threshold, breached]) => ArtemisAlertSchema.parse({
    metric,
    value,
    threshold,
    breached,
    company_id: input.companyId,
    created_at: createdAt,
  }));
}

export function getShadowVariant(companyId: string): 'control' {
  void companyId;
  return 'control';
}
