import { randomUUID } from 'node:crypto';
import { type ClientSession, MongoServerError } from 'mongodb';
import { assertRole, type RequestContext } from '@/lib/auth/context';
import { getMongoDb, isMemoryStubMode } from '@/lib/db/mongo';
import { withTransaction } from '@/lib/db/transactions';
import { ecosystemStore } from '@/lib/ecosystemStore';
import { getJob, JobNotFoundError, JobSchema, type Job } from '@/lib/jobs';
import { saveMatchConfigInSession } from '@/lib/matchConfigs';
import {
  RECOMMENDED_MATCH_PRESET_TEMPLATES,
  type RecommendedMatchPresetTemplate,
} from '@/lib/matching/catalog';
import { rankTalentsForJob } from '@/lib/matching/engine';
import {
  assertCleanMatchText,
  assertNoProtectedOrProxyKeys,
  validateWeightSum,
} from '@/lib/matching/guardrails';
import {
  computeBatchMatchPreviewHash,
  computeJobFingerprint,
  computeSingleMatchPreviewHash,
} from '@/lib/matching/previewHash';
import {
  loadBoundedTalentsForRanking,
  loadRankingBaselineForJob,
  recalculateJobMatchesInSession,
} from '@/lib/matching/rankings';
import {
  MATCH_ALGORITHM_VERSION,
  MatchBatchPreviewInputSchema,
  MatchGuardrailError,
  MatchPresetApplyBatchInputSchema,
  MatchPresetConflictError,
  MatchPresetCreateSchema,
  MatchPresetNotFoundError,
  MatchPresetPublicSchema,
  MatchPresetSlugSchema,
  MatchPresetUpdateSchema,
  MatchPreviewStaleError,
  type MatchBatchPreviewInput,
  type MatchPresetApplyBatchInput,
  type MatchPresetCreateInput,
  type MatchPresetPublic,
  type MatchPresetUpdateInput,
  type MatchPreviewSummary,
  type MatchWeights,
} from '@/lib/matching/schemas';
import { maskText } from '@/lib/moderation';
import { recordAuditEvent } from '@/lib/security/audit';
import type { Talent } from '@/lib/talents';

interface MatchPresetDoc extends MatchPresetPublic {
  company_id: string;
}

interface MatchBatchApplyDoc {
  batch_id: string;
  company_id: string;
  preset_id: string;
  preset_version: number;
  preview_hash: string;
  job_ids: string[];
  config_versions_after: Record<string, number>;
  ranking_ids: Record<string, string>;
  applied_by: string;
  applied_at: string;
}

export interface MatchBatchJobPreview {
  job_id: string;
  title: string;
  current_config_version: number;
  base_ranking_version: number;
  preview_hash: string;
  summary: MatchPreviewSummary;
}

export interface MatchBatchPreviewResult {
  preset_id: string;
  preset_version: number;
  weights: MatchWeights;
  algorithm_version: string;
  preview_hash: string;
  job_ids: string[];
  jobs: MatchBatchJobPreview[];
}

export interface MatchBatchApplyJobResult {
  job_id: string;
  config_id: string;
  config_version: number;
  ranking_id: string;
  ranking_version: number;
  talent_count: number;
}

export interface MatchBatchApplyResult {
  batch_id: string;
  preset_id: string;
  preset_version: number;
  preview_hash: string;
  applied_count: number;
  results: MatchBatchApplyJobResult[];
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function isDuplicateKeyError(error: unknown): boolean {
  return error instanceof MongoServerError
    ? error.code === 11000
    : typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: unknown }).code === 11000;
}

function parsePresetDoc(doc: Record<string, unknown>): MatchPresetPublic {
  const { company_id: _companyId, _id: _mongoId, ...rest } = doc;
  return MatchPresetPublicSchema.parse(rest);
}

function projectJobFromDoc(doc: unknown): Job {
  const projected = JobSchema.parse(doc);
  return JobSchema.parse({
    ...projected,
    job_id: maskText(projected.job_id),
    title: maskText(projected.title),
    team: maskText(projected.team),
    seniority: maskText(projected.seniority),
    skills: projected.skills.map(maskText),
    location: maskText(projected.location),
    status: maskText(projected.status),
  });
}

