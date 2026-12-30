import { randomUUID } from 'node:crypto';
import { type ClientSession, MongoServerError } from 'mongodb';
import { z } from 'zod';
import { assertRole, type RequestContext } from '@/lib/auth/context';
import { getMongoDb, isMemoryStubMode } from '@/lib/db/mongo';
import { withTransaction } from '@/lib/db/transactions';
import { ecosystemStore } from '@/lib/ecosystemStore';
import { getJob, type Job } from '@/lib/jobs';
import { rankTalentsForJob } from '@/lib/matching/engine';
import {
  assertCleanMatchText,
  assertNoProtectedOrProxyKeys,
  computeWeightSum,
} from '@/lib/matching/guardrails';
import {
  computeJobFingerprint,
  computeSingleMatchPreviewHash,
} from '@/lib/matching/previewHash';
import {
  loadBoundedTalentsForRanking,
  loadRankingBaselineForJob,
  recalculateJobMatchesInSession,
} from '@/lib/matching/rankings';
import {
  DEFAULT_MATCH_WEIGHTS,
  MatchConfigSourceSchema,
  MatchGuardrailError,
  MatchPreviewStaleError,
  MatchWeightsSchema,
  type MatchConfigSource,
  type MatchRankingSource,
  type MatchWeights,
} from '@/lib/matching/schemas';
import { recordAuditEvent } from '@/lib/security/audit';

export { DEFAULT_MATCH_WEIGHTS, MatchWeightsSchema, type MatchWeights };

export const SaveMatchConfigInputSchema = MatchWeightsSchema.extend({
  expected_version: z.number().int().min(1).optional(),
  preset_id: z.string().min(1).max(64).optional(),
  preset_name: z.string().min(1).max(80).optional(),
  note: z.string().trim().max(400).optional(),
  recalculate: z.boolean().optional(),
  preview_hash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();
export type SaveMatchConfigInput = z.input<typeof SaveMatchConfigInputSchema>;

export const MatchConfigPublicSchema = z.object({
  config_id: z.string().min(1),
  job_id: z.string().min(1),
  version: z.number().int().min(1),
  weights: MatchWeightsSchema,
  is_active: z.boolean(),
  created_by: z.string().min(1),
  created_at: z.string().min(1),
  source: MatchConfigSourceSchema.default('manual'),
  preset_id: z.string().min(1).nullable().default(null),
  preset_version: z.number().int().min(1).nullable().default(null),
  note: z.string().nullable().default(null),
});
export type MatchConfigPublic = z.infer<typeof MatchConfigPublicSchema>;

export type SaveMatchConfigResult = MatchWeights & {
  version: number;
  ranking_id?: string;
  ranking_version?: number;
};

export interface SaveMatchConfigInSessionInput {
  weights: MatchWeights;
  expected_version?: number;
  source?: MatchConfigSource;
  preset_id?: string | null;
  preset_version?: number | null;
  note?: string | null;
}

export interface SaveMatchConfigInSessionResult {
  config_id: string;
  version: number;
  previous_version: number;
  weights: MatchWeights;
  source: MatchConfigSource;
}

export class MatchConfigValidationError extends Error {
  readonly statusCode = 422;

  constructor(
    message: string,
    public readonly sum?: number,
  ) {
    super(message);
    this.name = 'MatchConfigValidationError';
  }
}

export class MatchConfigConflictError extends Error {
  readonly statusCode = 409;

  constructor(message: string) {
    super(message);
    this.name = 'MatchConfigConflictError';
  }
}

interface MatchConfigDoc {
  config_id: string;
  company_id: string;
  job_id: string;
  version: number;
  weights: MatchWeights;
  active: boolean;
  created_by: string;
  created_at: string;
  source?: MatchConfigSource;
  preset_id?: string | null;
  preset_version?: number | null;
  note?: string | null;
}

const DEFAULT_HISTORY_LIMIT = 50;
const MAX_HISTORY_LIMIT = 100;

function isDuplicateKeyError(error: unknown): boolean {
  return error instanceof MongoServerError
    ? error.code === 11000
    : typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: unknown }).code === 11000;
}

