import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import { recordAuditEvent } from '@/lib/security/audit';
import { safeLog } from '@/lib/security/redact';
import { listSessions } from '@/lib/session/ltm';

export const runtime = 'nodejs';

export async function GET(req: Request): Promise<Response> {
  try {
    const ctx = await requireRequestContext(req);
    const { searchParams } = new URL(req.url);
    const rawLimit = Number(searchParams.get('limit') ?? 20);
    const limit = Number.isFinite(rawLimit) ? rawLimit : 20;
    const before = searchParams.get('before');
    const requestedRecruiterId = searchParams.get('recruiter_id')?.trim();

    if (requestedRecruiterId && requestedRecruiterId !== ctx.recruiter_id) {
      await recordAuditEvent(
        {
          ctx,
          action: 'session.list_denied',
          entity_type: 'session',
          entity_id: null,
          outcome: 'denied',
          source: 'api',
          metadata: { requested_recruiter_id: requestedRecruiterId },
        },
        { critical: false },
      );
      return Response.json(
        {
          error: {
            code: 'forbidden',
            message: 'Acesso negado a sessões de outro recrutador.',
          },
        },
        { status: 403 },
      );
    }

    const data = await listSessions({ recruiterId: ctx.recruiter_id, limit, before }, ctx);
    return Response.json(data);
  } catch (error) {
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }
    safeLog.error('chat_sessions_list_failed', { error });
    return Response.json({ error: 'Erro interno do servidor.' }, { status: 500 });
  }
}
