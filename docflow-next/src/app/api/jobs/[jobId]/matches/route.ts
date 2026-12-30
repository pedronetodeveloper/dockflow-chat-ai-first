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
import { listMatches } from '@/lib/matches';
import { getLatestRankingWithItems } from '@/lib/matching/rankings';
import {
  MatchGuardrailError,
  MatchPoolLimitError,
  MatchPresetConflictError,
  MatchRankingListResponseSchema,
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
  const response = await getImplementation(request, context);
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

async function getImplementation(
  request: NextRequest,
  context: { params: Promise<{ jobId: string }> },
) {
  const explainMode = request.nextUrl.searchParams.get('explain') === '1';

  try {
    const ctx = await requireRequestContext(request);
    const { jobId } = await context.params;
    const rawLimit = request.nextUrl.searchParams.get('limit');

    if (explainMode) {
      const parsedLimit = parseBoundedIntParam(rawLimit, 1, 100);
      if (!parsedLimit.ok) {
        return NextResponse.json(
          {
            error: 'Parâmetro limit inválido. Informe um inteiro entre 1 e 100.',
            code: 'validation_error',
          },
          { status: 422 },
        );
      }

      const rawRankingVersion = request.nextUrl.searchParams.get('ranking_version');
      const parsedRankingVersion = parseBoundedIntParam(rawRankingVersion, 1);
      if (!parsedRankingVersion.ok) {
        return NextResponse.json(
          {
            error: 'Parâmetro ranking_version inválido. Informe um inteiro positivo.',
            code: 'validation_error',
          },
          { status: 422 },
        );
      }

      const result = await getLatestRankingWithItems(ctx, jobId, {
        rankingVersion: parsedRankingVersion.value,
        limit: parsedLimit.value,
      });
      const payload = MatchRankingListResponseSchema.parse({
        job_id: result.job_id,
        ranking: result.ranking,
        matches: result.items,
      });
      if (payload.job_id !== jobId) {
        throw new Error('A resposta de ranking não corresponde à vaga solicitada.');
      }
      return NextResponse.json(payload);
    }

    if (rawLimit !== null && !/^[+-]?\d+$/.test(rawLimit)) {
      return NextResponse.json(
        {
          detail: [
            {
              type: 'int_parsing',
              loc: ['query', 'limit'],
              msg: 'Input should be a valid integer, unable to parse string as an integer',
              input: rawLimit,
            },
          ],
        },
        { status: 422 },
      );
    }

    const limit = rawLimit === null ? undefined : Number(rawLimit);

    if (limit !== undefined && !Number.isInteger(limit)) {
      return NextResponse.json(
        {
          detail: [
            {
              type: 'int_parsing',
              loc: ['query', 'limit'],
              msg: 'Input should be a valid integer, unable to parse string as an integer',
              input: rawLimit,
            },
          ],
        },
        { status: 422 },
      );
    }

    if (limit !== undefined && limit < 1) {
      return NextResponse.json(
        {
          detail: [
            {
              type: 'greater_than_equal',
              loc: ['query', 'limit'],
              msg: 'Input should be greater than or equal to 1',
              input: rawLimit,
              ctx: { ge: 1 },
            },
          ],
        },
        { status: 422 },
      );
    }

    if (limit !== undefined && limit > 100) {
      return NextResponse.json(
        {
          detail: [
            {
              type: 'less_than_equal',
              loc: ['query', 'limit'],
              msg: 'Input should be less than or equal to 100',
              input: rawLimit,
              ctx: { le: 100 },
            },
          ],
        },
        { status: 422 },
      );
    }

    const matches = await listMatches(jobId, { limit }, ctx);
    return NextResponse.json(matches);
  } catch (error) {
    if (!explainMode && error instanceof JobNotFoundError) {
      return NextResponse.json({ detail: error.message }, { status: 404 });
    }
    return handleRouteError('job_matches_failed', error);
  }
}