function stubHistoryKey(companyId: string, jobId: string): string {
  return `${companyId}::${jobId}`;
}

function boundedHistoryLimit(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return DEFAULT_HISTORY_LIMIT;
  }
  return Math.min(MAX_HISTORY_LIMIT, Math.max(1, Math.trunc(value)));
}

function resolveRankingSource(configSource: MatchConfigSource): MatchRankingSource {
  if (configSource === 'batch') return 'batch_apply';
  if (configSource === 'preset') return 'preset_apply';
  return 'config_change';
}

async function recordGuardrailBlockedAudit(
  ctx: RequestContext,
  jobId: string,
  code: string,
  field: string,
): Promise<void> {
  await recordAuditEvent(
    {
      ctx,
      action: 'match_config.guardrail_blocked',
      entity_type: 'match_config',
      entity_id: jobId,
      outcome: 'denied',
      source: 'api',
      metadata: {
        job_id: jobId,
        code,
        field,
      },
    },
    { critical: true },
  );
}

async function validateStrictInputWithGuardrails(
  ctx: RequestContext,
  jobId: string,
  input: unknown,
): Promise<z.infer<typeof SaveMatchConfigInputSchema>> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new MatchConfigValidationError('Payload de configuração de match inválido.');
  }

  try {
    assertNoProtectedOrProxyKeys(input);
  } catch (error) {
    if (error instanceof MatchGuardrailError) {
      await recordGuardrailBlockedAudit(ctx, jobId, error.code, 'payload');
    }
    throw error;
  }

  const parsed = SaveMatchConfigInputSchema.safeParse(input);
  if (!parsed.success) {
    const unrecognized = parsed.error.issues.find((issue) => issue.code === 'unrecognized_keys');
    if (unrecognized && 'keys' in unrecognized) {
      throw new MatchConfigValidationError(
        `Campos não permitidos na configuração de match: ${unrecognized.keys.join(', ')}.`,
      );
    }
    throw new MatchConfigValidationError(
      'Cada peso deve ser um número inteiro entre 0 e 100.',
    );
  }

  if (parsed.data.note !== undefined) {
    try {
      assertCleanMatchText(parsed.data.note, 'note');
    } catch (error) {
      if (error instanceof MatchGuardrailError) {
        await recordGuardrailBlockedAudit(ctx, jobId, error.code, 'note');
      }
      throw error;
    }
  }

  if (parsed.data.preset_name !== undefined) {
    try {
      assertCleanMatchText(parsed.data.preset_name, 'preset_name');
    } catch (error) {
      if (error instanceof MatchGuardrailError) {
        await recordGuardrailBlockedAudit(ctx, jobId, error.code, 'preset_name');
      }
      throw error;
    }
  }

  return parsed.data;
}

function toPublicMatchConfig(doc: MatchConfigDoc): MatchConfigPublic {
  return MatchConfigPublicSchema.parse({
    config_id: doc.config_id,
    job_id: doc.job_id,
    version: doc.version,
    weights: MatchWeightsSchema.parse(doc.weights),
    is_active: doc.active,
    created_by: doc.created_by,
    created_at: doc.created_at,
    source: doc.source ?? 'manual',
    preset_id: doc.preset_id ?? null,
    preset_version: doc.preset_version ?? null,
    note: doc.note ?? null,
  });
}

export async function getActiveMatchConfig(
  ctx: RequestContext,
  jobId: string,
): Promise<MatchWeights & { version: number }> {
  await getJob(jobId, ctx);

  if (isMemoryStubMode()) {
    const history = ecosystemStore.matchConfigHistory.get(stubHistoryKey(ctx.company_id, jobId));
    const active = history?.find((entry) => entry.is_active) ?? history?.[0];
    if (!active) {
      return { ...DEFAULT_MATCH_WEIGHTS, version: 1 };
    }
    return { ...MatchWeightsSchema.parse(active.weights), version: active.version };
  }

  const db = await getMongoDb();
  const active = await db
    .collection<MatchConfigDoc>('match_configs')
    .findOne(
      { company_id: ctx.company_id, job_id: jobId, active: true },
      { projection: { _id: 0 }, sort: { version: -1 } },
    );

  if (!active) {
    return { ...DEFAULT_MATCH_WEIGHTS, version: 1 };
  }

  return { ...MatchWeightsSchema.parse(active.weights), version: active.version };
}

