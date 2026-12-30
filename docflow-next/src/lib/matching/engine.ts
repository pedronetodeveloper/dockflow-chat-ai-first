import type { Job } from '@/lib/jobs';
import {
  projectJobForScoring,
  projectTalentForScoring,
  sanitizeEvidenceText,
  type JobScoringProjection,
  type TalentScoringProjection,
} from '@/lib/matching/guardrails';
import {
  MATCH_ALGORITHM_VERSION,
  MATCH_FACTOR_KEYS,
  type MatchConfidence,
  type MatchConfidenceLevel,
  type MatchFactorBreakdown,
  type MatchFactorKey,
  type MatchGaps,
  type MatchRankingItem,
  type MatchSeniorityLevel,
  type MatchWeights,
} from '@/lib/matching/schemas';
import type { Talent } from '@/lib/talents';

export interface PreviousRankingSnapshot {
  rank: number;
  score: number;
}

export interface ScoredTalentResult {
  talent_id: string;
  algorithm_version: typeof MATCH_ALGORITHM_VERSION;
  score: number;
  factors: MatchFactorBreakdown[];
  gaps: MatchGaps;
  confidence: MatchConfidence;
}

const SENIORITY_ORDINAL: Record<MatchSeniorityLevel, number> = {
  junior: 1,
  pleno: 2,
  senior: 3,
  staff: 4,
};

