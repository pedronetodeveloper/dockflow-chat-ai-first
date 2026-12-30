import {
  classifyHeaderBlock,
  normalizeHeaderKey,
  PII_HEADER_TOKENS,
  PROTECTED_ATTRIBUTE_HEADER_TOKENS,
  PROTECTED_PHRASES,
  scanCellForPii,
} from '@/lib/imports/piiGuard';
import type { Job } from '@/lib/jobs';
import { MatchGuardrailError, type MatchWeights } from '@/lib/matching/schemas';
import { maskText } from '@/lib/moderation';
import type { Talent } from '@/lib/talents';

export type WorkMode = 'remoto' | 'hibrido' | 'presencial';

export interface CoarseLocationProjection {
  coarse: string;
  work_mode: WorkMode | null;
  region_tokens: string[];
}

export interface JobScoringProjection {
  job_id: string;
  title: string;
  team: string;
  seniority: Job['seniority'];
  skills: string[];
  location_coarse: string;
  work_mode: WorkMode | null;
  region_tokens: string[];
}

export interface TalentScoringProjection {
  talent_id: string;
  role: string;
  seniority: Talent['seniority'];
  skills: string[];
  domains: string[];
  location_coarse: string;
  work_mode: WorkMode | null;
  region_tokens: string[];
  availability: string;
}

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const MATCH_PROXY_TOKENS = new Set<string>([
  'universidade',
  'faculdade',
  'escola',
  'school',
  'college',
  'ano_formatura',
  'graduation_year',
  'foto',
  'photo',
  'pronome',
  'pronoun',
  'salario_anterior',
  'previous_salary',
  'ultima_remuneracao',
  'filhos',
  'children',
  'gestante',
  'sindicalizado',
  'union',
  'codigo_postal',
  'cep',
  'zip',
  'bairro',
  'neighborhood',
  'nacionalidade',
  'estado_civil',
  'raca',
  'genero',
  'idade',
  'pcd',
  'deficiencia',
  'religiao',
  'orientacao_sexual',
]);

const MATCH_PROXY_PHRASES = [
  'ano_formatura',
  'ano_de_formatura',
  'graduation_year',
  'salario_anterior',
  'previous_salary',
  'ultima_remuneracao',
  'codigo_postal',
  'estado_civil',
  'marital_status',
  'orientacao_sexual',
  'sexual_orientation',
];

const CONTROL_AND_BIDI_RE = /[\u0000-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
const HTML_TAG_RE = /<[^>]*>/g;
const CEP_PATTERN_RE = /\b\d{5}-?\d{3}\b/g;
const STREET_SEGMENT_RE =
  /\b(?:rua|av\.?|avenida|alameda|travessa|logradouro|estrada|rodovia|apto\.?|apartamento|bloco|bairro|numero|n[º°])\b[^·,|/;]*/gi;
const EXTENDED_PII_TAGS = new Set(['cpf', 'cnpj', 'rg', 'cep', 'address', 'birthdate']);

const DEFAULT_PROTECTED_SUGGESTION_PT =
  'Use apenas critérios objetivos relacionados à vaga, como competências técnicas, experiência em domínios, senioridade, modelo de trabalho e disponibilidade.';

const DEFAULT_PROXY_SUGGESTION_PT =
  'Remova atributos indiretos ou proxies (como instituição de ensino, ano de formatura, salário anterior ou CEP/bairro) e priorize habilidades técnicas, escopo e senioridade.';

function hasNormalizedPhrase(normalized: string, phrases: readonly string[]): boolean {
  for (const phrase of phrases) {
    if (
      normalized === phrase ||
      normalized.startsWith(`${phrase}_`) ||
      normalized.endsWith(`_${phrase}`) ||
      normalized.includes(`_${phrase}_`)
    ) {
      return true;
    }
  }
  return false;
}

function classifyKeyRisk(key: string): 'protected_attribute_blocked' | 'proxy_attribute_blocked' | null {
  const raw = key.trim().toLowerCase();
  if (FORBIDDEN_PROTO_KEYS.has(raw)) {
    return 'protected_attribute_blocked';
  }

  const normalized = normalizeHeaderKey(key);
  if (!normalized) {
    return null;
  }

  if (FORBIDDEN_PROTO_KEYS.has(normalized)) {
    return 'protected_attribute_blocked';
  }

  const headerBlock = classifyHeaderBlock(key);
  if (headerBlock.blocked) {
    return 'protected_attribute_blocked';
  }

  if (MATCH_PROXY_TOKENS.has(normalized) || hasNormalizedPhrase(normalized, MATCH_PROXY_PHRASES)) {
    return 'proxy_attribute_blocked';
  }

  const tokens = normalized.split('_').filter(Boolean);
  for (const token of tokens) {
    if (PII_HEADER_TOKENS.has(token) || PROTECTED_ATTRIBUTE_HEADER_TOKENS.has(token)) {
      return 'protected_attribute_blocked';
    }
    if (MATCH_PROXY_TOKENS.has(token)) {
      return 'proxy_attribute_blocked';
    }
  }

  return null;
}

export function assertNoProtectedOrProxyKeys(
  input: unknown,
  seen: WeakSet<object> = new WeakSet(),
  depth = 0,
): void {
  if (input === null || input === undefined || typeof input !== 'object') {
    return;
  }
  if (depth > 16 || seen.has(input)) {
    return;
  }
  seen.add(input);

  if (Array.isArray(input)) {
    for (const item of input) {
      assertNoProtectedOrProxyKeys(item, seen, depth + 1);
    }
    return;
  }

  const record = input as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(record)) {
    const risk = classifyKeyRisk(key);
    if (risk === 'protected_attribute_blocked') {
      throw new MatchGuardrailError(
        'protected_attribute_blocked',
        'Campo bloqueado pelos guardrails de dados pessoais ou atributos protegidos.',
        DEFAULT_PROTECTED_SUGGESTION_PT,
      );
    }
    if (risk === 'proxy_attribute_blocked') {
      throw new MatchGuardrailError(
        'proxy_attribute_blocked',
        'Campo bloqueado por representar atributo proxy indireto não permitido no matching.',
        DEFAULT_PROXY_SUGGESTION_PT,
      );
    }
    assertNoProtectedOrProxyKeys(record[key], seen, depth + 1);
  }
}

