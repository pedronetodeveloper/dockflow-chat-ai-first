import { NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';
import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import {
  createIntegration,
  IntegrationConflictError,
  IntegrationCreateInputSchema,
  IntegrationNotFoundError,
  listIntegrations,
} from '@/lib/integrations';
import { safeLog } from '@/lib/security/redact';

export const runtime = 'nodejs';

function handleRouteError(event: string, error: unknown) {
  if (error instanceof AuthError || error instanceof AuthConfigurationError) {
    return authErrorResponse(error);
  }
  if (error instanceof SyntaxError) {
    return NextResponse.json({ error: 'JSON inválido.' }, { status: 400 });
  }
  if (error instanceof IntegrationNotFoundError) {
    return NextResponse.json({ error: error.message }, { status: 404 });
  }
  if (error instanceof IntegrationConflictError) {
    return NextResponse.json({ error: error.message }, { status: 409 });
  }
  if (error instanceof ZodError) {
    return NextResponse.json(
      { error: 'Dados de integração inválidos.', issues: error.issues },
      { status: 422 },
    );
  }
  safeLog.error(event, { error });
  return NextResponse.json({ error: 'Erro interno do servidor.' }, { status: 500 });
}

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireRequestContext(request);
    const rows = await listIntegrations(ctx);
    return NextResponse.json(rows);
  } catch (error) {
    return handleRouteError('integrations_list_failed', error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requireRequestContext(request);
    const payload: unknown = await request.json();
    if (
      !payload ||
      typeof payload !== 'object' ||
      !('display_name' in payload) ||
      !('source_type' in payload) ||
      !(payload as Record<string, unknown>).display_name ||
      !(payload as Record<string, unknown>).source_type
    ) {
      return NextResponse.json(
        { error: 'Nome e origem são obrigatórios.' },
        { status: 400 },
      );
    }
    const input = IntegrationCreateInputSchema.parse(payload);
    const integration = await createIntegration(ctx, input);
    return NextResponse.json(integration, { status: 201 });
  } catch (error) {
    return handleRouteError('integration_create_failed', error);
  }
}