const STOPWORDS = new Set<string>([
  'a',
  'as',
  'o',
  'os',
  'de',
  'da',
  'do',
  'das',
  'dos',
  'e',
  'em',
  'para',
  'por',
  'com',
  'sem',
  'na',
  'no',
  'nas',
  'nos',
  'um',
  'uma',
  'the',
  'and',
  'for',
  'of',
  'to',
  'in',
  'with',
  'on',
  'at',
  'by',
  'br',
  'eng',
]);

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeTerm(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function tokenizeNormalized(values: readonly string[]): {
  tokens: string[];
  tokenSet: Set<string>;
} {
  const seen = new Set<string>();
  const tokens: string[] = [];

  for (const value of values) {
    const normalized = normalizeTerm(value);
    if (!normalized) continue;
    for (const part of normalized.split(/\s+/)) {
      if (part.length < 2 || STOPWORDS.has(part)) continue;
      if (!seen.has(part)) {
        seen.add(part);
        tokens.push(part);
      }
    }
  }

  return { tokens, tokenSet: seen };
}

function deduplicateSkills(skills: readonly string[]): Array<{ raw: string; key: string }> {
  const seen = new Set<string>();
  const result: Array<{ raw: string; key: string }> = [];

  for (const skill of skills) {
    const clean = sanitizeEvidenceText(skill, 60);
    const key = normalizeTerm(clean);
    if (!clean || !key || seen.has(key)) continue;
    seen.add(key);
    result.push({ raw: clean, key });
  }

  return result;
}

function parseAvailabilityBucketScore(availability: string): number | null {
  const norm = normalizeTerm(availability);
  if (!norm) {
    return null;
  }

  if (
    norm.includes('imediato') ||
    norm.includes('imediata') ||
    norm.includes('immediate') ||
    norm.includes('agora') ||
    norm.includes('now')
  ) {
    return 100;
  }

  const daysMatch = norm.match(/\b(\d{1,3})\s*(?:dia|dias|day|days|d)\b/);
  if (daysMatch) {
    const days = Number.parseInt(daysMatch[1], 10);
    if (days <= 0) return 100;
    if (days <= 15) return 90;
    if (days <= 30) return 75;
    if (days <= 45) return 60;
    if (days <= 60) return 45;
    return 30;
  }

  const weeksMatch = norm.match(/\b(\d{1,2})\s*(?:semana|semanas|week|weeks)\b/);
  if (weeksMatch) {
    const days = Number.parseInt(weeksMatch[1], 10) * 7;
    if (days <= 15) return 90;
    if (days <= 30) return 75;
    if (days <= 45) return 60;
    if (days <= 60) return 45;
    return 30;
  }

  const monthsMatch = norm.match(/\b(\d{1,2})\s*(?:mes|meses|month|months)\b/);
  if (monthsMatch) {
    const days = Number.parseInt(monthsMatch[1], 10) * 30;
    if (days <= 30) return 75;
    if (days <= 60) return 45;
    return 30;
  }

  return null;
}

function hasRegionOverlap(job: JobScoringProjection, talent: TalentScoringProjection): boolean {
  if (job.region_tokens.length === 0 || talent.region_tokens.length === 0) {
    return false;
  }
  const jobSet = new Set(job.region_tokens);
  if (talent.region_tokens.some((token) => jobSet.has(token))) {
    return true;
  }
  const jobPhrase = job.region_tokens.join('_');
  const talentPhrase = talent.region_tokens.join('_');
  const aliasGroups = [
    ['sp', 'sao_paulo'],
    ['rj', 'rio_de_janeiro'],
    ['bh', 'belo_horizonte'],
    ['mg', 'belo_horizonte'],
    ['pr', 'curitiba'],
    ['rs', 'porto_alegre'],
    ['sc', 'florianopolis'],
    ['df', 'brasilia'],
  ];
  for (const [abbr, full] of aliasGroups) {
    const jobHas = jobSet.has(abbr) || jobPhrase.includes(full);
    const talentHas = talent.region_tokens.includes(abbr) || talentPhrase.includes(full);
    if (jobHas && talentHas) {
      return true;
    }
  }
  return false;
}

function evaluateLocationScore(
  job: JobScoringProjection,
  talent: TalentScoringProjection,
): { score: number | null; mismatch: boolean } {
  if (!job.location_coarse || !talent.location_coarse) {
    return { score: null, mismatch: false };
  }

  const sameRegion = hasRegionOverlap(job, talent);
  let score: number;

  if (job.work_mode === 'remoto') {
    if (talent.work_mode === 'remoto') {
      score = 100;
    } else if (sameRegion) {
      score = 85;
    } else {
      score = 70;
    }
  } else if (job.work_mode === 'hibrido') {
    if (sameRegion && (talent.work_mode === 'hibrido' || talent.work_mode === 'presencial' || talent.work_mode === 'remoto')) {
      score = 100;
    } else if (sameRegion) {
      score = 85;
    } else if (talent.work_mode === 'remoto') {
      score = 65;
    } else {
      score = 30;
    }
  } else if (job.work_mode === 'presencial') {
    if (sameRegion && talent.work_mode === 'presencial') {
      score = 100;
    } else if (sameRegion && talent.work_mode === 'hibrido') {
      score = 75;
    } else if (sameRegion) {
      score = 70;
    } else if (talent.work_mode === 'remoto') {
      score = 20;
    } else {
      score = 25;
    }
  } else if (sameRegion) {
    score = 100;
  } else if (talent.work_mode === 'remoto') {
    score = 85;
  } else {
    score = 40;
  }

  return { score, mismatch: score < 50 };
}

function computeConfidence(job: JobScoringProjection, talent: TalentScoringProjection): MatchConfidence {
  let score = 0;
  const present_signals: string[] = [];
  const missing_signals: string[] = [];

  if (job.skills.length >= 2) {
    score += 0.2;
    present_signals.push('job_skills');
  } else if (job.skills.length === 1) {
    score += 0.1;
    present_signals.push('job_skills_partial');
    missing_signals.push('job_skills_incomplete');
  } else {
    missing_signals.push('job_skills');
  }

  if (job.location_coarse) {
    score += 0.1;
    present_signals.push('job_location');
  } else {
    missing_signals.push('job_location');
  }

  if (talent.skills.length >= 2) {
    score += 0.3;
    present_signals.push('talent_skills');
  } else if (talent.skills.length === 1) {
    score += 0.15;
    present_signals.push('talent_skills_partial');
    missing_signals.push('talent_skills_incomplete');
  } else {
    missing_signals.push('talent_skills');
  }

  if (talent.domains.length >= 1) {
    score += 0.2;
    present_signals.push('talent_domains');
  } else {
    missing_signals.push('talent_domains');
  }

  if (talent.location_coarse) {
    score += 0.1;
    present_signals.push('talent_location');
  } else {
    missing_signals.push('talent_location');
  }

  if (talent.availability) {
    score += 0.1;
    present_signals.push('talent_availability');
  } else {
    missing_signals.push('talent_availability');
  }

  const rounded = clamp(Math.round(score * 100) / 100, 0, 1);
  const level: MatchConfidenceLevel =
    rounded >= 0.8 ? 'high' : rounded >= 0.5 ? 'medium' : 'low';

  return {
    level,
    score: rounded,
    present_signals,
    missing_signals,
  };
}

function reconcileContributions(
  rawScores: Record<MatchFactorKey, number>,
  weights: MatchWeights,
): { totalScore: number; contributions: Record<MatchFactorKey, number> } {
  const entries = MATCH_FACTOR_KEYS.map((factor, order) => {
    const exact = (rawScores[factor] * weights[factor]) / 100;
    const floored = Math.floor(exact);
    return {
      factor,
      order,
      exact,
      floored,
      fraction: exact - floored,
    };
  });

  const exactSum = entries.reduce((acc, entry) => acc + entry.exact, 0);
  const totalScore = clamp(Math.round(exactSum), 0, 100);
  const floorSum = entries.reduce((acc, entry) => acc + entry.floored, 0);

  const contributions: Record<MatchFactorKey, number> = {
    technical_skills: entries[0].floored,
    related_experience: entries[1].floored,
    seniority: entries[2].floored,
    location_availability: entries[3].floored,
    job_context: entries[4].floored,
  };

  let remainder = totalScore - floorSum;
  if (remainder > 0) {
    const sorted = [...entries].sort((a, b) => {
      if (Math.abs(b.fraction - a.fraction) > 1e-12) {
        return b.fraction - a.fraction;
      }
      return a.order - b.order;
    });
    for (let i = 0; i < sorted.length && remainder > 0; i += 1) {
      contributions[sorted[i].factor] += 1;
      remainder -= 1;
    }
  } else if (remainder < 0) {
    const sorted = [...entries].sort((a, b) => {
      if (Math.abs(a.fraction - b.fraction) > 1e-12) {
        return a.fraction - b.fraction;
      }
      return b.order - a.order;
    });
    for (let i = 0; i < sorted.length && remainder < 0; i += 1) {
      if (contributions[sorted[i].factor] > 0) {
        contributions[sorted[i].factor] -= 1;
        remainder += 1;
      }
    }
  }

  return { totalScore, contributions };
}

export function scoreTalentForJob(
  talent: Talent,
  job: Job,
  weights: MatchWeights,
): ScoredTalentResult {
  const jobProj = projectJobForScoring(job);
  const talentProj = projectTalentForScoring(talent);
  const confidence = computeConfidence(jobProj, talentProj);
  const data_gaps: string[] = [];

  // 1. Technical skills (strict normalized overlap on structured skills arrays)
  const jobSkills = deduplicateSkills(jobProj.skills);
  const talentSkills = deduplicateSkills(talentProj.skills);
  const talentSkillKeys = new Set(talentSkills.map((item) => item.key));
  const matchedSkills: string[] = [];
  const missingSkills: string[] = [];

  for (const skill of jobSkills) {
    if (talentSkillKeys.has(skill.key)) {
      matchedSkills.push(skill.raw);
    } else {
      missingSkills.push(skill.raw);
    }
  }

  if (jobSkills.length === 0) {
    data_gaps.push('job_skills_missing');
  }
  if (talentSkills.length === 0) {
    data_gaps.push('talent_skills_missing');
  }

  const technicalRaw =
    jobSkills.length === 0 ? 0 : Math.round((matchedSkills.length / jobSkills.length) * 100);

  // 2. Related experience (structured role + domains ONLY; raw talent.summary excluded per D2)
  if (talentProj.domains.length === 0) {
    data_gaps.push('experience_domains_missing');
  }
  const jobExpTerms = tokenizeNormalized([jobProj.title, jobProj.team, ...jobProj.skills]);
  const talentExpTokens = tokenizeNormalized([talentProj.role, ...talentProj.domains]).tokenSet;
  const matchedExpTerms = jobExpTerms.tokens.filter((token) => talentExpTokens.has(token));
  const missingExpTerms = jobExpTerms.tokens.filter((token) => !talentExpTokens.has(token));
  const relatedExpRaw =
    jobExpTerms.tokens.length === 0
      ? 0
      : Math.round((matchedExpTerms.length / jobExpTerms.tokens.length) * 100);

  // 3. Seniority (ordinal distance between job and talent)
  const seniorityDelta = SENIORITY_ORDINAL[talentProj.seniority] - SENIORITY_ORDINAL[jobProj.seniority];
  let seniorityRaw: number;
  let seniorityCode: string;
  let seniorityRationale: string;

  if (seniorityDelta === 0) {
    seniorityRaw = 100;
    seniorityCode = 'seniority_exact_match';
    seniorityRationale = `Senioridade estruturada alinhada (${talentProj.seniority} para vaga ${jobProj.seniority}).`;
  } else if (seniorityDelta === 1) {
    seniorityRaw = 85;
    seniorityCode = 'seniority_above_one';
    seniorityRationale = `Senioridade um nível acima da vaga (${talentProj.seniority} para vaga ${jobProj.seniority}).`;
  } else if (seniorityDelta === 2) {
    seniorityRaw = 65;
    seniorityCode = 'seniority_above_two';
    seniorityRationale = `Senioridade dois níveis acima da vaga (${talentProj.seniority} para vaga ${jobProj.seniority}).`;
  } else if (seniorityDelta >= 3) {
    seniorityRaw = 50;
    seniorityCode = 'seniority_above_three_plus';
    seniorityRationale = `Senioridade muito acima da vaga (${talentProj.seniority} para vaga ${jobProj.seniority}).`;
  } else if (seniorityDelta === -1) {
    seniorityRaw = 60;
    seniorityCode = 'seniority_below_one';
    seniorityRationale = `Senioridade um nível abaixo da vaga (${talentProj.seniority} para vaga ${jobProj.seniority}).`;
  } else {
    seniorityRaw = 25;
    seniorityCode = 'seniority_below_two_plus';
    seniorityRationale = `Senioridade abaixo do nível esperado (${talentProj.seniority} para vaga ${jobProj.seniority}).`;
  }

  // 4. Location & availability (coarse work_mode + city/UF + availability bucket; never CEP/street)
  const locEval = evaluateLocationScore(jobProj, talentProj);
  const availScore = parseAvailabilityBucketScore(talentProj.availability);

  if (!jobProj.location_coarse) data_gaps.push('job_location_missing');
  if (!talentProj.location_coarse) data_gaps.push('talent_location_missing');
  if (!talentProj.availability) {
    data_gaps.push('talent_availability_missing');
  } else if (availScore === null) {
    data_gaps.push('talent_availability_unparsed');
  }

  let locAvailRaw: number;
  let locAvailCode: string;
  let locAvailRationale: string;
  const locMatched: string[] = [];
  const locMissing: string[] = [];

  if (locEval.score !== null) {
    if (locEval.mismatch) {
      locMissing.push(`location:${talentProj.location_coarse}`);
    } else {
      locMatched.push(`location:${talentProj.location_coarse}`);
    }
  } else {
    locMissing.push('location_unspecified');
  }

  if (availScore !== null) {
    locMatched.push(`availability:${talentProj.availability}`);
  } else {
    locMissing.push('availability_unspecified');
  }

  if (locEval.score !== null && availScore !== null) {
    locAvailRaw = Math.round(0.6 * locEval.score + 0.4 * availScore);
    locAvailCode = locEval.mismatch ? 'location_mismatch_with_availability' : 'location_and_availability_evaluated';
    locAvailRationale = `Avaliação combinada de modalidade/região (${talentProj.location_coarse}) e disponibilidade informada (${talentProj.availability}).`;
  } else if (locEval.score !== null) {
    locAvailRaw = Math.min(80, locEval.score);
    locAvailCode = 'location_only';
    locAvailRationale = `Avaliação parcial por modalidade/região (${talentProj.location_coarse}); disponibilidade não estruturada.`;
  } else if (availScore !== null) {
    locAvailRaw = Math.round(0.4 * availScore);
    locAvailCode = 'availability_only';
    locAvailRationale = `Avaliação parcial pela disponibilidade informada (${talentProj.availability}); localização não estruturada.`;
  } else {
    locAvailRaw = 0;
    locAvailCode = 'location_availability_missing';
    locAvailRationale = 'Sem dados estruturados suficientes de modalidade/região ou disponibilidade para pontuar este fator.';
  }

  // 5. Job context (job title + team vs talent role + domains)
  const jobCtxTerms = tokenizeNormalized([jobProj.title, jobProj.team]);
  const matchedCtxTerms = jobCtxTerms.tokens.filter((token) => talentExpTokens.has(token));
  const missingCtxTerms = jobCtxTerms.tokens.filter((token) => !talentExpTokens.has(token));
  const jobCtxRaw =
    jobCtxTerms.tokens.length === 0
      ? 0
      : Math.round((matchedCtxTerms.length / jobCtxTerms.tokens.length) * 100);

  const rawScores: Record<MatchFactorKey, number> = {
    technical_skills: clamp(technicalRaw, 0, 100),
    related_experience: clamp(relatedExpRaw, 0, 100),
    seniority: clamp(seniorityRaw, 0, 100),
    location_availability: clamp(locAvailRaw, 0, 100),
    job_context: clamp(jobCtxRaw, 0, 100),
  };

  const { totalScore, contributions } = reconcileContributions(rawScores, weights);

  const lowConfidenceSuffix =
    confidence.level === 'low' ? ' Sinal limitado; requer revisão humana adicional.' : '';

  const factors: MatchFactorBreakdown[] = [
    {
      factor: 'technical_skills',
      raw_score: rawScores.technical_skills,
      weight: weights.technical_skills,
      contribution: contributions.technical_skills,
      matched_items: matchedSkills.map((item) => sanitizeEvidenceText(item, 60)),
      missing_items: missingSkills.map((item) => sanitizeEvidenceText(item, 60)),
      rationale_code:
        jobSkills.length === 0
          ? 'job_skills_empty'
          : matchedSkills.length === jobSkills.length
            ? 'skills_full_match'
            : matchedSkills.length > 0
              ? 'skills_partial_match'
              : 'skills_no_match',
      rationale_pt:
        jobSkills.length === 0
          ? 'A vaga não possui skills estruturadas para comparação direta.'
          : `${matchedSkills.length} de ${jobSkills.length} skills da vaga constam no perfil estruturado.${lowConfidenceSuffix}`,
    },
    {
      factor: 'related_experience',
      raw_score: rawScores.related_experience,
      weight: weights.related_experience,
      contribution: contributions.related_experience,
      matched_items: matchedExpTerms.slice(0, 12).map((item) => sanitizeEvidenceText(item, 40)),
      missing_items: missingExpTerms.slice(0, 12).map((item) => sanitizeEvidenceText(item, 40)),
      rationale_code:
        talentProj.domains.length === 0
          ? 'experience_domains_missing'
          : matchedExpTerms.length > 0
            ? 'experience_structured_overlap'
            : 'experience_no_structured_overlap',
      rationale_pt:
        talentProj.domains.length === 0
          ? `Comparação baseada apenas no cargo estruturado (domínios ausentes).${lowConfidenceSuffix}`
          : `${matchedExpTerms.length} de ${jobExpTerms.tokens.length} termos estruturados da vaga coincidem com cargo e domínios declarados.${lowConfidenceSuffix}`,
    },
    {
      factor: 'seniority',
      raw_score: rawScores.seniority,
      weight: weights.seniority,
      contribution: contributions.seniority,
      matched_items:
        seniorityDelta === 0
          ? [`${talentProj.seniority}`]
          : [],
      missing_items:
        seniorityDelta !== 0
          ? [`vaga:${jobProj.seniority}`, `perfil:${talentProj.seniority}`]
          : [],
      rationale_code: seniorityCode,
      rationale_pt: `${seniorityRationale}${lowConfidenceSuffix}`,
    },
    {
      factor: 'location_availability',
      raw_score: rawScores.location_availability,
      weight: weights.location_availability,
      contribution: contributions.location_availability,
      matched_items: locMatched.map((item) => sanitizeEvidenceText(item, 80)),
      missing_items: locMissing.map((item) => sanitizeEvidenceText(item, 80)),
      rationale_code: locAvailCode,
      rationale_pt: `${locAvailRationale}${lowConfidenceSuffix}`,
    },
    {
      factor: 'job_context',
      raw_score: rawScores.job_context,
      weight: weights.job_context,
      contribution: contributions.job_context,
      matched_items: matchedCtxTerms.slice(0, 10).map((item) => sanitizeEvidenceText(item, 40)),
      missing_items: missingCtxTerms.slice(0, 10).map((item) => sanitizeEvidenceText(item, 40)),
      rationale_code:
        jobCtxTerms.tokens.length === 0
          ? 'job_context_empty'
          : matchedCtxTerms.length > 0
            ? 'job_context_overlap'
            : 'job_context_no_overlap',
      rationale_pt:
        jobCtxTerms.tokens.length === 0
          ? 'Sem termos estruturados de título ou time para comparação contextual.'
          : `${matchedCtxTerms.length} de ${jobCtxTerms.tokens.length} termos do título/time aparecem em cargo e domínios do perfil.${lowConfidenceSuffix}`,
    },
  ];

  const gaps: MatchGaps = {
    missing_skills: missingSkills.map((item) => sanitizeEvidenceText(item, 60)),
    seniority_gap:
      seniorityDelta === 0
        ? null
        : {
            job: jobProj.seniority,
            talent: talentProj.seniority,
            delta: seniorityDelta,
          },
    location_mismatch: locEval.mismatch,
    data_gaps,
  };

  return {
    talent_id: talentProj.talent_id,
    algorithm_version: MATCH_ALGORITHM_VERSION,
    score: totalScore,
    factors,
    gaps,
    confidence,
  };
}

export function rankTalentsForJob(
  talents: readonly Talent[],
  job: Job,
  weights: MatchWeights,
  previousByTalentId?: ReadonlyMap<string, PreviousRankingSnapshot>,
): MatchRankingItem[] {
  const evaluated = talents.map((talent) => {
    const scored = scoreTalentForJob(talent, job, weights);
    const talentProj = projectTalentForScoring(talent);
    return {
      talent_id: talent.talent_id,
      display_name: sanitizeEvidenceText(talent.display_name, 100),
      role: talentProj.role,
      seniority: talent.seniority,
      location: talentProj.location_coarse,
      shortlisted: Boolean(talent.shortlisted),
      scored,
    };
  });

  evaluated.sort((left, right) => {
    if (right.scored.score !== left.scored.score) {
      return right.scored.score - left.scored.score;
    }
    if (right.scored.confidence.score !== left.scored.confidence.score) {
      return right.scored.confidence.score - left.scored.confidence.score;
    }
    if (left.talent_id < right.talent_id) return -1;
    if (left.talent_id > right.talent_id) return 1;
    return 0;
  });

  return evaluated.map((entry, index) => {
    const rank = index + 1;
    const prev = previousByTalentId?.get(entry.talent_id) ?? null;

    return {
      talent_id: entry.talent_id,
      display_name: entry.display_name,
      role: entry.role,
      seniority: entry.seniority,
      location: entry.location,
      shortlisted: entry.shortlisted,
      score: entry.scored.score,
      rank,
      previous_rank: prev ? prev.rank : null,
      rank_delta: prev ? prev.rank - rank : null,
      previous_score: prev ? prev.score : null,
      score_delta: prev ? entry.scored.score - prev.score : null,
      factors: entry.scored.factors,
      gaps: entry.scored.gaps,
      confidence: entry.scored.confidence,
    };
  });
}
