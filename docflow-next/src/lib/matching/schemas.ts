import { z } from 'zod';

export const MATCH_ALGORITHM_VERSION = 'ats-explain-v1' as const;
export const MAX_SYNC_RANKING_TALENTS = 1_000;
const MIN_SYNC_RANKING_TALENTS = 1;
const HARD_MAX_SYNC_RANKING_TALENTS = 5_000;
export const MAX_BATCH_JOBS = 50;

export function getConfiguredMaxSyncTalents(): number {
  const raw = process.env.DOCFLOW_MAX_SYNC_RANKING_TALENTS?.trim();
  if (!raw) {
    return MAX_SYNC_RANKING_TALENTS;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || Number.isNaN(parsed)) {
    return MAX_SYNC_RANKING_TALENTS;
  }
  return Math.min(HARD_MAX_SYNC_RANKING_TALENTS, Math.max(MIN_SYNC_RANKING_TALENTS, parsed));
}

export const MATCH_FACTOR_KEYS = [
  'technical_skills',
  'related_experience',
  'seniority',
  'location_availability',
  'job_context',
] as const;

export const MatchFactorKeySchema = z.enum(MATCH_FACTOR_KEYS);
export type MatchFactorKey = z.infer<typeof MatchFactorKeySchema>;

export const MatchConfigSourceSchema = z.enum(['baseline', 'manual', 'preset', 'batch']);
export type MatchConfigSource = z.infer<typeof MatchConfigSourceSchema>;

export const MatchRankingSourceSchema = z.enum([
  'recalculate',
  'config_change',
  'preset_apply',
  'batch_apply',
]);
export type MatchRankingSource = z.infer<typeof MatchRankingSourceSchema>;

export const MatchConfidenceLevelSchema = z.enum(['high', 'medium', 'low']);
export type MatchConfidenceLevel = z.infer<typeof MatchConfidenceLevelSchema>;

export const MatchSeniorityLevelSchema = z.enum(['junior', 'pleno', 'senior', 'staff']);
export type MatchSeniorityLevel = z.infer<typeof MatchSeniorityLevelSchema>;

export const MatchWeightsSchema = z
  .object({
    technical_skills: z.number().int().min(0).max(100),
    related_experience: z.number().int().min(0).max(100),
    seniority: z.number().int().min(0).max(100),
    location_availability: z.number().int().min(0).max(100),
    job_context: z.number().int().min(0).max(100),
  })
  .strict();
export type MatchWeights = z.infer<typeof MatchWeightsSchema>;

export const DEFAULT_MATCH_WEIGHTS: MatchWeights = {
  technical_skills: 40,
  related_experience: 25,
  seniority: 15,
  location_availability: 10,
  job_context: 10,
};

export const MatchConfidenceSchema = z
  .object({
    level: MatchConfidenceLevelSchema,
    score: z.number().min(0).max(1),
    present_signals: z.array(z.string()),
    missing_signals: z.array(z.string()),
  })
  .strict();
export type MatchConfidence = z.infer<typeof MatchConfidenceSchema>;

export const MatchFactorBreakdownSchema = z
  .object({
    factor: MatchFactorKeySchema,
    raw_score: z.number().int().min(0).max(100),
    weight: z.number().int().min(0).max(100),
    contribution: z.number().int().min(0).max(100),
    matched_items: z.array(z.string()),
    missing_items: z.array(z.string()),
    rationale_code: z.string().min(1),
    rationale_pt: z.string().min(1),
  })
  .strict();
export type MatchFactorBreakdown = z.infer<typeof MatchFactorBreakdownSchema>;

export const MatchSeniorityGapSchema = z
  .object({
    job: MatchSeniorityLevelSchema,
    talent: MatchSeniorityLevelSchema,
    delta: z.number().int(),
  })
  .strict();
export type MatchSeniorityGap = z.infer<typeof MatchSeniorityGapSchema>;

export const MatchGapsSchema = z
  .object({
    missing_skills: z.array(z.string()),
    seniority_gap: MatchSeniorityGapSchema.nullable(),
    location_mismatch: z.boolean(),
    data_gaps: z.array(z.string()),
  })
  .strict();
export type MatchGaps = z.infer<typeof MatchGapsSchema>;

export const MatchActiveJobOptionSchema = z
  .object({
    job_id: z.string().min(1),
    title: z.string().min(1),
    status: z.literal('aberta'),
    skills: z.array(z.string()).default([]),
  })
  .strip();
export type MatchActiveJobOption = z.infer<typeof MatchActiveJobOptionSchema>;

