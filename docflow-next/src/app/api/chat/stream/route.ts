import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
} from 'ai';
import {
  applyOutputGrounding,
  collectSeenTalentIds,
  maskStreamPii,
  runInputGuardrail,
  ToolForbiddenError,
  runOutputGuardrail,
  wrapToolsWithGuards,
} from '@/lib/agent/guardrails';
import { PLAN_SYSTEM } from '@/lib/agent/prompts';
import { consumeArtemisQuotaPersisted, instrumentToolTimings, persistArtemisTrace, recordArtemisTrace } from '@/lib/agent/observability';
import { resolveAgentRuntime, extractLastUserText } from '@/lib/agent/runtime';
import {
  JobMatchesInputSchema,
  JobMatchListSchema,
  ShortlistEventSchema,
  TalentShortlistInputSchema,
  TalentShortlistOutputSchema,
  type ChatUIMessage,
  type ShortlistEvent,
} from '@/lib/agent/schemas';
import { createTalentAgent } from '@/lib/agent/talentAgent';
import {
  AuthConfigurationError,
  AuthError,
  authErrorResponse,
  requireRequestContext,
} from '@/lib/auth/context';
import { extractTalentIds, maskText } from '@/lib/moderation';
import { listMatches } from '@/lib/matches';
import { safeLog } from '@/lib/security/redact';
import { appendTurnToLtm, assertSessionOwnership } from '@/lib/session/ltm';
import {
  acquireTurnLock,
  clearActiveTurn,
  getSessionDocumentId,
  registerActiveTurn,
  releaseTurnLock,
  touchShortSession,
} from '@/lib/session/redis';

export const runtime = 'nodejs';

interface ChatStreamBody {
  messages?: ChatUIMessage[];
  message?: string;
  sessionId?: string;
  session_id?: string;
  jobId?: string | null;
  job_id?: string | null;
}

type ToolResultRecord = {
  toolName: string;
  input: unknown;
  output: unknown;
};

type RefreshJobMatches = (jobId: string) => Promise<unknown>;

function toolResultRecord(value: unknown): ToolResultRecord | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.toolName !== 'string' ||
    !('input' in candidate) ||
    !('output' in candidate)
  ) {
    return null;
  }
  return {
    toolName: candidate.toolName,
    input: candidate.input,
    output: candidate.output,
  };
}

function selectAuthoritativeTalent(
  parsedList: ReturnType<typeof JobMatchListSchema.parse>,
  preferredTalentId?: string,
): string | null {
  const preferred = preferredTalentId
    ? parsedList.matches.find((match) => match.talent_id === preferredTalentId)
    : null;
  if (preferred && preferred.shortlisted) return preferred.talent_id;
  return parsedList.matches.find((match) => match.shortlisted)?.talent_id
    ?? parsedList.matches[0]?.talent_id
    ?? null;
}

export async function resolveAuthoritativeShortlistEvent(
  toolResults: readonly unknown[],
  activeJobId: string | null,
  refreshJobMatches: RefreshJobMatches,
): Promise<ShortlistEvent | null> {
  if (!activeJobId) return null;

  let event: ShortlistEvent | null = null;
  for (const value of toolResults) {
    const result = toolResultRecord(value);
    if (!result) continue;

    if (result.toolName === 'job_matches') {
      const input = JobMatchesInputSchema.safeParse(result.input);
      const output = JobMatchListSchema.safeParse(result.output);
      if (
        !input.success ||
        !output.success ||
        input.data.job_id !== activeJobId ||
        output.data.job_id !== activeJobId
      ) {
        continue;
      }
      const talentId = selectAuthoritativeTalent(output.data);
      if (!talentId) continue;
      event = ShortlistEventSchema.parse({
        job_id: activeJobId,
        talent_id: talentId,
        source: 'job_matches',
      });
      continue;
    }

    if (result.toolName !== 'talent_shortlist') continue;
    const shortlist = TalentShortlistOutputSchema.safeParse(result.output);
    const shortlistInput = TalentShortlistInputSchema.safeParse(result.input);
    if (
      !shortlist.success ||
      !shortlistInput.success ||
      shortlistInput.data.talent_id !== shortlist.data.talent_id
    ) {
      continue;
    }

    let refreshedValue: unknown;
    try {
      refreshedValue = await refreshJobMatches(activeJobId);
    } catch {
      continue;
    }
    const refreshed = JobMatchListSchema.safeParse(refreshedValue);
    if (!refreshed.success || refreshed.data.job_id !== activeJobId) continue;
    const talentId = selectAuthoritativeTalent(refreshed.data, shortlist.data.talent_id);
    if (talentId !== shortlist.data.talent_id) continue;
    event = ShortlistEventSchema.parse({
      job_id: activeJobId,
      talent_id: talentId,
      source: 'talent_shortlist',
    });
  }

  return event;
}

