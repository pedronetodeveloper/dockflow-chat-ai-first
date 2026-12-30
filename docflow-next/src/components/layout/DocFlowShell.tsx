'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ConfirmHumanModal,
  type PendingConfirmationChallenge,
} from '@/components/ConfirmHumanModal';
import { validateConfirmationExecutionResponse } from '@/lib/agent/confirmationContract';
import {
  JobMatchListSchema,
  type ShortlistEvent,
} from '@/lib/agent/schemas';
import { ContextualConstellation } from '@/components/ContextualConstellation';
import { ImportWizardModal } from '@/components/ImportWizardModal';
import { MatchExplainDrawer } from '@/components/MatchExplainDrawer';
import {
  HrConsolePanel,
  type PipelineStageSummary,
} from '@/components/layout/HrConsolePanel';
import { LeftIconRail } from '@/components/layout/LeftIconRail';
import { TopNavBar, type MainView } from '@/components/layout/TopNavBar';
import { ProcessBoard } from '@/components/ProcessBoard';
import { ProcessDetailDrawer } from '@/components/ProcessDetailDrawer';
import { Toast, type ToastTone } from '@/components/ui/Toast';
import { ArchitectureView } from '@/components/views/ArchitectureView';
import { TraceView } from '@/components/views/TraceView';
import {
  ChatWorkspaceView,
  type ActiveCandidateCard,
  type ChatHistoryMessage,
} from '@/components/views/ChatWorkspaceView';
import {
  ImportIntegrationOptionSchema,
  type ImportIntegrationOption,
} from '@/lib/imports/schemas';
import {
  MatchActiveJobOptionSchema,
  MatchTalentOptionSchema,
  type MatchActiveJobOption,
  type MatchTalentOption,
} from '@/lib/matching/schemas';

interface HealthPayload {
  status: string;
  api: string;
  persistence: string;
}

type LoadStatus = 'loading' | 'ready' | 'degraded' | 'error' | 'timeout';
type FeaturedMatchStatus = 'loading' | 'ready' | 'empty' | 'error' | 'timeout';

interface FeaturedMatchSummary {
  name: string;
  role: string;
  score: number;
}

interface ApiNotification {
  notification_id: string;
  process_id: string;
  type: 'candidate_unresponsive' | 'sla_breach' | 'task_overdue' | 'interview_upcoming';
  status: 'unread' | 'read' | 'dismissed';
  title: string;
  message: string;
  recipient_id: string | null;
  created_at: string;
  updated_at: string;
}

const REQUEST_TIMEOUT_MS = 8_000;

async function fetchWithTimeout(url: string, init: RequestInit = {}): Promise<Response> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, cache: 'no-store', signal: controller.signal });
  } finally {
    window.clearTimeout(timeout);
  }
}

function parseHealthPayload(value: unknown): HealthPayload | null {
  if (!value || typeof value !== 'object') return null;
  const payload = value as Record<string, unknown>;
  if (
    typeof payload.status !== 'string' ||
    typeof payload.api !== 'string' ||
    typeof payload.persistence !== 'string'
  ) {
    return null;
  }
  return {
    status: payload.status,
    api: payload.api,
    persistence: payload.persistence,
  };
}

export function selectActiveCandidateFromMatches(
  value: unknown,
  expectedJobId: string,
  expectedTalentId: string,
): ActiveCandidateCard | null {
  const parsed = JobMatchListSchema.safeParse(value);
  if (!parsed.success || parsed.data.job_id !== expectedJobId) return null;
  const match = parsed.data.matches.find((candidate) => candidate.talent_id === expectedTalentId);
  if (!match) return null;

  const initials = match.display_name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');

  return {
    name: match.display_name,
    role: match.role,
    location: match.location,
    initials,
    score: match.match_ats,
    maskedCpf: 'Não exposto no resultado de match',
    experience: `Senioridade: ${match.seniority}`,
    skills: match.skills,
    talentId: match.talent_id,
  };
}

