import { createHash } from 'node:crypto';
import type { ToolSet } from 'ai';
import {
  CONFIRMABLE_TOOL_NAMES,
  ToolConfirmationChallengeSchema,
  type ToolConfirmationChallenge,
} from '@/lib/agent/confirmationContract';
import { CONFIRM_REQUIRED_TOOLS } from '@/lib/config';
import { consumeArtemisQuotaPersisted } from '@/lib/agent/observability';
import type { Shortlist } from '@/lib/agent/schemas';
import { resolveImplicitContext, type RequestContext } from '@/lib/auth/context';
import {
  extractTalentIds,
  filterUngrounded,
  maskText,
  moderate,
  type ModerationDecision,
} from '@/lib/moderation';
import { recordModerationAudit } from '@/lib/moderation/audit';
import {
  captureToolConfirmationTurnContext,
  createToolConfirmation,
  type ToolConfirmationIntent,
} from '@/lib/session/redis';

export async function guardrailIn(
  sessionId: string,
  text: string,
): Promise<ModerationDecision> {
  const decision = await moderate(text, { stage: 'input', locale: 'pt-BR' });
  await recordModerationAudit(sessionId, 'input', decision);
  return decision;
}

export async function guardrailOut(
  sessionId: string,
  text: string,
): Promise<ModerationDecision> {
  const decision = await moderate(text, { stage: 'output', locale: 'pt-BR' });
  await recordModerationAudit(sessionId, 'output', decision);
  return decision;
}

export const runInputGuardrail = guardrailIn;
export const runOutputGuardrail = guardrailOut;

export function extractSeenTalentIds(toolResults: unknown[]): Set<string> {
  const seen = new Set<string>();
  collectSeenTalentIds(toolResults, seen);
  return seen;
}

export function collectSeenTalentIds(toolResults: unknown[], target: Set<string>): void {
  for (const item of toolResults) {
    const serialized = typeof item === 'string' ? item : JSON.stringify(item ?? '');
    for (const id of extractTalentIds(serialized)) {
      target.add(id);
    }
  }
}

export function maskStreamPii(text: string): string {
  return maskText(text);
}

export function filterUngroundedShortlist(
  shortlist: Shortlist,
  seenTalentIds: Set<string>,
): Shortlist {
  return applyOutputGrounding(shortlist, seenTalentIds);
}

export function applyOutputGrounding(
  shortlist: Shortlist,
  seenTalentIds: Set<string>,
): Shortlist {
  const { kept, scrubbedReply } = filterUngrounded(
    shortlist.candidates,
    seenTalentIds,
    shortlist.reply,
  );

  return {
    ...shortlist,
    reply: maskText(scrubbedReply),
    candidates: kept,
    citations: shortlist.citations.filter(
      (c) => !/^TAL_/i.test(c) || seenTalentIds.has(c.toUpperCase()),
    ),
  };
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) {
        sorted[key] = canonicalizeValue(entry);
      }
    }
    return sorted;
  }
  return value;
}

export function canonicalizeToolInput(input: unknown): Record<string, unknown> {
  const canonical = canonicalizeValue(input);
  return canonical && typeof canonical === 'object' && !Array.isArray(canonical)
    ? (canonical as Record<string, unknown>)
    : {};
}

export function computePayloadHash(toolName: string, args: unknown): string | undefined {
  if (toolName !== 'talent_register_from_document' && toolName !== 'job_open' && toolName !== 'job_close') {
    return undefined;
  }
  return createHash('sha256')
    .update(JSON.stringify(canonicalizeToolInput(args)))
    .digest('hex');
}

export class ToolForbiddenError extends Error {
  constructor(toolName: string) {
    super(`Tool ${toolName} returned API forbidden`);
    this.name = 'ToolForbiddenError';
  }
}

function isConfirmableTool(toolName: string): toolName is ToolConfirmationChallenge['tool'] {
  return CONFIRMABLE_TOOL_NAMES.some((candidate) => candidate === toolName);
}

function confirmationReviewText(value: unknown, fallback: string, maxLength = 160): string {
  if (typeof value !== 'string' && typeof value !== 'number') return fallback;
  const redacted = maskText(String(value)).trim();
  return redacted ? redacted.slice(0, maxLength) : fallback;
}

function confirmationReview(
  tool: ToolConfirmationChallenge['tool'],
  jobId: string,
  input: Record<string, unknown>,
): Pick<ToolConfirmationChallenge, 'review_summary' | 'review_details'> {
  const reviewJobId = confirmationReviewText(jobId, 'vaga selecionada', 160);
  if (tool === 'talent_register_from_document') {
    const proposed =
      input.proposed !== null && typeof input.proposed === 'object'
        ? (input.proposed as Record<string, unknown>)
        : {};
    const skills = Array.isArray(proposed.skills)
      ? proposed.skills.slice(0, 5).map((skill) => confirmationReviewText(skill, '', 48)).filter(Boolean)
      : [];
    const displayNameRaw = typeof proposed.display_name === 'string' ? proposed.display_name : 'Identidade protegida';
    const displayName = confirmationReviewText(maskText(displayNameRaw), 'Identidade protegida', 160);
    const fields = [
      { label: 'Identidade', value: displayName, sensitivity: 'masked' as const },
      {
        label: 'Origem',
        value: 'Documento autorizado da sessão',
        sensitivity: 'non_sensitive' as const,
      },
      {
        label: 'Função',
        value: confirmationReviewText(proposed.role, 'Não informada', 80),
        sensitivity: 'non_sensitive' as const,
      },
      {
        label: 'Senioridade',
        value: confirmationReviewText(proposed.seniority, 'Não informada', 48),
        sensitivity: 'non_sensitive' as const,
      },
      ...(skills.length > 0
        ? [{
            label: 'Skills',
            value: skills.join(', ').slice(0, 240),
            sensitivity: 'non_sensitive' as const,
          }]
        : []),
    ];
    return {
      review_summary: `Registrar na vaga ${reviewJobId} o perfil extraído do documento autorizado.`,
      review_details: {
        action: 'register_talent',
        target_job_id: jobId,
        fields,
      },
    };
  }

  const opening = tool === 'job_open';
  return {
    review_summary: `${opening ? 'Abrir' : 'Fechar'} a vaga ${reviewJobId} e alterar seu status no sistema.`,
    review_details: {
      action: opening ? 'open_job' : 'close_job',
      target_job_id: jobId,
      fields: [
        {
          label: 'Efeito',
          value: opening ? 'A vaga ficará aberta' : 'A vaga ficará fechada',
          sensitivity: 'non_sensitive',
        },
      ],
    },
  };
}