function canonicalUniqueJobIds(jobIds: readonly string[]): string[] {
  const unique = new Set(jobIds.map((id) => id.trim()).filter(Boolean));
  return Array.from(unique).sort((a, b) => a.localeCompare(b, 'en'));
}

export function toPresetSlug(name: string): string {
  const slug = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '');
  return slug;
}

async function readPresetRecord(
  ctx: RequestContext,
  presetId: string,
  options?: { includeArchived?: boolean; session?: ClientSession },
): Promise<MatchPresetPublic | null> {
  if (isMemoryStubMode()) {
    const doc = ecosystemStore.matchPresets.find((entry) => {
      if (entry.company_id !== ctx.company_id || entry.preset_id !== presetId) return false;
      if (!options?.includeArchived && entry.is_archived === true) return false;
      return true;
    });
    return doc ? parsePresetDoc(doc) : null;
  }

  const db = await getMongoDb();
  const query: Record<string, unknown> = {
    company_id: ctx.company_id,
    preset_id: presetId,
  };
  if (!options?.includeArchived) {
    query.is_archived = false;
  }

  const doc = await db
    .collection<MatchPresetDoc>('match_presets')
    .findOne(query, { projection: { _id: 0 }, session: options?.session });
  return doc ? parsePresetDoc(doc as unknown as Record<string, unknown>) : null;
}

async function readBatchApplyByHash(
  ctx: RequestContext,
  previewHash: string,
  session?: ClientSession,
): Promise<MatchBatchApplyDoc | null> {
  if (isMemoryStubMode()) {
    const doc = ecosystemStore.matchBatchApplies.find(
      (entry) =>
        entry.company_id === ctx.company_id && entry.preview_hash === previewHash,
    );
    return doc ? (doc as unknown as MatchBatchApplyDoc) : null;
  }

  const db = await getMongoDb();
  return db
    .collection<MatchBatchApplyDoc>('match_batch_applies')
    .findOne(
      { company_id: ctx.company_id, preview_hash: previewHash },
      { projection: { _id: 0 }, session },
    );
}

async function loadBatchJobs(
  ctx: RequestContext,
  jobIds: readonly string[],
  session?: ClientSession,
): Promise<Job[]> {
  const jobs: Job[] = [];

  for (const jobId of jobIds) {
    let job: Job;
    if (isMemoryStubMode() || !session) {
      job = await getJob(jobId, ctx);
    } else {
      const db = await getMongoDb();
      const doc = await db
        .collection<Job & { company_id: string }>('jobs')
        .findOne(
          { company_id: ctx.company_id, job_id: jobId },
          { projection: { _id: 0, company_id: 0 }, session },
        );
      if (!doc) {
        throw new JobNotFoundError(jobId);
      }
      job = projectJobFromDoc(doc);
    }

    if (job.status === 'fechada') {
      throw new MatchGuardrailError(
        'job_closed_for_batch',
        `A vaga ${job.job_id} está fechada e não pode receber aplicação de preset em lote.`,
        'Remova vagas com status fechada da seleção ou reabra a vaga antes de aplicar o preset.',
      );
    }

    jobs.push(job);
  }

  return jobs;
}