function parseNotifications(value: unknown): ApiNotification[] | null {
  if (!Array.isArray(value)) return null;
  const notificationTypes = new Set<ApiNotification['type']>([
    'candidate_unresponsive',
    'sla_breach',
    'task_overdue',
    'interview_upcoming',
  ]);
  const notifications: ApiNotification[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') return null;
    const notification = item as Record<string, unknown>;
    if (
      typeof notification.notification_id !== 'string' ||
      !notification.notification_id.trim() ||
      typeof notification.process_id !== 'string' ||
      !notification.process_id.trim() ||
      typeof notification.type !== 'string' ||
      !notificationTypes.has(notification.type as ApiNotification['type']) ||
      notification.status !== 'unread' ||
      typeof notification.title !== 'string' ||
      typeof notification.message !== 'string' ||
      (notification.recipient_id !== null && typeof notification.recipient_id !== 'string') ||
      typeof notification.created_at !== 'string' ||
      Number.isNaN(Date.parse(notification.created_at)) ||
      typeof notification.updated_at !== 'string' ||
      Number.isNaN(Date.parse(notification.updated_at))
    ) {
      return null;
    }
    notifications.push(notification as unknown as ApiNotification);
  }
  return notifications;
}

export function DocFlowShell() {
  const [mainView, setMainView] = useState<MainView>('chat');
  const [hrConsoleOpen, setHrConsoleOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [toast, setToast] = useState<{ message: string; tone: ToastTone } | null>(null);
  const [healthStatus, setHealthStatus] = useState<LoadStatus>('loading');
  const [health, setHealth] = useState<HealthPayload | null>(null);
  const [notificationsStatus, setNotificationsStatus] = useState<LoadStatus>('loading');
  const [notifications, setNotifications] = useState<ApiNotification[]>([]);
  const [notificationActionId, setNotificationActionId] = useState<string | null>(null);
  const [talents, setTalents] = useState<MatchTalentOption[]>([]);
  const [jobs, setJobs] = useState<MatchActiveJobOption[]>([]);
  const [integrations, setIntegrations] = useState<ImportIntegrationOption[]>([]);
  const [importOverlay, setImportOverlay] = useState<{
    integrationId: string;
    integrationName: string;
    initialFile: File;
  } | null>(null);
  const [matchOverlay, setMatchOverlay] = useState<{
    jobId: string;
    jobTitle: string;
    talentId: string;
  } | null>(null);
  const [pipelineSummary, setPipelineSummary] = useState<PipelineStageSummary[] | null>(null);
  const [selectedProcessId, setSelectedProcessId] = useState<string | null>(null);
  const [boardRefreshTick, setBoardRefreshTick] = useState(0);
  const [activeCandidate, setActiveCandidate] = useState<ActiveCandidateCard | null>(null);
  const [constellationJobId, setConstellationJobId] = useState<string | null>(null);
  const [constellationTalentId, setConstellationTalentId] = useState<string | null>(null);
  const [constellationSummary, setConstellationSummary] = useState<{
    nodes: number;
    orphans: number;
  } | null>(null);
  const [featuredMatch, setFeaturedMatch] = useState<FeaturedMatchSummary | null>(null);
  const [featuredMatchStatus, setFeaturedMatchStatus] =
    useState<FeaturedMatchStatus>('loading');
  const [pendingConfirmation, setPendingConfirmation] =
    useState<PendingConfirmationChallenge | null>(null);
  const [confirmationStatus, setConfirmationStatus] = useState<
    'pending' | 'busy' | 'expired' | 'completed' | 'failed'
  >('pending');
  const [confirmationError, setConfirmationError] = useState<string | null>(null);
  const [terminalConfirmationIds, setTerminalConfirmationIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [sessionId, setSessionId] = useState(() => `sess-${crypto.randomUUID().slice(0, 8)}`);
  const [initialChatMessages, setInitialChatMessages] = useState<ChatHistoryMessage[]>([]);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const confirmationInFlightRef = useRef(false);
  const resumeIntentRef = useRef(0);
  const resumeAbortRef = useRef<AbortController | null>(null);

  const showToast = useCallback((message: string, tone: ToastTone = 'success') => {
    setToast({ message, tone });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 3200);
  }, []);

  const notifyUnavailableAction = useCallback(() => {
    showToast('Ação indisponível neste recorte sem dados autorizados.', 'info');
  }, [showToast]);

  const closeHrConsole = useCallback(() => setHrConsoleOpen(false), []);

  useEffect(() => {
    const desktopMediaQuery = window.matchMedia('(min-width: 1024px)');
    let wasDesktop = desktopMediaQuery.matches;

    setHrConsoleOpen(desktopMediaQuery.matches);

    const handleBreakpointChange = (event: MediaQueryListEvent) => {
      if (!event.matches) {
        setHrConsoleOpen(false);
      } else if (!wasDesktop) {
        setHrConsoleOpen(false);
      }
      wasDesktop = event.matches;
    };

    desktopMediaQuery.addEventListener('change', handleBreakpointChange);
    return () => desktopMediaQuery.removeEventListener('change', handleBreakpointChange);
  }, []);

  const showShellStatus = useCallback(() => {
    const healthMessage = health
      ? `Serviço ${health.status}; API ${health.api}; persistência ${health.persistence}.`
      : healthStatus === 'loading'
        ? 'Saúde da aplicação ainda carregando.'
        : healthStatus === 'timeout'
          ? 'Consulta de saúde expirada.'
          : 'Status de saúde indisponível.';
    showToast(
      healthStatus === 'ready' ? 'Sessão ativa criada.' : healthMessage,
      healthStatus === 'ready' ? 'success' : 'info',
    );
  }, [health, healthStatus, showToast]);

  const openImportOverlay = useCallback((file: File) => {
    const integration = integrations.find(
      (candidate) => candidate.source_type === 'csv' && candidate.status === 'connected',
    );
    if (!integration) {
      setImportOverlay(null);
      showToast('Nenhuma integração CSV ativa foi retornada para esta conta.', 'error');
      return;
    }
    const parsed = ImportIntegrationOptionSchema.safeParse(integration);
    if (!parsed.success) {
      setImportOverlay(null);
      showToast('Integração de importação inválida. Atualize os dados e tente novamente.', 'error');
      return;
    }
    setImportOverlay({
      integrationId: parsed.data.integration_id,
      integrationName: parsed.data.display_name,
      initialFile: file,
    });
  }, [integrations, showToast]);

  const activeJobId = jobs[0]?.job_id ?? null;

  const openMatchOverlay = useCallback(async () => {
    if (!activeCandidate?.name) {
      setMatchOverlay(null);
      showToast('Selecione uma vaga ativa e um talento autorizado antes de abrir o match.', 'error');
      return;
    }

    let resolvedJob: MatchActiveJobOption | null = (
      activeCandidate.matchJobId
        ? jobs.find((item) => item.job_id === activeCandidate.matchJobId) ?? null
        : jobs[0] ?? null
    );

    try {
      const resolveResponse = await fetch(
        `/api/talents/resolve?name=${encodeURIComponent(activeCandidate.name)}`,
        { cache: 'no-store' },
      );
      if (!resolveResponse.ok) throw new Error('talent_resolution_failed');
      const resolvedTalent = await resolveResponse.json() as { talent_id?: unknown };
      if (typeof resolvedTalent.talent_id !== 'string') throw new Error('invalid_talent_resolution');

      const job = MatchActiveJobOptionSchema.safeParse(resolvedJob);
      if (!job.success) {
        setMatchOverlay(null);
        showToast('Não foi possível relacionar o candidato ativo a uma vaga autorizada.', 'error');
        return;
      }

      setMatchOverlay({
        jobId: job.data.job_id,
        jobTitle: job.data.title,
        talentId: resolvedTalent.talent_id,
      });
    } catch {
      setMatchOverlay(null);
      showToast('Não foi possível resolver o candidato autorizado para o match explicável.', 'error');
    }
  }, [activeCandidate, jobs, showToast]);

  const refreshActiveCandidate = useCallback(
    async (jobId: string, talentId: string): Promise<boolean> => {
      try {
        const response = await fetchWithTimeout(
          `/api/jobs/${encodeURIComponent(jobId)}/matches`,
        );
        if (!response.ok) {
          setActiveCandidate(null);
          return false;
        }
        const candidate = selectActiveCandidateFromMatches(
          await response.json().catch(() => null),
          jobId,
          talentId,
        );
        setActiveCandidate(candidate);
        return candidate !== null;
      } catch {
        setActiveCandidate(null);
        return false;
      }
    },
    [],
  );

  const handleShortlistSelected = useCallback(
    async (event: ShortlistEvent) => {
      const currentJobId = jobs[0]?.job_id ?? null;
      if (!currentJobId || event.job_id !== currentJobId) {
        setActiveCandidate(null);
        showToast('A shortlist recebida não corresponde à vaga ativa.', 'error');
        return;
      }
      const selected = await refreshActiveCandidate(event.job_id, event.talent_id);
      if (!selected) {
        showToast('A shortlist não encontrou a linha real do talento na vaga ativa.', 'error');
      }
    },
    [jobs, refreshActiveCandidate, showToast],
  );

  const markConfirmationTerminal = useCallback((confirmationId: string) => {
    setTerminalConfirmationIds((current) => {
      if (current.has(confirmationId)) return current;
      const next = new Set(current);
      next.add(confirmationId);
      return next;
    });
  }, []);

  const openConfirmation = useCallback(
    (challenge: PendingConfirmationChallenge) => {
      if (terminalConfirmationIds.has(challenge.id)) return;
      setPendingConfirmation(challenge);
      setConfirmationStatus('pending');
      setConfirmationError(null);
    },
    [terminalConfirmationIds],
  );

  const confirmPendingRegistration = useCallback(async () => {
    if (
      !pendingConfirmation ||
      confirmationStatus !== 'pending' ||
      confirmationInFlightRef.current
    ) {
      return;
    }
    confirmationInFlightRef.current = true;
    setConfirmationStatus('busy');
    setConfirmationError(null);

    try {
      const response = await fetch(
        `/api/chat/${encodeURIComponent(sessionId)}/confirmation/${encodeURIComponent(pendingConfirmation.id)}`,
        { method: 'POST' },
      );
      const data: unknown = await response.json().catch(() => null);
      if (response.ok) {
        const execution = validateConfirmationExecutionResponse(data, pendingConfirmation);
        if (!execution) {
          setConfirmationStatus('failed');
          setConfirmationError(
            'O servidor retornou uma confirmação que não corresponde à operação aprovada.',
          );
          markConfirmationTerminal(pendingConfirmation.id);
          return;
        }
        if (execution.registeredTalentId && execution.registeredJobId) {
          const selected = await refreshActiveCandidate(
            execution.registeredJobId,
            execution.registeredTalentId,
          );
          if (!selected) {
            setConfirmationStatus('failed');
            setConfirmationError(
              'O registro foi concluído, mas o match real do talento não pôde ser confirmado.',
            );
            markConfirmationTerminal(pendingConfirmation.id);
            return;
          }
        }
        setConfirmationStatus('completed');
        markConfirmationTerminal(pendingConfirmation.id);
        showToast('Operação concluída com confirmação humana.', 'success');
        return;
      }
      const errorData = (data && typeof data === 'object'
        ? data as { error?: string; reason?: string }
        : {});
      if (response.status === 410) {
        const terminalReason = errorData.reason;
        if (terminalReason === 'expired') {
          setConfirmationStatus('expired');
          setConfirmationError('Esta confirmação expirou antes de ser autorizada.');
        } else {
          setConfirmationStatus('failed');
          setConfirmationError(
            terminalReason === 'revoked'
              ? 'Esta confirmação foi revogada e não pode ser executada.'
              : terminalReason === 'consumed'
                ? 'Esta confirmação já foi consumida; o resultado deve ser verificado sem repetir a operação.'
                : 'A confirmação não está mais pendente e não pode ser repetida.',
          );
        }
        markConfirmationTerminal(pendingConfirmation.id);
        return;
      }
      setConfirmationStatus('failed');
      markConfirmationTerminal(pendingConfirmation.id);
      if (response.status === 422) {
        setConfirmationError('A operação não atende às regras do domínio e não pode ser executada.');
        return;
      }
      if (response.status === 500) {
        setConfirmationError('A execução ficou incerta. A confirmação foi consumida e não será repetida.');
        return;
      }
      setConfirmationError(errorData.error ?? 'Não foi possível confirmar esta operação.');
    } catch {
      setConfirmationStatus('failed');
      setConfirmationError('Falha de rede. A confirmação não será repetida automaticamente.');
      markConfirmationTerminal(pendingConfirmation.id);
    } finally {
      confirmationInFlightRef.current = false;
    }
  }, [
    confirmationStatus,
    markConfirmationTerminal,
    pendingConfirmation,
    refreshActiveCandidate,
    sessionId,
    showToast,
  ]);

  const closeConfirmation = useCallback(async () => {
    if (
      !pendingConfirmation ||
      confirmationStatus === 'busy' ||
      confirmationInFlightRef.current
    ) {
      return;
    }
    if (confirmationStatus === 'pending') {
      confirmationInFlightRef.current = true;
      try {
        const response = await fetch(
          `/api/chat/${encodeURIComponent(sessionId)}/confirmation/${encodeURIComponent(pendingConfirmation.id)}`,
          { method: 'DELETE' },
        );
        const outcome = (await response.json().catch(() => ({}))) as {
          revoked?: boolean;
          state?: 'pending' | 'expired' | 'revoked' | 'consumed' | 'not_found';
        };
        const revoked = response.ok && outcome.state === 'revoked';
        const terminalRemoteState =
          response.status === 410 &&
          (outcome.state === 'consumed' || outcome.state === 'expired')
            ? outcome.state
            : null;

        if (revoked || terminalRemoteState) {
          markConfirmationTerminal(pendingConfirmation.id);
          setPendingConfirmation(null);
          setConfirmationError(null);
          showToast(
            revoked
              ? 'Confirmação revogada com confirmação do servidor.'
              : terminalRemoteState === 'consumed'
                ? 'A confirmação já foi consumida; o resultado remoto deve ser verificado.'
                : 'A confirmação expirou antes de poder ser revogada.',
            revoked ? 'info' : 'error',
          );
          return;
        }

        const retryMessage =
          outcome.state === 'not_found'
            ? 'O servidor não localizou a confirmação. Ela permanece visível para nova tentativa.'
            : outcome.state === 'pending'
              ? 'A revogação não foi confirmada. A operação continua pendente e pode ser tentada novamente.'
              : 'Resposta de revogação inválida. A operação continua pendente para nova tentativa.';
        setConfirmationStatus('pending');
        setConfirmationError(retryMessage);
        showToast(retryMessage, 'error');
        return;
      } catch {
        const retryMessage = 'Falha de rede ao revogar. A operação continua pendente para nova tentativa.';
        setConfirmationStatus('pending');
        setConfirmationError(retryMessage);
        showToast(retryMessage, 'error');
        return;
      } finally {
        confirmationInFlightRef.current = false;
      }
    }
    markConfirmationTerminal(pendingConfirmation.id);
    setPendingConfirmation(null);
    setConfirmationError(null);
  }, [confirmationStatus, markConfirmationTerminal, pendingConfirmation, sessionId, showToast]);

  useEffect(() => {
    if (!pendingConfirmation || confirmationStatus !== 'pending') return;
    const expiresAt = Date.parse(pendingConfirmation.expires_at);
    const remaining = expiresAt - Date.now();
    if (remaining <= 0) {
      setConfirmationStatus('expired');
      setConfirmationError('Esta confirmação expirou antes de ser autorizada.');
      markConfirmationTerminal(pendingConfirmation.id);
      return;
    }
    const timer = window.setTimeout(() => {
      if (confirmationInFlightRef.current) return;
      setConfirmationStatus('expired');
      setConfirmationError('Esta confirmação expirou antes de ser autorizada.');
      markConfirmationTerminal(pendingConfirmation.id);
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [confirmationStatus, markConfirmationTerminal, pendingConfirmation]);

  const loadNotifications = useCallback(async () => {
    setNotificationsStatus('loading');
    try {
      const response = await fetchWithTimeout('/api/notifications?status=unread');
      if (!response.ok) {
        setNotifications([]);
        setNotificationsStatus('error');
        return;
      }
      const parsed = parseNotifications(await response.json());
      if (!parsed) {
        setNotifications([]);
        setNotificationsStatus('error');
        return;
      }
      setNotifications(parsed);
      setNotificationsStatus('ready');
    } catch (error) {
      setNotifications([]);
      setNotificationsStatus(
        error instanceof DOMException && error.name === 'AbortError' ? 'timeout' : 'error',
      );
    }
  }, []);

  const updateNotification = useCallback(
    async (notificationId: string, status: 'read' | 'dismissed') => {
      const isKnownNotification = notifications.some(
        (notification) => notification.notification_id === notificationId,
      );
      if (!isKnownNotification || notificationActionId) {
        showToast('Notificação indisponível para atualização.', 'error');
        return;
      }

      setNotificationActionId(notificationId);
      try {
        const response = await fetchWithTimeout(
          `/api/notifications/${encodeURIComponent(notificationId)}`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status }),
          },
        );
        const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
        if (
          !response.ok ||
          !payload ||
          payload.notification_id !== notificationId ||
          payload.status !== status
        ) {
          showToast('Não foi possível atualizar a notificação.', 'error');
          return;
        }
        setNotifications((current) =>
          current.filter((notification) => notification.notification_id !== notificationId),
        );
      } catch (error) {
        showToast(
          error instanceof DOMException && error.name === 'AbortError'
            ? 'Tempo limite excedido ao atualizar a notificação.'
            : 'Falha de rede ao atualizar a notificação.',
          'error',
        );
      } finally {
        setNotificationActionId(null);
      }
    },
    [notificationActionId, notifications, showToast],
  );

  const loadHealth = useCallback(async () => {
    setHealthStatus('loading');
    try {
      const response = await fetchWithTimeout('/api/health');
      const parsed = parseHealthPayload(await response.json());
      if (!parsed) {
        setHealth(null);
        setHealthStatus('error');
        return;
      }
      setHealth(parsed);
      setHealthStatus(
        parsed.status === 'ok' ? 'ready' : parsed.status === 'degraded' ? 'degraded' : 'error',
      );
    } catch (error) {
      setHealth(null);
      setHealthStatus(
        error instanceof DOMException && error.name === 'AbortError' ? 'timeout' : 'error',
      );
    }
  }, []);

  const loadLiveState = useCallback(async () => {
    const loadOverlayData = async () => {
      setTalents([]);
      setJobs([]);
      setIntegrations([]);
      setPipelineSummary(null);
      setConstellationSummary(null);
      setFeaturedMatch(null);
      setFeaturedMatchStatus('loading');
      setImportOverlay(null);
      setMatchOverlay(null);
      try {
        const [talentsRes, jobsRes, integrationsRes] = await Promise.all([
          fetch('/api/talents', { cache: 'no-store' }).catch(() => null),
          fetch('/api/jobs?status=aberta', { cache: 'no-store' }).catch(() => null),
          fetch('/api/integrations', { cache: 'no-store' }).catch(() => null),
        ]);

        if (talentsRes?.ok) {
          const parsedTalents = MatchTalentOptionSchema.array().safeParse(
            await talentsRes.json().catch(() => null),
          );
          if (parsedTalents.success) setTalents(parsedTalents.data);
        }

        let activeJobs: MatchActiveJobOption[] = [];
        if (jobsRes?.ok) {
          const parsedJobs = MatchActiveJobOptionSchema.array().safeParse(
            await jobsRes.json().catch(() => null),
          );
          if (parsedJobs.success) {
            activeJobs = parsedJobs.data;
            setJobs(parsedJobs.data);
          }
        }

        if (integrationsRes?.ok) {
          const parsedIntegrations = ImportIntegrationOptionSchema.array().safeParse(
            await integrationsRes.json().catch(() => null),
          );
          if (parsedIntegrations.success) setIntegrations(parsedIntegrations.data);
        }

        const activeJob = activeJobs[0];
        if (!activeJob) {
          setFeaturedMatchStatus('empty');
          return;
        }

        try {
          const matchesResponse = await fetchWithTimeout(
            `/api/jobs/${encodeURIComponent(activeJob.job_id)}/matches`,
          );
          if (!matchesResponse.ok) {
            setFeaturedMatchStatus('error');
            return;
          }
          const parsedMatches = JobMatchListSchema.safeParse(
            await matchesResponse.json().catch(() => null),
          );
          if (!parsedMatches.success || parsedMatches.data.job_id !== activeJob.job_id) {
            setFeaturedMatchStatus('error');
            return;
          }
          const authoritativeMatch = parsedMatches.data.matches[0];
          if (!authoritativeMatch) {
            setFeaturedMatchStatus('empty');
            return;
          }
          setFeaturedMatch({
            name: authoritativeMatch.display_name,
            role: authoritativeMatch.role,
            score: authoritativeMatch.match_ats,
          });
          setFeaturedMatchStatus('ready');
        } catch (error) {
          setFeaturedMatchStatus(
            error instanceof DOMException && error.name === 'AbortError' ? 'timeout' : 'error',
          );
        }
      } catch {
        setTalents([]);
        setJobs([]);
        setIntegrations([]);
        setFeaturedMatchStatus('error');
      }
    };

    await Promise.all([loadHealth(), loadNotifications(), loadOverlayData()]);
  }, [loadHealth, loadNotifications]);

  useEffect(() => {
    void loadLiveState();
  }, [loadLiveState]);

  // Global keyboard shortcut: ⌘K / Ctrl+K
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        searchInputRef.current?.focus();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <div className="docflow-shell-root w-screen flex flex-col overflow-hidden bg-[#f4f6f9] text-[#1e293b]">
      <TopNavBar
        mainView={mainView}
        onSelectView={setMainView}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        searchInputRef={searchInputRef}
        onToggleHrConsole={() => setHrConsoleOpen((value) => !value)}
        healthBadge={
          healthStatus === 'loading'
            ? '...'
            : healthStatus === 'ready'
              ? 'LIVE'
              : healthStatus === 'degraded'
                ? 'DEG'
                : 'ERR'
        }
        unreadNotifications={notifications.length}
        notifications={notifications}
        notificationsStatus={notificationsStatus}
        notificationActionId={notificationActionId}
        onNotificationAction={(notificationId, status) => {
          void updateNotification(notificationId, status);
        }}
        onRetryNotifications={() => void loadNotifications()}
        onNewChat={() => {
          resumeIntentRef.current += 1;
          resumeAbortRef.current?.abort();
          resumeAbortRef.current = null;
          setInitialChatMessages([]);
          setSessionId(`sess-${crypto.randomUUID().slice(0, 8)}`);
        }}
        onResumeSession={async (requestedSessionId) => {
          resumeIntentRef.current += 1;
          const intent = resumeIntentRef.current;
          resumeAbortRef.current?.abort();
          const controller = new AbortController();
          resumeAbortRef.current = controller;

          try {
            const response = await fetch(
              `/api/chat/sessions/${encodeURIComponent(requestedSessionId)}`,
              { cache: 'no-store', signal: controller.signal },
            );
            if (intent !== resumeIntentRef.current || controller.signal.aborted) return false;
            if (!response.ok) throw new Error('resume_failed');
            const payload = await response.json() as {
              messages?: unknown[];
            };
            if (intent !== resumeIntentRef.current || controller.signal.aborted) return false;
            if (!Array.isArray(payload.messages)) throw new Error('invalid_resume');

            const messages: ChatHistoryMessage[] = [];
            for (const item of payload.messages.slice(-40)) {
              if (!item || typeof item !== 'object') continue;
              const stored = item as Record<string, unknown>;
              if (
                (stored.role !== 'user' && stored.role !== 'assistant') ||
                typeof stored.content !== 'string' ||
                typeof stored.id !== 'string'
              ) continue;
              messages.push({
                id: stored.id,
                role: stored.role,
                content: stored.content,
              });
            }

            if (intent !== resumeIntentRef.current || controller.signal.aborted) return false;
            setInitialChatMessages(messages);
            setSessionId(requestedSessionId);
            resumeAbortRef.current = null;
            return true;
          } catch (error) {
            if (
              intent !== resumeIntentRef.current ||
              controller.signal.aborted ||
              (error instanceof DOMException && error.name === 'AbortError')
            ) return false;
            showToast('Não foi possível restaurar a conversa selecionada.', 'error');
            return false;
          }
        }}
      />

      <div className="flex-1 flex overflow-hidden relative">
        <LeftIconRail
          mainView={mainView}
          onSelectView={setMainView}
          onOpenMatchDrawer={openMatchOverlay}
          onStatusClick={showShellStatus}
        />

        <main className="flex-1 flex overflow-hidden relative bg-[#f8fafc]">
          <div
            key="chat-view"
            className={`docflow-view-panel chat-view-panel flex h-full min-w-0 flex-1 ${mainView === 'chat' ? '' : 'hidden'}`}
          >
            <ChatWorkspaceView
              key={sessionId}
              sessionId={sessionId}
              isActive={mainView === 'chat'}
              initialMessages={initialChatMessages}
              activeJobId={activeJobId}
              activeCandidate={activeCandidate}
              activeConfirmationId={pendingConfirmation?.id ?? null}
              terminalConfirmationIds={terminalConfirmationIds}
              onSelectCandidate={setActiveCandidate}
              onShortlistSelected={(event) => void handleShortlistSelected(event)}
              onOpenImport={openImportOverlay}
              onOpenMatchDrawer={openMatchOverlay}
              onOpenConfirm={openConfirmation}
              onToast={showToast}
            />
          </div>

          <div
            key={mainView === 'constellation' ? 'constellation-active' : 'constellation-inactive'}
            className={mainView === 'constellation' ? 'docflow-view-panel flex h-full min-w-0 flex-1' : 'hidden'}
          >
            <ContextualConstellation
              selectedJobId={constellationJobId ?? activeJobId ?? ''}
              selectedTalentId={constellationTalentId ?? activeCandidate?.talentId ?? null}
              searchQuery={searchQuery}
              refreshTick={boardRefreshTick}
              onSelectJob={(jobId) => {
                setConstellationJobId(jobId || null);
                if (!jobId) setConstellationTalentId(null);
              }}
              onSelectTalent={setConstellationTalentId}
              onSnapshotSummary={setConstellationSummary}
            />
          </div>

          <div
            key={mainView === 'board' ? 'board-active' : 'board-inactive'}
            className={mainView === 'board' ? 'docflow-view-panel flex h-full min-w-0 flex-1' : 'hidden'}
          >
            <ProcessBoard
              jobs={jobs.map((job) => ({
                job_id: job.job_id,
                title: job.title ?? job.job_id,
              }))}
              onSelectProcess={setSelectedProcessId}
              refreshTick={boardRefreshTick}
              onStageSummaryChanged={setPipelineSummary}
              onNotice={showToast}
            />
          </div>

          <div
            key={mainView === 'trace' ? 'trace-active' : 'trace-inactive'}
            className={mainView === 'trace' ? 'docflow-view-panel flex h-full min-w-0 flex-1' : 'hidden'}
          >
            <TraceView activeSessionId={sessionId} />
          </div>

          <div
            key={mainView === 'architecture' ? 'architecture-active' : 'architecture-inactive'}
            className={mainView === 'architecture' ? 'docflow-view-panel flex h-full min-w-0 flex-1' : 'hidden'}
          >
            <ArchitectureView persistenceStatus={health?.persistence ?? 'indisponível'} />
          </div>
        </main>

        <HrConsolePanel
          open={hrConsoleOpen}
          onClose={closeHrConsole}
          onRefresh={() => {
            void loadLiveState();
            setBoardRefreshTick((current) => current + 1);
          }}
          onSelectView={setMainView}
          onOpenMatchDrawer={openMatchOverlay}
          onOpenConfirm={notifyUnavailableAction}
          onRunQuickSearch={() => {
            setMainView('chat');
            notifyUnavailableAction();
          }}
          healthStatus={healthStatus}
          apiStatus={health?.api ?? null}
          serviceStatus={health?.status ?? null}
          persistenceStatus={health?.persistence ?? 'indisponível'}
          pipelineSummary={pipelineSummary}
          constellationStats={
            constellationSummary
              ? {
                  nodes: constellationSummary.nodes,
                  orphans: constellationSummary.orphans,
                  skills: jobs[0]?.skills?.slice(0, 4) ?? [],
                }
              : null
          }
          featuredMatch={
            activeCandidate
              ? {
                  name: activeCandidate.name,
                  role: activeCandidate.role,
                  score: activeCandidate.score,
                }
              : featuredMatch
          }
          featuredMatchStatus={activeCandidate ? 'ready' : featuredMatchStatus}
        />
      </div>

      {selectedProcessId ? (
        <ProcessDetailDrawer
          processId={selectedProcessId}
          onClose={() => setSelectedProcessId(null)}
          onUpdated={() => setBoardRefreshTick((current) => current + 1)}
        />
      ) : null}

      {importOverlay ? (
        <ImportWizardModal
          integrationId={importOverlay.integrationId}
          integrationName={importOverlay.integrationName}
          initialFile={importOverlay.initialFile}
          onClose={() => setImportOverlay(null)}
          onCommitted={loadLiveState}
        />
      ) : null}

      {matchOverlay ? (
        <MatchExplainDrawer
          jobId={matchOverlay.jobId}
          jobTitle={matchOverlay.jobTitle}
          talentId={matchOverlay.talentId}
          onClose={() => setMatchOverlay(null)}
        />
      ) : null}

      <ConfirmHumanModal
        open={pendingConfirmation !== null}
        challenge={pendingConfirmation}
        status={confirmationStatus}
        error={confirmationError}
        onConfirm={() => void confirmPendingRegistration()}
        onClose={() => void closeConfirmation()}
      />

      <Toast message={toast?.message ?? null} tone={toast?.tone} />
    </div>
  );
}
