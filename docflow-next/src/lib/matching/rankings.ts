import { randomUUID } from 'node:crypto';
import { type ClientSession, MongoServerError } from 'mongodb';
import { assertRole, type RequestContext } from '@/lib/auth/context';
import { getMongoDb, isMemoryStubMode } from '@/lib/db/mongo';
import { withTransaction } from '@/lib/db/transactions';
import { ecosystemStore } from '@/lib/ecosystemStore';
import { getJob, type Job } from '@/lib/jobs';
import { rankTalentsForJob, type PreviousRankingSnapshot } from '@/lib/matching/engine';
import {
  assertCleanMatchText,
  assertNoProtectedOrProxyKeys,
  validateWeightSum,
} from '@/lib/matching/guardrails';
import {
  computeJobFingerprint,
  computeSingleMatchPreviewHash,
} from '@/lib/matching/previewHash';
import {
  DEFAULT_MATCH_WEIGHTS,
  getConfiguredMaxSyncTalents,
  MATCH_ALGORITHM_VERSION,
  MatchPoolLimitError,
  MatchPreviewDiffSchema,
  MatchPreviewInputSchema,
  MatchRankingHeaderSchema,
  MatchRankingItemSchema,
  MatchRankingNotFoundError,
  MatchWeightsSchema,
  type MatchConfigSource,
  type MatchPreviewDiff,
  type MatchPreviewInput,
  type MatchRankingHeader,
  type MatchRankingItem,
  type MatchRankingSource,
  type MatchWeights,
} from '@/lib/matching/schemas';
import { maskText } from '@/lib/moderation';
import { recordAuditEvent } from '@/lib/security/audit';
import {
  findAllInactiveTalentIds,
  getTalent,
  searchTalents,
  TalentSchema,
  type Talent,
} from '@/lib/talents';

const INSERT_CHUNK_SIZE = 500;
const DEFAULT_HISTORY_LIMIT = 50;
const MAX_HISTORY_LIMIT = 100;
const DEFAULT_ITEMS_LIMIT = 50;
const MAX_ITEMS_LIMIT = 100;

interface MatchRankingHeaderDoc extends MatchRankingHeader {
  company_id: string;
}

interface MatchRankingItemDoc extends MatchRankingItem {
  company_id: string;
  ranking_id: string;
  job_id: string;
  ranking_version: number;
}

interface MatchConfigRecord {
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

export interface RankingBaseline {
  config_id: string | null;
  config_version: number;
  active_weights: MatchWeights;
  latest_ranking: MatchRankingHeader | null;
  base_ranking_version: number;
  previous_by_talent_id: Map<string, PreviousRankingSnapshot>;
}

export interface RankingDiffItem {
  talent_id: string;
  display_name: string;
  from_rank: number | null;
  to_rank: number | null;
  rank_delta: number | null;
  from_score: number | null;
  to_score: number | null;
  score_delta: number | null;
}

export interface RankingVersionDiff {
  from_version: number;
  to_version: number;
  moved_up: number;
  moved_down: number;
  unchanged: number;
  avg_score_before: number;
  avg_score_after: number;
  items: RankingDiffItem[];
}

export interface RecalculateJobMatchesInSessionInput {
  job: Job;
  config_id: string;
  config_version: number;
  weights: MatchWeights;
  source: MatchRankingSource;
  session?: ClientSession;
  note?: string | null;
  talents?: readonly Talent[];
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function stubConfigKey(companyId: string, jobId: string): string {
  return `${companyId}::${jobId}`;
}

function isDuplicateKeyError(error: unknown): boolean {
  return error instanceof MongoServerError
    ? error.code === 11000
    : typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: unknown }).code === 11000;
}

function parseHeaderDoc(doc: Record<string, unknown>): MatchRankingHeader {
  const { company_id: _companyId, _id: _mongoId, ...rest } = doc;
  return MatchRankingHeaderSchema.parse(rest);
}

