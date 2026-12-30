import { DEFAULT_MATCH_WEIGHTS, MatchWeightsSchema, type MatchWeights } from '@/lib/matching/schemas';

export interface RecommendedMatchPresetTemplate {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly weights: MatchWeights;
}

export const RECOMMENDED_MATCH_PRESET_TEMPLATES: readonly RecommendedMatchPresetTemplate[] = [
  {
    slug: 'equilibrado',
    name: 'Equilibrado',
    description: 'Distribuição padrão entre competências técnicas, experiência em domínios, senioridade, modalidade e contexto da vaga.',
    weights: MatchWeightsSchema.parse({ ...DEFAULT_MATCH_WEIGHTS }),
  },
  {
    slug: 'perfil-tecnico',
    name: 'Perfil Técnico',
    description: 'Prioriza aderência direta às habilidades técnicas exigidas pela vaga, mantendo peso relevante em experiência relacionada.',
    weights: MatchWeightsSchema.parse({
      technical_skills: 55,
      related_experience: 20,
      seniority: 10,
      location_availability: 5,
      job_context: 10,
    }),
  },
  {
    slug: 'lideranca',
    name: 'Liderança',
    description: 'Equilibra experiência em domínios, senioridade e contexto de time para posições de referência técnica ou coordenação.',
    weights: MatchWeightsSchema.parse({
      technical_skills: 20,
      related_experience: 30,
      seniority: 25,
      location_availability: 5,
      job_context: 20,
    }),
  },
  {
    slug: 'alta-senioridade',
    name: 'Alta Senioridade',
    description: 'Dá maior destaque ao nível de senioridade e vivência nos domínios estruturados da vaga.',
    weights: MatchWeightsSchema.parse({
      technical_skills: 25,
      related_experience: 25,
      seniority: 35,
      location_availability: 5,
      job_context: 10,
    }),
  },
  {
    slug: 'vaga-remota',
    name: 'Vaga Remota',
    description: 'Valoriza modalidade de trabalho, disponibilidade informada e aderência técnica para equipes distribuídas.',
    weights: MatchWeightsSchema.parse({
      technical_skills: 35,
      related_experience: 20,
      seniority: 10,
      location_availability: 25,
      job_context: 10,
    }),
  },
];
