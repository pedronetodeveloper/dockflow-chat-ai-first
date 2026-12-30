import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import { safeLog } from '@/lib/security/redact';
import { getSessionMessages } from '@/lib/session/ltm';
import { refreshShortSession, touchShortSession } from '@/lib/session/redis';

export const runtime = 'nodejs';

export async function POST(
  req: Request,
  context: { params: Promise<{ sessionId: string }> },
): Promise<Response> {
  try {
    const ctx = await requireRequestContext(req);
    const { sessionId } = await context.params;
    const { session, messages } = await getSessionMessages(sessionId, 40, ctx);

    if (!session) {
      return Response.json({ error: 'not_found' }, { status: 404 });
    }

    const redisHit = await refreshShortSession(sessionId);
    if (redisHit) {
      return Response.json({
        session_id: sessionId,
        resumable: true,
        resumed: true,
      });
    }

    await touchShortSession(sessionId, {
      sessionId,
      jobId: session.job_id ?? null,
      rehydratedAt: new Date().toISOString(),
    });

    return Response.json({
      session_id: sessionId,
      resumable: true,
      resumed: false,
      messages,
    });
  } catch (error) {
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }
    safeLog.error('chat_session_resume_failed', { error });
    return Response.json({ error: 'Erro interno do servidor.' }, { status: 500 });
  }
}