function parseItemDoc(doc: Record<string, unknown>): MatchRankingItem {
  const {
    company_id: _companyId,
    ranking_id: _rankingId,
    job_id: _jobId,
    ranking_version: _rankingVersion,
    _id: _mongoId,
    ...rest
  } = doc;
  return MatchRankingItemSchema.parse(rest);
}

function projectTalentFromDoc(doc: unknown): Talent {
  const projected = TalentSchema.parse(doc);
  return TalentSchema.parse({
    ...projected,
    talent_id: maskText(projected.talent_id),
    display_name: maskText(projected.display_name),
    role: maskText(projected.role),
    seniority: maskText(projected.seniority),
    skills: projected.skills.map(maskText),
    domains: projected.domains.map(maskText),
    summary: maskText(projected.summary),
    availability: maskText(projected.availability),
    location: maskText(projected.location),
  });
}

function cloneHeader(header: MatchRankingHeader): MatchRankingHeader {
  return {
    ...header,
    weights: { ...header.weights },
  };
}

function cloneItem(item: MatchRankingItem): MatchRankingItem {
  return {
    ...item,
    factors: item.factors.map((factor) => ({
      ...factor,
      matched_items: [...factor.matched_items],
      missing_items: [...factor.missing_items],
    })),
    gaps: {
      missing_skills: [...item.gaps.missing_skills],
      seniority_gap: item.gaps.seniority_gap ? { ...item.gaps.seniority_gap } : null,
      location_mismatch: item.gaps.location_mismatch,
      data_gaps: [...item.gaps.data_gaps],
    },
    confidence: {
      ...item.confidence,
      present_signals: [...item.confidence.present_signals],
      missing_signals: [...item.confidence.missing_signals],
    },
  };
}

function boundedLimit(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(1, Math.trunc(value)));
}

async function readActiveConfigRecord(
  ctx: RequestContext,
  jobId: string,
  session?: ClientSession,
): Promise<{ config_id: string; version: number; weights: MatchWeights } | null> {
  if (isMemoryStubMode()) {
    const history = ecosystemStore.matchConfigHistory.get(stubConfigKey(ctx.company_id, jobId));
    if (!history || history.length === 0) {
      return null;
    }
    const active =
      history.find((entry) => entry.is_active) ??
      history.reduce((best, entry) => (entry.version > best.version ? entry : best), history[0]!);
    return {
      config_id: active.config_id,
      version: active.version,
      weights: MatchWeightsSchema.parse(active.weights),
    };
  }

  const db = await getMongoDb();
  const collection = db.collection<MatchConfigRecord>('match_configs');
  const active = await collection.findOne(
    { company_id: ctx.company_id, job_id: jobId, active: true },
    { projection: { _id: 0 }, sort: { version: -1 }, session },
  );
  if (active) {
    return {
      config_id: active.config_id,
      version: active.version,
      weights: MatchWeightsSchema.parse(active.weights),
    };
  }

  const latest = await collection.findOne(
    { company_id: ctx.company_id, job_id: jobId },
    { projection: { _id: 0 }, sort: { version: -1 }, session },
  );
  if (!latest) {
    return null;
  }
  return {
    config_id: latest.config_id,
    version: latest.version,
    weights: MatchWeightsSchema.parse(latest.weights),
  };
}

