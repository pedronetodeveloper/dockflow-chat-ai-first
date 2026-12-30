import { NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';
import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import {
  ImportError,
  ImportRowActionSchema,
  ImportRowsPageClientSchema,
  type ImportRowAction,
} from '@/lib/imports/schemas';
import { listImportBatchRows } from '@/lib/imports/service';
import {
  IntegrationConflictError,
  IntegrationNotFoundError,
  IntegrationValidationError,
} from '@/lib/integrations';
import { safeLog } from '@/lib/security/redact';

export const runtime = 'nodejs';

function privateNoStore(response: Response): Response {
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

function parseBoundedInt(
  raw: string | null,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === null || raw.trim() === '') {
    return fallback;
  }
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, parsed));
}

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

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ integrationId: string; batchId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { integrationId, batchId } = await context.params;
    const searchParams = request.nextUrl.searchParams;

    let action: ImportRowAction | undefined;
    const rawAction = searchParams.get('action');
    if (rawAction !== null && rawAction.trim() !== '') {
      action = ImportRowActionSchema.parse(rawAction.trim());
    }

    const page = parseBoundedInt(searchParams.get('page'), 1, 1, Number.MAX_SAFE_INTEGER);
    const limit = parseBoundedInt(searchParams.get('limit'), 50, 1, 100);

    const result = await listImportBatchRows(ctx, integrationId, batchId, {
      action,
      page,
      limit,
    });
    const payload = ImportRowsPageClientSchema.parse({
      integration_id: integrationId,
      batch_id: batchId,
      rows: result.rows.map((row) =>
        row.action === 'pii_blocked'
          ? {
              ...row,
              external_id: null,
              matched_talent_id: null,
              content_hash: null,
              normalized: null,
            }
          : row,
      ),
      total: result.total,
      page: result.page,
      limit: result.limit,
    });
    return privateNoStore(NextResponse.json(payload));
  } catch (error) {
    return privateNoStore(handleRouteError('import_batch_rows_list_failed', error));
  }
}
