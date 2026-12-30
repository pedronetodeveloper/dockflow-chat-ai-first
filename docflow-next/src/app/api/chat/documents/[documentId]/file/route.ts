import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import { DocumentError, getDocumentBytes } from '@/lib/documents';
import { safeLog } from '@/lib/security/redact';

export const runtime = 'nodejs';

export async function GET(
  req: Request,
  context: { params: Promise<{ documentId: string }> },
): Promise<Response> {
  try {
    const ctx = await requireRequestContext(req);
    const { documentId } = await context.params;
    const bytes = await getDocumentBytes(documentId, ctx);
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'inline; filename=cv.pdf',
      },
    });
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
    safeLog.error('chat_document_file_get_failed', { error });
    return Response.json({ error: 'Erro interno do servidor.' }, { status: 500 });
  }
}
