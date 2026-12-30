import { NextRequest, NextResponse } from 'next/server';
import { requireRequestContext } from '@/lib/auth/context';
import { resumeIntegration } from '@/lib/integrations';
import { restRouteError } from '@/lib/integrations/restRouteError';

export const runtime = 'nodejs';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ integrationId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { integrationId } = await context.params;
    const integration = await resumeIntegration(ctx, integrationId);
    return NextResponse.json(integration);
  } catch (error) {
    return restRouteError('integration_resume_failed', error);
  }
}
