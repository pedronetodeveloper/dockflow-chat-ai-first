import { NextRequest, NextResponse } from 'next/server';
import { requireRequestContext } from '@/lib/auth/context';
import { confirmRestPreview } from '@/lib/integrations/restPreview';
import { restRouteError } from '@/lib/integrations/restRouteError';
import { RestConfirmationBodySchema } from '@/lib/integrations/restSchemas';

export const runtime = 'nodejs';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ integrationId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { integrationId } = await context.params;
    const input = RestConfirmationBodySchema.parse(await request.json());
    const preview = await confirmRestPreview(ctx, integrationId, input);

    return NextResponse.json(preview, { status: 200 });
  } catch (error) {
    return restRouteError('integration_rest_preview_confirm_failed', error);
  }
}
