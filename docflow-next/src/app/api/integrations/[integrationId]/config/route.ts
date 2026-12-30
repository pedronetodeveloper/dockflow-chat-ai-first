import { NextRequest, NextResponse } from 'next/server';
import { requireRequestContext } from '@/lib/auth/context';
import { restRouteError } from '@/lib/integrations/restRouteError';
import {
  getRestIntegrationState,
  saveRestConfig,
} from '@/lib/integrations/restService';

export const runtime = 'nodejs';

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ integrationId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { integrationId } = await context.params;
    const state = await getRestIntegrationState(ctx, integrationId);
    return NextResponse.json(state, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    return restRouteError('integration_rest_config_get_failed', error);
  }
}

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ integrationId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { integrationId } = await context.params;
    const payload: unknown = await request.json();
    const state = await saveRestConfig(ctx, integrationId, payload);
    return NextResponse.json(state);
  } catch (error) {
    return restRouteError('integration_rest_config_save_failed', error);
  }
}