async function ensureBaselineConfigInSession(
  ctx: RequestContext,
  jobId: string,
  session?: ClientSession,
): Promise<{ config_id: string; version: number; weights: MatchWeights }> {
  const existing = await readActiveConfigRecord(ctx, jobId, session);
  if (existing) {
    return existing;
  }

  const configId = `MCFG_${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
  const now = new Date().toISOString();
  const weights: MatchWeights = { ...DEFAULT_MATCH_WEIGHTS };

  if (isMemoryStubMode()) {
    const key = stubConfigKey(ctx.company_id, jobId);
    const history = ecosystemStore.matchConfigHistory.get(key) ?? [];
    history.unshift({
      config_id: configId,
      company_id: ctx.company_id,
      job_id: jobId,
      version: 1,
      weights,
      is_active: true,
      created_by: ctx.recruiter_id,
      created_at: now,
      source: 'baseline',
      preset_id: null,
      preset_version: null,
      note: 'Baseline inicial',
    });
    ecosystemStore.matchConfigHistory.set(key, history);
    return { config_id: configId, version: 1, weights };
  }

  const db = await getMongoDb();
  const doc: MatchConfigRecord = {
    config_id: configId,
    company_id: ctx.company_id,
    job_id: jobId,
    version: 1,
    weights,
    active: true,
    created_by: ctx.recruiter_id,
    created_at: now,
    source: 'baseline',
    preset_id: null,
    preset_version: null,
    note: 'Baseline inicial',
  };
  try {
    await db.collection<MatchConfigRecord>('match_configs').insertOne(doc, { session });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      const winner = await readActiveConfigRecord(ctx, jobId, session);
      if (winner) {
        return winner;
      }
    }
    throw error;
  }
  return { config_id: configId, version: 1, weights };
}

async function readRankingHeader(
  ctx: RequestContext,
  jobId: string,
  rankingVersion?: number,
  session?: ClientSession,
): Promise<MatchRankingHeader | null> {
  if (isMemoryStubMode()) {
    const matches = ecosystemStore.matchRankings
      .filter((doc) => {
        if (doc.company_id !== ctx.company_id || doc.job_id !== jobId) return false;
        if (rankingVersion !== undefined && doc.ranking_version !== rankingVersion) return false;
        return true;
      })
      .sort((a, b) => Number(b.ranking_version) - Number(a.ranking_version));
    return matches[0] ? parseHeaderDoc(matches[0]) : null;
  }

  const db = await getMongoDb();
  const query: Record<string, unknown> = { company_id: ctx.company_id, job_id: jobId };
  if (rankingVersion !== undefined) {
    query.ranking_version = rankingVersion;
  }
  const doc = await db
    .collection<MatchRankingHeaderDoc>('match_rankings')
    .findOne(query, { projection: { _id: 0 }, sort: { ranking_version: -1 }, session });
  return doc ? parseHeaderDoc(doc as unknown as Record<string, unknown>) : null;
}

async function readRankingItems(
  ctx: RequestContext,
  rankingId: string,
  options?: { limit?: number; session?: ClientSession },
): Promise<MatchRankingItem[]> {
  if (isMemoryStubMode()) {
    const rows = ecosystemStore.matchRankingItems
      .filter((doc) => doc.company_id === ctx.company_id && doc.ranking_id === rankingId)
      .sort((a, b) => Number(a.rank) - Number(b.rank));
    const sliced = options?.limit !== undefined ? rows.slice(0, options.limit) : rows;
    return sliced.map(parseItemDoc);
  }

  const db = await getMongoDb();
  const cursor = db
    .collection<MatchRankingItemDoc>('match_ranking_items')
    .find(
      { company_id: ctx.company_id, ranking_id: rankingId },
      { projection: { _id: 0 }, session: options?.session },
    )
    .sort({ rank: 1 });
  if (options?.limit !== undefined) {
    cursor.limit(options.limit);
  }
  const docs = await cursor.toArray();
  return docs.map((doc) => parseItemDoc(doc as unknown as Record<string, unknown>));
}

export async function loadBoundedTalentsForRanking(
  ctx: RequestContext,
  session?: ClientSession,
): Promise<Talent[]> {
  const max = getConfiguredMaxSyncTalents();

  if (isMemoryStubMode()) {
    const talents = await searchTalents({}, ctx);
    if (talents.length > max) {
      throw new MatchPoolLimitError(talents.length, max);
    }
    return talents;
  }

  const db = await getMongoDb();
  const inactiveTalentIds = await findAllInactiveTalentIds(ctx, session);
  const collection = db.collection<Talent & { company_id: string }>('talents');
  const query: Record<string, unknown> = { company_id: ctx.company_id };
  if (inactiveTalentIds.size > 0) {
    query.talent_id = { $nin: [...inactiveTalentIds] };
  }

  const count = await collection.countDocuments(query, { session });
  if (count > max) {
    throw new MatchPoolLimitError(count, max);
  }

  const docs = await collection
    .find(query, { projection: { _id: 0, company_id: 0 }, session })
    .sort({ talent_id: 1 })
    .limit(max + 1)
    .toArray();

  if (docs.length > max) {
    throw new MatchPoolLimitError(docs.length, max);
  }

  return docs.map(projectTalentFromDoc);
}

export async function loadRankingBaselineForJob(
  ctx: RequestContext,
  jobId: string,
  session?: ClientSession,
): Promise<RankingBaseline> {
  const [activeConfig, latestRanking] = await Promise.all([
    readActiveConfigRecord(ctx, jobId, session),
    readRankingHeader(ctx, jobId, undefined, session),
  ]);

  const previousByTalentId = new Map<string, PreviousRankingSnapshot>();
  if (latestRanking) {
    const previousItems = await readRankingItems(ctx, latestRanking.ranking_id, { session });
    for (const item of previousItems) {
      previousByTalentId.set(item.talent_id, { rank: item.rank, score: item.score });
    }
  }

  return {
    config_id: activeConfig?.config_id ?? null,
    config_version: activeConfig?.version ?? 1,
    active_weights: activeConfig?.weights ?? { ...DEFAULT_MATCH_WEIGHTS },
    latest_ranking: latestRanking,
    base_ranking_version: latestRanking?.ranking_version ?? 0,
    previous_by_talent_id: previousByTalentId,
  };
}

export async function recalculateJobMatchesInSession(
  ctx: RequestContext,
  input: RecalculateJobMatchesInSessionInput,
): Promise<{ ranking: MatchRankingHeader; items: MatchRankingItem[] }> {
  const weights = MatchWeightsSchema.parse(input.weights);
  validateWeightSum(weights);

  const previousHeader = await readRankingHeader(ctx, input.job.job_id, undefined, input.session);
  const previousByTalentId = new Map<string, PreviousRankingSnapshot>();
  if (previousHeader) {
    const prevItems = await readRankingItems(ctx, previousHeader.ranking_id, {
      session: input.session,
    });
    for (const item of prevItems) {
      previousByTalentId.set(item.talent_id, { rank: item.rank, score: item.score });
    }
  }

  const talents = input.talents ?? (await loadBoundedTalentsForRanking(ctx, input.session));
  const items = rankTalentsForJob(talents, input.job, weights, previousByTalentId);

  const avgScore =
    items.length === 0
      ? 0
      : clamp(round2(items.reduce((acc, item) => acc + item.score, 0) / items.length), 0, 100);
  const avgConfidence =
    items.length === 0
      ? 0
      : clamp(
          round2(items.reduce((acc, item) => acc + item.confidence.score, 0) / items.length),
          0,
          1,
        );

  const rankingId = `MRNK_${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
  const rankingVersion = (previousHeader?.ranking_version ?? 0) + 1;
  const nowIso = new Date().toISOString();

  const header: MatchRankingHeader = MatchRankingHeaderSchema.parse({
    ranking_id: rankingId,
    job_id: input.job.job_id,
    ranking_version: rankingVersion,
    config_id: input.config_id,
    config_version: input.config_version,
    weights,
    algorithm_version: MATCH_ALGORITHM_VERSION,
    source: input.source,
    previous_ranking_id: previousHeader?.ranking_id ?? null,
    talent_count: items.length,
    avg_score: avgScore,
    avg_confidence: avgConfidence,
    applied_by: ctx.recruiter_id,
    applied_at: nowIso,
  });

  if (isMemoryStubMode()) {
    ecosystemStore.matchRankings.push({
      ...cloneHeader(header),
      company_id: ctx.company_id,
    });
    for (const item of items) {
      ecosystemStore.matchRankingItems.push({
        ...cloneItem(item),
        company_id: ctx.company_id,
        ranking_id: rankingId,
        job_id: input.job.job_id,
        ranking_version: rankingVersion,
      });
    }
  } else {
    const db = await getMongoDb();
    await db.collection<MatchRankingHeaderDoc>('match_rankings').insertOne(
      {
        ...header,
        company_id: ctx.company_id,
      },
      { session: input.session },
    );

    if (items.length > 0) {
      const itemsCollection = db.collection<MatchRankingItemDoc>('match_ranking_items');
      for (let i = 0; i < items.length; i += INSERT_CHUNK_SIZE) {
        const chunk: MatchRankingItemDoc[] = items
          .slice(i, i + INSERT_CHUNK_SIZE)
          .map((item) => ({
            ...item,
            company_id: ctx.company_id,
            ranking_id: rankingId,
            job_id: input.job.job_id,
            ranking_version: rankingVersion,
          }));
        await itemsCollection.insertMany(chunk, { session: input.session });
      }
    }
  }

  await recordAuditEvent(
    {
      ctx,
      action: 'match_ranking.recalculated',
      entity_type: 'match_ranking',
      entity_id: rankingId,
      outcome: 'success',
      source: 'api',
      metadata: {
        job_id: input.job.job_id,
        ranking_id: rankingId,
        ranking_version: rankingVersion,
        previous_ranking_id: header.previous_ranking_id,
        source: input.source,
        config_version: input.config_version,
        talent_count: items.length,
      },
    },
    { session: input.session, critical: true },
  );

  return { ranking: header, items };
}

export async function recalculateJobMatches(
  ctx: RequestContext,
  jobId: string,
  options?: { note?: string },
): Promise<{ ranking: MatchRankingHeader; items: MatchRankingItem[] }> {
  assertRole(ctx, ['admin', 'recruiter']);
  if (options?.note !== undefined) {
    assertCleanMatchText(options.note, 'note');
  }

  const job = await getJob(jobId, ctx);

  return withTransaction(async (session) => {
    const activeConfig = await ensureBaselineConfigInSession(ctx, job.job_id, session);
    return recalculateJobMatchesInSession(ctx, {
      job,
      config_id: activeConfig.config_id,
      config_version: activeConfig.version,
      weights: activeConfig.weights,
      source: 'recalculate',
      session,
      note: options?.note ?? null,
    });
  });
}

export async function previewJobMatchChanges(
  ctx: RequestContext,
  jobId: string,
  input: MatchPreviewInput,
): Promise<MatchPreviewDiff> {
  assertRole(ctx, ['admin', 'recruiter']);
  assertNoProtectedOrProxyKeys(input);
  const parsed = MatchPreviewInputSchema.parse(input);
  validateWeightSum(parsed.weights);

  const job = await getJob(jobId, ctx);
  const baseline = await loadRankingBaselineForJob(ctx, job.job_id);
  const talents = await loadBoundedTalentsForRanking(ctx);
  const items = rankTalentsForJob(talents, job, parsed.weights, baseline.previous_by_talent_id);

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

  const previewHash = computeSingleMatchPreviewHash({
    company_id: ctx.company_id,
    job_id: job.job_id,
    base_ranking_version: baseline.base_ranking_version,
    base_config_version: baseline.config_version,
    weights: parsed.weights,
    job_fingerprint: computeJobFingerprint(job),
    items: items.map((item) => ({
      talent_id: item.talent_id,
      score: item.score,
      rank: item.rank,
    })),
  });

  return MatchPreviewDiffSchema.parse({
    job_id: job.job_id,
    base_ranking_version: baseline.base_ranking_version,
    base_config_version: baseline.config_version,
    proposed_weights: parsed.weights,
    algorithm_version: MATCH_ALGORITHM_VERSION,
    preview_hash: previewHash,
    summary: {
      total_talents: items.length,
      moved_up: movedUp,
      moved_down: movedDown,
      unchanged,
      avg_score_before: avgScoreBefore,
      avg_score_after: avgScoreAfter,
    },
    items,
  });
}

export async function listRankingHistory(
  ctx: RequestContext,
  jobId: string,
  options?: { limit?: number; fromVersion?: number; toVersion?: number },
): Promise<{
  job_id: string;
  rankings: MatchRankingHeader[];
  diff?: RankingVersionDiff;
}> {
  await getJob(jobId, ctx);
  const limit = boundedLimit(options?.limit, DEFAULT_HISTORY_LIMIT, MAX_HISTORY_LIMIT);

  let rankings: MatchRankingHeader[];
  if (isMemoryStubMode()) {
    rankings = ecosystemStore.matchRankings
      .filter((doc) => doc.company_id === ctx.company_id && doc.job_id === jobId)
      .sort((a, b) => Number(b.ranking_version) - Number(a.ranking_version))
      .slice(0, limit)
      .map(parseHeaderDoc);
  } else {
    const db = await getMongoDb();
    const docs = await db
      .collection<MatchRankingHeaderDoc>('match_rankings')
      .find({ company_id: ctx.company_id, job_id: jobId }, { projection: { _id: 0 } })
      .sort({ ranking_version: -1 })
      .limit(limit)
      .toArray();
    rankings = docs.map((doc) => parseHeaderDoc(doc as unknown as Record<string, unknown>));
  }

  if (options?.fromVersion === undefined || options?.toVersion === undefined) {
    return { job_id: jobId, rankings };
  }

  const [fromHeader, toHeader] = await Promise.all([
    readRankingHeader(ctx, jobId, options.fromVersion),
    readRankingHeader(ctx, jobId, options.toVersion),
  ]);

  if (!fromHeader) {
    throw new MatchRankingNotFoundError(
      `Ranking versão ${options.fromVersion} da vaga ${jobId} não encontrado.`,
    );
  }
  if (!toHeader) {
    throw new MatchRankingNotFoundError(
      `Ranking versão ${options.toVersion} da vaga ${jobId} não encontrado.`,
    );
  }

  const [fromItems, toItems] = await Promise.all([
    readRankingItems(ctx, fromHeader.ranking_id),
    readRankingItems(ctx, toHeader.ranking_id),
  ]);

  const fromByTalent = new Map(fromItems.map((item) => [item.talent_id, item]));
  const toByTalent = new Map(toItems.map((item) => [item.talent_id, item]));
  const allTalentIds = new Set<string>([...fromByTalent.keys(), ...toByTalent.keys()]);

  let movedUp = 0;
  let movedDown = 0;
  let unchanged = 0;
  const diffItems: RankingDiffItem[] = [];

  for (const talentId of allTalentIds) {
    const fromItem = fromByTalent.get(talentId) ?? null;
    const toItem = toByTalent.get(talentId) ?? null;
    const rankDelta =
      fromItem && toItem ? fromItem.rank - toItem.rank : null;
    const scoreDelta =
      fromItem && toItem ? toItem.score - fromItem.score : null;

    if (rankDelta !== null && rankDelta > 0) movedUp += 1;
    else if (rankDelta !== null && rankDelta < 0) movedDown += 1;
    else unchanged += 1;

    diffItems.push({
      talent_id: talentId,
      display_name: toItem?.display_name ?? fromItem?.display_name ?? talentId,
      from_rank: fromItem?.rank ?? null,
      to_rank: toItem?.rank ?? null,
      rank_delta: rankDelta,
      from_score: fromItem?.score ?? null,
      to_score: toItem?.score ?? null,
      score_delta: scoreDelta,
    });
  }

  diffItems.sort((a, b) => {
    const aRank = a.to_rank ?? Number.MAX_SAFE_INTEGER;
    const bRank = b.to_rank ?? Number.MAX_SAFE_INTEGER;
    if (aRank !== bRank) return aRank - bRank;
    return a.talent_id.localeCompare(b.talent_id, 'en');
  });

  return {
    job_id: jobId,
    rankings,
    diff: {
      from_version: fromHeader.ranking_version,
      to_version: toHeader.ranking_version,
      moved_up: movedUp,
      moved_down: movedDown,
      unchanged,
      avg_score_before: fromHeader.avg_score,
      avg_score_after: toHeader.avg_score,
      items: diffItems,
    },
  };
}

export async function getLatestRankingWithItems(
  ctx: RequestContext,
  jobId: string,
  options?: { rankingVersion?: number; limit?: number },
): Promise<{
  job_id: string;
  ranking: MatchRankingHeader | null;
  items: MatchRankingItem[];
}> {
  const job = await getJob(jobId, ctx);
  const limit = boundedLimit(options?.limit, DEFAULT_ITEMS_LIMIT, MAX_ITEMS_LIMIT);

  const header = await readRankingHeader(ctx, job.job_id, options?.rankingVersion);
  if (options?.rankingVersion !== undefined && !header) {
    throw new MatchRankingNotFoundError(
      `Ranking versão ${options.rankingVersion} da vaga ${job.job_id} não encontrado.`,
    );
  }

  if (header) {
    const items = await readRankingItems(ctx, header.ranking_id, { limit });
    return { job_id: job.job_id, ranking: header, items };
  }

  const activeConfig = await readActiveConfigRecord(ctx, job.job_id);
  const weights = activeConfig?.weights ?? { ...DEFAULT_MATCH_WEIGHTS };
  const talents = await loadBoundedTalentsForRanking(ctx);
  const items = rankTalentsForJob(talents, job, weights).slice(0, limit);

  return { job_id: job.job_id, ranking: null, items };
}

export async function getCandidateExplanation(
  ctx: RequestContext,
  jobId: string,
  talentId: string,
  options?: { rankingVersion?: number },
): Promise<{
  job_id: string;
  talent_id: string;
  ranking: MatchRankingHeader | null;
  item: MatchRankingItem;
  source: 'snapshot' | 'live';
}> {
  const [job, talent] = await Promise.all([getJob(jobId, ctx), getTalent(talentId, ctx)]);
  const header = await readRankingHeader(ctx, job.job_id, options?.rankingVersion);

  if (options?.rankingVersion !== undefined && !header) {
    throw new MatchRankingNotFoundError(
      `Ranking versão ${options.rankingVersion} da vaga ${job.job_id} não encontrado.`,
    );
  }

  if (header) {
    let foundItem: MatchRankingItem | null = null;
    if (isMemoryStubMode()) {
      const doc = ecosystemStore.matchRankingItems.find(
        (entry) =>
          entry.company_id === ctx.company_id &&
          entry.ranking_id === header.ranking_id &&
          entry.talent_id === talent.talent_id,
      );
      foundItem = doc ? parseItemDoc(doc) : null;
    } else {
      const db = await getMongoDb();
      const doc = await db
        .collection<MatchRankingItemDoc>('match_ranking_items')
        .findOne(
          {
            company_id: ctx.company_id,
            ranking_id: header.ranking_id,
            talent_id: talent.talent_id,
          },
          { projection: { _id: 0 } },
        );
      foundItem = doc ? parseItemDoc(doc as unknown as Record<string, unknown>) : null;
    }

    if (foundItem) {
      return {
        job_id: job.job_id,
        talent_id: talent.talent_id,
        ranking: header,
        item: foundItem,
        source: 'snapshot',
      };
    }

    if (options?.rankingVersion !== undefined) {
      throw new MatchRankingNotFoundError(
        `Candidato ${talent.talent_id} não encontrado no ranking versão ${options.rankingVersion} da vaga ${job.job_id}.`,
      );
    }
  }

  const activeConfig = await readActiveConfigRecord(ctx, job.job_id);
  const weights = activeConfig?.weights ?? { ...DEFAULT_MATCH_WEIGHTS };
  const talents = await loadBoundedTalentsForRanking(ctx);
  const ranked = rankTalentsForJob(talents, job, weights);
  const item = ranked.find((entry) => entry.talent_id === talent.talent_id);
  if (!item) {
    throw new MatchRankingNotFoundError(
      `Não foi possível calcular explicação para o candidato ${talent.talent_id} na vaga ${job.job_id}.`,
    );
  }

  return {
    job_id: job.job_id,
    talent_id: talent.talent_id,
    ranking: null,
    item,
    source: 'live',
  };
}

export function resetStubMatchRankings(): void {
  ecosystemStore.matchRankings.splice(0);
  ecosystemStore.matchRankingItems.splice(0);
}