export function assertCleanMatchText(text: string, fieldLabel: string): void {
  if (!text || !text.trim()) {
    return;
  }

  const piiTags = scanCellForPii(text);
  if (piiTags.length > 0) {
    throw new MatchGuardrailError(
      'protected_attribute_blocked',
      `O campo ${fieldLabel} contém padrão de dado pessoal não permitido.`,
      'Remova dados pessoais (como CPF, CNPJ, RG, e-mail, telefone, endereço ou CEP) e descreva apenas critérios profissionais da vaga.',
    );
  }

  const normalized = normalizeHeaderKey(text);
  if (!normalized) {
    return;
  }

  if (hasNormalizedPhrase(normalized, PROTECTED_PHRASES)) {
    throw new MatchGuardrailError(
      'protected_attribute_blocked',
      `O campo ${fieldLabel} menciona atributo protegido ou dado pessoal não permitido no matching.`,
      DEFAULT_PROTECTED_SUGGESTION_PT,
    );
  }

  if (hasNormalizedPhrase(normalized, MATCH_PROXY_PHRASES)) {
    throw new MatchGuardrailError(
      'proxy_attribute_blocked',
      `O campo ${fieldLabel} menciona critério proxy não permitido no matching.`,
      DEFAULT_PROXY_SUGGESTION_PT,
    );
  }

  const tokens = normalized.split('_').filter(Boolean);
  for (const token of tokens) {
    if (PROTECTED_ATTRIBUTE_HEADER_TOKENS.has(token) || PII_HEADER_TOKENS.has(token)) {
      throw new MatchGuardrailError(
        'protected_attribute_blocked',
        `O campo ${fieldLabel} menciona atributo protegido ou dado pessoal não permitido no matching.`,
        DEFAULT_PROTECTED_SUGGESTION_PT,
      );
    }
    if (MATCH_PROXY_TOKENS.has(token)) {
      throw new MatchGuardrailError(
        'proxy_attribute_blocked',
        `O campo ${fieldLabel} menciona critério proxy não permitido no matching.`,
        DEFAULT_PROXY_SUGGESTION_PT,
      );
    }
  }
}

