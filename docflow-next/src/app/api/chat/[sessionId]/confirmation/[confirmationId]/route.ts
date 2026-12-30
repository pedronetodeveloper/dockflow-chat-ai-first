import { computePayloadHash } from '@/lib/agent/guardrails';
import { resolveAgentRuntime } from '@/lib/agent/runtime';
import {
  assertRole,
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
  type RequestContext,
} from '@/lib/auth/context';
import { maskText } from '@/lib/moderation';
import { recordAuditEvent } from '@/lib/security/audit';
import { safeLog } from '@/lib/security/redact';
import { assertSessionOwnership, SessionNotFoundError } from '@/lib/session/ltm';
import {
  consumeToolConfirmation,
  inspectToolConfirmation,
  revokeToolConfirmation,
  type ToolConfirmationScope,
} from '@/lib/session/redis';

export const runtime = 'nodejs';

const EXECUTABLE_CONFIRMATION_TOOLS = new Set([
  'talent_register_from_document',
  'job_open',
  'job_close',
]);

function confirmationScope(sessionId: string, ctx: RequestContext): ToolConfirmationScope {
  return {
    sessionId,
    companyId: ctx.company_id,
    recruiterId: ctx.recruiter_id,
  };
}

function maskConfirmationResult(value: unknown): unknown {
  if (typeof value === 'string') return maskText(value);
  if (Array.isArray(value)) return value.map(maskConfirmationResult);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, maskConfirmationResult(entry)]),
    );
  }
  return value;
}

function domainStatus(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const candidate = error as { statusCode?: unknown; status?: unknown; code?: unknown };
  const status = Number(candidate.statusCode ?? candidate.status ?? 0);
  if (status >= 400 && status < 500 && status !== 403) return 422;
  if (candidate.code === 'job_required' || candidate.code === 'validation_error') return 422;
  return null;
}

async function auditConfirmation(
  ctx: RequestContext,
  confirmationId: string,
  sessionId: string,
  action: string,
  outcome: 'success' | 'failure',
  metadata: Record<string, unknown>,
): Promise<void> {
  await recordAuditEvent(
    {
      ctx,
      action,
      entity_type: 'confirmation',
      entity_id: confirmationId,
      outcome: outcome === 'failure' ? 'error' : 'success',
      source: 'api',
      metadata: { session_id: sessionId, ...metadata },
    },
    { critical: true },
  );
}

