import { z, ZodError } from 'zod';
import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import { DocumentError, registerTalentFromDocument } from '@/lib/documents';
import { JobNotFoundError } from '@/lib/jobs';
import { safeLog } from '@/lib/security/redact';

export const runtime = 'nodejs';

const RegisterTalentFromDocumentBodySchema = z
  .object({
    document_id: z.string(),
    job_id: z.string().nullable().optional(),
    confirm: z.boolean().optional(),
    proposed: z.record(z.unknown()).nullable().optional(),
  })
  .strip();

export async function POST(req: Request): Promise<Response> {
  try {
    const ctx = await requireRequestContext(req);
    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return Response.json(
        { detail: { code: 'validation_error', message: 'JSON inválido.' } },
        { status: 422 },
      );
    }

    const body = RegisterTalentFromDocumentBodySchema.parse(rawBody);
    const result = await registerTalentFromDocument(body, ctx);
    return Response.json(result);
  } catch (error) {
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }
    if (error instanceof ZodError) {
      return Response.json(
        {
          detail: error.issues.map((issue) => ({
            loc: ['body', ...issue.path],
            msg: issue.message,
            type: issue.code,
          })),
        },
        { status: 422 },
      );
    }
    if (error instanceof DocumentError) {
      return Response.json(
        { detail: { code: error.code, message: error.message } },
        { status: error.statusCode },
      );
    }
    if (error instanceof JobNotFoundError) {
      return Response.json({ detail: error.message }, { status: 404 });
    }
    safeLog.error('talent_from_document_failed', { error });
    return Response.json({ error: 'Erro interno do servidor.' }, { status: 500 });
  }
}
