import { z } from 'zod';
import {
  MatchConfidenceLevelSchema,
  MatchSeniorityLevelSchema,
} from '@/lib/matching/schemas';
import { ProcessStageSchema, SlaStatusSchema } from '@/lib/pipeline/schemas';

export const CONSTELLATION_ALGORITHM_VERSION = 'constellation-v1' as const;

export const CONSTELLATION_VIEWBOX = {
  width: 960,
  height: 560,
  centerX: 480,
  centerY: 280,
  padding: 48,
} as const;

export const DENSITY_LIMITS = {
  compact: { maxJobs: 8, maxTalents: 24, maxEdges: 96 },
  balanced: { maxJobs: 12, maxTalents: 48, maxEdges: 160 },
  expanded: { maxJobs: 20, maxTalents: 96, maxEdges: 240 },
} as const;

const DEFAULT_STALE_DAYS = 14;
const DEFAULT_NEW_DAYS = 7;
const DEFAULT_MAX_JOBS = 20;

function readClampedEnvInt(
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = process.env[name]?.trim();
  if (!raw) {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || Number.isNaN(parsed)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, parsed));
}

export function getStaleThresholdDays(): number {
  return readClampedEnvInt('DOCFLOW_CONSTELLATION_STALE_DAYS', DEFAULT_STALE_DAYS, 1, 365);
}

export function getNewThresholdDays(): number {
  return readClampedEnvInt('DOCFLOW_CONSTELLATION_NEW_DAYS', DEFAULT_NEW_DAYS, 1, 90);
}

export function getMaxConstellationJobs(): number {
  return readClampedEnvInt('DOCFLOW_CONSTELLATION_MAX_JOBS', DEFAULT_MAX_JOBS, 1, 50);
}

export const ConstellationDensitySchema = z.enum(['compact', 'balanced', 'expanded']);
export type ConstellationDensity = z.infer<typeof ConstellationDensitySchema>;

export const ConstellationFocusModeSchema = z.enum(['overview', 'job', 'talent']);
export type ConstellationFocusMode = z.infer<typeof ConstellationFocusModeSchema>;

export const ConstellationStaleReasonSchema = z.enum([
  'no_ranking_snapshot',
  'ranking_older_than_threshold',
  'source_newer_than_ranking',
  'process_sla_breached',
  'process_unresponsive',
]);
export type ConstellationStaleReason = z.infer<typeof ConstellationStaleReasonSchema>;

export const ConstellationEdgeKindSchema = z.enum(['strong_match', 'shortlist', 'pipeline']);
export type ConstellationEdgeKind = z.infer<typeof ConstellationEdgeKindSchema>;

export const ConstellationJobStatusSchema = z.enum(['aberta', 'pausada', 'fechada']);
export type ConstellationJobStatus = z.infer<typeof ConstellationJobStatusSchema>;

export const ConstellationRankingSourceSchema = z.enum(['persisted', 'computed_live']);
export type ConstellationRankingSource = z.infer<typeof ConstellationRankingSourceSchema>;

export const ConstellationFilterSchema = z
  .object({
    job_id: z.string().trim().min(1).max(64).optional(),
    talent_id: z.string().trim().min(1).max(64).optional(),
    min_score: z.number().int().min(50).max(90).default(70),
    shortlisted_only: z.boolean().default(false),
    include_closed: z.boolean().default(false),
    include_stale: z.boolean().default(true),
    density: ConstellationDensitySchema.default('balanced'),
  })
  .strict();
export type ConstellationFilterInput = z.input<typeof ConstellationFilterSchema>;
export type ConstellationFilter = z.infer<typeof ConstellationFilterSchema>;

export const ConstellationNodeJobSchema = z
  .object({
    id: z.string().min(1),
    kind: z.literal('job'),
    job_id: z.string().min(1),
    title: z.string(),
    team: z.string(),
    seniority: MatchSeniorityLevelSchema,
    status: ConstellationJobStatusSchema,
    skills_count: z.number().int().min(0),
    strong_match_count: z.number().int().min(0),
    active_process_count: z.number().int().min(0),
    ranking_version: z.number().int().min(1).nullable(),
    ranking_source: ConstellationRankingSourceSchema,
    ranking_applied_at: z.string().nullable(),
    is_stale: z.boolean(),
    stale_reasons: z.array(ConstellationStaleReasonSchema),
    glow_intensity: z.number().min(0).max(1),
  })
  .strict();
export type ConstellationNodeJob = z.infer<typeof ConstellationNodeJobSchema>;

export const ConstellationNodeTalentSchema = z
  .object({
    id: z.string().min(1),
    kind: z.literal('talent'),
    talent_id: z.string().min(1),
    display_name: z.string(),
    role: z.string(),
    seniority: MatchSeniorityLevelSchema,
    shortlisted: z.boolean(),
    best_score: z.number().int().min(0).max(100).nullable(),
    focus_score: z.number().int().min(0).max(100).nullable(),
    active_stage: ProcessStageSchema.nullable(),
    process_id: z.string().nullable(),
    sla_status: SlaStatusSchema.nullable(),
    is_unresponsive: z.boolean(),
    source_updated_at: z.string().nullable(),
    created_at_hint: z.string().nullable(),
    is_new: z.boolean(),
    is_stale: z.boolean(),
    stale_reasons: z.array(ConstellationStaleReasonSchema),
    glow_intensity: z.number().min(0).max(1),
  })
  .strict();
export type ConstellationNodeTalent = z.infer<typeof ConstellationNodeTalentSchema>;

export const ConstellationEdgeSchema = z
  .object({
    id: z.string().min(1),
    kind: ConstellationEdgeKindSchema,
    job_id: z.string().min(1),
    talent_id: z.string().min(1),
    score: z.number().int().min(0).max(100).nullable(),
    confidence_level: MatchConfidenceLevelSchema.nullable(),
    stage: ProcessStageSchema.nullable(),
    process_id: z.string().nullable(),
    is_stale: z.boolean(),
    strength: z.number().min(0).max(1),
  })
  .strict();
export type ConstellationEdge = z.infer<typeof ConstellationEdgeSchema>;

export const ConstellationMetaSchema = z
  .object({
    total_jobs: z.number().int().min(0),
    total_talents: z.number().int().min(0),
    returned_jobs: z.number().int().min(0),
    returned_talents: z.number().int().min(0),
    returned_edges: z.number().int().min(0),
    truncated: z.boolean(),
  })
  .strict();
export type ConstellationMeta = z.infer<typeof ConstellationMetaSchema>;

export const ConstellationSnapshotSchema = z
  .object({
    generated_at: z.string().min(1),
    stale_threshold_days: z.number().int().min(1).max(365),
    new_threshold_days: z.number().int().min(1).max(90),
    algorithm_version: z.string().min(1),
    focus_mode: ConstellationFocusModeSchema,
    filters: ConstellationFilterSchema,
    jobs: z.array(ConstellationNodeJobSchema),
    talents: z.array(ConstellationNodeTalentSchema),
    edges: z.array(ConstellationEdgeSchema),
    meta: ConstellationMetaSchema,
  })
  .strict();
export type ConstellationSnapshot = z.infer<typeof ConstellationSnapshotSchema>;

export class ConstellationNotFoundError extends Error {
  readonly statusCode = 404;

  constructor(message = 'Recurso da constelação não encontrado.') {
    super(message);
    this.name = 'ConstellationNotFoundError';
  }
}

export class ConstellationValidationError extends Error {
  readonly statusCode = 422;

  constructor(message: string) {
    super(message);
    this.name = 'ConstellationValidationError';
  }
}
