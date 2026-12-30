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
  ProcessNoteCreateInputSchema,
} from '@/lib/pipeline/schemas';
import { createProcessNote, listProcessNotes } from '@/lib/pipeline/service';
import { ProcessConflictError, ProcessNotFoundError } from '@/lib/processes';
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

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ processId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { processId } = await context.params;
    const includeArchivedRaw = request.nextUrl.searchParams.get('include_archived')?.trim();
    const includeArchived = includeArchivedRaw === '1' || includeArchivedRaw === 'true';
    const notes = await listProcessNotes(ctx, processId, { includeArchived });
    return NextResponse.json(notes);
  } catch (error) {
    return handleRouteError('process_notes_list_failed', error);
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ processId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    assertRole(ctx, ['admin', 'recruiter']);
    const { processId } = await context.params;
    const payload: unknown = await request.json();
    const input = ProcessNoteCreateInputSchema.parse(payload);
    const created = await createProcessNote(ctx, processId, input);
    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    return handleRouteError('process_note_create_failed', error);
  }
}
