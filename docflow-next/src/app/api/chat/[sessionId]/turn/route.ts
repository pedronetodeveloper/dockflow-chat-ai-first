import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import { recordAuditEvent } from '@/lib/security/audit';
import { safeLog } from '@/lib/security/redact';
import { assertSessionOwnership, SessionNotFoundError } from '@/lib/session/ltm';
import {
  abortActiveTurn,
  revokePendingToolConfirmations,
} from '@/lib/session/redis';

export const runtime = 'nodejs';

export async function DELETE(
  req: Request,
  context: { params: Promise<{ sessionId: string }> },
): Promise<Response> {
  try {
    const ctx = await requireRequestContext(req);
    const { sessionId } = await context.params;

    await assertSessionOwnership(sessionId, ctx, { notFoundStatus: 404 });

    const lockToken = req.headers.get('x-turn-lock-token')?.trim();
    if (!lockToken) {
      return Response.json(
        { error: 'turn_ownership_mismatch', message: 'Turno não pode ser cancelado sem token de propriedade.' },
        { status: 409 },
      );
    }

    const confirmationsRevoked = await revokePendingToolConfirmations(
      {
        sessionId,
        companyId: ctx.company_id,
        recruiterId: ctx.recruiter_id,
      },
      lockToken,
    );
    if (confirmationsRevoked < 0) {
      return Response.json(
        { error: 'turn_ownership_mismatch', message: 'O token não pertence mais ao turno atual.' },
        { status: 409 },
      );
    }
    const aborted = abortActiveTurn(sessionId, lockToken);
    await recordAuditEvent(
      {
        ctx,
        action: 'confirmation.revoked_on_cancel',
        entity_type: 'chat_session',
        entity_id: sessionId,
        outcome: 'success',
        source: 'api',
        metadata: {
          session_id: sessionId,
          confirmations_revoked: confirmationsRevoked,
          turn_aborted: aborted,
        },
      },
      { critical: true },
    );

    return Response.json({
      session_id: sessionId,
      cancelled: aborted,
      confirmations_revoked: confirmationsRevoked,
    });
  } catch (error) {
    if (error instanceof SessionNotFoundError) {
      return Response.json({ error: 'not_found' }, { status: 404 });
    }
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }
    safeLog.error('chat_turn_cancel_failed', { error });
    return Response.json({ error: 'Erro interno do servidor.' }, { status: 500 });
  }
}