export async function executeToolConfirmation(
  req: Request,
  sessionId: string,
  confirmationId: string,
): Promise<Response> {
  const ctx = await requireRequestContext(req);
  await assertSessionOwnership(sessionId, ctx, { notFoundStatus: 404 });
  if ((await req.clone().text()).length > 0) {
    return Response.json({ error: 'confirmation_body_not_allowed' }, { status: 400 });
  }
  const scope = confirmationScope(sessionId, ctx);
  const lifecycle = await inspectToolConfirmation(confirmationId, scope);
  if (lifecycle === 'not_found') {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }
  if (lifecycle !== 'pending') {
    return Response.json({ error: 'confirmation_gone', reason: lifecycle }, { status: 410 });
  }
  assertRole(ctx, ['admin', 'recruiter']);

  const consumed = await consumeToolConfirmation(confirmationId, scope);
  if (consumed.status === 'not_found') {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }
  if (consumed.status === 'gone') {
    return Response.json({ error: 'confirmation_gone', reason: consumed.reason }, { status: 410 });
  }

  const intent = consumed.intent;
  const expectedHash = computePayloadHash(intent.tool, intent.input);
  const validIntent =
    intent.version === 1 &&
    EXECUTABLE_CONFIRMATION_TOOLS.has(intent.tool) &&
    expectedHash !== undefined &&
    expectedHash === intent.inputHash;

  if (!validIntent) {
    await auditConfirmation(
      ctx,
      confirmationId,
      sessionId,
      'confirmation.invalid',
      'failure',
      { tool: intent.tool, state: 'consumed' },
    );
    return Response.json({ error: 'invalid_confirmation_intent' }, { status: 422 });
  }

  try {
    await auditConfirmation(
      ctx,
      confirmationId,
      sessionId,
      'confirmation.approved',
      'success',
      {
        tool: intent.tool,
        tool_call_id: intent.toolCallId,
        job_id: intent.jobId,
        document_id: intent.documentId,
        input_hash: intent.inputHash,
        state: 'consumed',
      },
    );
  } catch (error) {
    safeLog.error('chat_confirmation_approval_audit_failed', {
      error,
      confirmationId,
      tool: intent.tool,
    });
    return Response.json({ error: 'confirmation_audit_unavailable' }, { status: 500 });
  }

  let agentRuntime: Awaited<ReturnType<typeof resolveAgentRuntime>> | null = null;
  try {
    agentRuntime = await resolveAgentRuntime({ sessionId, ctx });
    const toolDefinition = agentRuntime.tools[intent.tool] as
      | { execute?: (input: Record<string, unknown>, context: unknown) => Promise<unknown> }
      | undefined;
    if (!toolDefinition?.execute) {
      await auditConfirmation(
        ctx,
        confirmationId,
        sessionId,
        'confirmation.invalid',
        'failure',
        { tool: intent.tool, state: 'consumed' },
      );
      return Response.json({ error: 'invalid_confirmation_intent' }, { status: 422 });
    }

    try {
      const result = await toolDefinition.execute(intent.input, {
        toolCallId: intent.toolCallId,
        messages: [],
      });
      await auditConfirmation(
        ctx,
        confirmationId,
        sessionId,
        'confirmation.executed',
        'success',
        {
          tool: intent.tool,
          tool_call_id: intent.toolCallId,
          job_id: intent.jobId,
          document_id: intent.documentId,
          input_hash: intent.inputHash,
          state: 'consumed',
        },
      );
      return Response.json({
        status: 'completed',
        confirmation_id: confirmationId,
        tool: intent.tool,
        tool_call_id: intent.toolCallId,
        result: maskConfirmationResult(result),
      });
    } catch (error) {
      const status = domainStatus(error);
      if (status === 422) {
        await auditConfirmation(
          ctx,
          confirmationId,
          sessionId,
          'confirmation.rejected',
          'failure',
          { tool: intent.tool, state: 'consumed', status: 422 },
        );
        return Response.json({ error: 'confirmation_domain_error' }, { status: 422 });
      }
      throw error;
    }
  } catch (error) {
    await auditConfirmation(
      ctx,
      confirmationId,
      sessionId,
      'confirmation.execution_failed',
      'failure',
      { tool: intent.tool, state: 'consumed', uncertain: true },
    );
    safeLog.error('chat_confirmation_execute_failed', { error, confirmationId, tool: intent.tool });
    return Response.json({ error: 'confirmation_execution_uncertain' }, { status: 500 });
  } finally {
    await agentRuntime?.close();
  }
}

export async function POST(
  req: Request,
  context: { params: Promise<{ sessionId: string; confirmationId: string }> },
): Promise<Response> {
  try {
    const { sessionId, confirmationId } = await context.params;
    return await executeToolConfirmation(req, sessionId, confirmationId);
  } catch (error) {
    if (error instanceof SessionNotFoundError) {
      return Response.json({ error: 'not_found' }, { status: 404 });
    }
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }
    safeLog.error('chat_confirmation_execute_route_failed', { error });
    return Response.json({ error: 'Erro interno do servidor.' }, { status: 500 });
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ sessionId: string; confirmationId: string }> },
): Promise<Response> {
  try {
    const ctx = await requireRequestContext(req);
    assertRole(ctx, ['admin', 'recruiter']);
    const { sessionId, confirmationId } = await context.params;

    await assertSessionOwnership(sessionId, ctx, { notFoundStatus: 404 });

    const revoked = await revokeToolConfirmation(
      confirmationId,
      confirmationScope(sessionId, ctx),
    );
    const lifecycle = revoked
      ? 'revoked'
      : await inspectToolConfirmation(
          confirmationId,
          confirmationScope(sessionId, ctx),
        );
    const terminalRevoked = revoked || lifecycle === 'revoked';
    await auditConfirmation(
      ctx,
      confirmationId,
      sessionId,
      'confirmation.revoked',
      terminalRevoked ? 'success' : 'failure',
      { revoked, state: lifecycle },
    );

    const responseBody = {
      session_id: sessionId,
      confirmation_id: confirmationId,
      revoked,
      state: lifecycle,
    };
    if (terminalRevoked) {
      return Response.json(responseBody);
    }
    if (lifecycle === 'consumed' || lifecycle === 'expired') {
      return Response.json(responseBody, { status: 410 });
    }
    if (lifecycle === 'not_found') {
      return Response.json(responseBody, { status: 404 });
    }
    return Response.json(responseBody, { status: 409 });
  } catch (error) {
    if (error instanceof SessionNotFoundError) {
      return Response.json({ error: 'not_found' }, { status: 404 });
    }
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }
    safeLog.error('chat_confirmation_revoke_failed', { error });
    return Response.json({ error: 'Erro interno do servidor.' }, { status: 500 });
  }
}