export async function listMatchConfigHistory(
  ctx: RequestContext,
  jobId: string,
  options?: { limit?: number; beforeVersion?: number },
): Promise<MatchConfigPublic[]> {
  await getJob(jobId, ctx);
  const limit = boundedHistoryLimit(options?.limit);

  if (isMemoryStubMode()) {
    const history = ecosystemStore.matchConfigHistory.get(stubHistoryKey(ctx.company_id, jobId)) ?? [];
    return [...history]
      .filter(
        (entry) =>
          options?.beforeVersion === undefined || entry.version < options.beforeVersion,
      )
      .sort((a, b) => b.version - a.version)
      .slice(0, limit)
      .map((entry) =>
        MatchConfigPublicSchema.parse({
          config_id: entry.config_id,
          job_id: entry.job_id,
          version: entry.version,
          weights: entry.weights,
          is_active: entry.is_active,
          created_by: entry.created_by,
          created_at: entry.created_at,
          source: entry.source ?? 'manual',
          preset_id: entry.preset_id ?? null,
          preset_version: entry.preset_version ?? null,
          note: entry.note ?? null,
        }),
      );
  }

  const db = await getMongoDb();
  const query: Record<string, unknown> = { company_id: ctx.company_id, job_id: jobId };
  if (options?.beforeVersion !== undefined) {
    query.version = { $lt: options.beforeVersion };
  }

  const docs = await db
    .collection<MatchConfigDoc>('match_configs')
    .find(query, { projection: { _id: 0 } })
    .sort({ version: -1 })
    .limit(limit)
    .toArray();

  return docs.map(toPublicMatchConfig);
}

