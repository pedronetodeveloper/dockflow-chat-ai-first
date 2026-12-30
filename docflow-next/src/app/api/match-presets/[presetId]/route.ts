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
import { archivePreset, getPreset, updatePreset } from '@/lib/matching/presets';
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
  context: { params: Promise<{ presetId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { presetId } = await context.params;
    const preset = await getPreset(ctx, presetId);
    return NextResponse.json(preset);
  } catch (error) {
    return handleRouteError('match_preset_get_failed', error);
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ presetId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { presetId } = await context.params;
    const payload: unknown = await request.json();
    const preset = await updatePreset(ctx, presetId, payload);
    return NextResponse.json(preset);
  } catch (error) {
    return handleRouteError('match_preset_patch_failed', error);
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ presetId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { presetId } = await context.params;
    const preset = await archivePreset(ctx, presetId);
    return NextResponse.json(preset, { status: 200 });
  } catch (error) {
    return handleRouteError('match_preset_delete_failed', error);
  }
}
