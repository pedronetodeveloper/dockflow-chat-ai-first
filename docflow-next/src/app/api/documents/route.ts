import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import { DocumentError, extractDocumentPages, ingestDocument } from '@/lib/documents';
import { moderate } from '@/lib/moderation';
import { recordModerationAudit } from '@/lib/moderation/audit';
import { safeLog } from '@/lib/security/redact';

export const runtime = 'nodejs';

const MAX_PDF_BYTES = 10 * 1024 * 1024;
const PDF_MIME_TYPES = new Set(['application/pdf', 'application/x-pdf']);
const ACCEPTED_GENERIC_MIME_TYPE = 'application/octet-stream';

function documentErrorResponse(error: DocumentError): Response {
  return Response.json(
    { detail: { code: error.code, message: error.message } },
    { status: error.statusCode },
  );
}

function validateBasicPdf(data: Uint8Array, filenameRaw: string, contentTypeRaw: string): void {
  if (data.byteLength > MAX_PDF_BYTES) {
    throw new DocumentError(413, 'payload_too_large', 'O PDF passa de 10 MiB.');
  }

  const filename = filenameRaw.trim().toLowerCase();
  const contentType = contentTypeRaw.split(';', 1)[0].trim().toLowerCase();
  const hasPdfMime = PDF_MIME_TYPES.has(contentType);
  const hasPdfName = filename.endsWith('.pdf');

  if (
    (contentType && !hasPdfMime && contentType !== ACCEPTED_GENERIC_MIME_TYPE) ||
    (filename && !hasPdfName && !hasPdfMime) ||
    (!contentType && filename && !hasPdfName)
  ) {
    throw new DocumentError(415, 'unsupported_media_type', 'Envie um arquivo PDF.');
  }

  if (data.byteLength < 4 || Buffer.from(data.subarray(0, 4)).toString('ascii') !== '%PDF') {
    throw new DocumentError(415, 'not_pdf', 'O arquivo não parece um PDF.');
  }
}

export async function POST(req: Request): Promise<Response> {
  try {
    const ctx = await requireRequestContext(req);
    let formData: FormData;
    try {
      formData = await req.formData();
    } catch {
      return Response.json(
        { detail: { code: 'bad_request', message: 'Formulário multipart inválido.' } },
        { status: 400 },
      );
    }

    const file = formData.get('file');
    if (!(file instanceof File)) {
      return Response.json(
        { detail: { code: 'bad_request', message: 'Campo file é obrigatório.' } },
        { status: 400 },
      );
    }

    const rawJobId = formData.get('job_id');
    const rawSessionId = formData.get('session_id');
    const jobId = typeof rawJobId === 'string' && rawJobId.trim() ? rawJobId.trim() : null;
    const sessionId =
      typeof rawSessionId === 'string' && rawSessionId.trim() ? rawSessionId.trim() : null;

    if (file.size > MAX_PDF_BYTES) {
      return Response.json(
        { detail: { code: 'payload_too_large', message: 'O PDF passa de 10 MiB.' } },
        { status: 413 },
      );
    }

    const bytes = Buffer.from(await file.arrayBuffer());
    validateBasicPdf(bytes, file.name, file.type);

    const pages = await extractDocumentPages(bytes);
    const extractedText = pages
      .map((page) => page.text)
      .filter(Boolean)
      .join('\n\n');

    const decision = await moderate(extractedText, { stage: 'document', locale: 'pt-BR' });
    await recordModerationAudit(sessionId ?? 'documents_upload', 'document', decision);

    if (decision.action === 'block') {
      return Response.json(
        {
          detail: {
            code: decision.code ?? 'moderation_injection',
            message:
              decision.message ??
              'Este arquivo não foi cadastrado: o conteúdo parece tentar ignorar as regras do sistema.',
          },
        },
        { status: 403 },
      );
    }

    const result = await ingestDocument(
      bytes,
      {
        contentType: file.type,
        filename: file.name,
        jobId,
        sessionId,
      },
      ctx,
    );
    return Response.json(result, { status: 200 });
  } catch (error) {
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }
    if (error instanceof DocumentError) {
      return documentErrorResponse(error);
    }
    safeLog.error('document_ingest_failed', { error });
    return Response.json({ error: 'Erro interno do servidor.' }, { status: 500 });
  }
}
