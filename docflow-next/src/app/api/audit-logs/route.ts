import { NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';
import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import { listAuditLogs } from '@/lib/security/audit';
import { safeLog } from '@/lib/security/redact';

export const runtime = 'nodejs';

function parseLimit(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === '') {
    return undefined;
  }
  if (!/^\d+$/.test(raw.trim())) {
    return NaN;
  }
  return Number.parseInt(raw.trim(), 10);
}

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireRequestContext(request);
    const params = request.nextUrl.searchParams;
    const limit = parseLimit(params.get('limit'));
    if (limit !== undefined && (!Number.isFinite(limit) || limit < 1 || limit > 200)) {
      return NextResponse.json(
        { error: 'O parâmetro limit deve ser um inteiro entre 1 e 200.' },
        { status: 422 },
      );
    }

    const entries = await listAuditLogs(ctx, {
      entity_type: params.get('entity_type')?.trim() || undefined,
      entity_id: params.get('entity_id')?.trim() || undefined,
      action: params.get('action')?.trim() || undefined,
      before: params.get('before')?.trim() || undefined,
      limit,
    });
    return NextResponse.json(entries);
  } catch (error) {
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }
    if (error instanceof ZodError) {
      return NextResponse.json(
        { error: 'Parâmetros de auditoria inválidos.', issues: error.issues },
        { status: 422 },
      );
    }
    safeLog.error('audit_logs_list_failed', { error });
    return NextResponse.json({ error: 'Erro interno do servidor.' }, { status: 500 });
  }
}
