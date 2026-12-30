import { NextRequest, NextResponse } from 'next/server';
import { z, ZodError } from 'zod';
import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import { JobNotFoundError } from '@/lib/jobs';
import { MatchConfigConflictError, MatchConfigValidationError } from '@/lib/matchConfigs';
import { recalculateJobMatches } from '@/lib/matching/rankings';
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

const RecalculateBodySchema = z
  .object({
    note: z.string().trim().max(400).optional(),
  })
  .strict();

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

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ jobId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { jobId } = await context.params;
    const rawBody = await request.text();
    let note: string | undefined;

    if (rawBody.trim().length > 0) {
      const parsedJson: unknown = JSON.parse(rawBody);
      const body = RecalculateBodySchema.parse(parsedJson);
      note = body.note;
    }

    const result = await recalculateJobMatches(ctx, jobId, { note });
    return NextResponse.json(
      { job_id: jobId, ranking: result.ranking, matches: result.items },
      { status: 201 },
    );
  } catch (error) {
    return handleRouteError('job_matches_recalculate_failed', error);
  }
}
