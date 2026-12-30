import { NextRequest, NextResponse } from 'next/server';
import { requireRequestContext } from '@/lib/auth/context';
import { restRouteError } from '@/lib/integrations/restRouteError';
import { revokeRestCredential } from '@/lib/integrations/restService';

export const runtime = 'nodejs';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ integrationId: string; credentialId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { integrationId, credentialId } = await context.params;
    const credential = await revokeRestCredential(ctx, integrationId, credentialId);
    return NextResponse.json(credential);
  } catch (error) {
    return restRouteError('integration_rest_credential_revoke_failed', error);
  }
}
