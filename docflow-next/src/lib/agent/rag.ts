import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { Client } from '@opensearch-project/opensearch';
import { embed } from 'ai';
import { z } from 'zod';
import { getMongoDb, isMemoryStubMode } from '@/lib/db/mongo';

export const RagDocumentSchema = z.object({
  document_id: z.string().min(1).max(128),
  company_id: z.string().min(1).max(128),
  talent_id: z.string().min(1).max(128),
  text: z.string().min(1).max(50_000),
  vector: z.array(z.number()).min(1).max(4096),
}).strict();

export type RagDocument = z.infer<typeof RagDocumentSchema>;

export interface RagSearchResult {
  document_id: string;
  talent_id: string;
  score: number;
  text: string;
}

export interface EmbeddingProvider {
  embed(text: string): Promise<number[]>;
}

export class GoogleEmbeddingProvider implements EmbeddingProvider {
  constructor(
    private readonly modelId = process.env.GOOGLE_EMBEDDING_MODEL?.trim() || 'gemini-embedding-001',
    private readonly outputDimensionality = Number(process.env.OPENSEARCH_RAG_DIMENSIONS ?? 768),
  ) {}

  async embed(text: string): Promise<number[]> {
    const apiKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim();
    if (!apiKey) {
      throw new Error('GOOGLE_EMBEDDING_API_KEY_NOT_CONFIGURED');
    }
    const google = createGoogleGenerativeAI({ apiKey });
    const model = google.embeddingModel(this.modelId);
    const result = await embed({
      model,
      value: text,
      providerOptions: {
        google: {
          outputDimensionality: this.outputDimensionality,
          taskType: 'RETRIEVAL_DOCUMENT',
        },
      },
    });
    return result.embedding;
  }
}

export interface RagAdapter {
  upsert(document: RagDocument): Promise<void>;
  search(companyId: string, vector: number[], limit?: number, documentId?: string): Promise<RagSearchResult[]>;
  deleteDocument(companyId: string, documentId: string): Promise<void>;
}

export class FakeRagAdapter implements RagAdapter {
  private readonly documents = new Map<string, RagDocument>();

  async upsert(document: RagDocument): Promise<void> {
    const parsed = RagDocumentSchema.parse(document);
    this.documents.set(`${parsed.company_id}:${parsed.document_id}`, parsed);
  }

  async search(companyId: string, vector: number[], limit = 10, documentId?: string): Promise<RagSearchResult[]> {
    const boundedLimit = Math.max(1, Math.min(50, limit));
    return [...this.documents.values()]
      .filter((document) => document.company_id === companyId)
      .filter((document) => !documentId || document.document_id.startsWith(`${documentId}:`))
      .map((document) => ({
        document_id: document.document_id,
        talent_id: document.talent_id,
        score: cosineSimilarity(vector, document.vector),
        text: document.text,
      }))
      .sort((left, right) => right.score - left.score)
      .slice(0, boundedLimit);
  }

  async deleteDocument(companyId: string, documentId: string): Promise<void> {
    this.documents.delete(`${companyId}:${documentId}`);
  }

  clear(): void {
    this.documents.clear();
  }
}

export class OpenSearchRagAdapter implements RagAdapter {
  constructor(
    private readonly client: Client,
    private readonly indexName = 'docflow-rag',
  ) {}

  async upsert(document: RagDocument): Promise<void> {
    await this.ensureIndex();
    const parsed = RagDocumentSchema.parse(document);
    await this.client.index({
      index: this.indexName,
      id: `${parsed.company_id}:${parsed.document_id}`,
      body: parsed,
      refresh: 'wait_for',
    });
  }

  async search(companyId: string, vector: number[], limit = 10, documentId?: string): Promise<RagSearchResult[]> {
    await this.ensureIndex();
    const boundedLimit = Math.max(1, Math.min(50, limit));
    const response = await this.client.search({
      index: this.indexName,
      body: {
        size: boundedLimit,
        query: {
          bool: {
            filter: [{ term: { company_id: companyId } }],
            must: [{
              knn: {
                vector: {
                  vector,
                  k: boundedLimit,
                },
              },
            }],
          },
        },
      },
    });

    const hits = (response.body as { hits?: { hits?: Array<{ _source?: unknown; _score?: number }> } }).hits?.hits ?? [];
    return hits.flatMap((hit) => {
      const parsed = RagDocumentSchema.safeParse(hit._source);
      if (!parsed.success) return [];
      return [{
        document_id: parsed.data.document_id,
        talent_id: parsed.data.talent_id,
        score: typeof hit._score === 'number' ? hit._score : 0,
        text: parsed.data.text,
      }];
    });
  }

