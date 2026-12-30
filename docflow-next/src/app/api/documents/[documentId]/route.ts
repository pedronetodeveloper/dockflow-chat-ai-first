import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import { deleteDocument, DocumentError, getDocumentPublic } from '@/lib/documents';
import { safeLog } from '@/lib/security/redact';

export const runtime = 'nodejs';

export async function GET(
  req: Request,
  context: { params: Promise<{ documentId: string }> },
): Promise<Response> {
  try {
    const ctx = await requireRequestContext(req);
    const { documentId } = await context.params;
    return Response.json(await getDocumentPublic(documentId, ctx));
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
    safeLog.error('document_get_failed', { error });
    return Response.json({ error: 'Erro interno do servidor.' }, { status: 500 });
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ documentId: string }> },
): Promise<Response> {
  try {
    const ctx = await requireRequestContext(req);
    const { documentId } = await context.params;
    await deleteDocument(documentId, ctx);
    return Response.json({ document_id: documentId, status: 'deleted' });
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
    safeLog.error('document_delete_failed', { error });
    return Response.json({ error: 'Erro interno do servidor.' }, { status: 500 });
  }
}
