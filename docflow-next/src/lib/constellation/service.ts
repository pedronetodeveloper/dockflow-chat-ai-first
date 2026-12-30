import { assertRole, type RequestContext } from '@/lib/auth/context';
import {
  buildConstellationSnapshot,
  type ConstellationJobRankingEntry,
  type ConstellationJobRankingScore,
  type ConstellationTalentFreshnessEntry,
} from '@/lib/constellation/graph';
import {
  ConstellationFilterSchema,
  ConstellationNotFoundError,
  ConstellationSnapshotSchema,
  getMaxConstellationJobs,
  type ConstellationFilter,
  type ConstellationSnapshot,
} from '@/lib/constellation/schemas';
import { getMongoDb, isMemoryStubMode } from '@/lib/db/mongo';
import { ecosystemStore } from '@/lib/ecosystemStore';
import { searchJobs, type Job } from '@/lib/jobs';
import { scoreTalentForJob } from '@/lib/matching/engine';
import {
  DEFAULT_MATCH_WEIGHTS,
  getConfiguredMaxSyncTalents,
  MatchConfidenceLevelSchema,
  MatchPoolLimitError,
  MatchWeightsSchema,
  type MatchConfidenceLevel,
  type MatchWeights,
} from '@/lib/matching/schemas';
import { listProcesses } from '@/lib/processes';
import { searchTalents, type Talent } from '@/lib/talents';

interface MatchConfigProjection {
  job_id: string;
  version: number;
  weights: unknown;
}

interface MatchRankingHeaderProjection {
  ranking_id: string;
  job_id: string;
  ranking_version: number;
  applied_at: string;
}

interface MatchRankingItemProjection {
  ranking_id: string;
  job_id: string;
  talent_id: string;
  score: number;
  confidence?: { level?: unknown } | null;
}

interface ExternalIdentityProjection {
  talent_id: string;
  created_at?: string | null;
  updated_at?: string | null;
}

interface TalentCreatedAuditProjection {
  entity_id: string | null;
  ts?: string | null;
}

