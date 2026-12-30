import { NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';
import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import {
  ImportCommitRequestSchema,
  ImportCommitResultClientSchema,
  ImportError,
} from '@/lib/imports/schemas';
import { commitImportBatch } from '@/lib/imports/service';
import {
  IntegrationConflictError,
  IntegrationNotFoundError,
  IntegrationValidationError,
} from '@/lib/integrations';
import { safeLog } from '@/lib/security/redact';

export const runtime = 'nodejs';

function handleRouteError(event: string, error: unknown) {
  if (error instanceof AuthError || error instanceof AuthConfigurationError) {
    return authErrorResponse(error);
  }
  if (error instanceof ImportError) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: error.statusCode },
    );
  }
  if (error instanceof IntegrationNotFoundError) {
    return NextResponse.json(
      { error: error.message, code: 'not_found' },
      { status: 404 },
    );
  }
  if (error instanceof IntegrationConflictError) {
    return NextResponse.json(
      { error: error.message, code: 'conflict' },
      { status: 409 },
    );
  }
  if (error instanceof IntegrationValidationError) {
    return NextResponse.json(
      { error: error.message, code: 'validation_error' },
      { status: 422 },
    );
  }
  if (error instanceof ZodError) {
    return NextResponse.json(
      {
        error: 'Payload inválido.',
        code: 'validation_error',
        issues: error.issues.map((i) => ({
          path: i.path,
          message: i.message,
          code: i.code,
        })),
      },
      { status: 422 },
    );
  }
  safeLog.error(event, { error });
  return NextResponse.json(
    { error: 'Erro interno do servidor.', code: 'internal_error' },
    { status: 500 },
  );
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ integrationId: string; batchId: string }> },
) {
  const response = await postImplementation(request, context);
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

async function postImplementation(
  request: NextRequest,
  context: { params: Promise<{ integrationId: string; batchId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { integrationId, batchId } = await context.params;

    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return NextResponse.json(
        { error: 'JSON inválido.', code: 'invalid_json' },
        { status: 400 },
      );
    }

    const parsed = ImportCommitRequestSchema.parse(payload);
    const result = await commitImportBatch(ctx, integrationId, batchId, parsed);
    return NextResponse.json(ImportCommitResultClientSchema.parse(result));
  } catch (error) {
    return handleRouteError('import_batch_commit_failed', error);
  }
}
