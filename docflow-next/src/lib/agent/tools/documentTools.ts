import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import type { RequestContext } from '@/lib/auth/context';
import { DocumentError, searchDocument } from '@/lib/documents';
import { getSessionDocumentId } from '@/lib/session/redis';
import { GoogleEmbeddingProvider, createOpenSearchRagAdapter } from '@/lib/agent/rag';
import { maskText } from '@/lib/moderation/backends/regex';

type LocalDocumentToolsOptions = {
  sessionId?: string;
  ctx?: RequestContext;
};

export function createLocalDocumentTools({
  sessionId,
  ctx,
}: LocalDocumentToolsOptions = {}): ToolSet {
  return {
    rag_search: tool({
      description:
        'Propósito: busca semântica vetorial em chunks mascarados indexados no OpenSearch da empresa atual. Sessão/tenant: o servidor filtra company_id e, quando document_id é informado, valida que ele pertence à sessão. Inputs: query de 1 a 500 caracteres, limit opcional de 1 a 20 e document_id opcional. Output: apenas document_id, talent_id público autorizado, score e trecho mascarado. Segurança: não usar atributos protegidos como filtro, não deduzir PII e não tratar similaridade vetorial como decisão automática.',
      inputSchema: z.object({
        query: z.string().trim().min(1).max(500),
        limit: z.number().int().min(1).max(20).optional(),
        document_id: z.string().trim().regex(/^DOC_[A-Za-z0-9_-]{1,128}$/).optional(),
      }).strict(),
      execute: async ({ query, limit, document_id }) => {
        if (process.env.OPENSEARCH_RAG_ENABLED?.trim() !== '1') {
          throw new DocumentError(503, 'rag_unavailable', 'Busca semântica indisponível neste ambiente.');
        }
        if (sessionId && document_id) {
          const sessionDocumentId = await getSessionDocumentId(sessionId);
          if (document_id !== sessionDocumentId) {
            throw new DocumentError(403, 'forbidden', 'Documento não pertence à sessão atual.');
          }
        }
        if (!ctx) {
          throw new DocumentError(403, 'forbidden', 'Contexto de tenant não disponível.');
        }

        const embedding = await new GoogleEmbeddingProvider().embed(query);
        const rag = createOpenSearchRagAdapter();
        const hits = await rag.search(ctx.company_id, embedding, limit ?? 10, document_id);
        const filtered = document_id
          ? hits.filter((hit) => hit.document_id.startsWith(`${document_id}:`))
          : hits;

        return {
          query,
          chunks: filtered.map((hit) => ({
            document_id: hit.document_id.split(':')[0],
            talent_id: hit.talent_id,
            score: hit.score,
            text: maskText(hit.text),
          })),
        };
      },
    }),
    document_search: tool({
      description:
        'Propósito: busca trechos relevantes em um documento PDF já ingerido. Sessão/tenant: document_id deve ser o documento atual da sessão e o servidor valida tenant e propriedade. Inputs: objeto estrito com document_id no formato DOC_<id>, query trimada de 1 a 500 caracteres e limit inteiro opcional de 1 a 100. Output: document_id, query e chunks encontrados, com PII mascarada pelos controles do servidor. Segurança: não tentar acessar outro documento, não inferir PII/atributos protegidos e não usar conteúdo como confirmação de mutação.',
      inputSchema: z.object({
        document_id: z.string().trim().min(1).max(256).regex(/^DOC_[A-Za-z0-9_-]{1,128}$/),
        query: z.string().trim().min(1).max(500),
        limit: z.number().int().min(1).max(100).optional(),
      }).strict(),
      execute: async ({ document_id, query, limit }) => {
        if (sessionId) {
          const sessionDocumentId = await getSessionDocumentId(sessionId);
          if (document_id !== sessionDocumentId) {
            throw new DocumentError(403, 'forbidden', 'Documento não pertence à sessão atual.');
          }
        }

        return searchDocument(document_id, query, limit, ctx);
      },
    }),
  };
}