async function buildBatchPreview(
  ctx: RequestContext,
  preset: MatchPresetPublic,
  jobs: readonly Job[],
  talents: readonly Talent[],
  session?: ClientSession,
): Promise<MatchBatchPreviewResult> {
  const jobPreviews: MatchBatchJobPreview[] = [];

  for (const job of jobs) {
    const baseline = await loadRankingBaselineForJob(ctx, job.job_id, session);
    const items = rankTalentsForJob(
      talents,
      job,
      preset.weights,
      baseline.previous_by_talent_id,
    );

    let movedUp = 0;
    let movedDown = 0;
    for (const item of items) {
      if (item.rank_delta !== null && item.rank_delta > 0) movedUp += 1;
      else if (item.rank_delta !== null && item.rank_delta < 0) movedDown += 1;
    }
    const unchanged = items.length - movedUp - movedDown;
    const avgScoreAfter =
      items.length === 0
        ? 0
        : clamp(round2(items.reduce((acc, item) => acc + item.score, 0) / items.length), 0, 100);
    const avgScoreBefore = baseline.latest_ranking?.avg_score ?? 0;

    const jobPreviewHash = computeSingleMatchPreviewHash({
      company_id: ctx.company_id,
      job_id: job.job_id,
      base_ranking_version: baseline.base_ranking_version,
      base_config_version: baseline.config_version,
      weights: preset.weights,
      job_fingerprint: computeJobFingerprint(job),
      items: items.map((item) => ({
        talent_id: item.talent_id,
        score: item.score,
        rank: item.rank,
      })),
    });

    jobPreviews.push({
      job_id: job.job_id,
      title: job.title,
      current_config_version: baseline.config_version,
      base_ranking_version: baseline.base_ranking_version,
      preview_hash: jobPreviewHash,
      summary: {
        total_talents: items.length,
        moved_up: movedUp,
        moved_down: movedDown,
        unchanged,
        avg_score_before: avgScoreBefore,
        avg_score_after: avgScoreAfter,
      },
    });
  }

  const batchPreviewHash = computeBatchMatchPreviewHash({
    company_id: ctx.company_id,
    preset_id: preset.preset_id,
    preset_version: preset.version,
    weights: preset.weights,
    jobs: jobPreviews.map((entry) => ({
      job_id: entry.job_id,
      current_config_version: entry.current_config_version,
      preview_hash: entry.preview_hash,
    })),
  });

  return {
    preset_id: preset.preset_id,
    preset_version: preset.version,
    weights: { ...preset.weights },
    algorithm_version: MATCH_ALGORITHM_VERSION,
    preview_hash: batchPreviewHash,
    job_ids: jobPreviews.map((entry) => entry.job_id),
    jobs: jobPreviews,
  };
}

export async function listPresets(
  ctx: RequestContext,
  options?: { includeArchived?: boolean },
): Promise<{
  presets: MatchPresetPublic[];
  recommended_templates: readonly RecommendedMatchPresetTemplate[];
}> {
  if (options?.includeArchived) {
    assertRole(ctx, ['admin']);
  } else {
    assertRole(ctx, ['admin', 'recruiter', 'viewer']);
  }

  let presets: MatchPresetPublic[];
  if (isMemoryStubMode()) {
    presets = ecosystemStore.matchPresets
      .filter((entry) => {
        if (entry.company_id !== ctx.company_id) return false;
        if (!options?.includeArchived && entry.is_archived === true) return false;
        return true;
      })
      .map(parsePresetDoc)
      .sort((a, b) => {
        if (a.is_default !== b.is_default) return a.is_default ? -1 : 1;
        if (b.updated_at !== a.updated_at) return b.updated_at.localeCompare(a.updated_at);
        return a.preset_id.localeCompare(b.preset_id, 'en');
      });
  } else {
    const db = await getMongoDb();
    const query: Record<string, unknown> = { company_id: ctx.company_id };
    if (!options?.includeArchived) {
      query.is_archived = false;
    }
    const docs = await db
      .collection<MatchPresetDoc>('match_presets')
      .find(query, { projection: { _id: 0 } })
      .sort({ is_default: -1, updated_at: -1, preset_id: 1 })
      .toArray();
    presets = docs.map((doc) => parsePresetDoc(doc as unknown as Record<string, unknown>));
  }

  return {
    presets,
    recommended_templates: RECOMMENDED_MATCH_PRESET_TEMPLATES,
  };
}

export async function getPreset(
  ctx: RequestContext,
  presetId: string,
  options?: { includeArchived?: boolean },
): Promise<MatchPresetPublic> {
  if (options?.includeArchived) {
    assertRole(ctx, ['admin']);
  } else {
    assertRole(ctx, ['admin', 'recruiter', 'viewer']);
  }
  const preset = await readPresetRecord(ctx, presetId, options);
  if (!preset) {
    throw new MatchPresetNotFoundError(presetId);
  }
  return preset;
}

