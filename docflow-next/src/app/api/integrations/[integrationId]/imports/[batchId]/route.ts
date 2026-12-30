import { NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';
import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import { ImportBatchClientSchema, ImportError } from '@/lib/imports/schemas';
import { cancelImportBatch, getImportBatch } from '@/lib/imports/service';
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

function privateNoStore<T extends Response>(response: T): T {
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ integrationId: string; batchId: string }> },
) {
  return privateNoStore(await getImplementation(request, context));
}

async function getImplementation(
  request: NextRequest,
  context: { params: Promise<{ integrationId: string; batchId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { integrationId, batchId } = await context.params;
    const batch = await getImportBatch(ctx, integrationId, batchId);
    return NextResponse.json(ImportBatchClientSchema.parse(batch));
  } catch (error) {
    return handleRouteError('import_batch_get_failed', error);
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ integrationId: string; batchId: string }> },
) {
  return privateNoStore(await deleteImplementation(request, context));
}

async function deleteImplementation(
  request: NextRequest,
  context: { params: Promise<{ integrationId: string; batchId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { integrationId, batchId } = await context.params;
    const batch = await cancelImportBatch(ctx, integrationId, batchId);
    return NextResponse.json(ImportBatchClientSchema.parse(batch));
  } catch (error) {
    return handleRouteError('import_batch_cancel_failed', error);
  }
}
