import { NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';
import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import {
  JobNotFoundError,
  JobStatusActionSchema,
  setJobStatus,
} from '@/lib/jobs';
import { safeLog } from '@/lib/security/redact';

export const runtime = 'nodejs';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ jobId: string; action: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { jobId, action } = await context.params;
    const parsedAction = JobStatusActionSchema.safeParse(action);

    if (!parsedAction.success) {
      return NextResponse.json({ error: 'Ação inválida.' }, { status: 400 });
    }

    const job = await setJobStatus(jobId, parsedAction.data, ctx);
    return NextResponse.json(job);
  } catch (error) {
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }

    if (error instanceof JobNotFoundError) {
      return NextResponse.json({ detail: error.message }, { status: 404 });
    }

    if (error instanceof ZodError) {
      return NextResponse.json({ error: 'Ação inválida.' }, { status: 400 });
    }

    safeLog.error('job_status_failed', { error });
    return NextResponse.json({ error: 'Erro interno do servidor.' }, { status: 500 });
  }
}
