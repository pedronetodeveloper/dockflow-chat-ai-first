import { NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';
import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import { ImportError, ImportMappingRequestSchema } from '@/lib/imports/schemas';
import {
  getFieldMappings,
  IntegrationConflictError,
  IntegrationNotFoundError,
  IntegrationValidationError,
  saveFieldMapping,
} from '@/lib/integrations';
import { safeLog } from '@/lib/security/redact';

export const runtime = 'nodejs';

const SaveIntegrationMappingRequestSchema = ImportMappingRequestSchema.omit({
  persist_to_integration: true,
}).strict();

function handleRouteError(event: string, error: unknown) {
  if (error instanceof AuthError || error instanceof AuthConfigurationError) {
    return authErrorResponse(error);
  }
  if (error instanceof ImportError) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: error.statusCode },
    );
  }
  if (error instanceof IntegrationNotFoundError) {
    return NextResponse.json(
      { error: error.message, code: 'not_found' },
      { status: 404 },
    );
  }
  if (error instanceof IntegrationConflictError) {
    return NextResponse.json(
      { error: error.message, code: 'conflict' },
      { status: 409 },
    );
  }
  if (error instanceof IntegrationValidationError) {
    return NextResponse.json(
      { error: error.message, code: 'validation_error' },
      { status: 422 },
    );
  }
  if (error instanceof ZodError) {
    return NextResponse.json(
      {
        error: 'Payload inválido.',
        code: 'validation_error',
        issues: error.issues.map((i) => ({
          path: i.path,
          message: i.message,
          code: i.code,
        })),
      },
      { status: 422 },
    );
  }
  safeLog.error(event, { error });
  return NextResponse.json(
    { error: 'Erro interno do servidor.', code: 'internal_error' },
    { status: 500 },
  );
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ integrationId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { integrationId } = await context.params;
    const mapping = await getFieldMappings(ctx, integrationId);
    return NextResponse.json(mapping);
  } catch (error) {
    return handleRouteError('integration_mapping_get_failed', error);
  }
}

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ integrationId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { integrationId } = await context.params;

    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return NextResponse.json(
        { error: 'JSON inválido.', code: 'invalid_json' },
        { status: 400 },
      );
    }

    const parsed = SaveIntegrationMappingRequestSchema.parse(payload);
    const saved = await saveFieldMapping(ctx, integrationId, parsed.mappings);
    return NextResponse.json(saved);
  } catch (error) {
    return handleRouteError('integration_mapping_save_failed', error);
  }
}
