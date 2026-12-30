'use client';

import { useEffect, useRef, useState } from 'react';
import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport } from 'ai';
import {
  Activity,
  BarChart2,
  CheckCircle2,
  ChevronRight,
  CircleCheck,
  Cpu,
  FileText,
  Lock,
  Paperclip,
  Play,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import type { PendingConfirmationChallenge } from '@/components/ConfirmHumanModal';
import { DocFlowLogo } from '@/components/ui/DocFlowLogo';
import {
  confirmationQueueKey,
  ToolConfirmationChallengeSchema,
} from '@/lib/agent/confirmationContract';
import {
  ChatDataPartSchemas,
  DocumentAttachmentEventSchema,
  RegistrationConfirmationInputSchema,
  RegistrationProposalSchema,
  ShortlistEventSchema,
  type ChatUIMessage,
  type DocumentAttachmentEvent,
  type ShortlistEvent,
} from '@/lib/agent/schemas';

export interface ActiveCandidateCard {
  name: string;
  role: string;
  location: string;
  initials: string;
  score: number;
  maskedCpf: string;
  experience: string;
  skills: string[];
  talentId?: string;
  matchJobId?: string;
}

export interface ChatHistoryMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
}

interface ChatWorkspaceViewProps {
  sessionId: string;
  isActive: boolean;
  initialMessages: ChatHistoryMessage[];
  activeJobId: string | null;
  activeCandidate: ActiveCandidateCard | null;
  activeConfirmationId: string | null;
  terminalConfirmationIds: ReadonlySet<string>;
  onSelectCandidate: (candidate: ActiveCandidateCard | null) => void;
  onShortlistSelected: (event: ShortlistEvent) => void;
  onOpenImport: (file: File) => void;
  onOpenMatchDrawer: () => void;
  onOpenConfirm: (challenge: PendingConfirmationChallenge) => void;
  onToast: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

type CorrelatableMessage = {
  parts: readonly {
    type: string;
    toolCallId?: unknown;
    data?: unknown;
    text?: string;
  }[];
};

export function correlateConfirmationChallenges(
  messages: readonly CorrelatableMessage[],
  terminalConfirmationIds: ReadonlySet<string>,
): PendingConfirmationChallenge[] {
  const challenges: PendingConfirmationChallenge[] = [];
  const seenKeys = new Set<string>();

  for (const message of messages) {
    const toolNamesByCallId = new Map<string, Set<string>>();
    for (const part of message.parts) {
      if (!part.type.startsWith('tool-') || typeof part.toolCallId !== 'string') continue;
      const names = toolNamesByCallId.get(part.toolCallId) ?? new Set<string>();
      names.add(part.type.slice('tool-'.length));
      toolNamesByCallId.set(part.toolCallId, names);
    }

    for (const part of message.parts) {
      if (part.type !== 'data-confirmation') continue;
      const parsed = ToolConfirmationChallengeSchema.safeParse(part.data);
      if (!parsed.success || terminalConfirmationIds.has(parsed.data.id)) continue;
      const key = confirmationQueueKey(parsed.data);
      if (seenKeys.has(key)) continue;
      const correlatedTools = toolNamesByCallId.get(parsed.data.tool_call_id);
      if (correlatedTools?.size !== 1 || !correlatedTools.has(parsed.data.tool)) continue;
      seenKeys.add(key);
      challenges.push(parsed.data);
    }
  }

  return challenges;
}

export function deduplicateToolParts<T extends { type: string; toolCallId?: unknown }>(
  parts: readonly T[],
): T[] {
  const lastIndexByToolCallId = new Map<string, number>();
  parts.forEach((part, index) => {
    if (part.type.startsWith('tool-') && typeof part.toolCallId === 'string') {
      lastIndexByToolCallId.set(part.toolCallId, index);
    }
  });

  return parts.filter((part, index) => {
    if (!part.type.startsWith('tool-') || typeof part.toolCallId !== 'string') return true;
    return lastIndexByToolCallId.get(part.toolCallId) === index;
  });
}

export interface ToolStateBadge {
  name: string;
  state: 'input' | 'running' | 'done' | 'error' | 'pending';
  toolCallId: string;
}

type SafeToolTracePart = {
  state?: unknown;
  input?: unknown;
  output?: unknown;
};
type SafeJsonField = string | number | boolean;
type SafeJsonObject = Record<string, SafeJsonField>;

const SAFE_TOOL_PURPOSES = new Map<string, string>([
  ['job_list', 'Listar vagas autorizadas.'],
  ['job_get', 'Consultar uma vaga autorizada.'],
  ['job_open', 'Solicitar a abertura de uma vaga.'],
  ['job_close', 'Solicitar o fechamento de uma vaga.'],
  ['job_matches', 'Comparar talentos com uma vaga.'],
  ['match_explain', 'Explicar os fatores determinísticos do score de um candidato.'],
  ['talent_search', 'Buscar talentos autorizados.'],
  ['talent_get_profile', 'Consultar o perfil autorizado de um talento.'],
  ['talent_shortlist', 'Atualizar a shortlist de um talento.'],
  ['talent_register_from_document', 'Preparar o registro de talento a partir de um documento.'],
  ['document_search', 'Buscar evidências em um documento autorizado.'],
]);
const SAFE_JOB_STATUSES = new Set(['draft', 'open', 'closed', 'paused', 'active', 'archived']);
const SAFE_REGISTRATION_STATUSES = new Set(['pending', 'proposed', 'registered']);
const JOB_ID_PATTERN = /^JOB_[A-Z0-9]{1,32}$/;
const TALENT_ID_PATTERN = /^TAL_[A-Z0-9]{1,32}$/;
const DOCUMENT_ID_PATTERN = /^DOC_[A-Z0-9]{1,64}$/;
const MAX_SAFE_COUNT = 10_000;
const MAX_SAFE_LIMIT = 100;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function ownValue(record: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function assignSafeId(
  target: SafeJsonObject,
  record: Record<string, unknown>,
  key: string,
  pattern: RegExp,
) {
  const value = ownValue(record, key);
  if (typeof value === 'string' && pattern.test(value)) target[key] = value;
}

function assignSafeStatus(
  target: SafeJsonObject,
  record: Record<string, unknown>,
  key: string,
  allowed: ReadonlySet<string>,
) {
  const value = ownValue(record, key);
  if (typeof value === 'string' && allowed.has(value)) target[key] = value;
}

function assignBoundedNumber(
  target: SafeJsonObject,
  record: Record<string, unknown>,
  key: string,
  minimum: number,
  maximum: number,
  integer = false,
) {
  const value = ownValue(record, key);
  if (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= minimum &&
    value <= maximum &&
    (!integer || Number.isInteger(value))
  ) {
    target[key] = value;
  }
}

function assignArrayCount(
  target: SafeJsonObject,
  record: Record<string, unknown>,
  key: string,
) {
  const value = ownValue(record, key);
  if (Array.isArray(value) && value.length <= MAX_SAFE_COUNT) target[key] = value.length;
}

function safeToolInput(toolName: string, value: unknown): SafeJsonObject {
  const input = asRecord(value);
  if (!input) return {};
  const fields: SafeJsonObject = {};

  if (toolName === 'job_list') {
    assignSafeStatus(fields, input, 'status', SAFE_JOB_STATUSES);
  } else if (toolName === 'job_get' || toolName === 'job_open' || toolName === 'job_close') {
    assignSafeId(fields, input, 'job_id', JOB_ID_PATTERN);
  } else if (toolName === 'job_matches') {
    assignSafeId(fields, input, 'job_id', JOB_ID_PATTERN);
    assignBoundedNumber(fields, input, 'limit', 1, MAX_SAFE_LIMIT, true);
  } else if (toolName === 'talent_get_profile' || toolName === 'talent_shortlist') {
    assignSafeId(fields, input, 'talent_id', TALENT_ID_PATTERN);
  } else if (toolName === 'talent_register_from_document') {
    assignSafeId(fields, input, 'document_id', DOCUMENT_ID_PATTERN);
    assignSafeId(fields, input, 'job_id', JOB_ID_PATTERN);
    const confirm = ownValue(input, 'confirm');
    if (typeof confirm === 'boolean') fields.confirm = confirm;
  } else if (toolName === 'document_search') {
    assignSafeId(fields, input, 'document_id', DOCUMENT_ID_PATTERN);
    assignBoundedNumber(fields, input, 'limit', 1, MAX_SAFE_LIMIT, true);
  }
  return fields;
}

function safeToolOutput(toolName: string, value: unknown): SafeJsonObject {
  const output = asRecord(value);
  if (!output) return {};
  const fields: SafeJsonObject = {};

  if (toolName === 'job_get' || toolName === 'job_open' || toolName === 'job_close') {
    assignSafeId(fields, output, 'job_id', JOB_ID_PATTERN);
    assignSafeStatus(fields, output, 'status', SAFE_JOB_STATUSES);
  } else if (toolName === 'job_matches') {
    assignSafeId(fields, output, 'job_id', JOB_ID_PATTERN);
  } else if (toolName === 'talent_get_profile') {
    assignSafeId(fields, output, 'talent_id', TALENT_ID_PATTERN);
  } else if (toolName === 'talent_shortlist') {
    assignSafeId(fields, output, 'talent_id', TALENT_ID_PATTERN);
    const shortlisted = ownValue(output, 'shortlisted');
    if (typeof shortlisted === 'boolean') fields.shortlisted = shortlisted;
  } else if (toolName === 'talent_register_from_document') {
    assignSafeId(fields, output, 'talent_id', TALENT_ID_PATTERN);
    assignSafeId(fields, output, 'job_id', JOB_ID_PATTERN);
    assignSafeId(fields, output, 'document_id', DOCUMENT_ID_PATTERN);
    assignSafeStatus(fields, output, 'status', SAFE_REGISTRATION_STATUSES);
    const pdfSaved = ownValue(output, 'pdf_saved');
    if (typeof pdfSaved === 'boolean') fields.pdf_saved = pdfSaved;
  } else if (toolName === 'document_search') {
    assignSafeId(fields, output, 'document_id', DOCUMENT_ID_PATTERN);
  }
  return fields;
}

function safeToolMetrics(toolName: string, value: unknown): SafeJsonObject {
  const metrics: SafeJsonObject = {};
  if (Array.isArray(value) && value.length <= MAX_SAFE_COUNT) {
    if (toolName === 'job_list' || toolName === 'talent_search') metrics.records = value.length;
    return metrics;
  }

  const output = asRecord(value);
  if (!output) return metrics;
  if (toolName === 'job_list') {
    assignBoundedNumber(metrics, output, 'count', 0, MAX_SAFE_COUNT, true);
  } else if (toolName === 'job_matches') {
    assignArrayCount(metrics, output, 'matches');
    assignBoundedNumber(metrics, output, 'count', 0, MAX_SAFE_COUNT, true);
  } else if (toolName === 'talent_search') {
    assignBoundedNumber(metrics, output, 'count', 0, MAX_SAFE_COUNT, true);
  } else if (toolName === 'talent_get_profile') {
    assignBoundedNumber(metrics, output, 'score', 0, 100);
    assignBoundedNumber(metrics, output, 'match_ats', 0, 100);
  } else if (toolName === 'document_search') {
    assignArrayCount(metrics, output, 'results');
    assignArrayCount(metrics, output, 'citations');
  }
  return metrics;
}

function safeToolState(
  state: unknown,
  chatStatus: 'submitted' | 'streaming' | 'ready' | 'error',
): 'working' | 'done' | 'error' | 'stopped' | 'pending' {
  if (state === 'output-available') return 'done';
  if (state === 'output-error' || state === 'output-denied') return 'error';
  if (state === 'input-streaming' || state === 'input-available') {
    return chatStatus === 'submitted' || chatStatus === 'streaming' ? 'working' : 'pending';
  }
  if (chatStatus === 'submitted' || chatStatus === 'streaming') return 'working';
  return 'pending';
}

function ToolTraceDetails({
  toolName,
  part,
  chatStatus,
  isOpen,
  onToggle,
}: {
  toolName: string;
  part: SafeToolTracePart;
  chatStatus: 'submitted' | 'streaming' | 'ready' | 'error';
  isOpen: boolean;
  onToggle: () => void;
}) {
  const purpose = SAFE_TOOL_PURPOSES.get(toolName);
  const safeToolName = purpose ? toolName : 'unknown';
  const projection = {
    tool: safeToolName,
    state: safeToolState(part.state, chatStatus),
    summary: purpose ?? 'Ferramenta não reconhecida.',
    input: purpose ? safeToolInput(toolName, part.input) : {},
    output: purpose ? safeToolOutput(toolName, part.output) : {},
    metrics: purpose ? safeToolMetrics(toolName, part.output) : {},
  };

  return (
    <details
      className="chat-tool-trace"
      data-testid="chat-tool-json-disclosure"
      open={isOpen}
    >
      <summary
        onClick={(event) => {
          event.preventDefault();
          onToggle();
        }}
      >
        <span>JSON</span>
        <ChevronRight className="chat-tool-trace-chevron" aria-hidden="true" />
      </summary>
      <pre className="chat-tool-trace-json" data-testid="chat-tool-json">
        {JSON.stringify(projection, null, 2)}
      </pre>
    </details>
  );
}

export function deriveToolStateBadges(
  messages: readonly { parts: readonly { type: string; toolCallId?: unknown; state?: unknown }[] }[],
): ToolStateBadge[] {
  const badges = new Map<string, ToolStateBadge>();
  for (const message of messages) {
    for (const part of deduplicateToolParts(message.parts)) {
      if (!part.type.startsWith('tool-') || typeof part.toolCallId !== 'string') continue;
      const state = part.state;
      badges.set(part.toolCallId, {
        name: part.type.slice('tool-'.length),
        toolCallId: part.toolCallId,
        state:
          state === 'output-available'
            ? 'done'
            : state === 'output-error' || state === 'output-denied'
              ? 'error'
              : state === 'input-available'
                ? 'running'
                : 'input',
      });
    }
  }
  return [...badges.values()];
}

export function hasEligibleRegistrationProposal(
  messages: readonly CorrelatableMessage[],
  jobId: string | null,
): boolean {
  if (!jobId) return false;
  return registrationProposalDocumentIds(messages, jobId).size > 0;
}

function registrationProposalDocumentIds(
  messages: readonly CorrelatableMessage[],
  jobId: string,
): Set<string> {
  const documentIds = new Set<string>();
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type !== 'tool-talent_register_from_document' || !('output' in part)) continue;
      const parsed = RegistrationProposalSchema.safeParse(
        (part as { output?: unknown }).output,
      );
      if (parsed.success && parsed.data.job_id === jobId) {
        documentIds.add(parsed.data.document_id);
      }
    }
  }
  return documentIds;
}

