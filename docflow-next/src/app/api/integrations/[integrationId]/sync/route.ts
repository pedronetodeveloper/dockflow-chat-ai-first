import { NextRequest, NextResponse } from 'next/server';
import { requireRequestContext } from '@/lib/auth/context';
import { getIntegration, triggerIntegrationSync } from '@/lib/integrations';
import { executeRestSync } from '@/lib/integrations/restExecutor';
import { restRouteError } from '@/lib/integrations/restRouteError';

export const runtime = 'nodejs';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ integrationId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { integrationId } = await context.params;
    const integration = await getIntegration(ctx, integrationId);
    const run =
      integration.source_type === 'rest'
        ? await executeRestSync(ctx, integrationId)
        : await triggerIntegrationSync(ctx, integrationId);

    return NextResponse.json(run, { status: 200 });
  } catch (error) {
    return restRouteError('integration_sync_failed', error);
  }
}
