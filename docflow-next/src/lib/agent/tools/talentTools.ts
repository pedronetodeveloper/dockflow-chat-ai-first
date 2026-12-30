import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import type { RequestContext } from '@/lib/auth/context';
import { DocumentError, registerTalentFromDocument } from '@/lib/documents';
import { maskText } from '@/lib/moderation/backends/regex';
import { getSessionDocumentId } from '@/lib/session/redis';
import { getTalent, resolveTalentIdByName, searchTalents, shortlistTalent } from '@/lib/talents';

const optionalSearchTermSchema = z.string().trim().min(1).max(500).optional();

const TalentSearchInputSchema = z.object({
  query: optionalSearchTermSchema,
  skills: z.array(z.string().trim().min(1).max(100)).min(1).max(20).optional(),
  seniority: z.string().trim().min(1).max(100).optional(),
  domain: optionalSearchTermSchema,
  location: optionalSearchTermSchema,
}).strict();

function maskProposedValue(value: unknown): unknown {
  if (typeof value === 'string') {
    return maskText(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => maskProposedValue(item));
  }
  if (typeof value === 'object' && value !== null) {
    const masked: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      masked[key] = maskProposedValue(entry);
    }
    return masked;
  }
  return value;
}

export function createLocalTalentTools({
  sessionId,
  ctx,
}: { sessionId?: string; ctx?: RequestContext } = {}): ToolSet {
  return {
    talent_search: tool({
      description:
        'Propósito: busca talentos no pool por texto profissional, skills, senioridade, domínio ou localização. Tenant: servidor restringe resultados ao tenant atual. Inputs: objeto estrito com query/domain/location de 1 a 500 caracteres, seniority de 1 a 100 caracteres e skills como array de 1 a 20 strings de até 100 caracteres. Output: talent_id autoritativo, nome público mascarado, score, resumo e dados profissionais autorizados. PII/segurança: não receber e-mail, CPF, telefone, atributos protegidos ou critérios sensíveis; não inferir adequação por atributos protegidos.',
      inputSchema: TalentSearchInputSchema,
      execute: async (input) => {
        const baseFilters = {
          q: input.query,
          domain: input.domain,
          seniority: input.seniority,
          location: input.location,
        };

        let talents = await searchTalents(baseFilters, ctx);
        if (input.skills?.length) {
          const skillMatches = await Promise.all(
            input.skills.map((skill) => searchTalents({ ...baseFilters, skill }, ctx)),
          );
          const allowedIds = skillMatches.reduce<Set<string> | null>((intersection, matches) => {
            const ids = new Set(matches.map((talent) => talent.talent_id));
            return intersection === null
              ? ids
              : new Set([...intersection].filter((talentId) => ids.has(talentId)));
          }, null);

          const allowed = allowedIds ?? new Set<string>();
          talents = talents.filter((talent) => allowed.has(talent.talent_id));
        }

        return talents.map((talent) => ({
          talent_id: talent.talent_id,
          display_name: talent.display_name,
          score: talent.match_ats,
          summary: talent.summary,
        }));
      },
    }),
    talent_get_profile: tool({
      description:
        'Propósito: obtém o perfil público autorizado de um talento pelo nome ou pelo ID real. Tenant: servidor valida o talento no tenant atual. Inputs: talent_name ou talent_id real. IDs exibidos ao usuário podem estar mascarados e nunca devem ser reutilizados. Quando houver nome, use talent_name. Output: perfil público com PII já mascarada pelo servidor. Segurança: não solicitar PII direta nem usar atributos protegidos em comparação ou ranking.',
      inputSchema: z.object({
        talent_name: z.string().trim().min(1).max(160).optional(),
        talent_id: z.string().trim().min(1).max(256).regex(/^TAL_[A-Za-z0-9_-]{1,128}$/).optional(),
      }).strict().refine((input) => input.talent_name !== undefined || input.talent_id !== undefined, {
        message: 'Informe talent_name ou talent_id real.',
      }),
      execute: async ({ talent_name, talent_id }) => {
        const resolvedTalentId = talent_name
          ? await resolveTalentIdByName(talent_name, ctx)
          : talent_id;
        if (!resolvedTalentId) throw new Error(`Talento não localizado${talent_name ? ` pelo nome: ${talent_name}` : ''}.`);
        return getTalent(resolvedTalentId, ctx);
      },
    }),
    talent_shortlist: tool({
      description:
        'Propósito: adiciona um talento à shortlist da sessão/tenant com observação opcional. Tenant: servidor valida talent_id e escopo do tenant. Inputs: objeto estrito com talent_id no formato TAL_<id> e note opcional/null de até 500 caracteres. Output: talent_id, status de shortlist e observação mascarada quando houver PII. Confirmação/segurança: mutações sensíveis seguem confirmação server-owned; não incluir PII ou atributos protegidos na observação ou usar a shortlist para decisão discriminatória.',
      inputSchema: z.object({
        talent_id: z.string().trim().min(1).max(256).regex(/^TAL_[A-Za-z0-9_-]{1,128}$/),
        note: z.string().trim().max(500).nullable().optional(),
      }).strict(),
      execute: async ({ talent_id, note }) => {
        const result = await shortlistTalent(talent_id, note, ctx);

        return {
          ...result,
          note: result.note === null ? null : maskText(result.note),
        };
      },
    }),
    talent_register_from_document: tool({
      description:
        'Propósito: produz uma proposta ou registra um talento a partir de um PDF ingerido. Sessão/tenant: document_id deve pertencer ao documento autorizado da sessão atual e o servidor valida tenant e propriedade. Inputs: somente document_id, job_id, confirm e proposed. Não adicionar name ou campos técnicos extras. Output: proposta ou resultado registrado, com PII mascarada/filtrada conforme controles server-owned. Confirmação/segurança: sem confirm=true não persiste; toda persistência requer confirmação independente e auditoria do servidor. Não enviar PII desnecessária nem atributos protegidos.',
      inputSchema: z.object({
        document_id: z.string().trim().min(1).max(256).regex(/^DOC_[A-Za-z0-9_-]{1,128}$/),
        job_id: z.string().trim().min(1).max(256).regex(/^JOB_[A-Za-z0-9_-]{1,128}$/).nullable().optional(),
        confirm: z.boolean().optional(),
        proposed: z.record(z.unknown()).nullable().optional(),
        name: z.string().trim().min(1).max(128).optional(),
      }).strict(),
      execute: async (input) => {
        if (sessionId) {
          const sessionDocumentId = await getSessionDocumentId(sessionId);
          if (input.document_id !== sessionDocumentId) {
            throw new DocumentError(403, 'forbidden', 'Documento não pertence à sessão atual.');
          }
        }
        const result = await registerTalentFromDocument(input, ctx);
        return {
          ...result,
          proposed: maskProposedValue(result.proposed) as Record<string, unknown>,
        };
      },
    }),
  };
}
