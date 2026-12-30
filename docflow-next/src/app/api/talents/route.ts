import { NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';
import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import { safeLog } from '@/lib/security/redact';
import { searchTalents, TalentSearchFiltersSchema } from '@/lib/talents';

export const runtime = 'nodejs';

function parseLegacyBoolean(value: string) {
  const normalizedValue = value.toLowerCase();

  if (['true', '1', 'on', 'yes', 'y', 't'].includes(normalizedValue)) return true;
  if (['false', '0', 'off', 'no', 'n', 'f'].includes(normalizedValue)) return false;
  return value;
}

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireRequestContext(request);
    const searchParams = request.nextUrl.searchParams;
    const shortlistedParam = searchParams.get('shortlisted');

    const filters = TalentSearchFiltersSchema.parse({
      q: searchParams.get('q') ?? undefined,
      seniority: searchParams.get('seniority') ?? undefined,
      skill: searchParams.get('skill') ?? undefined,
      location: searchParams.get('location') ?? undefined,
      shortlisted:
        shortlistedParam === null ? undefined : parseLegacyBoolean(shortlistedParam),
    });
    const talents = await searchTalents(filters, ctx);
    return NextResponse.json(talents);
  } catch (error) {
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }
    if (error instanceof ZodError) {
      return NextResponse.json(
        {
          detail: error.issues.map((issue) => {
            const invalidShortlisted =
              issue.path.length === 1 &&
              issue.path[0] === 'shortlisted' &&
              issue.code === 'invalid_type' &&
              issue.expected === 'boolean';

            return {
              loc: ['query', ...issue.path],
              msg: invalidShortlisted
                ? 'Input should be a valid boolean'
                : issue.message,
              type: invalidShortlisted ? 'bool_parsing' : issue.code,
            };
          }),
        },
        { status: 422 },
      );
    }
    safeLog.error('talents_list_failed', { error });
    return NextResponse.json({ error: 'Erro interno do servidor.' }, { status: 500 });
  }
}
