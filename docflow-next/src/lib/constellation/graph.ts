import {
  CONSTELLATION_ALGORITHM_VERSION,
  ConstellationFilterSchema,
  ConstellationSnapshotSchema,
  DENSITY_LIMITS,
  getNewThresholdDays,
  getStaleThresholdDays,
  type ConstellationEdge,
  type ConstellationEdgeKind,
  type ConstellationFilter,
  type ConstellationFocusMode,
  type ConstellationNodeJob,
  type ConstellationNodeTalent,
  type ConstellationRankingSource,
  type ConstellationSnapshot,
  type ConstellationStaleReason,
} from '@/lib/constellation/schemas';
import type { Job } from '@/lib/jobs';
import type { MatchConfidenceLevel } from '@/lib/matching/schemas';
import { maskText } from '@/lib/moderation/backends/regex';
import { isTerminalStage } from '@/lib/pipeline/schemas';
import type { ProcessPublic } from '@/lib/processes';
import type { Talent } from '@/lib/talents';

const MS_PER_DAY = 86_400_000;

export interface ConstellationJobRankingScore {
  score: number;
  confidence_level: MatchConfidenceLevel;
}

export interface ConstellationJobRankingEntry {
  ranking_version: number | null;
  ranking_source: ConstellationRankingSource;
  ranking_applied_at: string | null;
  scores: Map<string, ConstellationJobRankingScore>;
}

export interface ConstellationTalentFreshnessEntry {
  created_at_hint: string | null;
  source_updated_at: string | null;
}

