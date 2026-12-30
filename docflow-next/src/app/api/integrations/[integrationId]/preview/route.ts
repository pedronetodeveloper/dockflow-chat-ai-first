import { NextRequest, NextResponse } from 'next/server';
import { requireRequestContext } from '@/lib/auth/context';
import {
  createRestPreview,
  getRestPreview,
} from '@/lib/integrations/restPreview';
import { restRouteError } from '@/lib/integrations/restRouteError';

export const runtime = 'nodejs';

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ integrationId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { integrationId } = await context.params;
    const preview = await getRestPreview(ctx, integrationId);

    return NextResponse.json(preview, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    return restRouteError('integration_rest_preview_get_failed', error);
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ integrationId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { integrationId } = await context.params;
    const preview = await createRestPreview(ctx, integrationId);

    return NextResponse.json(preview, { status: 201 });
  } catch (error) {
    return restRouteError('integration_rest_preview_create_failed', error);
  }
}