export function findEligibleRegistrationChallenge(
  messages: readonly CorrelatableMessage[],
  challenges: readonly PendingConfirmationChallenge[],
  jobId: string | null,
): PendingConfirmationChallenge | null {
  if (!jobId) return null;
  const proposalDocumentIds = registrationProposalDocumentIds(messages, jobId);
  if (proposalDocumentIds.size === 0) return null;

  for (const challenge of challenges) {
    if (
      challenge.tool !== 'talent_register_from_document' ||
      challenge.job_id !== jobId
    ) {
      continue;
    }
    const matchesConfirmationInput = messages.some((message) =>
      message.parts.some((part) => {
        if (
          part.type !== 'tool-talent_register_from_document' ||
          part.toolCallId !== challenge.tool_call_id ||
          !('input' in part)
        ) {
          return false;
        }
        const parsed = RegistrationConfirmationInputSchema.safeParse(
          (part as { input?: unknown }).input,
        );
        return parsed.success &&
          parsed.data.job_id === jobId &&
          proposalDocumentIds.has(parsed.data.document_id);
      }),
    );
    if (matchesConfirmationInput) return challenge;
  }
  return null;
}

function formatAssistantText(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/_([^_\n]+)_/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*[-+]\s+/gm, '• ')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/JOB_?AI_?LUCAS/g, 'a vaga AI Engineer Senior')
    .replace(/JOB_?AI_?PEDRO_?REAL/g, 'a vaga AI Engineer')
    .replace(/\bJOB_[A-Z0-9_-]+\b/g, 'a vaga disponível')
    .replace(/\bTAL_[A-Z0-9_-]+\b/g, 'o candidato');
}

