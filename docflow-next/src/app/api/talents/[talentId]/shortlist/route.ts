import { NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';
import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import { safeLog } from '@/lib/security/redact';
import {
  ShortlistInputSchema,
  TalentNotFoundError,
  shortlistTalent,
  unshortlistTalent,
} from '@/lib/talents';

export const runtime = 'nodejs';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ talentId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { talentId } = await context.params;
    const rawBody = request.body === null ? '' : await request.clone().text();
    const body = rawBody.trim() === '' ? {} : await request.json();
    const { note } = ShortlistInputSchema.parse(body ?? {});
    const result = await shortlistTalent(talentId, note, ctx);

    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }

    if (error instanceof SyntaxError) {
      return NextResponse.json(
        {
          detail: [
            {
              type: 'json_invalid',
              loc: ['body', 0],
              msg: 'JSON decode error',
              input: {},
              ctx: { error: 'invalid JSON' },
            },
          ],
        },
        { status: 422 },
      );
    }

    if (error instanceof TalentNotFoundError) {
      return NextResponse.json({ detail: error.message }, { status: 404 });
    }

    if (error instanceof ZodError) {
      return NextResponse.json(
        {
          detail: error.issues.map((issue) => {
            if (issue.code === 'invalid_type' && issue.path[0] === 'note') {
              return {
                type: 'string_type',
                loc: ['body', 'note'],
                msg: 'Input should be a valid string',
              };
            }

            if (issue.code === 'too_big' && issue.path[0] === 'note') {
              return {
                type: 'string_too_long',
                loc: ['body', 'note'],
                msg: 'String should have at most 500 characters',
                ctx: { max_length: 500 },
              };
            }

            return {
              loc: ['body', ...issue.path],
              msg: issue.message,
              type: issue.code,
            };
          }),
        },
        { status: 422 },
      );
    }

    safeLog.error('talent_shortlist_failed', { error });
    return NextResponse.json({ error: 'Erro interno do servidor.' }, { status: 500 });
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ talentId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { talentId } = await context.params;
    const result = await unshortlistTalent(talentId, ctx);
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }
    if (error instanceof TalentNotFoundError) {
      return NextResponse.json({ detail: error.message }, { status: 404 });
    }

    safeLog.error('talent_unshortlist_failed', { error });
    return NextResponse.json({ error: 'Erro interno do servidor.' }, { status: 500 });
  }
}