export const MatchTalentOptionSchema = z
  .object({
    talent_id: z.string().min(1),
    role: z.string().optional(),
    location: z.string().optional(),
    skills: z.array(z.string()).optional(),
    match_score: z.number().min(0).max(100).optional(),
  })
  .strip();
export type MatchTalentOption = z.infer<typeof MatchTalentOptionSchema>;

export const MatchRankingItemSchema = z
  .object({
    talent_id: z.string().min(1),
    display_name: z.string(),
    role: z.string(),
    seniority: MatchSeniorityLevelSchema,
    location: z.string(),
    shortlisted: z.boolean(),
    score: z.number().int().min(0).max(100),
    rank: z.number().int().min(1),
    previous_rank: z.number().int().min(1).nullable(),
    rank_delta: z.number().int().nullable(),
    previous_score: z.number().int().min(0).max(100).nullable(),
    score_delta: z.number().int().nullable(),
    factors: z.array(MatchFactorBreakdownSchema).length(5),
    gaps: MatchGapsSchema,
    confidence: MatchConfidenceSchema,
  })
  .strict()
  .superRefine((item, context) => {
    const factorKeys = item.factors.map((factor) => factor.factor);
    if (new Set(factorKeys).size !== MATCH_FACTOR_KEYS.length) {
      context.addIssue({
        code: 'custom',
        path: ['factors'],
        message: 'Os cinco fatores devem ser únicos.',
      });
    }

    const contributionSum = item.factors.reduce(
      (sum, factor) => sum + factor.contribution,
      0,
    );
    if (contributionSum !== item.score) {
      context.addIssue({
        code: 'custom',
        path: ['factors'],
        message: 'A soma das contribuições deve ser igual ao score.',
      });
    }
  });
export type MatchRankingItem = z.infer<typeof MatchRankingItemSchema>;

export const MatchRankingHeaderSchema = z
  .object({
    ranking_id: z.string().min(1),
    job_id: z.string().min(1),
    ranking_version: z.number().int().min(1),
    config_id: z.string().min(1),
    config_version: z.number().int().min(1),
    weights: MatchWeightsSchema,
    algorithm_version: z.string().min(1),
    source: MatchRankingSourceSchema,
    previous_ranking_id: z.string().min(1).nullable(),
    talent_count: z.number().int().min(0),
    avg_score: z.number().min(0).max(100),
    avg_confidence: z.number().min(0).max(1),
    applied_by: z.string().min(1),
    applied_at: z.string().min(1),
  })
  .strict();
export type MatchRankingHeader = z.infer<typeof MatchRankingHeaderSchema>;

export const MatchExplanationResponseSchema = z
  .object({
    job_id: z.string().min(1),
    talent_id: z.string().min(1),
    ranking: MatchRankingHeaderSchema.nullable(),
    item: MatchRankingItemSchema,
    source: z.enum(['snapshot', 'live']),
  })
  .strict()
  .superRefine((payload, context) => {
    if (payload.item.talent_id !== payload.talent_id) {
      context.addIssue({
        code: 'custom',
        path: ['item', 'talent_id'],
        message: 'O item deve pertencer ao talento solicitado.',
      });
    }
    if (payload.ranking && payload.ranking.job_id !== payload.job_id) {
      context.addIssue({
        code: 'custom',
        path: ['ranking', 'job_id'],
        message: 'O ranking deve pertencer à vaga solicitada.',
      });
    }
  });
export type MatchExplanationResponse = z.infer<typeof MatchExplanationResponseSchema>;

export const MatchRankingListResponseSchema = z
  .object({
    job_id: z.string().min(1),
    ranking: MatchRankingHeaderSchema.nullable(),
    matches: z.array(MatchRankingItemSchema),
  })
  .strict()
  .superRefine((payload, context) => {
    if (payload.ranking && payload.ranking.job_id !== payload.job_id) {
      context.addIssue({
        code: 'custom',
        path: ['ranking', 'job_id'],
        message: 'O ranking deve pertencer à vaga solicitada.',
      });
    }
  });

export const MatchPreviewInputSchema = z
  .object({
    weights: MatchWeightsSchema,
    preset_id: z.string().min(1).max(64).optional(),
  })
  .strict();
export type MatchPreviewInput = z.infer<typeof MatchPreviewInputSchema>;

export const MatchPreviewSummarySchema = z
  .object({
    total_talents: z.number().int().min(0),
    moved_up: z.number().int().min(0),
    moved_down: z.number().int().min(0),
    unchanged: z.number().int().min(0),
    avg_score_before: z.number().min(0).max(100),
    avg_score_after: z.number().min(0).max(100),
  })
  .strict();