export function redactChatStreamError(error: unknown): string {
  safeLog.error('chat_tool_stream_error', { error });
  return 'A operação solicitada não pôde ser concluída.';
}

export function maskToolChunk(value: unknown): unknown {
  if (typeof value === 'string') return maskText(value);
  if (Array.isArray(value)) return value.map(maskToolChunk);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, maskToolChunk(entry)]),
    );
  }
  return value;
}

export function sanitizeUiStreamChunk(chunk: { type: string; [key: string]: unknown }) {
  if (chunk.type.startsWith('reasoning-')) return null;
  if (chunk.type === 'text-delta') {
    return {
      ...chunk,
      delta: maskStreamPii(String(chunk.delta ?? '')),
    };
  }
  if (chunk.type.startsWith('tool-')) return maskToolChunk(chunk);
  return chunk;
}

export async function POST(req: Request): Promise<Response> {
  try {
    const ctx = await requireRequestContext(req);
    const body = (await req.json()) as ChatStreamBody;
    const sessionId = body.sessionId ?? body.session_id ?? crypto.randomUUID();
    const jobId = body.jobId ?? body.job_id ?? null;
    const uiMessages = body.messages ?? [];
    const userText = extractLastUserText(uiMessages, body.message);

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
      return Response.json(
        { error: 'busy', message: 'Turno em andamento nesta sessão.' },
        { status: 409 },
      );
    }

    const abortController = new AbortController();
    if (!registerActiveTurn(sessionId, abortController, lockToken)) {
      await releaseTurnLock(sessionId, lockToken);
      return Response.json(
        { error: 'busy', message: 'A identidade ativa do turno não pôde ser registrada.' },
        { status: 409 },
      );
    }
    req.signal.addEventListener('abort', () => abortController.abort(), { once: true });

    let inputDecision: Awaited<ReturnType<typeof runInputGuardrail>>;
    let documentId: string | null;
    let agentRuntime: Awaited<ReturnType<typeof resolveAgentRuntime>> | null = null;
    try {
      inputDecision = await runInputGuardrail(sessionId, userText);
      if (inputDecision.action === 'block') {
        const blockedDecision = inputDecision;
        clearActiveTurn(sessionId, abortController);
        await releaseTurnLock(sessionId, lockToken);

        const blockedStream = createUIMessageStream({
          execute: ({ writer }) => {
            writer.write({ type: 'data-session', data: { sessionId, resumed: false } });
            writer.write({
              type: 'data-moderation',
              data: {
                action: 'block',
                category: blockedDecision.category,
                stage: 'input',
                code: blockedDecision.code,
                message: blockedDecision.message,
              },
            });
            writer.write({ type: 'text-start', id: 'refusal' });
            writer.write({
              type: 'text-delta',
              id: 'refusal',
              delta: blockedDecision.message ?? 'Pedido recusado pelas políticas do sistema.',
            });
            writer.write({ type: 'text-end', id: 'refusal' });
          },
        });
        return createUIMessageStreamResponse({ stream: blockedStream });
      }

      documentId = await getSessionDocumentId(sessionId);
      agentRuntime = await resolveAgentRuntime({ sessionId, ctx });
    } catch (setupError) {
      if (agentRuntime) {
        await agentRuntime.close();
      }
      clearActiveTurn(sessionId, abortController);
      await releaseTurnLock(sessionId, lockToken);
      throw setupError;
    }

    const resolvedRuntime = agentRuntime;
    const sanitizedUserText =
      inputDecision.action === 'redact' && inputDecision.redactedText
        ? inputDecision.redactedText
        : userText;
    const seenTalentIds = new Set<string>();
    let authoritativeShortlistEvent: ShortlistEvent | null = null;
    const executedToolNames = new Set<string>();
    const toolTimings: Array<{ tool_name: string; latency_ms: number; status: 'completed' | 'failed' }> = [];

    const stream = createUIMessageStream<ChatUIMessage>({
      execute: async ({ writer }) => {
        try {
          writer.write({
            type: 'data-session',
            data: { sessionId, resumed: false, turnLockToken: lockToken },
          });

          if (inputDecision.action === 'redact' || inputDecision.action === 'flag') {
            writer.write({
              type: 'data-moderation',
              data: {
                action: inputDecision.action,
                category: inputDecision.category ?? undefined,
                stage: 'input',
                code: inputDecision.code ?? undefined,
              },
            });
          }

          const guardedTools = wrapToolsWithGuards(resolvedRuntime.tools, {
            sessionId,
            turnLockToken: lockToken,
            ctx,
            onConfirmation: (challenge) => {
              writer.write({
                type: 'data-confirmation',
                data: challenge,
              });
            },
            seenTalentIds,
          });

          const timedTools = instrumentToolTimings(guardedTools, toolTimings);
          const agent = createTalentAgent({
            model: resolvedRuntime.model,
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
              const event = await resolveAuthoritativeShortlistEvent(
                toolResults,
                jobId,
                (activeJobId) => listMatches(activeJobId, {}, ctx),
              );
              if (event) authoritativeShortlistEvent = event;
            },
          });

          const lastUserIndex = uiMessages.map((msg) => msg.role).lastIndexOf('user');
          const redactedText = inputDecision.redactedText;
          const safeUiMessages =
            inputDecision.action === 'redact'
              ? uiMessages.map((msg, index) => {
                  if (msg.role !== 'user' || !Array.isArray(msg.parts)) {
                    return msg;
                  }
                  const textPartCount = msg.parts.filter((part) => part.type === 'text').length;
                  const useRedactedText =
                    index === lastUserIndex &&
                    textPartCount === 1 &&
                    typeof redactedText === 'string';
                  return {
                    ...msg,
                    parts: msg.parts.map((part) =>
                      part.type === 'text'
                        ? {
                            ...part,
                            text: useRedactedText ? redactedText : maskText(part.text),
                          }
                        : part,
                    ),
                  };
                })
              : uiMessages;

          const modelMessages =
            safeUiMessages.length > 0
              ? await convertToModelMessages(safeUiMessages)
              : [{ role: 'user' as const, content: sanitizedUserText }];

          const llmStartedAt = Date.now();
          const result = await agent.stream({
            messages: modelMessages,
            abortSignal: abortController.signal,
          });

          const uiStream = result
            .toUIMessageStream({
              sendReasoning: false,
              redactToolErrors: true,
              onError: redactChatStreamError,
            })
            .pipeThrough(
              new TransformStream({
                transform(chunk, controller) {
                  const safeChunk = sanitizeUiStreamChunk(chunk);
                  if (safeChunk) controller.enqueue(safeChunk);
                },
              }),
            );
          writer.merge(uiStream);

          const finalText = await result.text;
          const llmLatencyMs = Date.now() - llmStartedAt;
          const outDecision = await runOutputGuardrail(sessionId, finalText);
          const maskedReply = maskText(outDecision.redactedText ?? finalText);

          const groundedIds = extractTalentIds(maskedReply).filter((id) => seenTalentIds.has(id));
          const shortlistPayload = applyOutputGrounding(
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
            llm_response_chars: finalText.length,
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
              assistantReply: shortlistPayload.reply,
              shortlist: shortlistPayload,
            },
            ctx,
          );

          if (authoritativeShortlistEvent) {
            writer.write({
              type: 'data-shortlist',
              data: ShortlistEventSchema.parse(authoritativeShortlistEvent),
            });
          }
        } catch (error) {
          if (error instanceof ToolForbiddenError) {
            writer.write({
              type: 'data-moderation',
              data: {
                action: 'block',
                category: 'api_forbidden',
                stage: 'tool',
                code: 'api_forbidden',
                message: 'A operação foi recusada pela API. Nenhuma alteração foi realizada.',
              },
            });
            writer.write({ type: 'text-start', id: 'refusal' });
            writer.write({
              type: 'text-delta',
              id: 'refusal',
              delta: 'A operação foi recusada pela API. Nenhuma alteração foi realizada.',
            });
            writer.write({ type: 'text-end', id: 'refusal' });
          } else if (error instanceof AuthError) {
            writer.write({
              type: 'data-moderation',
              data: {
                action: 'block',
                category: error.code,
                stage: 'output',
                code: error.code,
                message: error.message,
              },
            });
            writer.write({ type: 'text-start', id: 'refusal' });
            writer.write({
              type: 'text-delta',
              id: 'refusal',
              delta: error.message,
            });
            writer.write({ type: 'text-end', id: 'refusal' });
          } else {
            safeLog.error('chat_stream_execute_failed', { error });
            throw new Error('Erro interno ao processar turno.');
          }
        } finally {
          clearActiveTurn(sessionId, abortController);
          await releaseTurnLock(sessionId, lockToken);
          await resolvedRuntime.close();
        }
      },
      onError: (err) => {
        if (err instanceof AuthError) {
          return err.message;
        }
        safeLog.error('chat_stream_error', { error: err });
        return 'Erro interno ao processar turno.';
      },
    });

    return createUIMessageStreamResponse({ stream });
  } catch (error) {
    if (error instanceof AuthError || error instanceof AuthConfigurationError) {
      return authErrorResponse(error);
    }
    safeLog.error('chat_stream_failed', { error });
    return Response.json({ error: 'Erro interno do servidor.' }, { status: 500 });
  }
}