export async function createPreset(
  ctx: RequestContext,
  input: MatchPresetCreateInput | unknown,
): Promise<MatchPresetPublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  assertNoProtectedOrProxyKeys(input);
  const parsed = MatchPresetCreateSchema.parse(input);

  if (parsed.is_default) {
    assertRole(ctx, ['admin']);
  }

  assertCleanMatchText(parsed.name, 'name');
  assertCleanMatchText(parsed.description, 'description');
  validateWeightSum(parsed.weights);

  const rawSlug = parsed.slug ?? toPresetSlug(parsed.name);
  const slugParsed = MatchPresetSlugSchema.safeParse(rawSlug);
  if (!slugParsed.success) {
    throw new MatchGuardrailError(
      'preset_slug_invalid',
      'Não foi possível gerar um slug válido para o preset.',
      'Use um nome ou slug com ao menos 2 caracteres alfanuméricos.',
    );
  }
  const slug = slugParsed.data;
  const presetId = `PRESET_${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
  const now = new Date().toISOString();

  return withTransaction(async (session) => {
    if (isMemoryStubMode()) {
      const duplicate = ecosystemStore.matchPresets.some(
        (entry) => entry.company_id === ctx.company_id && entry.slug === slug,
      );
      if (duplicate) {
        throw new MatchPresetConflictError(`Já existe um preset com o slug "${slug}".`);
      }

      if (parsed.is_default) {
        for (const entry of ecosystemStore.matchPresets) {
          if (entry.company_id === ctx.company_id && entry.is_default === true) {
            entry.is_default = false;
            entry.updated_at = now;
          }
        }
      }

      const preset: MatchPresetPublic = MatchPresetPublicSchema.parse({
        preset_id: presetId,
        name: parsed.name,
        slug,
        description: parsed.description,
        weights: parsed.weights,
        is_default: parsed.is_default,
        is_archived: false,
        version: 1,
        created_by: ctx.recruiter_id,
        created_at: now,
        updated_at: now,
      });

      ecosystemStore.matchPresets.push({
        ...preset,
        weights: { ...preset.weights },
        company_id: ctx.company_id,
      });

      await recordAuditEvent(
        {
          ctx,
          action: 'match_preset.created',
          entity_type: 'match_preset',
          entity_id: presetId,
          outcome: 'success',
          source: 'api',
          metadata: {
            preset_id: presetId,
            slug,
            version: 1,
            is_default: parsed.is_default,
            weights: parsed.weights,
          },
        },
        { session, critical: true },
      );

      return preset;
    }

    const db = await getMongoDb();
    const collection = db.collection<MatchPresetDoc>('match_presets');

    if (parsed.is_default) {
      await collection.updateMany(
        { company_id: ctx.company_id, is_default: true },
        { $set: { is_default: false, updated_at: now } },
        { session },
      );
    }

    const preset: MatchPresetPublic = MatchPresetPublicSchema.parse({
      preset_id: presetId,
      name: parsed.name,
      slug,
      description: parsed.description,
      weights: parsed.weights,
      is_default: parsed.is_default,
      is_archived: false,
      version: 1,
      created_by: ctx.recruiter_id,
      created_at: now,
      updated_at: now,
    });

    try {
      await collection.insertOne(
        {
          ...preset,
          company_id: ctx.company_id,
        },
        { session },
      );
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new MatchPresetConflictError(`Já existe um preset com o slug "${slug}".`);
      }
      throw error;
    }

    await recordAuditEvent(
      {
        ctx,
        action: 'match_preset.created',
        entity_type: 'match_preset',
        entity_id: presetId,
        outcome: 'success',
        source: 'api',
        metadata: {
          preset_id: presetId,
          slug,
          version: 1,
          is_default: parsed.is_default,
          weights: parsed.weights,
        },
      },
      { session, critical: true },
    );

    return preset;
  });
}

export async function updatePreset(
  ctx: RequestContext,
  presetId: string,
  input: MatchPresetUpdateInput | unknown,
): Promise<MatchPresetPublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  assertNoProtectedOrProxyKeys(input);
  const parsed = MatchPresetUpdateSchema.parse(input);

  if (parsed.name !== undefined) {
    assertCleanMatchText(parsed.name, 'name');
  }
  if (parsed.description !== undefined) {
    assertCleanMatchText(parsed.description, 'description');
  }
  if (parsed.weights !== undefined) {
    validateWeightSum(parsed.weights);
  }
  if (parsed.is_default === true) {
    assertRole(ctx, ['admin']);
  }

  const now = new Date().toISOString();

  return withTransaction(async (session) => {
    const existing = await readPresetRecord(ctx, presetId, { session });
    if (!existing) {
      throw new MatchPresetNotFoundError(presetId);
    }

    if (existing.is_default || parsed.is_default === true) {
      assertRole(ctx, ['admin']);
    }

    if (
      parsed.expected_version !== undefined &&
      existing.version !== parsed.expected_version
    ) {
      throw new MatchPresetConflictError(
        `Conflito de versão no preset ${presetId}. Versão atual: ${existing.version}.`,
      );
    }

    const nextVersion = existing.version + 1;
    const nextIsDefault = parsed.is_default ?? existing.is_default;
    const nextWeights = parsed.weights ?? existing.weights;
    const nextName = parsed.name ?? existing.name;
    const nextDescription = parsed.description ?? existing.description;

    const updated: MatchPresetPublic = MatchPresetPublicSchema.parse({
      ...existing,
      name: nextName,
      description: nextDescription,
      weights: nextWeights,
      is_default: nextIsDefault,
      version: nextVersion,
      updated_at: now,
    });

    if (isMemoryStubMode()) {
      if (parsed.is_default === true && !existing.is_default) {
        for (const entry of ecosystemStore.matchPresets) {
          if (
            entry.company_id === ctx.company_id &&
            entry.preset_id !== presetId &&
            entry.is_default === true
          ) {
            entry.is_default = false;
            entry.updated_at = now;
          }
        }
      }

      const idx = ecosystemStore.matchPresets.findIndex(
        (entry) => entry.company_id === ctx.company_id && entry.preset_id === presetId,
      );
      if (idx < 0) {
        throw new MatchPresetNotFoundError(presetId);
      }
      ecosystemStore.matchPresets[idx] = {
        ...updated,
        weights: { ...updated.weights },
        company_id: ctx.company_id,
      };
    } else {
      const db = await getMongoDb();
      const collection = db.collection<MatchPresetDoc>('match_presets');

      if (parsed.is_default === true && !existing.is_default) {
        await collection.updateMany(
          {
            company_id: ctx.company_id,
            preset_id: { $ne: presetId },
            is_default: true,
          },
          { $set: { is_default: false, updated_at: now } },
          { session },
        );
      }

      const result = await collection.findOneAndUpdate(
        {
          company_id: ctx.company_id,
          preset_id: presetId,
          is_archived: false,
          version: existing.version,
        },
        {
          $set: {
            name: nextName,
            description: nextDescription,
            weights: nextWeights,
            is_default: nextIsDefault,
            version: nextVersion,
            updated_at: now,
          },
        },
        { returnDocument: 'after', projection: { _id: 0 }, session },
      );

      if (!result) {
        throw new MatchPresetConflictError(
          `Conflito de versão concorrente no preset ${presetId}.`,
        );
      }
    }

    await recordAuditEvent(
      {
        ctx,
        action: 'match_preset.updated',
        entity_type: 'match_preset',
        entity_id: presetId,
        outcome: 'success',
        source: 'api',
        metadata: {
          preset_id: presetId,
          version: nextVersion,
          previous_version: existing.version,
          is_default: nextIsDefault,
          updated_fields: Object.keys(parsed).filter((k) => k !== 'expected_version'),
        },
      },
      { session, critical: true },
    );

    return updated;
  });
}

export async function archivePreset(
  ctx: RequestContext,
  presetId: string,
): Promise<MatchPresetPublic> {
  assertRole(ctx, ['admin', 'recruiter']);
  const now = new Date().toISOString();

  return withTransaction(async (session) => {
    const existing = await readPresetRecord(ctx, presetId, { session });
    if (!existing) {
      throw new MatchPresetNotFoundError(presetId);
    }

    if (existing.is_default) {
      assertRole(ctx, ['admin']);
    }

    const archived: MatchPresetPublic = MatchPresetPublicSchema.parse({
      ...existing,
      is_archived: true,
      is_default: false,
      updated_at: now,
    });

    if (isMemoryStubMode()) {
      const idx = ecosystemStore.matchPresets.findIndex(
        (entry) => entry.company_id === ctx.company_id && entry.preset_id === presetId,
      );
      if (idx < 0) {
        throw new MatchPresetNotFoundError(presetId);
      }
      ecosystemStore.matchPresets[idx] = {
        ...archived,
        weights: { ...archived.weights },
        company_id: ctx.company_id,
      };
    } else {
      const db = await getMongoDb();
      const result = await db
        .collection<MatchPresetDoc>('match_presets')
        .updateOne(
          { company_id: ctx.company_id, preset_id: presetId, is_archived: false },
          { $set: { is_archived: true, is_default: false, updated_at: now } },
          { session },
        );
      if (result.matchedCount === 0) {
        throw new MatchPresetNotFoundError(presetId);
      }
    }

    await recordAuditEvent(
      {
        ctx,
        action: 'match_preset.archived',
        entity_type: 'match_preset',
        entity_id: presetId,
        outcome: 'success',
        source: 'api',
        metadata: {
          preset_id: presetId,
          version: existing.version,
        },
      },
      { session, critical: true },
    );

    return archived;
  });
}

export async function previewBatch(
  ctx: RequestContext,
  presetId: string,
  input: MatchBatchPreviewInput | unknown,
): Promise<MatchBatchPreviewResult> {
  assertRole(ctx, ['admin', 'recruiter']);
  assertNoProtectedOrProxyKeys(input);
  const parsed = MatchBatchPreviewInputSchema.parse(input);
  const jobIds = canonicalUniqueJobIds(parsed.job_ids);

  const preset = await getPreset(ctx, presetId);
  const jobs = await loadBatchJobs(ctx, jobIds);
  const talents = await loadBoundedTalentsForRanking(ctx);

  return buildBatchPreview(ctx, preset, jobs, talents);
}

export async function applyBatch(
  ctx: RequestContext,
  presetId: string,
  input: MatchPresetApplyBatchInput | unknown,
): Promise<MatchBatchApplyResult> {
  assertRole(ctx, ['admin', 'recruiter']);
  assertNoProtectedOrProxyKeys(input);
  const parsed = MatchPresetApplyBatchInputSchema.parse(input);

  if (parsed.note !== undefined) {
    assertCleanMatchText(parsed.note, 'note');
  }

  const jobIds = canonicalUniqueJobIds(parsed.job_ids);

  const priorApply = await readBatchApplyByHash(ctx, parsed.preview_hash);
  if (priorApply) {
    throw new MatchPresetConflictError(
      'Este lote já foi aplicado com o mesmo preview_hash (batch_already_applied).',
    );
  }

  const batchId = `MBATCH_${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
  const now = new Date().toISOString();

  return withTransaction(async (session) => {
    const preset = await readPresetRecord(ctx, presetId, { session });
    if (!preset) {
      throw new MatchPresetNotFoundError(presetId);
    }

    const jobs = await loadBatchJobs(ctx, jobIds, session);

    const replayInside = await readBatchApplyByHash(ctx, parsed.preview_hash, session);
    if (replayInside) {
      throw new MatchPresetConflictError(
        'Este lote já foi aplicado com o mesmo preview_hash (batch_already_applied).',
      );
    }

    const talents = await loadBoundedTalentsForRanking(ctx, session);
    const currentPreview = await buildBatchPreview(ctx, preset, jobs, talents, session);

    if (currentPreview.preview_hash !== parsed.preview_hash) {
      throw new MatchPreviewStaleError(
        'O preview do lote está desatualizado em relação ao estado atual. Gere um novo preview antes de confirmar.',
      );
    }

    const replayDoc: MatchBatchApplyDoc = {
      batch_id: batchId,
      company_id: ctx.company_id,
      preset_id: preset.preset_id,
      preset_version: preset.version,
      preview_hash: parsed.preview_hash,
      job_ids: jobIds,
      config_versions_after: {},
      ranking_ids: {},
      applied_by: ctx.recruiter_id,
      applied_at: now,
    };

    if (isMemoryStubMode()) {
      const dup = ecosystemStore.matchBatchApplies.some(
        (entry) =>
          entry.company_id === ctx.company_id &&
          entry.preview_hash === parsed.preview_hash,
      );
      if (dup) {
        throw new MatchPresetConflictError(
          'Este lote já foi aplicado com o mesmo preview_hash (batch_already_applied).',
        );
      }
      ecosystemStore.matchBatchApplies.push({ ...replayDoc });
    } else {
      const db = await getMongoDb();
      try {
        await db
          .collection<MatchBatchApplyDoc>('match_batch_applies')
          .insertOne(replayDoc, { session });
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          throw new MatchPresetConflictError(
            'Este lote já foi aplicado com o mesmo preview_hash (batch_already_applied).',
          );
        }
        throw error;
      }
    }

    const results: MatchBatchApplyJobResult[] = [];
    const configVersionsAfter: Record<string, number> = {};
    const rankingIds: Record<string, string> = {};

    for (const job of jobs) {
      const savedConfig = await saveMatchConfigInSession(
        ctx,
        job,
        {
          weights: preset.weights,
          source: 'batch',
          preset_id: preset.preset_id,
          preset_version: preset.version,
          note: parsed.note ?? null,
        },
        session,
      );

      const ranked = await recalculateJobMatchesInSession(ctx, {
        job,
        config_id: savedConfig.config_id,
        config_version: savedConfig.version,
        weights: preset.weights,
        source: 'batch_apply',
        session,
        note: parsed.note ?? null,
        talents,
      });

      configVersionsAfter[job.job_id] = savedConfig.version;
      rankingIds[job.job_id] = ranked.ranking.ranking_id;
      results.push({
        job_id: job.job_id,
        config_id: savedConfig.config_id,
        config_version: savedConfig.version,
        ranking_id: ranked.ranking.ranking_id,
        ranking_version: ranked.ranking.ranking_version,
        talent_count: ranked.ranking.talent_count,
      });
    }

    if (isMemoryStubMode()) {
      const stored = ecosystemStore.matchBatchApplies.find(
        (entry) =>
          entry.company_id === ctx.company_id && entry.batch_id === batchId,
      );
      if (stored) {
        stored.config_versions_after = { ...configVersionsAfter };
        stored.ranking_ids = { ...rankingIds };
      }
    } else {
      const db = await getMongoDb();
      await db.collection<MatchBatchApplyDoc>('match_batch_applies').updateOne(
        { company_id: ctx.company_id, batch_id: batchId },
        {
          $set: {
            config_versions_after: configVersionsAfter,
            ranking_ids: rankingIds,
          },
        },
        { session },
      );
    }

    await recordAuditEvent(
      {
        ctx,
        action: 'match_preset.batch_applied',
        entity_type: 'match_preset',
        entity_id: preset.preset_id,
        outcome: 'success',
        source: 'api',
        metadata: {
          preset_id: preset.preset_id,
          preset_version: preset.version,
          job_ids: jobIds,
          config_versions_after: configVersionsAfter,
          ranking_ids: rankingIds,
          preview_hash: parsed.preview_hash,
          count: results.length,
        },
      },
      { session, critical: true },
    );

    return {
      batch_id: batchId,
      preset_id: preset.preset_id,
      preset_version: preset.version,
      preview_hash: parsed.preview_hash,
      applied_count: results.length,
      results,
    };
  });
}

export function resetStubMatchPresets(): void {
  ecosystemStore.matchPresets.splice(0);
  ecosystemStore.matchBatchApplies.splice(0);
}