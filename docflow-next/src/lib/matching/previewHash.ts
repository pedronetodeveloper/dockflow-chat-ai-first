import { createHash } from 'node:crypto';
import type { Job } from '@/lib/jobs';
import { projectJobForScoring, projectTalentForScoring } from '@/lib/matching/guardrails';
import { MATCH_ALGORITHM_VERSION, type MatchWeights } from '@/lib/matching/schemas';
import type { Talent } from '@/lib/talents';

export interface SingleMatchPreviewHashInput {
  company_id: string;
  job_id: string;
  base_ranking_version: number;
  base_config_version: number;
  weights: MatchWeights;
  job_fingerprint: string;
  items: ReadonlyArray<{ talent_id: string; score: number; rank: number }>;
}

export interface BatchMatchPreviewHashInput {
  company_id: string;
  preset_id: string;
  preset_version: number;
  weights: MatchWeights;
  jobs: ReadonlyArray<{
    job_id: string;
    current_config_version: number;
    preview_hash: string;
  }>;
}

function sha256Hex(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex');
}

function canonicalWeights(weights: MatchWeights): MatchWeights {
  return {
    technical_skills: weights.technical_skills,
    related_experience: weights.related_experience,
    seniority: weights.seniority,
    location_availability: weights.location_availability,
    job_context: weights.job_context,
  };
}

export function computeJobFingerprint(job: Job): string {
  const projected = projectJobForScoring(job);
  const canonical = {
    algorithm_version: MATCH_ALGORITHM_VERSION,
    job_id: projected.job_id,
    title: projected.title,
    team: projected.team,
    seniority: projected.seniority,
    skills: [...projected.skills].sort((a, b) => a.localeCompare(b, 'en')),
    location_coarse: projected.location_coarse,
    work_mode: projected.work_mode,
    region_tokens: [...projected.region_tokens].sort((a, b) => a.localeCompare(b, 'en')),
    status: job.status,
  };
  return sha256Hex(canonical);
}

export function computeTalentFingerprint(talent: Talent): string {
  const projected = projectTalentForScoring(talent);
  const canonical = {
    algorithm_version: MATCH_ALGORITHM_VERSION,
    talent_id: projected.talent_id,
    role: projected.role,
    seniority: projected.seniority,
    skills: [...projected.skills].sort((a, b) => a.localeCompare(b, 'en')),
    domains: [...projected.domains].sort((a, b) => a.localeCompare(b, 'en')),
    location_coarse: projected.location_coarse,
    work_mode: projected.work_mode,
    region_tokens: [...projected.region_tokens].sort((a, b) => a.localeCompare(b, 'en')),
    availability: projected.availability,
  };
  return sha256Hex(canonical);
}

export function computeSingleMatchPreviewHash(input: SingleMatchPreviewHashInput): string {
  const sortedItems = [...input.items]
    .map((item) => ({
      talent_id: item.talent_id,
      score: item.score,
      rank: item.rank,
    }))
    .sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      return a.talent_id.localeCompare(b.talent_id, 'en');
    });

  return sha256Hex({
    algorithm_version: MATCH_ALGORITHM_VERSION,
    company_id: input.company_id,
    job_id: input.job_id,
    base_ranking_version: input.base_ranking_version,
    base_config_version: input.base_config_version,
    weights: canonicalWeights(input.weights),
    job_fingerprint: input.job_fingerprint,
    items: sortedItems,
  });
}

export function computeBatchMatchPreviewHash(input: BatchMatchPreviewHashInput): string {
  const sortedJobs = [...input.jobs]
    .map((job) => ({
      job_id: job.job_id,
      current_config_version: job.current_config_version,
      preview_hash: job.preview_hash,
    }))
    .sort((a, b) => a.job_id.localeCompare(b.job_id, 'en'));

  return sha256Hex({
    algorithm_version: MATCH_ALGORITHM_VERSION,
    company_id: input.company_id,
    preset_id: input.preset_id,
    preset_version: input.preset_version,
    weights: canonicalWeights(input.weights),
    jobs: sortedJobs,
  });
}