export type MatchPreviewSummary = z.infer<typeof MatchPreviewSummarySchema>;

export const MatchPreviewDiffSchema = z
  .object({
    job_id: z.string().min(1),
    base_ranking_version: z.number().int().min(0),
    base_config_version: z.number().int().min(1),
    proposed_weights: MatchWeightsSchema,
    algorithm_version: z.string().min(1),
    preview_hash: z.string().regex(/^[a-f0-9]{64}$/),
    summary: MatchPreviewSummarySchema,
    items: z.array(MatchRankingItemSchema),
  })
  .strict();
export type MatchPreviewDiff = z.infer<typeof MatchPreviewDiffSchema>;

export const MatchPresetSlugSchema = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .min(2)
  .max(64);

export const MatchPresetCreateSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    slug: MatchPresetSlugSchema.optional(),
    description: z.string().trim().max(300).default(''),
    weights: MatchWeightsSchema,
    is_default: z.boolean().default(false),
  })
  .strict();
export type MatchPresetCreateInput = z.input<typeof MatchPresetCreateSchema>;
export type MatchPresetCreate = z.infer<typeof MatchPresetCreateSchema>;

export const MatchPresetUpdateSchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    description: z.string().trim().max(300).optional(),
    weights: MatchWeightsSchema.optional(),
    is_default: z.boolean().optional(),
    expected_version: z.number().int().min(1).optional(),
  })
  .strict();
export type MatchPresetUpdateInput = z.input<typeof MatchPresetUpdateSchema>;
export type MatchPresetUpdate = z.infer<typeof MatchPresetUpdateSchema>;

export const MatchPresetPublicSchema = z
  .object({
    preset_id: z.string().min(1),
    name: z.string().min(1),
    slug: z.string().min(1),
    description: z.string(),
    weights: MatchWeightsSchema,
    is_default: z.boolean(),
    is_archived: z.boolean(),
    version: z.number().int().min(1),
    created_by: z.string().min(1),
    created_at: z.string().min(1),
    updated_at: z.string().min(1),
  })
  .strict();
export type MatchPresetPublic = z.infer<typeof MatchPresetPublicSchema>;

export const MatchBatchPreviewInputSchema = z
  .object({
    job_ids: z.array(z.string().trim().min(1).max(64)).min(1).max(MAX_BATCH_JOBS),
  })
  .strict();
export type MatchBatchPreviewInput = z.infer<typeof MatchBatchPreviewInputSchema>;

export const MatchPresetApplyBatchInputSchema = z
  .object({
    job_ids: z.array(z.string().trim().min(1).max(64)).min(1).max(MAX_BATCH_JOBS),
    confirmed: z.literal(true),
    preview_hash: z.string().regex(/^[a-f0-9]{64}$/),
    note: z.string().trim().max(400).optional(),
  })
  .strict();
export type MatchPresetApplyBatchInput = z.infer<typeof MatchPresetApplyBatchInputSchema>;

export class MatchGuardrailError extends Error {
  readonly statusCode = 422;

  constructor(
    public readonly code: string,
    message: string,
    public readonly suggestion_pt: string,
  ) {
    super(message);
    this.name = 'MatchGuardrailError';
  }
}

export class MatchPoolLimitError extends Error {
  readonly statusCode = 422;

  constructor(
    public readonly count: number,
    public readonly max: number,
  ) {
    super(
      `O pool de talentos (${count}) excede o limite síncrono permitido (${max}). Reduza o escopo ou execute a avaliação em lotes menores.`,
    );
    this.name = 'MatchPoolLimitError';
  }
}

export class MatchPresetNotFoundError extends Error {
  readonly statusCode = 404;

  constructor(public readonly presetId: string) {
    super(`Preset de match ${presetId} não encontrado.`);
    this.name = 'MatchPresetNotFoundError';
  }
}

export class MatchPresetConflictError extends Error {
  readonly statusCode = 409;

  constructor(message: string) {
    super(message);
    this.name = 'MatchPresetConflictError';
  }
}

export class MatchRankingNotFoundError extends Error {
  readonly statusCode = 404;

  constructor(message: string) {
    super(message);
    this.name = 'MatchRankingNotFoundError';
  }
}

export class MatchPreviewStaleError extends Error {
  readonly statusCode = 409;

  constructor(message: string) {
    super(message);
    this.name = 'MatchPreviewStaleError';
  }
}
