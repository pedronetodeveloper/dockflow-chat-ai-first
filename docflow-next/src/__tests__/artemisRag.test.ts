import { describe, expect, it } from 'vitest';
import { FakeRagAdapter, indexMaskedChunksInRag } from '@/lib/agent/rag';
import { createLocalDocumentTools } from '@/lib/agent/tools/documentTools';

describe('Artemis RAG adapter', () => {
  it('registers rag_search alongside lexical document_search', () => {
    const tools = createLocalDocumentTools();
    expect(Object.keys(tools).sort()).toEqual(['document_search', 'rag_search']);
  });

  it('indexes masked chunks with a fake embedding provider', async () => {
    const rag = new FakeRagAdapter();
    await indexMaskedChunksInRag({
      companyId: 'company_a',
      documentId: 'doc-a',
      talentId: 'talent-a',
      chunks: [{ chunk_id: '0', text: 'Texto mascarado sem PII' }],
      ragAdapter: rag,
      embeddingProvider: { embed: async () => [1, 0, 0] },
    });

    await expect(rag.search('company_a', [1, 0, 0])).resolves.toMatchObject([
      { document_id: 'doc-a:0', talent_id: 'talent-a' },
    ]);
  });

  it('isolates tenant documents and deletes only the requested document', async () => {
    const rag = new FakeRagAdapter();
    await rag.upsert({
      document_id: 'doc-a',
      company_id: 'company_a',
      talent_id: 'talent-a',
      text: 'TypeScript and React engineer',
      vector: [1, 0, 0],
    });
    await rag.upsert({
      document_id: 'doc-b',
      company_id: 'company_b',
      talent_id: 'talent-b',
      text: 'Python and AWS engineer',
      vector: [0, 1, 0],
    });

    await expect(rag.search('company_a', [1, 0, 0])).resolves.toMatchObject([
      { document_id: 'doc-a', talent_id: 'talent-a' },
    ]);
    await expect(rag.search('company_b', [1, 0, 0])).resolves.toMatchObject([
      { document_id: 'doc-b', talent_id: 'talent-b' },
    ]);

    await rag.deleteDocument('company_a', 'doc-a');
    await expect(rag.search('company_a', [1, 0, 0])).resolves.toEqual([]);
  });
});
