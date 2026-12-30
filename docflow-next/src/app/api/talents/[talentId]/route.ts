import { NextResponse } from 'next/server';
import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import { safeLog } from '@/lib/security/redact';
import { getTalent, TalentNotFoundError } from '@/lib/talents';

export const runtime = 'nodejs';

export async function GET(
  request: Request,
  context: { params: Promise<{ talentId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { talentId } = await context.params;
    const talent = await getTalent(talentId, ctx);
    return NextResponse.json(talent);
  } catch (error) {
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }
    if (error instanceof TalentNotFoundError) {
      return NextResponse.json({ detail: error.message }, { status: 404 });
    }

    safeLog.error('talent_get_failed', { error });
    return NextResponse.json({ error: 'Erro interno do servidor.' }, { status: 500 });
  }
}
