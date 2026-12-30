import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import { DocumentError, searchDocument } from '@/lib/documents';
import { safeLog } from '@/lib/security/redact';

export const runtime = 'nodejs';

export async function GET(
  req: Request,
  context: { params: Promise<{ documentId: string }> },
): Promise<Response> {
  try {
    const ctx = await requireRequestContext(req);
    const { documentId } = await context.params;
    const url = new URL(req.url);
    const query = url.searchParams.get('q') ?? '';
    const rawLimit = url.searchParams.get('limit');
    const limit = rawLimit === null ? 5 : Number(rawLimit);

    if (!Number.isInteger(limit) || limit < 1 || limit > 10) {
      throw new DocumentError(
        422,
        'validation_error',
        'Query limit deve ser um inteiro entre 1 e 10.',
      );
    }

    return Response.json(await searchDocument(documentId, query, limit, ctx));
  } catch (error) {
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }
    if (error instanceof DocumentError) {
      return Response.json(
        { detail: { code: error.code, message: error.message } },
        { status: error.statusCode },
      );
    }
    safeLog.error('document_search_get_failed', { error });
    return Response.json({ error: 'Erro interno do servidor.' }, { status: 500 });
  }
}
