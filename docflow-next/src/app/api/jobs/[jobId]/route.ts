import { NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';
import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import { deleteJob, getJob, JobNotFoundError, updateJob } from '@/lib/jobs';
import { safeLog } from '@/lib/security/redact';

export const runtime = 'nodejs';

export async function GET(
  request: Request,
  context: { params: Promise<{ jobId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { jobId } = await context.params;
    const job = await getJob(jobId, ctx);
    return NextResponse.json(job);
  } catch (error) {
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }
    if (error instanceof JobNotFoundError) {
      return NextResponse.json({ detail: error.message }, { status: 404 });
    }

    safeLog.error('job_get_failed', { error });
    return NextResponse.json({ error: 'Erro interno do servidor.' }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest, context: { params: Promise<{ jobId: string }> }) {
  try {
    const ctx = await requireRequestContext(request);
    const { jobId } = await context.params;
    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return NextResponse.json({ error: 'Corpo JSON inválido.' }, { status: 400 });
    }

    const job = await updateJob(jobId, payload, ctx);
    return NextResponse.json(job);
  } catch (error) {
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }
    if (error instanceof JobNotFoundError) {
      return NextResponse.json({ error: 'Vaga não encontrada.' }, { status: 404 });
    }
    if (error instanceof ZodError) {
      return NextResponse.json({ error: 'Dados da vaga inválidos.' }, { status: 400 });
    }

    safeLog.error('job_update_failed', { error });
    return NextResponse.json({ error: 'Erro interno do servidor.' }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest, context: { params: Promise<{ jobId: string }> }) {
  try {
    const ctx = await requireRequestContext(request);
    const { jobId } = await context.params;
    await deleteJob(jobId, ctx);
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }
    if (error instanceof JobNotFoundError) {
      return NextResponse.json({ error: 'Vaga não encontrada.' }, { status: 404 });
    }

    safeLog.error('job_delete_failed', { error });
    return NextResponse.json({ error: 'Erro interno do servidor.' }, { status: 500 });
  }
}
