import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireRequestContext } from '@/lib/auth/context';
import { restRouteError } from '@/lib/integrations/restRouteError';
import { assignRestOwner } from '@/lib/integrations/restService';

export const runtime = 'nodejs';

const AssignRestOwnerInputSchema = z
  .object({
    responsible_admin_id: z.string().min(1).max(128),
  })
  .strict();

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ integrationId: string }> },
) {
  try {
    const ctx = await requireRequestContext(request);
    const { integrationId } = await context.params;
    const payload: unknown = await request.json();
    const input = AssignRestOwnerInputSchema.parse(payload);
    const state = await assignRestOwner(
      ctx,
      integrationId,
      input.responsible_admin_id,
    );
    return NextResponse.json(state);
  } catch (error) {
    return restRouteError('integration_rest_owner_assign_failed', error);
  }
}
