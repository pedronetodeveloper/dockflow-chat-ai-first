import { NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';
import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import { ImportError } from '@/lib/imports/schemas';
import {
  getSyncRunWithItems,
  IntegrationConflictError,
  IntegrationNotFoundError,
  IntegrationValidationError,
} from '@/lib/integrations';
import { safeLog } from '@/lib/security/redact';

export const runtime = 'nodejs';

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
  context: { params: Promise<{ integrationId: string; runId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { integrationId, runId } = await context.params;
    const limit = parseBoundedInt(request.nextUrl.searchParams.get('limit'), 200, 1, 500);
    const result = await getSyncRunWithItems(ctx, integrationId, runId, { limit });
    return NextResponse.json(result);
  } catch (error) {
    return handleRouteError('integration_run_detail_failed', error);
  }
}
