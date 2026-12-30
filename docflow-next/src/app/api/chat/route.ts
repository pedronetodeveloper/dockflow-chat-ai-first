import {
  applyOutputGrounding,
  collectSeenTalentIds,
  runInputGuardrail,
  ToolForbiddenError,
  runOutputGuardrail,
  wrapToolsWithGuards,
} from '@/lib/agent/guardrails';
import { PLAN_SYSTEM } from '@/lib/agent/prompts';
import { consumeArtemisQuotaPersisted, instrumentToolTimings, persistArtemisTrace, recordArtemisTrace } from '@/lib/agent/observability';
import { resolveAgentRuntime } from '@/lib/agent/runtime';
import { createTalentAgent } from '@/lib/agent/talentAgent';
import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import { extractTalentIds, maskText } from '@/lib/moderation';
import { safeLog } from '@/lib/security/redact';
import { appendTurnToLtm, assertSessionOwnership } from '@/lib/session/ltm';
import {
  acquireTurnLock,
  getSessionDocumentId,
  releaseTurnLock,
  touchShortSession,
  type ToolConfirmationResult,
} from '@/lib/session/redis';

export const runtime = 'nodejs';

interface ChatJsonBody {
  message?: string;
  sessionId?: string;
  session_id?: string;
  jobId?: string | null;
  job_id?: string | null;
  confirmation?: unknown;
}

export async function POST(req: Request): Promise<Response> {
  try {
    const ctx = await requireRequestContext(req);
    const body = (await req.json()) as ChatJsonBody;
    if (body.confirmation !== undefined) {
      return Response.json({ error: 'confirmation_body_not_allowed' }, { status: 400 });
    }

    const sessionId = body.sessionId ?? body.session_id ?? crypto.randomUUID();
    const jobId = body.jobId ?? body.job_id ?? null;
    const userText = (body.message ?? '').trim();

    await assertSessionOwnership(sessionId, ctx, { notFoundStatus: 403 });

    const turnQuota = await consumeArtemisQuotaPersisted(ctx.company_id, 'turn');
    if (!turnQuota.allowed) {
      return Response.json(
        { error: 'artemis_turn_quota_exceeded', retryable: false },
        { status: 429 },
      );
    }

    const lockToken = await acquireTurnLock(sessionId);
    if (!lockToken) {
      return Response.json({ error: 'busy' }, { status: 409 });
    }

    try {
      const inputDecision = await runInputGuardrail(sessionId, userText);
      if (inputDecision.action === 'block') {
        return Response.json({
          session_id: sessionId,
          job_id: jobId,
          reply: inputDecision.message ?? 'Pedido recusado.',
          candidates: [],
          citations: [],
          refused: true,
          refuse_reason: inputDecision.category,
          moderation: {
            action: inputDecision.action,
            category: inputDecision.category,
            stage: 'input',
            code: inputDecision.code,
          },
        });
      }

      const documentId = await getSessionDocumentId(sessionId);
      const sanitizedUserText =
        inputDecision.action === 'redact' && inputDecision.redactedText
          ? inputDecision.redactedText
          : userText;
      const seenTalentIds = new Set<string>();
      const executedToolNames = new Set<string>();
      const toolTimings: Array<{ tool_name: string; latency_ms: number; status: 'completed' | 'failed' }> = [];
      const agentRuntime = await resolveAgentRuntime({ sessionId, ctx });
      let issuedConfirmation: ToolConfirmationResult | undefined;

      try {
        const guardedTools = wrapToolsWithGuards(agentRuntime.tools, {
          sessionId,
          ctx,
          onConfirmation: (challenge) => {
            issuedConfirmation = challenge;
          },
          seenTalentIds,
        });

        const timedTools = instrumentToolTimings(guardedTools, toolTimings);
        const agent = createTalentAgent({
          model: agentRuntime.model,
          tools: timedTools,
          instructions: documentId
            ? `${PLAN_SYSTEM}\n\nDocumento atual desta sessão: ${documentId}. Use document_search para consultar o conteúdo deste documento.`
            : PLAN_SYSTEM,
          onStepFinish: async ({ toolResults }) => {
            for (const toolResult of toolResults) {
              const result = toolResult as { toolName?: unknown; type?: unknown };
              const toolName = typeof result.toolName === 'string'
                ? result.toolName
                : typeof result.type === 'string' && result.type.startsWith('tool-')
                  ? result.type.slice('tool-'.length)
                  : null;
              if (toolName) executedToolNames.add(toolName);
            }
            collectSeenTalentIds(toolResults, seenTalentIds);
          },
        });

        let result;
        const llmStartedAt = Date.now();
        try {
          result = await agent.generate({ prompt: sanitizedUserText });
        } catch (error) {
          if (error instanceof ToolForbiddenError) {
            return Response.json(
              {
                session_id: sessionId,
                job_id: jobId,
                reply: 'A operação foi recusada pela API. Nenhuma alteração foi realizada.',
                candidates: [],
                citations: [],
                refused: true,
                refuse_reason: 'api_forbidden',
                moderation: {
                  action: 'block',
                  category: 'api_forbidden',
                  stage: 'tool',
                  code: 'api_forbidden',
                },
              },
              { status: 403 },
            );
          }
          throw error;
        }
        const llmLatencyMs = Date.now() - llmStartedAt;
        const outDecision = await runOutputGuardrail(sessionId, result.text);
        const maskedReply = maskText(outDecision.redactedText ?? result.text);
        const groundedIds = extractTalentIds(maskedReply).filter((id) => seenTalentIds.has(id));

        const shortlist = applyOutputGrounding(
          {
            job_id: jobId,
            reply: maskedReply,
            candidates: [],
            citations: groundedIds,
            refused: outDecision.action === 'block',
            refuse_reason: outDecision.action === 'block' ? outDecision.category : null,
          },
          seenTalentIds,
        );

        await touchShortSession(sessionId, {
          sessionId,
          jobId,
          documentId,
          updatedAt: new Date().toISOString(),
        });
        const trace = recordArtemisTrace({
          trace_id: crypto.randomUUID(),
          turn_id: sessionId,
          company_id: ctx.company_id,
          tool_name: null,
          tool_names: [...executedToolNames],
          tool_timings: toolTimings,
          llm_latency_ms: llmLatencyMs,
          llm_response_chars: result.text.length,
          status: 'completed',
          latency_ms: null,
          result_count: seenTalentIds.size,
          citation_count: groundedIds.length,
          created_at: new Date().toISOString(),
        });
        await persistArtemisTrace(trace);

        await appendTurnToLtm(
          {
            sessionId,
            recruiterId: ctx.recruiter_id,
            jobId,
            userMessage: sanitizedUserText,
            assistantReply: shortlist.reply,
            shortlist,
          },
          ctx,
        );

        return Response.json({
          session_id: sessionId,
          ...shortlist,
          ...(issuedConfirmation ? { confirmation: issuedConfirmation } : {}),
          ...(outDecision.action !== 'allow'
            ? {
                moderation: {
                  action: outDecision.action,
                  category: outDecision.category,
                  stage: 'output',
                  code: outDecision.code,
                },
              }
            : {}),
        });
      } finally {
        await agentRuntime.close();
      }
    } finally {
      await releaseTurnLock(sessionId, lockToken);
    }
  } catch (error) {
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }
    safeLog.error('chat_post_failed', { error });
    return Response.json({ error: 'Erro interno do servidor.' }, { status: 500 });
  }
}
