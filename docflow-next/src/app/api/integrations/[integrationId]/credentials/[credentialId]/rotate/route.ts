import { NextRequest, NextResponse } from 'next/server';
import { requireRequestContext } from '@/lib/auth/context';
import { restRouteError } from '@/lib/integrations/restRouteError';
import { RestCredentialRotateInputSchema } from '@/lib/integrations/restSchemas';
import { rotateRestCredential } from '@/lib/integrations/restService';

export const runtime = 'nodejs';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ integrationId: string; credentialId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { integrationId, credentialId } = await context.params;
    const payload: unknown = await request.json();
    const input = RestCredentialRotateInputSchema.parse(payload);
    const credential = await rotateRestCredential(
      ctx,
      integrationId,
      credentialId,
      input,
    );
    return NextResponse.json(credential);
  } catch (error) {
    return restRouteError('integration_rest_credential_rotate_failed', error);
  }
}