export function ChatWorkspaceView({
  sessionId,
  isActive,
  initialMessages,
  activeJobId,
  activeCandidate,
  activeConfirmationId,
  terminalConfirmationIds,
  onSelectCandidate,
  onShortlistSelected,
  onOpenImport,
  onOpenMatchDrawer,
  onOpenConfirm,
  onToast,
}: ChatWorkspaceViewProps) {
  const [input, setInput] = useState('');
  const [expandedToolCallId, setExpandedToolCallId] = useState<string | null>(null);
  interface PendingAttachment {
    file: File;
    status: 'selected' | 'uploading' | 'indexed' | 'error';
    event: DocumentAttachmentEvent;
  }
  const [pendingAttachment, setPendingAttachment] = useState<PendingAttachment | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesViewportRef = useRef<HTMLDivElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const shouldFollowMessagesRef = useRef(true);
  const uploadInFlightRef = useRef(false);
  const confirmationQueueRef = useRef<PendingConfirmationChallenge[]>([]);
  const queuedConfirmationKeysRef = useRef(new Set<string>());
  const activeConfirmationRef = useRef<PendingConfirmationChallenge | null>(null);
  const activeTurnLockTokenRef = useRef<string | null>(null);
  const consumedShortlistEventsRef = useRef(new Set<string>());
  const consumedMatchExplanationIdsRef = useRef(new Set<string>());

  const { messages, sendMessage, status, stop, clearError, setMessages } = useChat<ChatUIMessage>({
    id: sessionId,
    dataPartSchemas: ChatDataPartSchemas,
    transport: new DefaultChatTransport({
      api: '/api/chat/stream',
      prepareSendMessagesRequest: ({ messages: outgoing, body }) => ({
        body: {
          messages: outgoing,
          sessionId,
          jobId: activeJobId,
          ...body,
        },
      }),
    }),
    onError: (err) => {
      const message = err.message || 'Erro ao comunicar com a Ártemis.';
      setWorkspaceError(message);
      onToast(message, 'error');
    },
  });

  useEffect(() => {
    setPendingAttachment(null);
    setInput('');
    setUploadError(null);
    setWorkspaceError(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, [sessionId]);

  useEffect(() => {
    const restoredMessages: ChatUIMessage[] = initialMessages.map((message) => ({
      id: message.id,
      role: message.role,
      parts: [{ type: 'text', text: message.content }],
    }));
    setMessages(restoredMessages);
  }, [initialMessages, setMessages]);

  const isStreaming = status === 'streaming' || status === 'submitted';
  const activeAssistantMessageId = [...messages]
    .reverse()
    .find((message) => message.role === 'assistant')?.id ?? null;
  const toolStateByCallId = new Map(
    deriveToolStateBadges(messages).map((badge) => [badge.toolCallId, badge]),
  );

  useEffect(() => {
    if (!isActive || !shouldFollowMessagesRef.current) return;
    const frame = window.requestAnimationFrame(() => {
      const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      messagesEndRef.current?.scrollIntoView({
        behavior: reduceMotion ? 'auto' : 'smooth',
        block: 'end',
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isActive, isStreaming, messages]);

  const correlatedChallenges = correlateConfirmationChallenges(
    messages,
    terminalConfirmationIds,
  );
  const confirmationChallenges = new Map<string, PendingConfirmationChallenge>(
    correlatedChallenges.map((challenge) => [challenge.tool_call_id, challenge]),
  );
  const eligibleRegistrationChallenge = findEligibleRegistrationChallenge(
    messages,
    correlatedChallenges,
    activeJobId,
  );

  useEffect(() => {
    for (const message of messages) {
      message.parts.forEach((part, index) => {
        if (part.type !== 'data-shortlist') return;
        const parsed = ShortlistEventSchema.safeParse(part.data);
        if (!parsed.success || parsed.data.job_id !== activeJobId) return;
        const key = `${message.id}:${part.id ?? index}:${parsed.data.talent_id}`;
        if (consumedShortlistEventsRef.current.has(key)) return;
        consumedShortlistEventsRef.current.add(key);
        onShortlistSelected(parsed.data);
      });
    }
  }, [activeJobId, messages, onShortlistSelected]);

  useEffect(() => {
    for (const message of messages) {
      for (const part of message.parts) {
        if (part.type !== 'tool-match_explain') continue;
        const toolPart = part as {
          toolCallId?: unknown;
          output?: unknown;
        };
        const output = toolPart.output;
        if (!output || typeof output !== 'object') continue;
        const candidate = output as Record<string, unknown>;
        if (
          typeof candidate.talent_id !== 'string' ||
          typeof candidate.display_name !== 'string' ||
          typeof candidate.role !== 'string' ||
          typeof candidate.location !== 'string' ||
          typeof candidate.score !== 'number' ||
          (candidate.job_id !== undefined && typeof candidate.job_id !== 'string') ||
          !Array.isArray(candidate.skills)
        ) continue;

        const key = `${message.id}:${typeof toolPart.toolCallId === 'string' ? toolPart.toolCallId : candidate.talent_id}`;
        if (consumedMatchExplanationIdsRef.current.has(key)) continue;
        consumedMatchExplanationIdsRef.current.add(key);

        const initials = candidate.display_name
          .trim()
          .split(/\s+/)
          .filter(Boolean)
          .slice(0, 2)
          .map((part) => part[0]?.toUpperCase() ?? '')
          .join('');

        onSelectCandidate({
          name: candidate.display_name,
          role: candidate.role,
          location: candidate.location,
          initials,
          score: candidate.score,
          maskedCpf: 'Não exposto no resultado de match',
          experience: 'Senioridade disponível no match',
          skills: candidate.skills.filter((skill): skill is string => typeof skill === 'string'),
          talentId: candidate.talent_id,
          matchJobId: typeof candidate.job_id === 'string' ? candidate.job_id : undefined,
        });
      }
    }
  }, [messages, onSelectCandidate]);

  useEffect(() => {
    for (const message of messages) {
      for (const part of message.parts) {
        if (part.type !== 'data-session' || typeof part.data !== 'object' || !part.data) continue;
        const data = part.data as { turnLockToken?: unknown };
        if (typeof data.turnLockToken === 'string') {
          activeTurnLockTokenRef.current = data.turnLockToken;
        }
      }
    }

    if (
      activeConfirmationRef.current &&
      terminalConfirmationIds.has(activeConfirmationRef.current.id) &&
      activeConfirmationId !== activeConfirmationRef.current.id
    ) {
      activeConfirmationRef.current = null;
    }
    confirmationQueueRef.current = confirmationQueueRef.current.filter(
      (challenge) => !terminalConfirmationIds.has(challenge.id),
    );

    for (const challenge of correlatedChallenges) {
      const key = confirmationQueueKey(challenge);
      if (queuedConfirmationKeysRef.current.has(key)) continue;
      queuedConfirmationKeysRef.current.add(key);
      confirmationQueueRef.current.push(challenge);
    }

    while (!activeConfirmationRef.current && confirmationQueueRef.current.length > 0) {
      const next = confirmationQueueRef.current.shift();
      if (!next) break;
      if (!ToolConfirmationChallengeSchema.safeParse(next).success) continue;
      activeConfirmationRef.current = next;
      onOpenConfirm(next);
      break;
    }
  }, [
    activeConfirmationId,
    correlatedChallenges,
    messages,
    onOpenConfirm,
    terminalConfirmationIds,
  ]);

  function clearVisibleErrors() {
    setWorkspaceError(null);
    setUploadError(null);
    clearError();
  }

  function captureScrollFollowIntent() {
    const viewport = messagesViewportRef.current;
    shouldFollowMessagesRef.current = !viewport ||
      viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 80;
  }

  async function handleSubmit() {
    const text = input.trim();
    if ((!text && !pendingAttachment) || isStreaming || uploadInFlightRef.current) return;
    captureScrollFollowIntent();
    clearVisibleErrors();

    if (pendingAttachment) {
      const attachment = pendingAttachment;
      uploadInFlightRef.current = true;
      setPendingAttachment({
        ...attachment,
        status: 'uploading',
        event: DocumentAttachmentEventSchema.parse({
          filename: attachment.event.filename,
          status: 'uploading',
          document_id: null,
          pages: null,
          chunks: null,
          message: null,
        }),
      });

      try {
        const form = new FormData();
        form.append('file', attachment.file);
        if (activeJobId) form.append('job_id', activeJobId);

        const resp = await fetch(`/api/chat/${encodeURIComponent(sessionId)}/documents`, {
          method: 'POST',
          body: form,
        });
        const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
        if (!resp.ok) {
          const message =
            typeof data.message === 'string'
              ? data.message
              : typeof data.error === 'string'
                ? data.error
                : 'Falha ao processar PDF.';
          setPendingAttachment({
            ...attachment,
            status: 'error',
            event: DocumentAttachmentEventSchema.parse({
              filename: attachment.event.filename,
              status: 'error',
              document_id: null,
              pages: null,
              chunks: null,
              message,
            }),
          });
          setUploadError(message);
          onToast(message, 'error');
          return;
        }

        const documentId = typeof data.document_id === 'string' ? data.document_id.trim() : '';
        const pages = data.pages;
        const chunks = data.chunks;
        if (
          data.status !== 'indexed' ||
          documentId.length === 0 ||
          typeof pages !== 'number' ||
          !Number.isInteger(pages) ||
          pages < 0 ||
          typeof chunks !== 'number' ||
          !Number.isInteger(chunks) ||
          chunks < 0
        ) {
          const message = 'O servidor confirmou o upload sem metadados válidos do documento.';
          setPendingAttachment({
            ...attachment,
            status: 'error',
            event: DocumentAttachmentEventSchema.parse({
              filename: attachment.event.filename,
              status: 'error',
              document_id: null,
              pages: null,
              chunks: null,
              message,
            }),
          });
          setUploadError(message);
          onToast(message, 'error');
          return;
        }

        const indexedEvent = DocumentAttachmentEventSchema.parse({
          filename: attachment.file.name,
          status: 'indexed',
          document_id: documentId,
          pages,
          chunks,
          message: null,
        });

        setInput('');
        setPendingAttachment(null);
        setUploadError(null);
        await sendMessage({
          parts: [
            { type: 'text', text: text || 'Currículo anexado para análise.' },
            { type: 'data-document', data: indexedEvent },
          ],
        });
        onToast(`PDF "${attachment.file.name}" escaneado e indexado com sucesso.`);
      } catch {
        const message = 'Falha de rede ao enviar o PDF. O arquivo não foi confirmado pelo servidor.';
        setPendingAttachment({
          ...attachment,
          status: 'error',
          event: DocumentAttachmentEventSchema.parse({
            filename: attachment.event.filename,
            status: 'error',
            document_id: null,
            pages: null,
            chunks: null,
            message,
          }),
        });
        setUploadError(message);
        onToast(message, 'error');
      } finally {
        uploadInFlightRef.current = false;
      }
      return;
    }

    setInput('');
    await sendMessage({ text });
  }

  async function handleStop() {
    stop();
    const turnLockToken = activeTurnLockTokenRef.current;
    if (!turnLockToken) {
      onToast('Não há token de propriedade disponível; o cancelamento ficou incerto.', 'error');
      return;
    }

    try {
      const response = await fetch(`/api/chat/${encodeURIComponent(sessionId)}/turn`, {
        method: 'DELETE',
        headers: { 'x-turn-lock-token': turnLockToken },
      });
      const data = (await response.json().catch(() => ({}))) as {
        cancelled?: boolean;
        confirmations_revoked?: number;
        message?: string;
        error?: string;
      };
      if (response.ok && data.cancelled === true) {
        activeTurnLockTokenRef.current = null;
        onToast('Turno cancelado e bloqueios pendentes revogados.', 'info');
        return;
      }
      if (response.ok) {
        activeTurnLockTokenRef.current = null;
        onToast(
          `O turno encerrou sem confirmação do controlador; ${data.confirmations_revoked ?? 0} confirmações foram revogadas.`,
          'info',
        );
        return;
      }
      onToast(data.message ?? data.error ?? 'O servidor não confirmou o cancelamento.', 'error');
    } catch {
      onToast('Falha de rede: o estado do cancelamento ficou incerto.', 'error');
    }
  }

  function handleFileSelect(file: File | null) {
    if (!file) return;
    clearVisibleErrors();
    const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
    const mimeType = file.type.toLowerCase();
    const isPdf = extension === 'pdf' && (mimeType === '' || mimeType === 'application/pdf');
    const isCsv = extension === 'csv' && (
      mimeType === '' ||
      mimeType === 'text/csv' ||
      mimeType === 'application/csv'
    );

    if (isCsv) {
      setPendingAttachment(null);
      onOpenImport(file);
      return;
    }

    if (!isPdf) {
      const message = 'Formato não suportado. Selecione apenas PDF (.pdf) ou CSV (.csv).';
      setPendingAttachment(null);
      setUploadError(message);
      setWorkspaceError(message);
      onToast(message, 'error');
      return;
    }

    setPendingAttachment({
      file,
      status: 'selected',
      event: {
        filename: file.name,
        status: 'selected',
        document_id: null,
        pages: null,
        chunks: null,
        message: null,
      },
    });
  }

  function clearPendingAttachment() {
    setPendingAttachment(null);
    setUploadError(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  function handleQuickAnalyze() {
    captureScrollFollowIntent();
    clearVisibleErrors();
    if (activeJobId) {
      void sendMessage({ text: `Monte a shortlist auditável para a vaga ${activeJobId}` });
    } else {
      void sendMessage({ text: 'Liste os talentos com maior match e mostre os skills principais.' });
    }
  }

  return (
    <div className="chat-workspace-root flex-1 flex w-full h-full overflow-hidden">
      {/* Left Chat Panel */}
      <div className="w-full md:w-[360px] lg:w-[400px] bg-white border-r border-slate-200 flex flex-col h-full shrink-0">
        {/* Chat Header */}
        <div className="p-3.5 border-b border-slate-100 flex items-center justify-between">
          <div>
            <div className="text-[11px] text-slate-400 flex items-center gap-1">
              <span>Ártemis Chat</span>
              <ChevronRight className="w-3 h-3" />
            </div>
            <h1 className="text-sm font-semibold text-slate-900">Recrutamento Auditável</h1>
          </div>
          <span className="px-2 py-0.5 bg-blue-50 text-blue-700 border border-blue-100 rounded-full text-[10px] font-medium flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-blue-600" /> Fail-Closed
          </span>
        </div>

        {/* Thread Title Selector */}
        <div className="px-3.5 py-2 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-700">
            <span className="w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center text-[10px]">
              Á
            </span>
            <span>Ártemis Chat</span>
          </div>
          <div className="flex items-center gap-1 text-slate-400">
            <button
              type="button"
              onClick={handleQuickAnalyze}
              className="p-1 hover:bg-slate-200/70 rounded text-blue-600 transition-colors"
              title="Executar Análise Auditável"
              aria-label="Executar Análise Auditável"
            >
              <Play className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Messages */}
        <div
          ref={messagesViewportRef}
          className="flex-1 overflow-y-auto p-4 space-y-4"
          data-testid="chat-messages-viewport"
          onScroll={() => {
            const viewport = messagesViewportRef.current;
            if (!viewport) return;
            shouldFollowMessagesRef.current =
              viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 80;
          }}
        >
          {/* Audit Notice */}
          <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-3 text-xs text-slate-600">
            <div className="flex items-center gap-1.5 font-medium text-slate-800 mb-1">
              <Lock className="w-3.5 h-3.5 text-blue-600" />
              Ambiente Auditável Ativo
            </div>
            Todas as chamadas de ferramenta são gravadas em{' '}
            <code className="bg-slate-200/70 px-1 rounded text-[11px]">audit_logs</code>{' '}
            (Append-only) com redação automática de PII.
          </div>

          {workspaceError ? (
            <div
              className="flex items-start gap-2 border border-red-200 bg-red-50 rounded-xl p-3 text-xs text-red-800"
              role="alert"
            >
              <span className="flex-1">{workspaceError}</span>
              <button
                type="button"
                onClick={() => {
                  setWorkspaceError(null);
                  setUploadError(null);
                  clearError();
                }}
                className="p-0.5 rounded hover:bg-red-100"
                aria-label="Limpar erro"
                title="Limpar erro"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : null}

          {/* Real Messages from useChat */}
          {messages.map((msg) => {
            const visibleParts = deduplicateToolParts(msg.parts);
            if (msg.role === 'user') {
              const text = visibleParts
                .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
                .map((p) => p.text)
                .join('\n');
              const documentParts = visibleParts.filter((p) => p.type === 'data-document');
              return (
                <div key={msg.id} className="chat-message-user flex justify-end flex-col items-end">
                  {text ? (
                    <div className="chat-user-bubble bg-slate-900 text-white rounded-xl rounded-tr-sm px-3 py-2 text-xs max-w-[85%] whitespace-pre-wrap">
                      {text}
                    </div>
                  ) : null}
                  {documentParts.map((part, index) => {
                    const parsed = DocumentAttachmentEventSchema.safeParse(part.data);
                    if (!parsed.success) return null;
                    const event = parsed.data;
                    return (
                      <div
                        key={`${msg.id}-document-${index}`}
                        className="chat-document-card chat-motion-part mt-2 w-64 border border-emerald-200 bg-emerald-50 rounded-lg p-3"
                        data-document-status={event.status}
                        data-motion-index={Math.min(index + 1, 4)}
                      >
                        {event.status === 'indexed' ? (
                          <>
                            <div className="flex items-center gap-2 text-xs font-semibold text-emerald-800">
                              <CheckCircle2 className="w-4 h-4" />
                              <span>Currículo enviado</span>
                            </div>
                            <div className="mt-1.5 flex items-center justify-between gap-2 text-[10px] text-emerald-700">
                              <span className="truncate">{event.filename}</span>
                              <span className="font-semibold">Indexado</span>
                            </div>
                            {event.pages !== null && event.chunks !== null ? (
                              <div className="mt-1 text-[10px] text-slate-600">
                                {event.pages} {event.pages === 1 ? 'página' : 'páginas'} · {event.chunks} {event.chunks === 1 ? 'chunk' : 'chunks'}
                              </div>
                            ) : null}
                          </>
                        ) : event.status === 'error' ? (
                          <div className="text-xs text-red-800" role="alert">
                            Falha no envio · {event.filename}
                            {event.message ? <div className="mt-1 text-[10px]">{event.message}</div> : null}
                          </div>
                        ) : (
                          <div className="text-xs text-amber-800" role="status">
                            Upload em andamento · {event.filename}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            }

            const textParts = visibleParts.filter(
              (part): part is { type: 'text'; text: string } => part.type === 'text',
            );
            const toolParts = visibleParts.filter((part) => part.type.startsWith('tool-'));
            const moderationParts = visibleParts.filter(
              (part) => part.type === 'data-moderation',
            );

            return (
              <div key={msg.id} className="chat-message-assistant space-y-2">
                {textParts.length > 0 || toolParts.length > 0 ? (
                  <div className="chat-assistant-card chat-assistant-response chat-motion-part bg-blue-50/70 border border-blue-200/80 rounded-xl p-3 text-xs text-slate-700">
                    {toolParts.length > 0 ? (
                      <div className="chat-tool-group">
                        {toolParts.map((part, index) => {
                          const toolName = part.type.replace(/^tool-/, '');
                          const toolCallId =
                            typeof (part as { toolCallId?: unknown }).toolCallId === 'string'
                              ? (part as { toolCallId: string }).toolCallId
                              : null;
                          const toolState = toolCallId
                            ? toolStateByCallId.get(toolCallId)
                            : undefined;
                          const toolChatStatus = msg.id === activeAssistantMessageId
                            ? status
                            : 'ready';
                          const lifecycle = safeToolState(
                            (part as SafeToolTracePart).state,
                            toolChatStatus,
                          );
                          const isWorking = lifecycle === 'working';
                          const knownToolName = SAFE_TOOL_PURPOSES.has(toolName) ? toolName : null;

                          const traceKey = toolCallId ?? `${msg.id}-tool-${index}`;

                          return (
                            <div
                              key={traceKey}
                              className={`chat-tool-item ${isWorking ? 'is-working' : 'is-complete'}`}
                              data-tool-state={toolState?.state ?? 'pending'}
                            >
                              <div className="chat-tool-heading flex items-center gap-1.5 font-medium text-blue-800">
                                <Cpu className="chat-tool-icon w-3.5 h-3.5 shrink-0" />
                                {isWorking ? (
                                  <>
                                    <span>Pensando...</span>
                                    <span className="chat-thinking-dots" aria-hidden="true">
                                      <span />
                                      <span />
                                      <span />
                                    </span>
                                  </>
                                ) : lifecycle === 'done' ? (
                                  <>
                                    <CircleCheck className="chat-tool-icon h-3.5 w-3.5 shrink-0 text-emerald-600" />
                                    <span>Concluído</span>
                                  </>
                                ) : lifecycle === 'error' ? (
                                  <span>Falha na ferramenta</span>
                                ) : lifecycle === 'stopped' ? (
                                  <span>Execução interrompida</span>
                                ) : (
                                  <span>Aguardando ferramenta</span>
                                )}
                                {knownToolName ? (
                                  <code className="chat-tool-name font-mono text-[10px] text-blue-700 truncate">{knownToolName}</code>
                                ) : null}
                              </div>
                              <ToolTraceDetails
                                toolName={knownToolName ?? 'unknown'}
                                part={part as SafeToolTracePart}
                                chatStatus={toolChatStatus}
                                isOpen={expandedToolCallId === traceKey}
                                onToggle={() => {
                                  setExpandedToolCallId((current) =>
                                    current === traceKey ? null : traceKey,
                                  );
                                }}
                              />
                            </div>
                          );
                        })}
                      </div>
                    ) : null}
                    {toolParts.length > 0 ? (() => {
                      const actionChallenges = toolParts.flatMap((part) => {
                        const toolName = part.type.replace(/^tool-/, '');
                        const toolCallId =
                          typeof (part as { toolCallId?: unknown }).toolCallId === 'string'
                            ? (part as { toolCallId: string }).toolCallId
                            : null;
                        const challenge = toolCallId
                          ? confirmationChallenges.get(toolCallId)
                          : undefined;
                        if (!challenge) return [];
                        if (
                          toolName === 'talent_register_from_document' &&
                          eligibleRegistrationChallenge?.id !== challenge.id
                        ) return [];
                        return [{ toolName, challenge }];
                      });

                      return actionChallenges.length > 0 ? (
                        <div className="chat-tool-action-row">
                          {actionChallenges.map(({ toolName, challenge }) => (
                            <button
                              key={challenge.id}
                              type="button"
                              onClick={() => {
                                if (activeConfirmationRef.current?.id === challenge.id) {
                                  onOpenConfirm(challenge);
                                }
                              }}
                              className="px-2 py-1 bg-blue-600 text-white rounded text-[10px] font-medium hover:bg-blue-700"
                            >
                              {toolName === 'talent_register_from_document'
                                ? 'Registrar Candidato'
                                : toolName === 'job_open'
                                  ? 'Abrir vaga'
                                  : 'Fechar vaga'}
                            </button>
                          ))}
                        </div>
                      ) : null;
                    })() : null}
                    {toolParts.length === 0 && textParts.length === 0 && isStreaming && msg.id === activeAssistantMessageId ? (
                      <div
                        className="chat-tool-item is-working"
                        role="status"
                        aria-live="polite"
                      >
                        <div className="chat-tool-heading flex items-center gap-1.5 font-medium text-blue-800">
                          <Cpu className="chat-tool-icon w-3.5 h-3.5 shrink-0" />
                          <span>Pensando...</span>
                          <span className="chat-thinking-dots" aria-hidden="true">
                            <span />
                            <span />
                            <span />
                          </span>
                        </div>
                      </div>
                    ) : null}
                    {textParts.length > 0 ? (
                      <div className="chat-assistant-text leading-relaxed whitespace-pre-wrap">
                        {textParts.map((part) => formatAssistantText(part.text)).join('\n')}
                      </div>
                    ) : null}
                  </div>
                ) : null}
                {moderationParts.map((part, index) => {
                  const data = part.data as { action?: string; message?: string; code?: string };
                  return (
                    <div
                      key={`${msg.id}-moderation-${index}`}
                      className="chat-moderation-card chat-motion-part bg-red-50 border border-red-200 rounded-xl p-3 text-xs text-red-800 space-y-1"
                      data-motion-index={Math.min(index, 4)}
                    >
                      <div className="font-semibold">
                        Moderação: {data.code ?? data.action ?? 'bloqueado'}
                      </div>
                      {data.message && <p className="text-[11px]">{data.message}</p>}
                    </div>
                  );
                })}
              </div>
            );
          })}
          <div ref={messagesEndRef} data-testid="chat-messages-end" aria-hidden="true" />
        </div>

        {/* Hidden file input */}
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,.csv,application/pdf,text/csv,application/csv"
          className="hidden"
          aria-label="Anexar PDF ou CSV"
          onChange={(e) => {
            const file = e.target.files?.[0] ?? null;
            handleFileSelect(file);
            e.target.value = '';
          }}
        />

        {/* Composer */}
        <div className="p-3 border-t border-slate-200 bg-white">
          <div className="relative bg-slate-50 border border-slate-200 rounded-xl p-2 focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-100 transition-all">
            {pendingAttachment ? (
              <div
                className="chat-attachment-preview mb-2 flex items-start gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-2"
                data-attachment-status={pendingAttachment.status}
              >
                <FileText className="chat-attachment-icon w-4 h-4 mt-0.5 text-red-500 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-semibold text-slate-800">{pendingAttachment.file.name}</div>
                  <div className="mt-0.5 text-[10px]" role="status">
                    {pendingAttachment.status === 'selected' ? 'Selecionado' : null}
                    {pendingAttachment.status === 'uploading' ? 'Enviando e indexando...' : null}
                    {pendingAttachment.status === 'indexed' ? 'Indexado' : null}
                    {pendingAttachment.status === 'error' ? (
                      <span className="text-red-700">Erro: {pendingAttachment.event.message}</span>
                    ) : null}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={clearPendingAttachment}
                  className="chat-attachment-remove p-1 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                  aria-label="Remover anexo"
                  title="Remover anexo"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : null}
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSubmit();
                }
              }}
              placeholder="Peça para analisar um candidato ou vaga..."
              aria-label="Mensagem para a Ártemis"
              className="w-full bg-transparent text-xs outline-none px-1 pb-6 text-slate-800 placeholder:text-slate-400"
            />
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-slate-400">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="p-1 hover:text-slate-700 hover:bg-slate-200/60 rounded transition-colors"
                  title="Anexar PDF ou CSV"
                  aria-label="Anexar PDF ou CSV"
                >
                  <Paperclip className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={handleQuickAnalyze}
                  className="p-1 hover:text-blue-600 hover:bg-blue-50 rounded transition-colors"
                  title="Executar document_search"
                  aria-label="Executar análise"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={onOpenMatchDrawer}
                  className="p-1 hover:text-emerald-600 hover:bg-emerald-50 rounded transition-colors"
                  title="Abrir MatchExplainDrawer"
                  aria-label="Abrir MatchExplainDrawer"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                </button>
              </div>
              {isStreaming ? (
                <button
                  type="button"
                  onClick={() => void handleStop()}
                  className="w-7 h-7 rounded-full bg-slate-900 hover:bg-slate-800 text-white flex items-center justify-center shadow-sm transition-colors"
                  title="Parar geração"
                  aria-label="Parar geração"
                >
                  <Square className="w-3 h-3" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleSubmit()}
                  disabled={(!input.trim() && !pendingAttachment) || pendingAttachment?.status === 'uploading'}
                  className="chat-send-button w-7 h-7 rounded-full bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white flex items-center justify-center shadow-sm transition-colors"
                  title="Enviar mensagem"
                  aria-label="Enviar mensagem"
                >
                  <Send className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Center Execution Canvas */}
      <div className="hidden md:flex flex-1 flex-col bg-[#f8fafc] relative overflow-y-auto">
        <div className="h-11 px-4 border-b border-slate-200/80 bg-white/80 backdrop-blur flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-600">
            <Activity className="w-3.5 h-3.5 text-blue-600" />
            <span>Execução em Tempo Real</span>
            <span className="text-slate-300">|</span>
            <span className="px-2 py-0.5 rounded border border-slate-200 bg-slate-100 text-slate-500 text-[10px]">
              aguardando ação
            </span>
          </div>
          <button
            type="button"
            onClick={() => onSelectCandidate(null)}
            className="text-[11px] font-medium text-blue-600 hover:text-blue-700 flex items-center gap-1 bg-blue-50 px-2.5 py-1 rounded-md border border-blue-100 transition-colors"
          >
            <RotateCcw className="w-3 h-3" /> Resetar Canvas
          </button>
        </div>

        <div className="flex-1 flex flex-col items-center justify-center p-6">
          {!activeCandidate ? (
            <div className="flex flex-col items-center text-center max-w-md fade-in">
              <div className="relative mb-6">
                <div className="absolute inset-0 bg-blue-400/20 rounded-full blur-2xl animate-pulse-ring" />
                <DocFlowLogo className="w-36 h-20 relative z-10" strokeWidth={10} />
              </div>
              <h2 className="text-lg font-semibold text-slate-800">
                Recrutamento Auditável Pronto
              </h2>
              <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">
                Envie um currículo em <span className="font-medium text-slate-700">PDF</span> ou
                clique abaixo para executar o fluxo de análise estruturada com{' '}
                <span className="font-medium text-blue-600">
                  Confirmação Humana Obrigatória
                </span>
                .
              </p>
              <button
                type="button"
                onClick={handleQuickAnalyze}
                className="mt-5 px-4 py-2 bg-docflow-blue hover:bg-blue-700 text-white text-xs font-medium rounded-lg shadow-sm flex items-center gap-2 transition-all"
              >
                <Play className="w-3.5 h-3.5" />
                Iniciar Análise Auditável
              </button>
            </div>
          ) : (
            <div className="w-full max-w-lg fade-in">
              <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                <div className="p-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/70">
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-emerald-500" />
                    <span className="text-xs font-semibold text-slate-800">
                      Perfil Estruturado (Extraído via Ártemis)
                    </span>
                  </div>
                  <span className="text-[10px] font-mono bg-emerald-50 text-emerald-700 border border-emerald-200 px-2 py-0.5 rounded">
                    PII Redacted
                  </span>
                </div>
                <div className="p-5 space-y-4">
                  <div className="flex items-start justify-between">
                    <div className="flex items-center gap-3">
                      <div className="w-12 h-12 rounded-xl bg-blue-100 text-blue-700 font-bold text-lg flex items-center justify-center border border-blue-200">
                        {activeCandidate.initials}
                      </div>
                      <div>
                        <h3 className="text-sm font-bold text-slate-900">
                          {activeCandidate.name}
                        </h3>
                        <p className="text-xs text-slate-500">
                          {activeCandidate.role} · {activeCandidate.location}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={onOpenMatchDrawer}
                      className="px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded-lg text-xs font-bold flex items-center gap-1 transition-colors"
                    >
                      <span>Match {activeCandidate.score}%</span>
                      <ChevronRight className="w-3 h-3" />
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div className="bg-slate-50 p-2.5 rounded-lg border border-slate-100">
                      <span className="text-[10px] text-slate-400 block">
                        CPF (Cofre AES-256-GCM)
                      </span>
                      <span className="font-mono text-slate-700 font-medium">
                        {activeCandidate.maskedCpf}
                      </span>
                    </div>
                    <div className="bg-slate-50 p-2.5 rounded-lg border border-slate-100">
                      <span className="text-[10px] text-slate-400 block">
                        Experiência Validada
                      </span>
                      <span className="text-slate-700 font-medium">
                        {activeCandidate.experience}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {activeCandidate.skills.map((skill) => (
                      <span
                        key={skill}
                        className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 text-[11px] font-medium border border-blue-100"
                      >
                        {skill}
                      </span>
                    ))}
                  </div>

                  <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={onOpenMatchDrawer}
                      className="flex-1 py-2 px-3 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-medium transition-colors flex items-center justify-center gap-1.5"
                    >
                      <BarChart2 className="w-3.5 h-3.5" /> Ver Match Explicável
                    </button>
                    {eligibleRegistrationChallenge ? (
                      <button
                        type="button"
                        disabled={activeConfirmationId !== eligibleRegistrationChallenge.id}
                        onClick={() => onOpenConfirm(eligibleRegistrationChallenge)}
                        className="flex-1 py-2 px-3 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-200 disabled:text-slate-500 text-white rounded-lg text-xs font-medium transition-colors flex items-center justify-center gap-1.5"
                      >
                        <ShieldCheck className="w-3.5 h-3.5" /> Registrar Candidato
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