  private async ensureIndex(): Promise<void> {
    const exists = await this.client.indices.exists({ index: this.indexName });
    if (exists.statusCode === 200) return;
    await this.client.indices.create({
      index: this.indexName,
      body: {
        settings: { 'index.knn': true },
        mappings: {
          properties: {
            company_id: { type: 'keyword' },
            talent_id: { type: 'keyword' },
            document_id: { type: 'keyword' },
            text: { type: 'text' },
            vector: {
              type: 'knn_vector',
              dimension: Number(process.env.OPENSEARCH_RAG_DIMENSIONS ?? 768),
              method: { name: 'hnsw', space_type: 'cosinesimil', engine: 'nmslib' },
            },
          },
        },
      },
    });
  }

  async deleteDocument(companyId: string, documentId: string): Promise<void> {
    await this.ensureIndex();
    await this.client.delete({
      index: this.indexName,
      id: `${companyId}:${documentId}`,
      refresh: 'wait_for',
    });
  }
}

export async function indexMaskedChunksInRag(input: {
  companyId: string;
  documentId: string;
  talentId: string;
  chunks: ReadonlyArray<{ chunk_id: string; text: string }>;
  ragAdapter?: RagAdapter;
  embeddingProvider?: EmbeddingProvider;
}): Promise<void> {
  const rag = input.ragAdapter ?? createOpenSearchRagAdapter();
  const embeddings = input.embeddingProvider ?? new GoogleEmbeddingProvider();
  for (const chunk of input.chunks) {
    const vector = await embeddings.embed(chunk.text);
    await rag.upsert({
      document_id: `${input.documentId}:${chunk.chunk_id}`,
      company_id: input.companyId,
      talent_id: input.talentId,
      text: chunk.text,
      vector,
    });
  }
}

export async function reindexExistingDocumentChunks(input: {
  companyId: string;
  ragAdapter?: RagAdapter;
  embeddingProvider?: EmbeddingProvider;
  limit?: number;
}): Promise<{ indexed: number; chunks: number }> {
  if (isMemoryStubMode()) {
    return { indexed: 0, chunks: 0 };
  }

  const db = await getMongoDb();
  const boundedLimit = Math.max(1, Math.min(5000, input.limit ?? 5000));
  const chunks = await db.collection<{
    document_id: string;
    talent_id: string;
    chunk_id: string;
    text: string;
  }>('document_chunks')
    .find(
      { company_id: input.companyId },
      { projection: { _id: 0, document_id: 1, talent_id: 1, chunk_id: 1, text: 1 } },
    )
    .limit(boundedLimit)
    .toArray();

  const rag = input.ragAdapter ?? createOpenSearchRagAdapter();
  const embeddings = input.embeddingProvider ?? new GoogleEmbeddingProvider();
  let indexedChunks = 0;
  const documentIds = new Set<string>();

  for (const chunk of chunks) {
    const vector = await embeddings.embed(chunk.text);
    await rag.upsert({
      document_id: `${chunk.document_id}:${chunk.chunk_id}`,
      company_id: input.companyId,
      talent_id: chunk.talent_id,
      text: chunk.text,
      vector,
    });
    indexedChunks += 1;
    documentIds.add(chunk.document_id);
  }

  return { indexed: documentIds.size, chunks: indexedChunks };
}

export function createOpenSearchRagAdapter(): OpenSearchRagAdapter {
  const node = process.env.OPENSEARCH_URL?.trim() || 'http://localhost:9200';
  return new OpenSearchRagAdapter(new Client({ node, requestTimeout: 8_000 }), 'docflow-rag');
}

function cosineSimilarity(left: number[], right: number[]): number {
  if (left.length === 0 || left.length !== right.length) return 0;
  let dot = 0;
  let leftMagnitude = 0;
  let rightMagnitude = 0;
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index] * right[index];
    leftMagnitude += left[index] * left[index];
    rightMagnitude += right[index] * right[index];
  }
  if (leftMagnitude === 0 || rightMagnitude === 0) return 0;
  return dot / (Math.sqrt(leftMagnitude) * Math.sqrt(rightMagnitude));
}
