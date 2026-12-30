import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import { safeLog } from '@/lib/security/redact';
import { getSessionMessages } from '@/lib/session/ltm';

export const runtime = 'nodejs';

export async function GET(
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

    return Response.json({
      session_id: sessionId,
      session,
      messages,
      resumable: true,
      resumed: false,
    });
  } catch (error) {
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }
    safeLog.error('chat_session_get_failed', { error });
    return Response.json({ error: 'Erro interno do servidor.' }, { status: 500 });
  }
}
