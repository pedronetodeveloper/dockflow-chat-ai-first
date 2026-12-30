import { NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';
import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
  assertRole,
} from '@/lib/auth/context';
import {
  PipelineConflictError,
  PipelineGuardrailError,
  PipelineNotFoundError,
  PipelineValidationError,
  SlaStatusSchema,
} from '@/lib/pipeline/schemas';
import {
  createProcess,
  listProcesses,
  ProcessConflictError,
  ProcessCreateInputSchema,
  ProcessNotFoundError,
  getProcessById,
  ProcessStageSchema,
  ProcessUpdateInputSchema,
  updateProcessStage,
} from '@/lib/processes';
import { safeLog } from '@/lib/security/redact';

export const runtime = 'nodejs';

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
    const jobId = params.get('job_id')?.trim() || undefined;
    const stageRaw = params.get('stage')?.trim() || undefined;
    const stage = stageRaw ? ProcessStageSchema.parse(stageRaw) : undefined;
    const ownerRecruiterId = params.get('owner_recruiter_id')?.trim() || undefined;
    const slaStatusRaw = params.get('sla_status')?.trim() || undefined;
    const slaStatus = slaStatusRaw ? SlaStatusSchema.parse(slaStatusRaw) : undefined;
    const unresponsiveRaw = params.get('unresponsive')?.trim();
    const unresponsive =
      unresponsiveRaw === '1' || unresponsiveRaw === 'true'
        ? true
        : unresponsiveRaw === '0' || unresponsiveRaw === 'false'
          ? false
          : undefined;
    const rows = await listProcesses(ctx, {
      job_id: jobId,
      stage,
      owner_recruiter_id: ownerRecruiterId,
      sla_status: slaStatus,
      unresponsive,
    });
    return NextResponse.json(rows);
  } catch (error) {
    return handleRouteError('processes_list_failed', error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requireRequestContext(request);
    const payload: unknown = await request.json();
    const input = ProcessCreateInputSchema.parse(payload);
    const created = await createProcess(ctx, input);
    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    return handleRouteError('process_create_failed', error);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const ctx = await requireRequestContext(request);
    assertRole(ctx, ['admin', 'recruiter']);
    const payload: unknown = await request.json();
    if (
      !payload ||
      typeof payload !== 'object' ||
      !('process_id' in payload) ||
      !('stage' in payload) ||
      !(payload as Record<string, unknown>).process_id ||
      !(payload as Record<string, unknown>).stage
    ) {
      return NextResponse.json(
        { error: 'Processo e etapa são obrigatórios.', code: 'bad_request' },
        { status: 400 },
      );
    }
    const processId = String((payload as Record<string, unknown>).process_id);
    await getProcessById(ctx, processId);
    const input = ProcessUpdateInputSchema.parse(payload);
    const updated = await updateProcessStage(ctx, input);
    return NextResponse.json(updated);
  } catch (error) {
    return handleRouteError('process_update_failed', error);
  }
}