function parseTimestamp(value: string | null | undefined): number | null {
  if (typeof value !== 'string' || value.length === 0) {
    return null;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function pickEarlierIso(current: string | null, candidate: string | null | undefined): string | null {
  const candidateMs = parseTimestamp(candidate);
  if (candidateMs === null || typeof candidate !== 'string') {
    return current;
  }
  const currentMs = parseTimestamp(current);
  if (currentMs === null || candidateMs < currentMs) {
    return candidate;
  }
  return current;
}

function pickLaterIso(current: string | null, candidate: string | null | undefined): string | null {
  const candidateMs = parseTimestamp(candidate);
  if (candidateMs === null || typeof candidate !== 'string') {
    return current;
  }
  const currentMs = parseTimestamp(current);
  if (currentMs === null || candidateMs > currentMs) {
    return candidate;
  }
  return current;
}

function normalizeConfidenceLevel(value: unknown): MatchConfidenceLevel {
  const parsed = MatchConfidenceLevelSchema.safeParse(value);
  return parsed.success ? parsed.data : 'low';
}

function selectCandidateJobs(
  allJobs: Job[],
  filters: ConstellationFilter,
): { jobs: Job[]; wasCapped: boolean } {
  const focusJobId = filters.job_id ?? null;
  const maxJobs = getMaxConstellationJobs();

  const eligible = allJobs
    .filter((job) => filters.include_closed || job.status !== 'fechada' || job.job_id === focusJobId)
    .sort((a, b) => a.job_id.localeCompare(b.job_id));

  if (eligible.length <= maxJobs) {
    return { jobs: eligible, wasCapped: false };
  }

  const capped = eligible.slice(0, maxJobs);
  if (focusJobId !== null && !capped.some((job) => job.job_id === focusJobId)) {
    const focused = eligible.find((job) => job.job_id === focusJobId);
    if (focused) {
      capped[capped.length - 1] = focused;
      capped.sort((a, b) => a.job_id.localeCompare(b.job_id));
    }
  }

  return { jobs: capped, wasCapped: true };
}

function upsertScore(
  itemsByRankingId: Map<string, Map<string, ConstellationJobRankingScore>>,
  rankingId: string,
  talentId: string,
  score: unknown,
  confidenceLevel: unknown,
): void {
  if (typeof score !== 'number' || !Number.isFinite(score)) {
    return;
  }
  const map = itemsByRankingId.get(rankingId) ?? new Map<string, ConstellationJobRankingScore>();
  map.set(talentId, {
    score,
    confidence_level: normalizeConfidenceLevel(confidenceLevel),
  });
  itemsByRankingId.set(rankingId, map);
}

async function loadJobRankings(
  ctx: RequestContext,
  candidateJobs: Job[],
  allTalents: Talent[],
): Promise<Map<string, ConstellationJobRankingEntry>> {
  const jobRankings = new Map<string, ConstellationJobRankingEntry>();
  if (candidateJobs.length === 0) {
    return jobRankings;
  }

  const jobIds = candidateJobs.map((job) => job.job_id);
  const jobIdSet = new Set(jobIds);
  const activeWeightsByJob = new Map<string, { version: number; weights: MatchWeights }>();
  const latestHeaderByJob = new Map<string, MatchRankingHeaderProjection>();
  const itemsByRankingId = new Map<string, Map<string, ConstellationJobRankingScore>>();

  const recordActiveConfig = (jobId: string, version: number, rawWeights: unknown) => {
    if (!Number.isFinite(version)) {
      return;
    }
    const existing = activeWeightsByJob.get(jobId);
    if (existing && existing.version >= version) {
      return;
    }
    const parsedWeights = MatchWeightsSchema.safeParse(rawWeights);
    if (parsedWeights.success) {
      activeWeightsByJob.set(jobId, { version, weights: parsedWeights.data });
    }
  };

  const recordRankingHeader = (header: MatchRankingHeaderProjection) => {
    if (!Number.isFinite(header.ranking_version)) {
      return;
    }
    const existing = latestHeaderByJob.get(header.job_id);
    if (!existing || header.ranking_version > existing.ranking_version) {
      latestHeaderByJob.set(header.job_id, header);
    }
  };

  if (isMemoryStubMode()) {
    for (const jobId of jobIds) {
      const history = ecosystemStore.matchConfigHistory.get(`${ctx.company_id}::${jobId}`);
      if (!history) {
        continue;
      }
      for (const entry of history) {
        if (entry.company_id === ctx.company_id && entry.job_id === jobId && entry.is_active) {
          recordActiveConfig(jobId, entry.version, entry.weights);
        }
      }
    }

    for (const doc of ecosystemStore.matchRankings) {
      if (doc.company_id !== ctx.company_id) {
        continue;
      }
      const jobId = typeof doc.job_id === 'string' ? doc.job_id : null;
      const rankingId = typeof doc.ranking_id === 'string' ? doc.ranking_id : null;
      const rankingVersion =
        typeof doc.ranking_version === 'number' ? doc.ranking_version : Number.NaN;
      const appliedAt = typeof doc.applied_at === 'string' ? doc.applied_at : '';
      if (!jobId || !rankingId || !jobIdSet.has(jobId)) {
        continue;
      }
      recordRankingHeader({
        ranking_id: rankingId,
        job_id: jobId,
        ranking_version: rankingVersion,
        applied_at: appliedAt,
      });
    }

    const latestRankingIds = new Set(
      Array.from(latestHeaderByJob.values(), (header) => header.ranking_id),
    );
    if (latestRankingIds.size > 0) {
      for (const doc of ecosystemStore.matchRankingItems) {
        if (doc.company_id !== ctx.company_id) {
          continue;
        }
        const rankingId = typeof doc.ranking_id === 'string' ? doc.ranking_id : null;
        const talentId = typeof doc.talent_id === 'string' ? doc.talent_id : null;
        if (!rankingId || !talentId || !latestRankingIds.has(rankingId)) {
          continue;
        }
        const confidence =
          doc.confidence && typeof doc.confidence === 'object'
            ? (doc.confidence as { level?: unknown }).level
            : undefined;
        upsertScore(itemsByRankingId, rankingId, talentId, doc.score, confidence);
      }
    }
  } else {
    const db = await getMongoDb();
    const [configDocs, rankingDocs] = await Promise.all([
      db
        .collection<MatchConfigProjection>('match_configs')
        .find(
          { company_id: ctx.company_id, job_id: { $in: jobIds }, active: true },
          { projection: { _id: 0, job_id: 1, version: 1, weights: 1 } },
        )
        .toArray(),
      db
        .collection<MatchRankingHeaderProjection>('match_rankings')
        .find(
          { company_id: ctx.company_id, job_id: { $in: jobIds } },
          { projection: { _id: 0, ranking_id: 1, job_id: 1, ranking_version: 1, applied_at: 1 } },
        )
        .toArray(),
    ]);

    for (const config of configDocs) {
      recordActiveConfig(config.job_id, config.version, config.weights);
    }

    for (const ranking of rankingDocs) {
      recordRankingHeader(ranking);
    }

    const latestRankingIds = Array.from(
      latestHeaderByJob.values(),
      (header) => header.ranking_id,
    );
    if (latestRankingIds.length > 0) {
      const itemDocs = await db
        .collection<MatchRankingItemProjection>('match_ranking_items')
        .find(
          { company_id: ctx.company_id, ranking_id: { $in: latestRankingIds } },
          {
            projection: {
              _id: 0,
              ranking_id: 1,
              job_id: 1,
              talent_id: 1,
              score: 1,
              confidence: 1,
            },
          },
        )
        .toArray();

      for (const item of itemDocs) {
        upsertScore(
          itemsByRankingId,
          item.ranking_id,
          item.talent_id,
          item.score,
          item.confidence?.level,
        );
      }
    }
  }

  for (const job of candidateJobs) {
    const latestHeader = latestHeaderByJob.get(job.job_id);
    if (latestHeader) {
      jobRankings.set(job.job_id, {
        ranking_version: latestHeader.ranking_version,
        ranking_source: 'persisted',
        ranking_applied_at: latestHeader.applied_at || null,
        scores:
          itemsByRankingId.get(latestHeader.ranking_id) ??
          new Map<string, ConstellationJobRankingScore>(),
      });
      continue;
    }

    const weights = activeWeightsByJob.get(job.job_id)?.weights ?? DEFAULT_MATCH_WEIGHTS;
    const scores = new Map<string, ConstellationJobRankingScore>();
    for (const talent of allTalents) {
      const scored = scoreTalentForJob(talent, job, weights);
      scores.set(talent.talent_id, {
        score: scored.score,
        confidence_level: scored.confidence.level,
      });
    }
    jobRankings.set(job.job_id, {
      ranking_version: null,
      ranking_source: 'computed_live',
      ranking_applied_at: null,
      scores,
    });
  }

  return jobRankings;
}

async function loadTalentFreshness(
  ctx: RequestContext,
  allTalents: Talent[],
): Promise<Map<string, ConstellationTalentFreshnessEntry>> {
  const freshness = new Map<string, ConstellationTalentFreshnessEntry>();
  if (allTalents.length === 0) {
    return freshness;
  }

  const talentIds = allTalents.map((talent) => talent.talent_id);
  const talentIdSet = new Set(talentIds);

  const mergeFreshness = (
    talentId: string,
    createdCandidate: string | null | undefined,
    updatedCandidate: string | null | undefined,
  ) => {
    const existing = freshness.get(talentId) ?? {
      created_at_hint: null,
      source_updated_at: null,
    };
    freshness.set(talentId, {
      created_at_hint: pickEarlierIso(existing.created_at_hint, createdCandidate),
      source_updated_at: pickLaterIso(existing.source_updated_at, updatedCandidate),
    });
  };

  if (isMemoryStubMode()) {
    for (const doc of ecosystemStore.externalIdentities) {
      if (doc.company_id !== ctx.company_id) {
        continue;
      }
      const talentId = typeof doc.talent_id === 'string' ? doc.talent_id : null;
      if (!talentId || !talentIdSet.has(talentId)) {
        continue;
      }
      const createdAt = typeof doc.created_at === 'string' ? doc.created_at : null;
      const updatedAt = typeof doc.updated_at === 'string' ? doc.updated_at : null;
      mergeFreshness(talentId, createdAt, updatedAt);
    }
    return freshness;
  }

  const db = await getMongoDb();
  const [identityDocs, auditDocs] = await Promise.all([
    db
      .collection<ExternalIdentityProjection>('talent_external_identities')
      .find(
        { company_id: ctx.company_id, talent_id: { $in: talentIds } },
        { projection: { _id: 0, talent_id: 1, created_at: 1, updated_at: 1 } },
      )
      .toArray(),
    db
      .collection<TalentCreatedAuditProjection>('audit_logs')
      .find(
        {
          company_id: ctx.company_id,
          entity_type: 'talent',
          action: 'talent.created',
          entity_id: { $in: talentIds },
        },
        { projection: { _id: 0, entity_id: 1, ts: 1 } },
      )
      .toArray(),
  ]);

  for (const identity of identityDocs) {
    mergeFreshness(identity.talent_id, identity.created_at, identity.updated_at);
  }

  for (const audit of auditDocs) {
    if (audit.entity_id) {
      mergeFreshness(audit.entity_id, audit.ts, null);
    }
  }

  return freshness;
}

export async function getConstellationSnapshot(
  ctx: RequestContext,
  rawFilters?: Partial<ConstellationFilter>,
  now?: Date,
): Promise<ConstellationSnapshot> {
  assertRole(ctx, ['admin', 'recruiter', 'viewer']);
  const filters = ConstellationFilterSchema.parse(rawFilters ?? {});

  const [allJobs, allTalents, processes] = await Promise.all([
    searchJobs({}, ctx),
    searchTalents({}, ctx),
    listProcesses(ctx),
  ]);

  if (filters.job_id && !allJobs.some((job) => job.job_id === filters.job_id)) {
    throw new ConstellationNotFoundError(`Vaga ${filters.job_id} não encontrada.`);
  }

  if (filters.talent_id && !allTalents.some((talent) => talent.talent_id === filters.talent_id)) {
    throw new ConstellationNotFoundError(`Talento ${filters.talent_id} não encontrado.`);
  }

  const maxSyncTalents = getConfiguredMaxSyncTalents();
  if (allTalents.length > maxSyncTalents) {
    throw new MatchPoolLimitError(allTalents.length, maxSyncTalents);
  }

  const { jobs: candidateJobs, wasCapped } = selectCandidateJobs(allJobs, filters);

  const [jobRankings, talentFreshness] = await Promise.all([
    loadJobRankings(ctx, candidateJobs, allTalents),
    loadTalentFreshness(ctx, allTalents),
  ]);

  const snapshot = buildConstellationSnapshot({
    jobs: candidateJobs,
    talents: allTalents,
    processes,
    jobRankings,
    talentFreshness,
    filters,
    now,
  });

  if (wasCapped || snapshot.meta.total_jobs !== allJobs.length) {
    return ConstellationSnapshotSchema.parse({
      ...snapshot,
      meta: {
        ...snapshot.meta,
        total_jobs: allJobs.length,
        truncated: snapshot.meta.truncated || wasCapped,
      },
    });
  }

  return snapshot;
}
