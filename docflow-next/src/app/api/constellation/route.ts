import { NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';
import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import {
  ConstellationDensitySchema,
  ConstellationNotFoundError,
  ConstellationValidationError,
  type ConstellationFilter,
} from '@/lib/constellation/schemas';
import { getConstellationSnapshot } from '@/lib/constellation/service';
import { MatchPoolLimitError } from '@/lib/matching/schemas';
import { safeLog } from '@/lib/security/redact';

export const runtime = 'nodejs';

function parseOptionalId(raw: string | null, name: string): string | undefined {
  if (raw === null) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 64) {
    throw new ConstellationValidationError(
      `Parâmetro ${name} inválido. Informe entre 1 e 64 caracteres.`,
    );
  }
  return trimmed;
}

function parseOptionalMinScore(raw: string | null): number | undefined {
  if (raw === null) {
    return undefined;
  }
  if (!/^-?\d+$/.test(raw.trim())) {
    throw new ConstellationValidationError(
      'Parâmetro min_score inválido. Informe um inteiro entre 50 e 90.',
    );
  }
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value) || value < 50 || value > 90) {
    throw new ConstellationValidationError(
      'Parâmetro min_score inválido. Informe um inteiro entre 50 e 90.',
    );
  }
  return value;
}

function parseOptionalBoolean(raw: string | null, name: string): boolean | undefined {
  if (raw === null) {
    return undefined;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === '1' || normalized === 'true') {
    return true;
  }
  if (normalized === '0' || normalized === 'false') {
    return false;
  }
  throw new ConstellationValidationError(
    `Parâmetro ${name} inválido. Use '1', 'true', '0' ou 'false'.`,
  );
}

function parseOptionalDensity(raw: string | null): ConstellationFilter['density'] | undefined {
  if (raw === null) {
    return undefined;
  }
  const parsed = ConstellationDensitySchema.safeParse(raw.trim());
  if (!parsed.success) {
    throw new ConstellationValidationError(
      "Parâmetro density inválido. Use 'compact', 'balanced' ou 'expanded'.",
    );
  }
  return parsed.data;
}

function parseFiltersFromSearchParams(params: URLSearchParams): Partial<ConstellationFilter> {
  const filters: Partial<ConstellationFilter> = {};

  const jobId = parseOptionalId(params.get('job_id'), 'job_id');
  if (jobId !== undefined) {
    filters.job_id = jobId;
  }

  const talentId = parseOptionalId(params.get('talent_id'), 'talent_id');
  if (talentId !== undefined) {
    filters.talent_id = talentId;
  }

  const minScore = parseOptionalMinScore(params.get('min_score'));
  if (minScore !== undefined) {
    filters.min_score = minScore;
  }

  const shortlistedOnly = parseOptionalBoolean(params.get('shortlisted_only'), 'shortlisted_only');
  if (shortlistedOnly !== undefined) {
    filters.shortlisted_only = shortlistedOnly;
  }

  const includeClosed = parseOptionalBoolean(params.get('include_closed'), 'include_closed');
  if (includeClosed !== undefined) {
    filters.include_closed = includeClosed;
  }

  const includeStale = parseOptionalBoolean(params.get('include_stale'), 'include_stale');
  if (includeStale !== undefined) {
    filters.include_stale = includeStale;
  }

  const density = parseOptionalDensity(params.get('density'));
  if (density !== undefined) {
    filters.density = density;
  }

  return filters;
}

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireRequestContext(request);
    const filters = parseFiltersFromSearchParams(request.nextUrl.searchParams);
    const snapshot = await getConstellationSnapshot(ctx, filters);

    return NextResponse.json(snapshot, {
      status: 200,
      headers: {
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (error) {
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }
    if (error instanceof ConstellationNotFoundError) {
      return NextResponse.json({ error: error.message, code: 'not_found' }, { status: 404 });
    }
    if (error instanceof ConstellationValidationError) {
      return NextResponse.json({ error: error.message, code: 'validation_error' }, { status: 422 });
    }
    if (error instanceof MatchPoolLimitError) {
      return NextResponse.json(
        { error: error.message, code: 'pool_limit_exceeded' },
        { status: 422 },
      );
    }
    if (error instanceof ZodError) {
      return NextResponse.json(
        {
          error: 'Parâmetros inválidos.',
          code: 'validation_error',
          issues: error.issues.map((issue) => ({
            path: issue.path,
            message: issue.message,
            code: issue.code,
          })),
        },
        { status: 422 },
      );
    }

    const error_name = error instanceof Error ? error.name : 'UnknownError';
    safeLog.error('constellation_get_failed', { error_name });
    return NextResponse.json({ error: 'Erro interno do servidor.' }, { status: 500 });
  }
}
