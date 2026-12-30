import { NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';
import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import { createJob, JobConflictError, JobStatusSchema, searchJobs } from '@/lib/jobs';
import { safeLog } from '@/lib/security/redact';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireRequestContext(request);
    const status = request.nextUrl.searchParams.get('status');

    const parsedStatus = status === null ? null : JobStatusSchema.safeParse(status);

    if (parsedStatus !== null && !parsedStatus.success) {
      return NextResponse.json(
        {
          detail: [
            {
              loc: ['query', 'status'],
              msg: "Input should be 'aberta', 'pausada' or 'fechada'",
              type: 'literal_error',
            },
          ],
        },
        { status: 422 },
      );
    }

    const narrowedStatus = parsedStatus === null
      ? undefined
      : parsedStatus.success
        ? parsedStatus.data
        : undefined;
    const jobs = await searchJobs({ status: narrowedStatus }, ctx);
    return NextResponse.json(jobs);
  } catch (error) {
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }
    safeLog.error('jobs_list_failed', { error });
    return NextResponse.json({ error: 'Erro interno do servidor.' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireRequestContext(request);
    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return NextResponse.json({ error: 'Corpo JSON inválido.' }, { status: 400 });
    }

    const job = await createJob(payload, ctx);
    return NextResponse.json(job, { status: 201 });
  } catch (error) {
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }
    if (error instanceof JobConflictError) {
      return NextResponse.json({ detail: error.message }, { status: 409 });
    }
    if (error instanceof ZodError) {
      const missingRequired = error.issues.some(
        (issue) => issue.path[0] === 'title' || issue.path[0] === 'team',
      );
      return NextResponse.json(
        { error: missingRequired ? 'Título e equipe são obrigatórios.' : 'Dados da vaga inválidos.' },
        { status: 400 },
      );
    }

    safeLog.error('job_create_failed', { error });
    return NextResponse.json({ error: 'Erro interno do servidor.' }, { status: 500 });
  }
}
