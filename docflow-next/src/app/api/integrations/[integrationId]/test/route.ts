import { NextRequest, NextResponse } from 'next/server';
import { requireRequestContext } from '@/lib/auth/context';
import { testRestConnection } from '@/lib/integrations/restOperations';
import { restRouteError } from '@/lib/integrations/restRouteError';

export const runtime = 'nodejs';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ integrationId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { integrationId } = await context.params;
    const result = await testRestConnection(ctx, integrationId);

    return NextResponse.json(
      {
        status: 'ok',
        received: result.received,
        has_next: result.has_next,
        production_blocked: true,
        external_egress_approved: false,
      },
      {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      },
    );
  } catch (error) {
    return restRouteError('rest_connection_test_failed', error);
  }
}
