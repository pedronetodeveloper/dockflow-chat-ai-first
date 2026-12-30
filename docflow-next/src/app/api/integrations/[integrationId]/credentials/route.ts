import { NextRequest, NextResponse } from 'next/server';
import { requireRequestContext } from '@/lib/auth/context';
import { restRouteError } from '@/lib/integrations/restRouteError';
import { RestCredentialWriteInputSchema } from '@/lib/integrations/restSchemas';
import { storeRestCredential } from '@/lib/integrations/restService';

export const runtime = 'nodejs';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ integrationId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { integrationId } = await context.params;
    const payload: unknown = await request.json();
    const input = RestCredentialWriteInputSchema.parse(payload);
    const credential = await storeRestCredential(ctx, integrationId, input);
    return NextResponse.json(credential, { status: 201 });
  } catch (error) {
    return restRouteError('integration_rest_credential_store_failed', error);
  }
}
