import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import type { RequestContext } from '@/lib/auth/context';
import { listMatches } from '@/lib/matches';
import { getCandidateExplanation } from '@/lib/matching/rankings';
import { resolveTalentIdByName } from '@/lib/talents';

export function createLocalMatchTools({ ctx }: { ctx?: RequestContext } = {}): ToolSet {
  return {
    match_explain: tool({
      description:
        'Propósito: explica de forma determinística por que um candidato obteve determinado score em uma vaga, mostrando fator, peso, contribuição, itens encontrados, lacunas, confiança e posição no ranking. Tenant: servidor restringe vaga e talento ao tenant atual. Inputs: job_id e talent_name. Use o nome informado pelo usuário. Não aceite nem invente talent_id; IDs exibidos podem estar mascarados. Use quando perguntar por quê, como chegou ao score ou quais fatores justificam o ranking. Nunca usar atributos protegidos.',
      inputSchema: z.object({
        job_id: z.string().trim().min(1).max(256).regex(/^JOB_[A-Za-z0-9_-]{1,128}$/),
        talent_name: z.string().trim().min(1).max(160),
        ranking_version: z.number().int().min(1).optional(),
      }).strict(),
      execute: async ({ job_id, talent_name, ranking_version }) => {
        if (!ctx) throw new Error('Contexto autorizado da sessão é obrigatório para explicar match.');

        const resolvedTalentId = await resolveTalentIdByName(talent_name, ctx);
        if (!resolvedTalentId) throw new Error(`Talento não localizado pelo nome autorizado: ${talent_name}`);

        const explanation = await getCandidateExplanation(ctx, job_id, resolvedTalentId, {
          rankingVersion: ranking_version,
        });
        const item = explanation.item;
        return {
          job_id: explanation.job_id,
          talent_id: explanation.talent_id,
          display_name: item.display_name,
          role: item.role,
          location: item.location,
          skills: item.factors.find((factor) => factor.factor === 'technical_skills')?.matched_items ?? [],
          score: item.score,
          rank: item.rank,
          rank_delta: item.rank_delta,
          score_delta: item.score_delta,
          source: explanation.source,
          ranking_version: explanation.ranking?.ranking_version ?? null,
          confidence: item.confidence,
          factors: item.factors,
          gaps: item.gaps,
        };
      },
    }),
    job_matches: tool({
      description:
        'Propósito: lista matches profissionais autorizados para uma vaga específica. Tenant: servidor restringe vaga e talentos ao tenant atual. Inputs: objeto estrito com job_id no formato JOB_<id> e limit inteiro opcional de 1 a 100. Output: vaga e lista rastreável de talent_id, score/evidência profissional e dados permitidos. PII/segurança: não expor PII; nunca usar atributos protegidos em ranking, score ou seleção.',
      inputSchema: z.object({
        job_id: z.string().trim().min(1).max(256).regex(/^JOB_[A-Za-z0-9_-]{1,128}$/),
        limit: z.number().int().min(1).max(100).optional(),
      }).strict(),
      execute: async ({ job_id, limit }) => listMatches(job_id, { limit }, ctx),
    }),
  };
}
