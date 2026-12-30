import { NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';
import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import { JobNotFoundError } from '@/lib/jobs';
import { MatchConfigConflictError, MatchConfigValidationError } from '@/lib/matchConfigs';
import { listRankingHistory } from '@/lib/matching/rankings';
import {
  MatchGuardrailError,
  MatchPoolLimitError,
  MatchPresetConflictError,
  MatchPresetNotFoundError,
  MatchPreviewStaleError,
  MatchRankingNotFoundError,
} from '@/lib/matching/schemas';
import { safeLog } from '@/lib/security/redact';
import { TalentNotFoundError } from '@/lib/talents';

export const runtime = 'nodejs';

function parseBoundedIntParam(
  raw: string | null,
  min: number,
  max?: number,
): { ok: true; value: number | undefined } | { ok: false } {
  if (raw === null) {
    return { ok: true, value: undefined };
  }
  if (!/^\d+$/.test(raw)) {
    return { ok: false };
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || (max !== undefined && value > max)) {
    return { ok: false };
  }
  return { ok: true, value };
}

function handleRouteError(event: string, error: unknown) {
  if (error instanceof AuthError || error instanceof AuthConfigurationError) {
    return authErrorResponse(error);
  }
  if (error instanceof SyntaxError) {
    return NextResponse.json({ error: 'JSON inválido.' }, { status: 400 });
  }
  if (
    error instanceof JobNotFoundError ||
    error instanceof TalentNotFoundError ||
    error instanceof MatchPresetNotFoundError ||
    error instanceof MatchRankingNotFoundError
  ) {
    return NextResponse.json({ error: error.message, code: 'not_found' }, { status: 404 });
  }
  if (
    error instanceof MatchConfigConflictError ||
    error instanceof MatchPresetConflictError ||
    error instanceof MatchPreviewStaleError
  ) {
    const code =
      'code' in error && typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code
        : 'conflict';
    return NextResponse.json({ error: error.message, code }, { status: 409 });
  }
  if (error instanceof MatchGuardrailError) {
    return NextResponse.json(
      { error: error.message, code: error.code, suggestion_pt: error.suggestion_pt },
      { status: 422 },
    );
  }
  if (error instanceof MatchPoolLimitError) {
    return NextResponse.json(
      { error: error.message, code: 'pool_limit_exceeded' },
      { status: 422 },
    );
  }
  if (error instanceof MatchConfigValidationError) {
    const body =
      error.sum !== undefined
        ? { error: error.message, sum: error.sum, delta: error.sum - 100 }
        : { error: error.message };
    return NextResponse.json(body, { status: 422 });
  }
  if (error instanceof ZodError) {
    return NextResponse.json(
      {
        error: 'Payload inválido.',
        code: 'validation_error',
        issues: error.issues.map((i) => ({ path: i.path, message: i.message, code: i.code })),
      },
      { status: 422 },
    );
  }
  safeLog.error(event, { error });
  return NextResponse.json({ error: 'Erro interno do servidor.' }, { status: 500 });
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ jobId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { jobId } = await context.params;

    const parsedLimit = parseBoundedIntParam(request.nextUrl.searchParams.get('limit'), 1, 100);
    if (!parsedLimit.ok) {
      return NextResponse.json(
        {
          error: 'Parâmetro limit inválido. Informe um inteiro entre 1 e 100.',
          code: 'validation_error',
        },
        { status: 422 },
      );
    }

    const parsedFrom = parseBoundedIntParam(request.nextUrl.searchParams.get('from'), 1);
    if (!parsedFrom.ok) {
      return NextResponse.json(
        {
          error: 'Parâmetro from inválido. Informe um inteiro positivo.',
          code: 'validation_error',
        },
        { status: 422 },
      );
    }

    const parsedTo = parseBoundedIntParam(request.nextUrl.searchParams.get('to'), 1);
    if (!parsedTo.ok) {
      return NextResponse.json(
        {
          error: 'Parâmetro to inválido. Informe um inteiro positivo.',
          code: 'validation_error',
        },
        { status: 422 },
      );
    }

    const result = await listRankingHistory(ctx, jobId, {
      limit: parsedLimit.value,
      fromVersion: parsedFrom.value,
      toVersion: parsedTo.value,
    });
    return NextResponse.json(result);
  } catch (error) {
    return handleRouteError('job_matches_history_failed', error);
  }
}
