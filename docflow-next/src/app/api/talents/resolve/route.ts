import { NextRequest, NextResponse } from 'next/server';
import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import { resolveTalentIdByName } from '@/lib/talents';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireRequestContext(request);
    const name = request.nextUrl.searchParams.get('name')?.trim() ?? '';
    if (!name) {
      return NextResponse.json({ error: 'Nome do talento é obrigatório.' }, { status: 400 });
    }

    const talentId = await resolveTalentIdByName(name, ctx);
    if (!talentId) {
      return NextResponse.json({ error: 'Talento não encontrado.' }, { status: 404 });
    }

    return NextResponse.json({ talent_id: talentId });
  } catch (error) {
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }
    return NextResponse.json({ error: 'Falha ao resolver talento.' }, { status: 500 });
  }
}