export async function saveMatchConfigInSession(
  ctx: RequestContext,
  job: Job,
  input: SaveMatchConfigInSessionInput,
  session?: ClientSession,
): Promise<SaveMatchConfigInSessionResult> {
  const weights = MatchWeightsSchema.parse(input.weights);
  const sum = computeWeightSum(weights);
  if (sum !== 100) {
    throw new MatchConfigValidationError(
      `A soma dos pesos deve ser 100%. Diferença atual: ${sum - 100} pontos.`,
      sum,
    );
  }

  const source: MatchConfigSource =
    input.source ?? (input.preset_id ? 'preset' : 'manual');
  const presetId = input.preset_id ?? null;
  const presetVersion = input.preset_version ?? null;
  const note = input.note ?? null;
  const now = new Date().toISOString();
  const configId = `MCFG_${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;

  if (isMemoryStubMode()) {
    const key = stubHistoryKey(ctx.company_id, job.job_id);
    const history = ecosystemStore.matchConfigHistory.get(key) ?? [];
    const hasPersistedDocs = history.length > 0;
    const latest = history.reduce<(typeof history)[number] | undefined>(
      (best, item) => (!best || item.version > best.version ? item : best),
      undefined,
    );
    const previousVersion = latest?.version ?? 1;

    if (input.expected_version !== undefined && previousVersion !== input.expected_version) {
      throw new MatchConfigConflictError(
        `Conflito de versão na configuração de match para ${job.job_id}. Versão atual: ${previousVersion}.`,
      );
    }

    const nextVersion = previousVersion + 1;
    for (const entry of history) {
      entry.is_active = false;
    }

    // Materialize v1 baseline before v2 so the original default weights remain auditable forever.
    if (!hasPersistedDocs) {
      const baselineId = `MCFG_${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
      history.unshift({
        config_id: baselineId,
        company_id: ctx.company_id,
        job_id: job.job_id,
        version: 1,
        weights: { ...DEFAULT_MATCH_WEIGHTS },
        is_active: false,
        created_by: ctx.recruiter_id,
        created_at: now,
        source: 'baseline',
        preset_id: null,
        preset_version: null,
        note: 'Baseline inicial',
      });
    }

    history.unshift({
      config_id: configId,
      company_id: ctx.company_id,
      job_id: job.job_id,
      version: nextVersion,
      weights: { ...weights },
      is_active: true,
      created_by: ctx.recruiter_id,
      created_at: now,
      source,
      preset_id: presetId,
      preset_version: presetVersion,
      note,
    });
    ecosystemStore.matchConfigHistory.set(key, history);

    await recordAuditEvent(
      {
        ctx,
        action: 'match_config.updated',
        entity_type: 'match_config',
        entity_id: `${job.job_id}:v${nextVersion}`,
        outcome: 'success',
        source: 'api',
        metadata: {
          job_id: job.job_id,
          version: nextVersion,
          previous_version: previousVersion,
          source,
          preset_id: presetId,
          preset_version: presetVersion,
          weights,
        },
      },
      { session, critical: true },
    );

    return {
      config_id: configId,
      version: nextVersion,
      previous_version: previousVersion,
      weights,
      source,
    };
  }

  const db = await getMongoDb();
  const collection = db.collection<MatchConfigDoc>('match_configs');

  const latest = await collection.findOne(
    { company_id: ctx.company_id, job_id: job.job_id },
    { projection: { _id: 0 }, sort: { version: -1 }, session },
  );
  const previousVersion = latest?.version ?? 1;

  if (input.expected_version !== undefined && previousVersion !== input.expected_version) {
    throw new MatchConfigConflictError(
      `Conflito de versão na configuração de match para ${job.job_id}. Versão atual: ${previousVersion}.`,
    );
  }

  const nextVersion = previousVersion + 1;

  await collection.updateMany(
    { company_id: ctx.company_id, job_id: job.job_id, active: true },
    { $set: { active: false } },
    { session },
  );

  // Materialize v1 baseline before v2 so the original default weights remain auditable forever.
  if (!latest) {
    const baselineDoc: MatchConfigDoc = {
      config_id: `MCFG_${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`,
      company_id: ctx.company_id,
      job_id: job.job_id,
      version: 1,
      weights: { ...DEFAULT_MATCH_WEIGHTS },
      active: false,
      created_by: ctx.recruiter_id,
      created_at: now,
      source: 'baseline',
      preset_id: null,
      preset_version: null,
      note: 'Baseline inicial',
    };
    try {
      await collection.insertOne(baselineDoc, { session });
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new MatchConfigConflictError(
          `Conflito de versão concorrente na configuração de match para ${job.job_id}.`,
        );
      }
      throw error;
    }
  }

  const doc: MatchConfigDoc = {
    config_id: configId,
    company_id: ctx.company_id,
    job_id: job.job_id,
    version: nextVersion,
    weights,
    active: true,
    created_by: ctx.recruiter_id,
    created_at: now,
    source,
    preset_id: presetId,
    preset_version: presetVersion,
    note,
  };

  try {
    await collection.insertOne(doc, { session });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new MatchConfigConflictError(
        `Conflito de versão concorrente na configuração de match para ${job.job_id}.`,
      );
    }
    throw error;
  }

  await recordAuditEvent(
    {
      ctx,
      action: 'match_config.updated',
      entity_type: 'match_config',
      entity_id: `${job.job_id}:v${nextVersion}`,
      outcome: 'success',
      source: 'api',
      metadata: {
        job_id: job.job_id,
        version: nextVersion,
        previous_version: previousVersion,
        source,
        preset_id: presetId,
        preset_version: presetVersion,
        weights,
      },
    },
    { session, critical: true },
  );

  return {
    config_id: configId,
    version: nextVersion,
    previous_version: previousVersion,
    weights,
    source,
  };
}