export interface BuildConstellationSnapshotInput {
  jobs: Job[];
  talents: Talent[];
  processes: ProcessPublic[];
  jobRankings: Map<string, ConstellationJobRankingEntry>;
  talentFreshness: Map<string, ConstellationTalentFreshnessEntry>;
  filters: ConstellationFilter;
  now?: Date;
  staleThresholdDays?: number;
  newThresholdDays?: number;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function parseTimestamp(value: string | null | undefined): number | null {
  if (!value) {
    return null;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function computeGlowIntensity(score: number | null): number {
  if (score === null || !Number.isFinite(score)) {
    return 0;
  }
  return round3(clamp((score - 30) / 70, 0, 1));
}

function dedupeReasons(reasons: ConstellationStaleReason[]): ConstellationStaleReason[] {
  return Array.from(new Set(reasons));
}

function jobStatusRank(status: Job['status']): number {
  if (status === 'aberta') return 0;
  if (status === 'pausada') return 1;
  return 2;
}

function edgeKindPriority(kind: ConstellationEdgeKind): number {
  if (kind === 'pipeline') return 0;
  if (kind === 'strong_match') return 1;
  return 2;
}

function compareProcesses(a: ProcessPublic, b: ProcessPublic): number {
  const aActive = isTerminalStage(a.stage) ? 1 : 0;
  const bActive = isTerminalStage(b.stage) ? 1 : 0;
  if (aActive !== bActive) {
    return aActive - bActive;
  }
  const aTime = parseTimestamp(a.updated_at) ?? 0;
  const bTime = parseTimestamp(b.updated_at) ?? 0;
  if (aTime !== bTime) {
    return bTime - aTime;
  }
  return a.process_id.localeCompare(b.process_id);
}

function getJobRankingStaleReasons(
  ranking: ConstellationJobRankingEntry | undefined,
  nowMs: number,
  staleMs: number,
  linkedTalentSourceTimes: number[],
): ConstellationStaleReason[] {
  if (
    !ranking ||
    ranking.ranking_source === 'computed_live' ||
    ranking.ranking_applied_at === null
  ) {
    return ['no_ranking_snapshot'];
  }

  const appliedMs = parseTimestamp(ranking.ranking_applied_at);
  if (appliedMs === null) {
    return ['no_ranking_snapshot'];
  }

  const reasons: ConstellationStaleReason[] = [];
  if (nowMs - appliedMs > staleMs) {
    reasons.push('ranking_older_than_threshold');
  }
  if (linkedTalentSourceTimes.some((sourceMs) => sourceMs > appliedMs)) {
    reasons.push('source_newer_than_ranking');
  }
  return reasons;
}

function resolveFocusMode(filters: ConstellationFilter): ConstellationFocusMode {
  if (filters.job_id) {
    return 'job';
  }
  if (filters.talent_id) {
    return 'talent';
  }
  return 'overview';
}

export function buildConstellationSnapshot(
  input: BuildConstellationSnapshotInput,
): ConstellationSnapshot {
  const filters = ConstellationFilterSchema.parse(input.filters);
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const staleThresholdDays = Math.min(
    365,
    Math.max(1, Math.trunc(input.staleThresholdDays ?? getStaleThresholdDays())),
  );
  const newThresholdDays = Math.min(
    90,
    Math.max(1, Math.trunc(input.newThresholdDays ?? getNewThresholdDays())),
  );
  const staleMs = staleThresholdDays * MS_PER_DAY;
  const newMs = newThresholdDays * MS_PER_DAY;
  const limits = DENSITY_LIMITS[filters.density];
  const focusMode = resolveFocusMode(filters);
  const focusJobId = filters.job_id ?? null;
  const focusTalentId = filters.talent_id ?? null;

  const processesByJob = new Map<string, ProcessPublic[]>();
  const processesByTalent = new Map<string, ProcessPublic[]>();
  const processByPair = new Map<string, ProcessPublic>();

  for (const proc of input.processes) {
    const jobList = processesByJob.get(proc.job_id) ?? [];
    jobList.push(proc);
    processesByJob.set(proc.job_id, jobList);

    const talentList = processesByTalent.get(proc.talent_id) ?? [];
    talentList.push(proc);
    processesByTalent.set(proc.talent_id, talentList);

    const pairKey = `${proc.job_id}::${proc.talent_id}`;
    const existing = processByPair.get(pairKey);
    if (!existing || compareProcesses(proc, existing) < 0) {
      processByPair.set(pairKey, proc);
    }
  }

  let truncated = false;

  const candidateJobs: ConstellationNodeJob[] = [];
  for (const job of input.jobs) {
    const isFocusedJob = focusJobId !== null && job.job_id === focusJobId;
    if (!filters.include_closed && job.status === 'fechada' && !isFocusedJob) {
      continue;
    }

    const ranking = input.jobRankings.get(job.job_id);
    const jobProcesses = processesByJob.get(job.job_id) ?? [];
    const activeProcesses = jobProcesses.filter((proc) => !isTerminalStage(proc.stage));

    let strongMatchCount = 0;
    let bestJobScore: number | null = null;
    const linkedTalentSourceTimes: number[] = [];
    const seenTalentIds = new Set<string>();

    if (ranking) {
      for (const [talentId, entry] of ranking.scores.entries()) {
        const clampedScore = Math.round(clamp(entry.score, 0, 100));
        if (clampedScore >= filters.min_score) {
          strongMatchCount += 1;
        }
        if (bestJobScore === null || clampedScore > bestJobScore) {
          bestJobScore = clampedScore;
        }
        if (!seenTalentIds.has(talentId)) {
          seenTalentIds.add(talentId);
          const sourceMs = parseTimestamp(input.talentFreshness.get(talentId)?.source_updated_at);
          if (sourceMs !== null) {
            linkedTalentSourceTimes.push(sourceMs);
          }
        }
      }
    }

    for (const proc of jobProcesses) {
      if (!seenTalentIds.has(proc.talent_id)) {
        seenTalentIds.add(proc.talent_id);
        const sourceMs = parseTimestamp(
          input.talentFreshness.get(proc.talent_id)?.source_updated_at,
        );
        if (sourceMs !== null) {
          linkedTalentSourceTimes.push(sourceMs);
        }
      }
    }

    const staleReasons = getJobRankingStaleReasons(
      ranking,
      nowMs,
      staleMs,
      linkedTalentSourceTimes,
    );
    if (activeProcesses.some((proc) => proc.sla.sla_status === 'breached')) {
      staleReasons.push('process_sla_breached');
    }
    if (activeProcesses.some((proc) => proc.sla.is_unresponsive)) {
      staleReasons.push('process_unresponsive');
    }

    const dedupedJobReasons = dedupeReasons(staleReasons);
    const isStale = dedupedJobReasons.length > 0;
    if (!filters.include_stale && isStale && !isFocusedJob) {
      continue;
    }

    candidateJobs.push({
      id: `job:${job.job_id}`,
      kind: 'job',
      job_id: job.job_id,
      title: maskText(job.title),
      team: maskText(job.team),
      seniority: job.seniority,
      status: job.status,
      skills_count: job.skills.length,
      strong_match_count: strongMatchCount,
      active_process_count: activeProcesses.length,
      ranking_version: ranking?.ranking_version ?? null,
      ranking_source: ranking?.ranking_source ?? 'computed_live',
      ranking_applied_at: ranking?.ranking_applied_at ?? null,
      is_stale: isStale,
      stale_reasons: dedupedJobReasons,
      glow_intensity: computeGlowIntensity(bestJobScore),
    });
  }

  candidateJobs.sort((a, b) => {
    const aFocus = focusJobId !== null && a.job_id === focusJobId ? 0 : 1;
    const bFocus = focusJobId !== null && b.job_id === focusJobId ? 0 : 1;
    if (aFocus !== bFocus) return aFocus - bFocus;

    const statusDiff = jobStatusRank(a.status) - jobStatusRank(b.status);
    if (statusDiff !== 0) return statusDiff;

    if (a.strong_match_count !== b.strong_match_count) {
      return b.strong_match_count - a.strong_match_count;
    }
    if (a.active_process_count !== b.active_process_count) {
      return b.active_process_count - a.active_process_count;
    }
    return a.job_id.localeCompare(b.job_id);
  });

  if (candidateJobs.length > limits.maxJobs) {
    truncated = true;
  }
  const returnedJobs = candidateJobs.slice(0, limits.maxJobs);
  const returnedJobIds = new Set(returnedJobs.map((job) => job.job_id));
  const returnedJobMap = new Map(returnedJobs.map((job) => [job.job_id, job]));

  const candidateTalents: ConstellationNodeTalent[] = [];
  for (const talent of input.talents) {
    const isFocusedTalent = focusTalentId !== null && talent.talent_id === focusTalentId;
    if (filters.shortlisted_only && !talent.shortlisted && !isFocusedTalent) {
      continue;
    }

    let bestScore: number | null = null;
    let bestScoreJobId: string | null = null;
    for (const jobNode of returnedJobs) {
      const entry = input.jobRankings.get(jobNode.job_id)?.scores.get(talent.talent_id);
      if (!entry) {
        continue;
      }
      const score = Math.round(clamp(entry.score, 0, 100));
      if (bestScore === null || score > bestScore) {
        bestScore = score;
        bestScoreJobId = jobNode.job_id;
      }
    }

    const focusScoreEntry =
      focusJobId !== null
        ? input.jobRankings.get(focusJobId)?.scores.get(talent.talent_id)
        : undefined;
    const focusScore = focusScoreEntry
      ? Math.round(clamp(focusScoreEntry.score, 0, 100))
      : null;

    const allTalentProcesses = (processesByTalent.get(talent.talent_id) ?? []).filter((proc) =>
      returnedJobIds.has(proc.job_id),
    );
    const sortedProcesses = [...allTalentProcesses].sort((a, b) => {
      if (focusJobId !== null) {
        const aFocus = a.job_id === focusJobId ? 0 : 1;
        const bFocus = b.job_id === focusJobId ? 0 : 1;
        if (aFocus !== bFocus) return aFocus - bFocus;
      }
      return compareProcesses(a, b);
    });
    const primaryProcess = sortedProcesses[0] ?? null;

    const freshness = input.talentFreshness.get(talent.talent_id);
    const createdAtHint = freshness?.created_at_hint ?? null;
    const sourceUpdatedAt = freshness?.source_updated_at ?? null;
    const createdMs = parseTimestamp(createdAtHint);
    const sourceMs = parseTimestamp(sourceUpdatedAt);
    const isNew = createdMs !== null && nowMs - createdMs >= 0 && nowMs - createdMs <= newMs;

    const staleReasons: ConstellationStaleReason[] = [];
    if (primaryProcess && !isTerminalStage(primaryProcess.stage)) {
      if (primaryProcess.sla.sla_status === 'breached') {
        staleReasons.push('process_sla_breached');
      }
      if (primaryProcess.sla.is_unresponsive) {
        staleReasons.push('process_unresponsive');
      }
    }

    const refJobId =
      focusMode === 'job' && focusJobId !== null && returnedJobIds.has(focusJobId)
        ? focusJobId
        : bestScoreJobId ?? primaryProcess?.job_id ?? null;

    if (refJobId !== null) {
      const refRanking = input.jobRankings.get(refJobId);
      const talentSourceTimes = sourceMs !== null ? [sourceMs] : [];
      staleReasons.push(
        ...getJobRankingStaleReasons(refRanking, nowMs, staleMs, talentSourceTimes),
      );
    }

    const dedupedTalentReasons = dedupeReasons(staleReasons);
    const isStale = dedupedTalentReasons.length > 0;
    if (!filters.include_stale && isStale && !isFocusedTalent) {
      continue;
    }

    const displayScore = focusMode === 'job' ? focusScore ?? bestScore : bestScore;

    candidateTalents.push({
      id: `talent:${talent.talent_id}`,
      kind: 'talent',
      talent_id: talent.talent_id,
      display_name: maskText(talent.display_name),
      role: maskText(talent.role),
      seniority: talent.seniority,
      shortlisted: talent.shortlisted,
      best_score: bestScore,
      focus_score: focusScore,
      active_stage: primaryProcess ? primaryProcess.stage : null,
      process_id: primaryProcess ? primaryProcess.process_id : null,
      sla_status: primaryProcess ? primaryProcess.sla.sla_status : null,
      is_unresponsive: primaryProcess ? primaryProcess.sla.is_unresponsive : false,
      source_updated_at: sourceUpdatedAt,
      created_at_hint: createdAtHint,
      is_new: isNew,
      is_stale: isStale,
      stale_reasons: dedupedTalentReasons,
      glow_intensity: computeGlowIntensity(displayScore),
    });
  }

  candidateTalents.sort((a, b) => {
    const aFocus = focusTalentId !== null && a.talent_id === focusTalentId ? 0 : 1;
    const bFocus = focusTalentId !== null && b.talent_id === focusTalentId ? 0 : 1;
    if (aFocus !== bFocus) return aFocus - bFocus;

    const aScore = (focusMode === 'job' ? a.focus_score ?? a.best_score : a.best_score) ?? -1;
    const bScore = (focusMode === 'job' ? b.focus_score ?? b.best_score : b.best_score) ?? -1;
    if (aScore !== bScore) return bScore - aScore;

    const aActive = a.active_stage !== null && !isTerminalStage(a.active_stage) ? 0 : 1;
    const bActive = b.active_stage !== null && !isTerminalStage(b.active_stage) ? 0 : 1;
    if (aActive !== bActive) return aActive - bActive;

    if (a.shortlisted !== b.shortlisted) return a.shortlisted ? -1 : 1;

    return a.talent_id.localeCompare(b.talent_id);
  });

  if (candidateTalents.length > limits.maxTalents) {
    truncated = true;
  }
  const returnedTalents = candidateTalents.slice(0, limits.maxTalents);
  const returnedTalentIds = new Set(returnedTalents.map((talent) => talent.talent_id));

  const edges: ConstellationEdge[] = [];

  for (const jobNode of returnedJobs) {
    const ranking = input.jobRankings.get(jobNode.job_id);
    if (!ranking) {
      continue;
    }
    const rankingAppliedMs = parseTimestamp(ranking.ranking_applied_at);
    const jobRankingIsStale =
      ranking.ranking_source === 'computed_live' ||
      rankingAppliedMs === null ||
      nowMs - rankingAppliedMs > staleMs;

    for (const talentNode of returnedTalents) {
      const entry = ranking.scores.get(talentNode.talent_id);
      if (!entry) {
        continue;
      }
      const score = Math.round(clamp(entry.score, 0, 100));
      if (score < filters.min_score) {
        continue;
      }
      const sourceMs = parseTimestamp(talentNode.source_updated_at);
      const sourceNewer =
        rankingAppliedMs !== null && sourceMs !== null && sourceMs > rankingAppliedMs;

      edges.push({
        id: `strong_match:${jobNode.job_id}:${talentNode.talent_id}`,
        kind: 'strong_match',
        job_id: jobNode.job_id,
        talent_id: talentNode.talent_id,
        score,
        confidence_level: entry.confidence_level,
        stage: null,
        process_id: null,
        is_stale: jobRankingIsStale || sourceNewer,
        strength: round3(clamp((score - 30) / 70, 0.1, 1)),
      });
    }
  }

  for (const proc of processByPair.values()) {
    if (!returnedJobIds.has(proc.job_id) || !returnedTalentIds.has(proc.talent_id)) {
      continue;
    }
    const scoreEntry = input.jobRankings.get(proc.job_id)?.scores.get(proc.talent_id);
    const score = scoreEntry ? Math.round(clamp(scoreEntry.score, 0, 100)) : null;

    edges.push({
      id: `pipeline:${proc.job_id}:${proc.talent_id}:${proc.process_id}`,
      kind: 'pipeline',
      job_id: proc.job_id,
      talent_id: proc.talent_id,
      score,
      confidence_level: scoreEntry?.confidence_level ?? null,
      stage: proc.stage,
      process_id: proc.process_id,
      is_stale: proc.sla.sla_status === 'breached' || proc.sla.is_unresponsive,
      strength: isTerminalStage(proc.stage) ? 0.45 : 0.85,
    });
  }

  for (const talentNode of returnedTalents) {
    if (!talentNode.shortlisted) {
      continue;
    }

    const rankedTargets = returnedJobs
      .map((jobNode) => {
        const entry = input.jobRankings.get(jobNode.job_id)?.scores.get(talentNode.talent_id);
        return entry
          ? {
              job_id: jobNode.job_id,
              score: Math.round(clamp(entry.score, 0, 100)),
              confidence_level: entry.confidence_level,
            }
          : null;
      })
      .filter(
        (
          item,
        ): item is { job_id: string; score: number; confidence_level: MatchConfidenceLevel } =>
          item !== null,
      )
      .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.job_id.localeCompare(b.job_id)));

    const targetJobIds: string[] = [];
    if (focusMode === 'job' && focusJobId !== null && returnedJobIds.has(focusJobId)) {
      targetJobIds.push(focusJobId);
    }
    for (const candidate of rankedTargets) {
      if (targetJobIds.length >= 2) {
        break;
      }
      if (!targetJobIds.includes(candidate.job_id)) {
        targetJobIds.push(candidate.job_id);
      }
    }

    if (targetJobIds.length === 0 && talentNode.process_id) {
      const linkedProc = (processesByTalent.get(talentNode.talent_id) ?? []).find((proc) =>
        returnedJobIds.has(proc.job_id),
      );
      if (linkedProc) {
        targetJobIds.push(linkedProc.job_id);
      }
    }

    for (const jobId of targetJobIds) {
      const jobNode = returnedJobMap.get(jobId);
      const ranking = input.jobRankings.get(jobId);
      const entry = ranking?.scores.get(talentNode.talent_id);
      const score = entry ? Math.round(clamp(entry.score, 0, 100)) : null;
      const rankingAppliedMs = parseTimestamp(ranking?.ranking_applied_at);
      const sourceMs = parseTimestamp(talentNode.source_updated_at);
      const isStale =
        !ranking ||
        ranking.ranking_source === 'computed_live' ||
        rankingAppliedMs === null ||
        nowMs - rankingAppliedMs > staleMs ||
        (sourceMs !== null && sourceMs > rankingAppliedMs) ||
        Boolean(jobNode?.stale_reasons.includes('no_ranking_snapshot'));

      edges.push({
        id: `shortlist:${jobId}:${talentNode.talent_id}`,
        kind: 'shortlist',
        job_id: jobId,
        talent_id: talentNode.talent_id,
        score,
        confidence_level: entry?.confidence_level ?? null,
        stage: null,
        process_id: null,
        is_stale: isStale,
        strength: score !== null ? round3(clamp((score - 30) / 70, 0.35, 1)) : 0.55,
      });
    }
  }

  edges.sort((a, b) => {
    const aFocus =
      (focusJobId !== null && a.job_id === focusJobId) ||
      (focusTalentId !== null && a.talent_id === focusTalentId)
        ? 0
        : 1;
    const bFocus =
      (focusJobId !== null && b.job_id === focusJobId) ||
      (focusTalentId !== null && b.talent_id === focusTalentId)
        ? 0
        : 1;
    if (aFocus !== bFocus) return aFocus - bFocus;

    const kindDiff = edgeKindPriority(a.kind) - edgeKindPriority(b.kind);
    if (kindDiff !== 0) return kindDiff;

    const aScore = a.score ?? -1;
    const bScore = b.score ?? -1;
    if (aScore !== bScore) return bScore - aScore;

    return a.id.localeCompare(b.id);
  });

  if (edges.length > limits.maxEdges) {
    truncated = true;
  }
  const returnedEdges = edges.slice(0, limits.maxEdges);

  return ConstellationSnapshotSchema.parse({
    generated_at: now.toISOString(),
    stale_threshold_days: staleThresholdDays,
    new_threshold_days: newThresholdDays,
    algorithm_version: CONSTELLATION_ALGORITHM_VERSION,
    focus_mode: focusMode,
    filters,
    jobs: returnedJobs,
    talents: returnedTalents,
    edges: returnedEdges,
    meta: {
      total_jobs: input.jobs.length,
      total_talents: input.talents.length,
      returned_jobs: returnedJobs.length,
      returned_talents: returnedTalents.length,
      returned_edges: returnedEdges.length,
      truncated,
    },
  });
}
