import { NextRequest, NextResponse } from 'next/server';
import {
  AuthConfigurationError,
  AuthError,
  assertRole,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import { reindexExistingDocumentChunks } from '@/lib/agent/rag';
import { recordAuditEvent } from '@/lib/security/audit';

export const runtime = 'nodejs';

export async function POST(req: NextRequest): Promise<Response> {
  try {
    const ctx = await requireRequestContext(req);
    assertRole(ctx, ['admin']);

    const result = await reindexExistingDocumentChunks({
      companyId: ctx.company_id,
    });

    await recordAuditEvent(
      {
        ctx,
        action: 'rag.reindex_completed',
        entity_type: 'rag_index',
        entity_id: 'docflow-rag',
        outcome: 'success',
        source: 'api',
        metadata: {
          documents_indexed: result.indexed,
          chunks_indexed: result.chunks,
        },
      },
      { critical: true },
    );

    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }
    return NextResponse.json(
      { error: 'Falha ao reindexar documentos no RAG.' },
      { status: 503 },
    );
  }
}