export function wrapToolsWithGuards(
  tools: ToolSet,
  options: {
    sessionId: string;
    turnLockToken?: string;
    ctx?: RequestContext;
    onConfirmation?: (challenge: ToolConfirmationChallenge) => void;
    seenTalentIds: Set<string>;
  },
): ToolSet {
  const wrapped: ToolSet = {};
  const confirmationTurnContext = captureToolConfirmationTurnContext(
    options.sessionId,
    options.turnLockToken,
  );
  for (const [name, toolDef] of Object.entries(tools)) {
    const originalExecute = (toolDef as { execute?: (args: unknown, ctx: unknown) => Promise<unknown> })
      .execute;

    if (!originalExecute) {
      wrapped[name] = toolDef;
      continue;
    }

    wrapped[name] = {
      ...toolDef,
      execute: async (args: unknown, ctx: unknown) => {
        const requestContext = options.ctx ?? resolveImplicitContext();
        if (!(await consumeArtemisQuotaPersisted(requestContext.company_id, 'tool')).allowed) {
          throw new ToolForbiddenError(name);
        }
        const isProposalOnly =
          name === 'talent_register_from_document' &&
          (typeof args !== 'object' ||
            args === null ||
            (args as { confirm?: unknown }).confirm !== true);

        if (CONFIRM_REQUIRED_TOOLS.has(name) && !isProposalOnly) {
          if (!isConfirmableTool(name)) {
            throw new ToolForbiddenError(name);
          }
          const record =
            typeof args === 'object' && args !== null
              ? (args as Record<string, unknown>)
              : {};
          const jobId = record.job_id != null
            ? String(record.job_id)
            : record.jobId != null
              ? String(record.jobId)
              : null;
          const documentId = record.document_id != null ? String(record.document_id) : null;
          const executableArgs = name === 'talent_register_from_document'
            ? { ...record, confirm: true }
            : args;
          const canonicalInput = canonicalizeToolInput(executableArgs);
          const inputHash = computePayloadHash(name, canonicalInput);
          if (!inputHash) {
            throw new ToolForbiddenError(name);
          }
          const requestContext = options.ctx ?? resolveImplicitContext();
          const scope = {
            sessionId: options.sessionId,
            companyId: requestContext.company_id,
            recruiterId: requestContext.recruiter_id,
          };
          const toolCallId = (ctx as { toolCallId?: unknown }).toolCallId;
          if (typeof toolCallId !== 'string' || !toolCallId.trim()) {
            throw new ToolForbiddenError(name);
          }
          const intent: ToolConfirmationIntent = {
            version: 1,
            sessionId: options.sessionId,
            companyId: requestContext.company_id,
            recruiterId: requestContext.recruiter_id,
            tool: name,
            toolCallId,
            jobId,
            documentId,
            inputHash,
            input: canonicalInput,
          };
          if (!jobId) {
            throw new ToolForbiddenError(`${name}: a vaga é obrigatória para confirmar o registro do talento`);
          }
          const review = confirmationReview(name, jobId, canonicalInput);
          const confirmation = ToolConfirmationChallengeSchema.parse({
            ...(await createToolConfirmation(intent, 300, await confirmationTurnContext)),
            ...review,
          });
          options.onConfirmation?.(confirmation);
          return {
            confirmation_required: true,
            confirmation_id: confirmation.id,
            tool_call_id: confirmation.tool_call_id,
            tool: name,
            job_id: confirmation.job_id,
            expires_at: confirmation.expires_at,
            review_summary: confirmation.review_summary,
            review_details: confirmation.review_details,
            message:
              name === 'job_close'
                ? `Confirme para fechar ${jobId ?? 'a vaga'}. A vaga só muda depois desta confirmação.`
                : name === 'talent_register_from_document'
                  ? `Confirme para registrar o talento na vaga ${jobId ?? 'selecionada'}. Nenhum perfil é criado antes desta confirmação.`
                  : `Confirme para abrir ${jobId ?? 'a vaga'}. A vaga só muda depois desta confirmação.`,
          };
        }

        try {
          const result = await originalExecute(args, ctx);
          if (
            typeof result === 'object' &&
            result !== null &&
            ('status' in result || 'statusCode' in result)
          ) {
            const status = Number(
              ('status' in result ? result.status : result.statusCode) ?? 0,
            );
            if (status === 403) throw new ToolForbiddenError(name);
          }
          collectSeenTalentIds([result], options.seenTalentIds);
          return result;
        } catch (error) {
          const status =
            error && typeof error === 'object'
              ? ('status' in error && typeof error.status === 'number'
                  ? error.status
                  : 'statusCode' in error && typeof error.statusCode === 'number'
                    ? error.statusCode
                    : 0)
              : 0;
          if (status === 403) throw new ToolForbiddenError(name);
          throw error;
        }
      },
    };
  }

  return wrapped;
}
