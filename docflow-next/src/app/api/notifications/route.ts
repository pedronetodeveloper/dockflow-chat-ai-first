import { NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';
import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import {
  NotificationStatusSchema,
  PipelineConflictError,
  PipelineGuardrailError,
  PipelineNotFoundError,
  PipelineValidationError,
} from '@/lib/pipeline/schemas';
import { listNotifications } from '@/lib/pipeline/service';
import { ProcessConflictError, ProcessNotFoundError } from '@/lib/processes';
import { safeLog } from '@/lib/security/redact';

export const runtime = 'nodejs';

function parseClampedLimit(raw: string | null, fallback = 50): number {
  if (raw === null || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(200, Math.max(1, Math.trunc(parsed)));
}

function handleRouteError(event: string, error: unknown) {
  if (error instanceof AuthError || error instanceof AuthConfigurationError) {
    return authErrorResponse(error);
  }
  if (error instanceof SyntaxError) {
    return NextResponse.json(
      { error: 'JSON inválido.', code: 'bad_request' },
      { status: 400 },
    );
  }
  if (error instanceof ProcessNotFoundError || error instanceof PipelineNotFoundError) {
    return NextResponse.json({ error: error.message, code: 'not_found' }, { status: 404 });
  }
  if (error instanceof ProcessConflictError || error instanceof PipelineConflictError) {
    const code =
      'code' in error && typeof error.code === 'string' ? error.code : 'conflict';
    return NextResponse.json({ error: error.message, code }, { status: 409 });
  }
  if (error instanceof PipelineGuardrailError) {
    return NextResponse.json(
      { error: error.message, code: error.code, suggestion_pt: error.suggestion_pt },
      { status: 422 },
    );
  }
  if (error instanceof PipelineValidationError) {
    return NextResponse.json(
      {
        error: error.message,
        code: error.code,
        ...(error.suggestion_pt ? { suggestion_pt: error.suggestion_pt } : {}),
      },
      { status: 422 },
    );
  }
  if (error instanceof ZodError) {
    return NextResponse.json(
      {
        error: 'Dados inválidos.',
        code: 'validation_error',
        issues: error.issues.map((i) => ({ path: i.path, message: i.message, code: i.code })),
      },
      { status: 422 },
    );
  }
  safeLog.error(event, {
    error_name: error instanceof Error ? error.name : typeof error,
  });
  return NextResponse.json(
    { error: 'Erro interno do servidor.', code: 'internal_error' },
    { status: 500 },
  );
}

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireRequestContext(request);
    const params = request.nextUrl.searchParams;
    const statusRaw = params.get('status')?.trim() || undefined;
    const status = statusRaw ? NotificationStatusSchema.parse(statusRaw) : undefined;
    const recipientRecruiterId = params.get('recipient_recruiter_id')?.trim() || undefined;
    const limit = parseClampedLimit(params.get('limit'));
    const notifications = await listNotifications(ctx, {
      status,
      recipient_recruiter_id: recipientRecruiterId,
      limit,
    });
    return NextResponse.json(notifications);
  } catch (error) {
    return handleRouteError('notifications_list_failed', error);
  }
}
