import { NextRequest, NextResponse } from 'next/server';
import { listPersistedArtemisTraces } from '@/lib/agent/observability';
import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  assertRole,
  requireRequestContext,
} from '@/lib/auth/context';

export const runtime = 'nodejs';

export async function GET(req: NextRequest): Promise<Response> {
  try {
    const ctx = await requireRequestContext(req);
    assertRole(ctx, ['admin']);

    const rawLimit = req.nextUrl.searchParams.get('limit');
    const parsedLimit = rawLimit === null ? 100 : Number.parseInt(rawLimit, 10);
    const limit = Number.isFinite(parsedLimit)
      ? Math.max(1, Math.min(500, parsedLimit))
      : 100;

    const traces = await listPersistedArtemisTraces(ctx.company_id, limit);
    return NextResponse.json({ traces });
  } catch (error) {
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }
    return NextResponse.json({ error: 'Falha ao listar traces da Ártemis.' }, { status: 500 });
  }
}