async function resolvePresetVersion(
  ctx: RequestContext,
  presetId: string,
  session?: ClientSession,
): Promise<number | null> {
  if (isMemoryStubMode()) {
    const found = ecosystemStore.matchPresets.find(
      (entry) =>
        entry.company_id === ctx.company_id &&
        entry.preset_id === presetId &&
        entry.is_archived !== true,
    );
    return found &&
      typeof found.version === 'number' &&
      Number.isInteger(found.version) &&
      found.version >= 1
      ? found.version
      : null;
  }

  const db = await getMongoDb();
  const found = await db
    .collection<{ company_id: string; preset_id: string; version: number; is_archived?: boolean }>(
      'match_presets',
    )
    .findOne(
      { company_id: ctx.company_id, preset_id: presetId, is_archived: false },
      { projection: { _id: 0, version: 1 }, session },
    );
  return found && Number.isInteger(found.version) && found.version >= 1
    ? found.version
    : null;
}

export async function saveMatchConfig(
  ctx: RequestContext,
  jobId: string,
  input: unknown,
): Promise<SaveMatchConfigResult> {
  assertRole(ctx, ['admin', 'recruiter']);

  const parsed = await validateStrictInputWithGuardrails(ctx, jobId, input);
  const weights: MatchWeights = {
    technical_skills: parsed.technical_skills,
    related_experience: parsed.related_experience,
    seniority: parsed.seniority,
    location_availability: parsed.location_availability,
    job_context: parsed.job_context,
  };

  const sum = computeWeightSum(weights);
  if (sum !== 100) {
    throw new MatchConfigValidationError(
      `A soma dos pesos deve ser 100%. Diferença atual: ${sum - 100} pontos.`,
      sum,
    );
  }

  const job = await getJob(jobId, ctx);
  const source: MatchConfigSource = parsed.preset_id ? 'preset' : 'manual';

  return withTransaction(async (session) => {
    let talentsForPreviewOrRank: Awaited<ReturnType<typeof loadBoundedTalentsForRanking>> | undefined;

    if (parsed.preview_hash !== undefined) {
      const baseline = await loadRankingBaselineForJob(ctx, job.job_id, session);
      talentsForPreviewOrRank = await loadBoundedTalentsForRanking(ctx, session);
      const previewItems = rankTalentsForJob(
        talentsForPreviewOrRank,
        job,
        weights,
        baseline.previous_by_talent_id,
      );
      const expectedHash = computeSingleMatchPreviewHash({
        company_id: ctx.company_id,
        job_id: job.job_id,
        base_ranking_version: baseline.base_ranking_version,
        base_config_version: baseline.config_version,
        weights,
        job_fingerprint: computeJobFingerprint(job),
        items: previewItems.map((item) => ({
          talent_id: item.talent_id,
          score: item.score,
          rank: item.rank,
        })),
      });
      if (expectedHash !== parsed.preview_hash) {
        throw new MatchPreviewStaleError(
          'O preview da configuração de match está desatualizado. Gere um novo preview antes de salvar.',
        );
      }
    }

    const presetVersion = parsed.preset_id
      ? await resolvePresetVersion(ctx, parsed.preset_id, session)
      : null;

    const saved = await saveMatchConfigInSession(
      ctx,
      job,
      {
        weights,
        expected_version: parsed.expected_version,
        source,
        preset_id: parsed.preset_id ?? null,
        preset_version: presetVersion,
        note: parsed.note ?? null,
      },
      session,
    );

    if (parsed.recalculate === true) {
      const ranked = await recalculateJobMatchesInSession(ctx, {
        job,
        config_id: saved.config_id,
        config_version: saved.version,
        weights,
        source: resolveRankingSource(saved.source),
        session,
        note: parsed.note ?? null,
        talents: talentsForPreviewOrRank,
      });
      return {
        ...weights,
        version: saved.version,
        ranking_id: ranked.ranking.ranking_id,
        ranking_version: ranked.ranking.ranking_version,
      };
    }

    return { ...weights, version: saved.version };
  });
}