function stripUnsafeMarkup(value: string): string {
  return value
    .replace(HTML_TAG_RE, ' ')
    .replace(CONTROL_AND_BIDI_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function sanitizeEvidenceText(value: string, maxLen = 120): string {
  if (!value) {
    return '';
  }

  const stripped = stripUnsafeMarkup(value);
  if (!stripped) {
    return '';
  }

  const initialTags = scanCellForPii(stripped);
  if (initialTags.some((tag) => EXTENDED_PII_TAGS.has(tag))) {
    return '[dados protegidos omitidos]';
  }

  const masked = stripUnsafeMarkup(maskText(stripped));
  const residualTags = scanCellForPii(masked);
  if (residualTags.some((tag) => EXTENDED_PII_TAGS.has(tag))) {
    return '[dados protegidos omitidos]';
  }

  if (masked.length <= maxLen) {
    return masked;
  }
  return `${masked.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
}

function detectWorkMode(normalized: string): WorkMode | null {
  if (/\b(?:remoto|remota|remote|home_office|anywhere)\b/.test(normalized) || normalized.includes('remoto') || normalized.includes('remote')) {
    return 'remoto';
  }
  if (normalized.includes('hibrido') || normalized.includes('hybrid')) {
    return 'hibrido';
  }
  if (normalized.includes('presencial') || normalized.includes('onsite') || normalized.includes('on_site')) {
    return 'presencial';
  }
  return null;
}

const REGION_IGNORE_TOKENS = new Set([
  'remoto',
  'remota',
  'remote',
  'hibrido',
  'hibrida',
  'hybrid',
  'presencial',
  'onsite',
  'on',
  'site',
  'home',
  'office',
  'anywhere',
  'brasil',
  'brazil',
  'br',
  'de',
  'da',
  'do',
]);

const WORK_MODE_LABELS: Record<WorkMode, string> = {
  remoto: 'remoto',
  hibrido: 'híbrido',
  presencial: 'presencial',
};

export function sanitizeLocationForScoring(rawLocation: string): CoarseLocationProjection {
  if (!rawLocation || !rawLocation.trim()) {
    return { coarse: '', work_mode: null, region_tokens: [] };
  }

  const stripped = stripUnsafeMarkup(rawLocation)
    .replace(CEP_PATTERN_RE, ' ')
    .replace(STREET_SEGMENT_RE, ' ');

  const sanitizedBase = sanitizeEvidenceText(stripped, 80);
  if (!sanitizedBase || sanitizedBase === '[dados protegidos omitidos]') {
    return { coarse: '', work_mode: null, region_tokens: [] };
  }

  const normalized = normalizeHeaderKey(sanitizedBase);
  const work_mode = detectWorkMode(normalized);

  const segments = sanitizedBase
    .split(/[·,|/;]+/)
    .map((segment) => segment.trim())
    .filter(Boolean);

  const citySegments: string[] = [];
  const regionSet = new Set<string>();

  for (const segment of segments) {
    const segNorm = normalizeHeaderKey(segment);
    if (!segNorm) continue;
    if (/^\d+$/.test(segNorm)) continue;

    const segTokens = segNorm.split('_').filter(Boolean);
    const nonModeTokens = segTokens.filter((token) => !REGION_IGNORE_TOKENS.has(token) && !/^\d+$/.test(token));
    if (nonModeTokens.length > 0) {
      for (const token of nonModeTokens) {
        regionSet.add(token);
      }
      const cleanedSegment = segment
        .replace(/\b(?:remoto|remota|remote|h[ií]brido|h[ií]brida|hybrid|presencial|on-?site|home\s+office)\b/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (cleanedSegment && !/^\d+$/.test(cleanedSegment)) {
        citySegments.push(cleanedSegment);
      }
    }
  }

  const region_tokens = Array.from(regionSet);
  const coarseParts: string[] = [];
  if (citySegments.length > 0) {
    coarseParts.push(citySegments.slice(0, 2).join(' · '));
  }
  if (work_mode) {
    coarseParts.push(WORK_MODE_LABELS[work_mode]);
  }

  const coarse = sanitizeEvidenceText(coarseParts.join(' · '), 80);
  return { coarse, work_mode, region_tokens };
}

export function projectJobForScoring(job: Job): JobScoringProjection {
  const loc = sanitizeLocationForScoring(job.location);
  return {
    job_id: job.job_id,
    title: sanitizeEvidenceText(job.title, 120),
    team: sanitizeEvidenceText(job.team, 80),
    seniority: job.seniority,
    skills: job.skills.map((skill) => sanitizeEvidenceText(skill, 60)).filter(Boolean),
    location_coarse: loc.coarse,
    work_mode: loc.work_mode,
    region_tokens: loc.region_tokens,
  };
}

export function projectTalentForScoring(talent: Talent): TalentScoringProjection {
  const loc = sanitizeLocationForScoring(talent.location);
  return {
    talent_id: talent.talent_id,
    role: sanitizeEvidenceText(talent.role, 120),
    seniority: talent.seniority,
    skills: talent.skills.map((skill) => sanitizeEvidenceText(skill, 60)).filter(Boolean),
    domains: talent.domains.map((domain) => sanitizeEvidenceText(domain, 60)).filter(Boolean),
    location_coarse: loc.coarse,
    work_mode: loc.work_mode,
    region_tokens: loc.region_tokens,
    availability: sanitizeEvidenceText(talent.availability, 60),
  };
}

export function computeWeightSum(weights: MatchWeights): number {
  return (
    weights.technical_skills +
    weights.related_experience +
    weights.seniority +
    weights.location_availability +
    weights.job_context
  );
}

export function validateWeightSum(weights: MatchWeights): { sum: number; delta: number } {
  const sum = computeWeightSum(weights);
  const delta = sum - 100;
  if (sum !== 100) {
    throw new MatchGuardrailError(
      'weight_sum_invalid',
      `A soma dos pesos deve ser 100%. Diferença atual: ${delta > 0 ? `+${delta}` : delta} pontos.`,
      'Ajuste os cinco fatores até que a soma exata seja 100 pontos inteiros.',
    );
  }
  return { sum, delta };
}
