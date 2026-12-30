import { NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';
import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import { IntegrationNotFoundError, listSyncRuns } from '@/lib/integrations';
import { safeLog } from '@/lib/security/redact';

export const runtime = 'nodejs';

function parseLimit(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === '') {
    return undefined;
  }
  if (!/^\d+$/.test(raw.trim())) {
    return NaN;
  }
  return Number.parseInt(raw.trim(), 10);
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ integrationId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { integrationId } = await context.params;
    const limit = parseLimit(request.nextUrl.searchParams.get('limit'));
    if (limit !== undefined && (!Number.isFinite(limit) || limit < 1 || limit > 200)) {
      return NextResponse.json(
        { error: 'O parâmetro limit deve ser um inteiro entre 1 e 200.' },
        { status: 422 },
      );
    }
    const runs = await listSyncRuns(ctx, integrationId, limit);
    return NextResponse.json(runs);
  } catch (error) {
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }
    if (error instanceof IntegrationNotFoundError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    if (error instanceof ZodError) {
      return NextResponse.json(
        { error: 'Parâmetros inválidos.', issues: error.issues },
        { status: 422 },
      );
    }
    safeLog.error('integration_runs_list_failed', { error });
    return NextResponse.json({ error: 'Erro interno do servidor.' }, { status: 500 });
  }
}
