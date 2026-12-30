import {
  assertRole,
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import { DocumentError, ingestDocument } from '@/lib/documents';
import { moderate } from '@/lib/moderation';
import { recordModerationAudit } from '@/lib/moderation/audit';
import { extractPdfText, PdfNoTextLayerError } from '@/lib/moderation/pdfText';
import { safeLog } from '@/lib/security/redact';
import { assertSessionOwnership, SessionNotFoundError } from '@/lib/session/ltm';
import { setSessionDocumentId } from '@/lib/session/redis';

export const runtime = 'nodejs';

const MAX_PDF_BYTES = Number(process.env.CHAT_PDF_MAX_BYTES ?? 10 * 1024 * 1024);

export async function POST(
  req: Request,
  context: { params: Promise<{ sessionId: string }> },
): Promise<Response> {
  try {
    const ctx = await requireRequestContext(req);
    assertRole(ctx, ['admin', 'recruiter']);
    const { sessionId } = await context.params;

    await assertSessionOwnership(sessionId, ctx, { notFoundStatus: 404 });

    let formData: FormData;
    try {
      formData = await req.formData();
    } catch {
      return Response.json(
        { error: 'invalid_form_data', message: 'Não foi possível ler o formulário enviado.' },
        { status: 400 },
      );
    }

    const file = formData.get('file');
    const jobId = formData.get('job_id');

    if (!(file instanceof File)) {
      return Response.json({ error: 'missing_file', message: 'Arquivo PDF obrigatório.' }, { status: 400 });
    }

    const arrayBuffer = await file.arrayBuffer();
    if (arrayBuffer.byteLength > MAX_PDF_BYTES) {
      return Response.json(
        { error: 'file_too_large', message: 'PDF excede o limite de 10 MiB.' },
        { status: 413 },
      );
    }

    const bytes = Buffer.from(arrayBuffer);
    let extractedText: string;
    try {
      extractedText = await extractPdfText(bytes);
    } catch (err) {
      if (err instanceof PdfNoTextLayerError) {
        return Response.json({ error: err.code, message: err.message }, { status: 422 });
      }
      return Response.json(
        { error: 'invalid_pdf', message: 'Não foi possível extrair o conteúdo do PDF.' },
        { status: 422 },
      );
    }

    const decision = await moderate(extractedText, { stage: 'document', locale: 'pt-BR' });
    await recordModerationAudit(sessionId, 'document', decision);

    if (decision.action === 'block') {
      return Response.json(
        {
          error: decision.code ?? 'moderation_injection',
          message: decision.message,
          moderation: {
            action: decision.action,
            category: decision.category,
            stage: 'document',
            code: decision.code,
          },
        },
        { status: 403 },
      );
    }

    try {
      const result = await ingestDocument(
        bytes,
        {
          contentType: file.type,
          filename: file.name,
          jobId: typeof jobId === 'string' ? jobId : null,
          sessionId,
        },
        ctx,
      );
      await setSessionDocumentId(sessionId, result.document_id);

      return Response.json(result);
    } catch (err) {
      if (err instanceof DocumentError) {
        return Response.json(
          {
            detail: { code: err.code, message: err.message },
            error: err.code,
            message: err.message,
          },
          { status: err.statusCode },
        );
      }
      throw err;
    }
  } catch (error) {
    if (error instanceof SessionNotFoundError) {
      return Response.json({ error: 'not_found' }, { status: 404 });
    }
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }
    safeLog.error('chat_document_upload_failed', { error });
    return Response.json(
      { error: 'internal_error', message: 'Não foi possível processar o documento.' },
      { status: 500 },
    );
  }
}
