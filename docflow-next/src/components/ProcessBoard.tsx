'use client';

import {
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { X } from 'lucide-react';
import type { ImportPreviewRow } from '@/lib/imports/schemas';
import type {
  ProcessStage,
  SlaStatus,
  SlaSummary,
} from '@/lib/pipeline/schemas';
import type { ProcessListItem, ProcessPublic } from '@/lib/processes';

interface ProcessBoardStageSummary {
  label: string;
  count: number;
  danger?: boolean;
}

interface ProcessBoardProps {
  jobs: Array<{ job_id: string; title: string }>;
  onSelectProcess: (processId: string) => void;
  refreshTick: number;
  onStageSummaryChanged?: (summary: ProcessBoardStageSummary[]) => void;
  initialJobFilter?: string;
  importPreviewRows?: readonly ImportPreviewRow[];
  onNotice?: (
    message: string,
    tone?: 'success' | 'error' | 'info',
  ) => void;
}

interface MovementError {
  message: string;
  suggestionPt: string | null;
}

interface PendingStageTransition {
  process: ProcessListItem;
  targetStage: ProcessStage;
  isReopen: boolean;
}

interface UndoToastState {
  processId: string;
  displayName: string;
  fromStage: ProcessStage;
  toStage: ProcessStage;
  expectedVersion: number;
}

type ProcessMutationResult = Pick<
  ProcessPublic,
  'process_id' | 'stage' | 'version'
> &
  Partial<ProcessPublic>;

const STAGES: readonly ProcessStage[] = [
  'aplicado',
  'triagem',
  'entrevista',
  'avaliacao',
  'proposta',
  'contratado',
  'recusado',
];

const STAGE_LABELS: Record<ProcessStage, string> = {
  aplicado: 'Aplicado',
  triagem: 'Triagem',
  entrevista: 'Entrevista',
  avaliacao: 'Avaliação',
  proposta: 'Proposta',
  contratado: 'Contratado',
  recusado: 'Recusado',
};

const SLA_LABELS: Record<SlaStatus, string> = {
  on_track: 'No prazo',
  at_risk: 'Em risco',
  breached: 'Atrasado',
  completed: 'Encerrado',
};

function isTerminalStageLocal(stage: ProcessStage): boolean {
  return stage === 'contratado' || stage === 'recusado';
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

function isProcessListItem(value: unknown): value is ProcessListItem {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<ProcessListItem>;
  return (
    typeof row.process_id === 'string' &&
    typeof row.talent_id === 'string' &&
    typeof row.display_name === 'string' &&
    typeof row.job_id === 'string' &&
    typeof row.stage === 'string' &&
    STAGES.includes(row.stage as ProcessStage) &&
    typeof row.version === 'number' &&
    Number.isInteger(row.version) &&
    typeof row.canMoveStage === 'boolean' &&
    typeof row.canReopenTerminal === 'boolean' &&
    Boolean(row.sla) &&
    typeof row.sla?.sla_status === 'string' &&
    Object.prototype.hasOwnProperty.call(SLA_LABELS, row.sla.sla_status) &&
    typeof row.sla.is_unresponsive === 'boolean'
  );
}

function isProcessMutationResult(value: unknown): value is ProcessMutationResult {
  if (!value || typeof value !== 'object') return false;
  const result = value as Partial<ProcessMutationResult>;
  return (
    typeof result.process_id === 'string' &&
    typeof result.stage === 'string' &&
    STAGES.includes(result.stage as ProcessStage) &&
    typeof result.version === 'number' &&
    Number.isInteger(result.version) &&
    result.version >= 1
  );
}

function canMoveProcessToStage(
  process: ProcessListItem,
  targetStage: ProcessStage,
): boolean {
  if (!process.canMoveStage || process.stage === targetStage) return false;
  const isReopen =
    isTerminalStageLocal(process.stage) && !isTerminalStageLocal(targetStage);
  return !isReopen || process.canReopenTerminal;
}

function formatDueDate(iso: string | null): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
  });
}

async function parseErrorResponse(
  response: Response,
  fallback: string,
): Promise<{ message: string; suggestionPt: string | null }> {
  try {
    const payload = (await response.json()) as Record<string, unknown>;
    const nestedError =
      payload.error && typeof payload.error === 'object'
        ? (payload.error as Record<string, unknown>)
        : null;
    const messageCandidate =
      typeof payload.error === 'string'
        ? payload.error
        : typeof nestedError?.message === 'string'
          ? nestedError.message
          : null;
    const message =
      messageCandidate && messageCandidate.trim().length > 0
        ? messageCandidate.trim()
        : fallback;
    const suggestionPt =
      typeof payload.suggestion_pt === 'string' && payload.suggestion_pt.trim().length > 0
        ? payload.suggestion_pt.trim()
        : null;
    return { message, suggestionPt };
  } catch {
    return { message: fallback, suggestionPt: null };
  }
}

export function ProcessBoard({
  jobs,
  onSelectProcess,
  refreshTick,
  onStageSummaryChanged,
  initialJobFilter,
  importPreviewRows,
  onNotice,
}: ProcessBoardProps) {
  const [processes, setProcesses] = useState<ProcessListItem[]>([]);
  const [knownOwners, setKnownOwners] = useState<string[]>([]);
  const [slaSummary, setSlaSummary] = useState<SlaSummary | null>(null);
  const [slaWarning, setSlaWarning] = useState<string | null>(null);
  const [loadStatus, setLoadStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadError, setLoadError] = useState<string | null>(null);

  const [jobFilter, setJobFilter] = useState(initialJobFilter ?? '');
  const [ownerFilter, setOwnerFilter] = useState('');
  const [stageFilter, setStageFilter] = useState('');
  const [slaFilter, setSlaFilter] = useState('');
  const [unresponsiveOnly, setUnresponsiveOnly] = useState(false);

  const [draggedProcessId, setDraggedProcessId] = useState<string | null>(null);
  const [dragOverStage, setDragOverStage] = useState<ProcessStage | null>(null);
  const [movingProcessId, setMovingProcessId] = useState<string | null>(null);
  const [movementError, setMovementError] = useState<MovementError | null>(null);
  const [pendingTransition, setPendingTransition] =
    useState<PendingStageTransition | null>(null);
  const [confirmationChecked, setConfirmationChecked] = useState(false);
  const [confirmationReason, setConfirmationReason] = useState('');
  const [undoToast, setUndoToast] = useState<UndoToastState | null>(null);
  const [undoing, setUndoing] = useState(false);

  useEffect(() => {
    if (initialJobFilter) {
      setJobFilter(initialJobFilter);
    }
  }, [initialJobFilter]);

  const abortRef = useRef<AbortController | null>(null);
  const mutationAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(false);
  const boardRootRef = useRef<HTMLDivElement | null>(null);
  const modalBackdropRef = useRef<HTMLDivElement | null>(null);
  const confirmationDialogRef = useRef<HTMLElement | null>(null);
  const confirmationReasonRef = useRef<HTMLTextAreaElement | null>(null);
  const confirmationInvokerRef = useRef<HTMLElement | null>(null);
  const piiNoticeKeyRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      mutationAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!pendingTransition) return;

    const root = boardRootRef.current;
    const backdrop = modalBackdropRef.current;
    const blockedSiblings = root
      ? (Array.from(root.children).filter(
          (child): child is HTMLElement => child instanceof HTMLElement && child !== backdrop,
        ))
      : [];
    for (const sibling of blockedSiblings) {
      sibling.inert = true;
    }

    const initialFocusFrame = window.requestAnimationFrame(() => {
      confirmationReasonRef.current?.focus();
    });
    const transitionName = pendingTransition.process.display_name;

    return () => {
      window.cancelAnimationFrame(initialFocusFrame);
      for (const sibling of blockedSiblings) {
        sibling.inert = false;
      }
      window.requestAnimationFrame(() => {
        const originalControl = confirmationInvokerRef.current;
        if (originalControl?.isConnected) {
          originalControl.focus();
          return;
        }
        const replacementControl = Array.from(
          root?.querySelectorAll<HTMLElement>('select[aria-label]') ?? [],
        ).find((control) => control.getAttribute('aria-label') === `Etapa de ${transitionName}`);
        replacementControl?.focus();
      });
    };
  }, [pendingTransition]);

  const fetchBoardData = useCallback(
    async (externalSignal?: AbortSignal) => {
      abortRef.current?.abort();
      const controller = externalSignal ? null : new AbortController();
      if (controller) abortRef.current = controller;
      const signal = externalSignal ?? controller?.signal;

      setLoadStatus('loading');
      setLoadError(null);
      setSlaWarning(null);

      const listParams = new URLSearchParams();
      if (jobFilter) listParams.set('job_id', jobFilter);
      if (ownerFilter) listParams.set('owner_recruiter_id', ownerFilter);
      if (stageFilter) listParams.set('stage', stageFilter);
      if (slaFilter) listParams.set('sla_status', slaFilter);
      if (unresponsiveOnly) listParams.set('unresponsive', '1');

      const summaryParams = new URLSearchParams();
      if (jobFilter) summaryParams.set('job_id', jobFilter);
      if (ownerFilter) summaryParams.set('owner_recruiter_id', ownerFilter);

      const listQuery = listParams.toString();
      const summaryQuery = summaryParams.toString();

      try {
        const [processesRes, summaryRes] = await Promise.all([
          fetch(`/api/processes${listQuery ? `?${listQuery}` : ''}`, { signal }),
          fetch(`/api/processes/sla-summary${summaryQuery ? `?${summaryQuery}` : ''}`, {
            signal,
          }),
        ]);

        if (!processesRes.ok) {
          const parsed = await parseErrorResponse(
            processesRes,
            'Não foi possível carregar os processos.',
          );
          setLoadError(parsed.message);
          setLoadStatus('error');
          onNotice?.(parsed.message, 'error');
          return;
        }

        const payload: unknown = await processesRes.json();
        if (!Array.isArray(payload) || !payload.every(isProcessListItem)) {
          const message = 'O servidor retornou dados inválidos para o pipeline de processos.';
          setLoadError(message);
          setLoadStatus('error');
          onNotice?.(message, 'error');
          return;
        }
        const safeRows = payload;
        setProcesses(safeRows);

        setKnownOwners((prev) => {
          const next = new Set(prev);
          for (const row of safeRows) {
            if (row.owner_recruiter_id && row.owner_recruiter_id.trim().length > 0) {
              next.add(row.owner_recruiter_id.trim());
            }
          }
          return Array.from(next).sort((a, b) => a.localeCompare(b, 'pt-BR'));
        });

        if (summaryRes.ok) {
          try {
            const summary = (await summaryRes.json()) as SlaSummary;
            setSlaSummary(summary);
          } catch {
            setSlaSummary(null);
            setSlaWarning('O pipeline foi carregado, mas o resumo de SLA está indisponível.');
          }
        } else {
          setSlaSummary(null);
          setSlaWarning('O pipeline foi carregado, mas o resumo de SLA está indisponível.');
        }

        setLoadStatus('ready');
      } catch (error) {
        if (!isAbortError(error)) {
          const message = 'Erro de rede ao carregar o pipeline de processos.';
          setLoadError(message);
          setLoadStatus('error');
          onNotice?.(message, 'error');
        }
      }
    },
    [jobFilter, onNotice, ownerFilter, stageFilter, slaFilter, unresponsiveOnly],
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchBoardData(controller.signal);
    return () => {
      controller.abort();
      abortRef.current?.abort();
    };
  }, [fetchBoardData, refreshTick]);

  const jobTitlesById = useMemo(() => {
    const map = new Map<string, string>();
    for (const job of jobs) {
      map.set(job.job_id, job.title);
    }
    return map;
  }, [jobs]);

  const piiBlockedRows = useMemo(
    () => importPreviewRows?.filter((row) => row.action === 'pii_blocked') ?? [],
    [importPreviewRows],
  );

  useEffect(() => {
    if (piiBlockedRows.length === 0) {
      piiNoticeKeyRef.current = null;
      return;
    }
    const noticeKey = piiBlockedRows
      .map((row) => `${row.row_number}:${row.reason_code ?? ''}`)
      .join('|');
    if (piiNoticeKeyRef.current === noticeKey) return;
    piiNoticeKeyRef.current = noticeKey;
    onNotice?.('A prévia de importação contém dados pessoais bloqueados para publicação.', 'error');
  }, [onNotice, piiBlockedRows]);

  const processesByStage = useMemo(() => {
    const grouped: Record<ProcessStage, ProcessListItem[]> = {
      aplicado: [],
      triagem: [],
      entrevista: [],
      avaliacao: [],
      proposta: [],
      contratado: [],
      recusado: [],
    };
    for (const proc of processes) {
      grouped[proc.stage].push(proc);
    }
    return grouped;
  }, [processes]);

  useEffect(() => {
    onStageSummaryChanged?.(
      STAGES.map((stage) => ({
        label: STAGE_LABELS[stage],
        count: processesByStage[stage].length,
        danger: stage === 'recusado',
      })),
    );
  }, [onStageSummaryChanged, processesByStage]);

  const hasActiveFilters = Boolean(
    jobFilter || ownerFilter || stageFilter || slaFilter || unresponsiveOnly,
  );

  async function reconcileAfterMutationFailure(
    failure: MovementError,
    originalProcess?: ProcessListItem,
  ): Promise<void> {
    if (!mountedRef.current) return;
    if (originalProcess) {
      setProcesses((current) =>
        current.map((item) =>
          item.process_id === originalProcess.process_id &&
          item.version === originalProcess.version
            ? originalProcess
            : item,
        ),
      );
    }
    setMovementError(failure);
    onNotice?.(failure.message, 'error');
    await fetchBoardData();
  }

  async function moveProcess(
    process: ProcessListItem,
    targetStage: ProcessStage,
    confirmed = false,
    reason?: string,
  ): Promise<boolean> {
    if (mutationAbortRef.current || !canMoveProcessToStage(process, targetStage)) {
      return false;
    }

    const controller = new AbortController();
    mutationAbortRef.current = controller;
    setMovingProcessId(process.process_id);
    setMovementError(null);
    setProcesses((current) =>
      current.map((item) =>
        item.process_id === process.process_id
          ? { ...item, stage: targetStage }
          : item,
      ),
    );

    const trimmedReason = reason?.trim();
    const payload: Record<string, unknown> = {
      process_id: process.process_id,
      stage: targetStage,
      expected_version: process.version,
    };
    if (confirmed) payload.confirmed = true;
    if (trimmedReason) payload.reason = trimmedReason;

    try {
      const response = await fetch('/api/processes', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!response.ok) {
        const parsed = await parseErrorResponse(
          response,
          'Não foi possível movimentar o processo.',
        );
        await reconcileAfterMutationFailure(parsed, process);
        return false;
      }

      let result: unknown;
      try {
        result = await response.json();
      } catch {
        await reconcileAfterMutationFailure(
          {
            message: 'O servidor retornou uma resposta inválida após a movimentação.',
            suggestionPt: null,
          },
          process,
        );
        return false;
      }

      if (
        !isProcessMutationResult(result) ||
        result.process_id !== process.process_id ||
        result.stage !== targetStage ||
        result.version !== process.version + 1
      ) {
        await reconcileAfterMutationFailure(
          {
            message: 'A confirmação da movimentação não corresponde ao processo solicitado.',
            suggestionPt: null,
          },
          process,
        );
        return false;
      }

      if (mountedRef.current) {
        setProcesses((current) =>
          current.map((item) =>
            item.process_id === process.process_id ? { ...item, ...result } : item,
          ),
        );
        if (
          !isTerminalStageLocal(process.stage) &&
          !isTerminalStageLocal(targetStage)
        ) {
          setUndoToast({
            processId: process.process_id,
            displayName: process.display_name,
            fromStage: process.stage,
            toStage: targetStage,
            expectedVersion: result.version,
          });
        } else {
          setUndoToast(null);
        }
        onNotice?.(
          `${process.display_name} movido de ${STAGE_LABELS[process.stage]} para ${STAGE_LABELS[targetStage]}.`,
          'success',
        );
      }
      void fetchBoardData();
      return true;
    } catch (error) {
      await reconcileAfterMutationFailure(
        {
          message: isAbortError(error)
            ? 'A movimentação foi cancelada antes da confirmação do servidor.'
            : 'Erro de rede ao movimentar o processo.',
          suggestionPt: null,
        },
        process,
      );
      return false;
    } finally {
      if (mutationAbortRef.current === controller) {
        mutationAbortRef.current = null;
      }
      if (mountedRef.current) {
        setMovingProcessId((current) =>
          current === process.process_id ? null : current,
        );
      }
    }
  }

  function requestStageTransition(
    process: ProcessListItem,
    targetStage: ProcessStage,
  ): void {
    if (!canMoveProcessToStage(process, targetStage) || movingProcessId) return;

    const isReopen =
      isTerminalStageLocal(process.stage) && !isTerminalStageLocal(targetStage);
    const requiresConfirmation = isTerminalStageLocal(targetStage) || isReopen;
    if (requiresConfirmation) {
      confirmationInvokerRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setPendingTransition({ process, targetStage, isReopen });
      setConfirmationChecked(false);
      setConfirmationReason('');
      return;
    }

    void moveProcess(process, targetStage);
  }

  async function confirmPendingTransition(): Promise<void> {
    if (!pendingTransition || !confirmationChecked) return;
    const transition = pendingTransition;
    const succeeded = await moveProcess(
      transition.process,
      transition.targetStage,
      true,
      confirmationReason,
    );
    if (mountedRef.current && !succeeded) {
      setConfirmationChecked(false);
    }
    if (mountedRef.current) {
      setPendingTransition(null);
      setConfirmationChecked(false);
      setConfirmationReason('');
    }
  }

  function closePendingTransition(): void {
    if (movingProcessId) return;
    setPendingTransition(null);
    setConfirmationChecked(false);
    setConfirmationReason('');
  }

  function handleConfirmationKeyDown(event: ReactKeyboardEvent<HTMLElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      closePendingTransition();
      return;
    }
    if (event.key !== 'Tab') return;

    const focusable = Array.from(
      confirmationDialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
      ) ?? [],
    ).filter((element) => !element.hasAttribute('hidden'));
    if (focusable.length === 0) {
      event.preventDefault();
      confirmationDialogRef.current?.focus();
      return;
    }

    const first = focusable[0]!;
    const last = focusable[focusable.length - 1]!;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    } else if (!confirmationDialogRef.current?.contains(document.activeElement)) {
      event.preventDefault();
      first.focus();
    }
  }

  useEffect(() => {
    if (!undoToast) return;
    const timer = window.setTimeout(() => setUndoToast(null), 3200);
    return () => window.clearTimeout(timer);
  }, [undoToast]);

  async function undoLastMove(): Promise<void> {
    if (!undoToast || mutationAbortRef.current || undoing) return;
    const toast = undoToast;
    const controller = new AbortController();
    mutationAbortRef.current = controller;
    setUndoing(true);
    setMovingProcessId(toast.processId);
    setMovementError(null);

    try {
      const response = await fetch(
        `/api/processes/${encodeURIComponent(toast.processId)}/undo`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ expected_version: toast.expectedVersion }),
          signal: controller.signal,
        },
      );

      if (!response.ok) {
        const parsed = await parseErrorResponse(
          response,
          'Não foi possível desfazer a movimentação.',
        );
        if (mountedRef.current) setUndoToast(null);
        await reconcileAfterMutationFailure(parsed);
        return;
      }

      let result: unknown;
      try {
        result = await response.json();
      } catch {
        if (mountedRef.current) setUndoToast(null);
        await reconcileAfterMutationFailure({
          message: 'O servidor retornou uma resposta inválida ao desfazer a movimentação.',
          suggestionPt: null,
        });
        return;
      }

      const undoResult = result as {
        process?: unknown;
        movement?: { is_undo?: unknown };
      };
      if (
        !isProcessMutationResult(undoResult.process) ||
        undoResult.process.process_id !== toast.processId ||
        undoResult.process.stage !== toast.fromStage ||
        undoResult.process.version !== toast.expectedVersion + 1 ||
        undoResult.movement?.is_undo !== true
      ) {
        if (mountedRef.current) setUndoToast(null);
        await reconcileAfterMutationFailure({
          message: 'A confirmação do desfazer não corresponde à movimentação solicitada.',
          suggestionPt: null,
        });
        return;
      }

      if (mountedRef.current) {
        setProcesses((current) =>
          current.map((item) =>
            item.process_id === toast.processId
              ? { ...item, ...undoResult.process! }
              : item,
          ),
        );
        setUndoToast(null);
        onNotice?.(
          `Movimentação de ${toast.displayName} desfeita.`,
          'success',
        );
      }
      void fetchBoardData();
    } catch (error) {
      if (mountedRef.current) setUndoToast(null);
      await reconcileAfterMutationFailure({
        message: isAbortError(error)
          ? 'O desfazer foi cancelado antes da confirmação do servidor.'
          : 'Erro de rede ao desfazer a movimentação.',
        suggestionPt: null,
      });
    } finally {
      if (mutationAbortRef.current === controller) {
        mutationAbortRef.current = null;
      }
      if (mountedRef.current) {
        setUndoing(false);
        setMovingProcessId((current) =>
          current === toast.processId ? null : current,
        );
      }
    }
  }

  function handleDragStart(
    event: ReactDragEvent<HTMLElement>,
    process: ProcessListItem,
  ): void {
    const hasAllowedTarget = STAGES.some((stage) =>
      canMoveProcessToStage(process, stage),
    );
    if (movingProcessId || !hasAllowedTarget) {
      event.preventDefault();
      return;
    }
    setDraggedProcessId(process.process_id);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', process.process_id);
  }

  function handleDragOver(
    event: ReactDragEvent<HTMLElement>,
    stage: ProcessStage,
  ): void {
    const process = processes.find(
      (item) => item.process_id === draggedProcessId,
    );
    if (!process || !canMoveProcessToStage(process, stage) || movingProcessId) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    setDragOverStage(stage);
  }

  function handleDrop(
    event: ReactDragEvent<HTMLElement>,
    stage: ProcessStage,
  ): void {
    event.preventDefault();
    const processId = event.dataTransfer.getData('text/plain') || draggedProcessId;
    const process = processes.find((item) => item.process_id === processId);
    setDraggedProcessId(null);
    setDragOverStage(null);
    if (!process || !canMoveProcessToStage(process, stage)) return;
    requestStageTransition(process, stage);
  }

  function handleDragEnd(): void {
    setDraggedProcessId(null);
    setDragOverStage(null);
  }

  return (
    <div
      ref={boardRootRef}
      className="flex-1 flex flex-col h-full w-full min-w-0 overflow-hidden bg-[#f8fafc] fade-in"
    >
      <header className="p-4 border-b border-slate-200 bg-white shrink-0">
        <h2 className="text-sm font-semibold text-slate-900">
          ProcessBoard · Pipeline de Talentos
        </h2>
        <p className="text-[11px] text-slate-500">
          Acompanhamento de candidatos com rastreabilidade completa
        </p>
      </header>

      <div className="pipeline-shell pipeline-workspace">
      {piiBlockedRows.length > 0 ? (
        <div className="pipeline-pii-alert" role="alert">
          <strong>Dados pessoais bloqueados na prévia de importação.</strong>
          <p>
            A publicação permanece impedida para as linhas sinalizadas. Revise a origem no
            fluxo de importação; este aviso não cria processo nem permite movimentação.
          </p>
          <ul>
            {piiBlockedRows.map((row) => (
              <li key={row.row_number}>
                Linha {row.row_number}
                {row.issues.map((issue) => (
                  <span key={`${issue.code}:${issue.field ?? ''}`}>: {issue.message}</span>
                ))}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* SLA Summary Strip */}
      <section className="pipeline-sla-strip" aria-label="Resumo de SLA do pipeline">
        <div className="pipeline-sla-tile on-track">
          <span>No prazo</span>
          <strong>{slaSummary ? slaSummary.on_track : '—'}</strong>
        </div>
        <div className="pipeline-sla-tile at-risk">
          <span>Em risco</span>
          <strong>{slaSummary ? slaSummary.at_risk : '—'}</strong>
        </div>
        <div className="pipeline-sla-tile breached">
          <span>Atrasados</span>
          <strong>{slaSummary ? slaSummary.breached : '—'}</strong>
        </div>
        <div className="pipeline-sla-tile unresponsive">
          <span>Sem resposta</span>
          <strong>{slaSummary ? slaSummary.unresponsive_count : '—'}</strong>
        </div>
        <div className="pipeline-sla-tile completed">
          <span>Encerrados</span>
          <strong>{slaSummary ? slaSummary.completed : '—'}</strong>
        </div>
      </section>

      {/* Filter Bar */}
      <section className="pipeline-filter-bar" aria-label="Filtros do pipeline">
        <label className="pipeline-filter-field">
          <span>Vaga</span>
          <select
            value={jobFilter}
            onChange={(event) => setJobFilter(event.target.value)}
          >
            <option value="">Todas as vagas</option>
            {jobs.map((job) => (
              <option key={job.job_id} value={job.job_id}>
                {job.title}
              </option>
            ))}
          </select>
        </label>

        <label className="pipeline-filter-field">
          <span>Recrutador</span>
          <select
            value={ownerFilter}
            onChange={(event) => setOwnerFilter(event.target.value)}
          >
            <option value="">Todos os recrutadores</option>
            {knownOwners.map((owner) => (
              <option key={owner} value={owner}>
                {owner}
              </option>
            ))}
          </select>
        </label>

        <label className="pipeline-filter-field">
          <span>Etapa</span>
          <select
            value={stageFilter}
            onChange={(event) => setStageFilter(event.target.value)}
          >
            <option value="">Todas as etapas</option>
            {STAGES.map((stage) => (
              <option key={stage} value={stage}>
                {STAGE_LABELS[stage]}
              </option>
            ))}
          </select>
        </label>

        <label className="pipeline-filter-field">
          <span>Status SLA</span>
          <select
            value={slaFilter}
            onChange={(event) => setSlaFilter(event.target.value)}
          >
            <option value="">Todos os status</option>
            <option value="on_track">No prazo</option>
            <option value="at_risk">Em risco</option>
            <option value="breached">Atrasado</option>
            <option value="completed">Encerrado</option>
          </select>
        </label>

        <label className="pipeline-filter-check">
          <input
            type="checkbox"
            checked={unresponsiveOnly}
            onChange={(event) => setUnresponsiveOnly(event.target.checked)}
          />
          <span>Somente sem resposta</span>
        </label>

        <div className="pipeline-filter-actions">
          {hasActiveFilters ? (
            <button
              type="button"
              className="match-ghost-btn"
              onClick={() => {
                setJobFilter('');
                setOwnerFilter('');
                setStageFilter('');
                setSlaFilter('');
                setUnresponsiveOnly(false);
              }}
            >
              Limpar
            </button>
          ) : null}
          <button
            type="button"
            className="match-secondary-btn"
            onClick={() => void fetchBoardData()}
            disabled={loadStatus === 'loading'}
          >
            {loadStatus === 'loading' ? 'Atualizando…' : 'Atualizar'}
          </button>
        </div>
      </section>

      {slaWarning ? (
        <div className="pipeline-sla-warning" role="status">
          <span>{slaWarning}</span>
          <button
            type="button"
            className="match-secondary-btn"
            onClick={() => void fetchBoardData()}
            disabled={loadStatus === 'loading'}
          >
            Tentar novamente
          </button>
        </div>
      ) : null}

      {movementError ? (
        <div className="match-alert warning pipeline-error-banner" role="alert">
          <div>
            <strong>{movementError.message}</strong>
            {movementError.suggestionPt ? (
              <p className="pipeline-suggestion-text">{movementError.suggestionPt}</p>
            ) : null}
          </div>
          <div className="pipeline-error-actions">
            <button
              type="button"
              className="match-secondary-btn"
              onClick={() => void fetchBoardData()}
            >
              Recarregar
            </button>
            <button
              type="button"
              className="pipeline-dismiss-btn"
              aria-label="Dispensar aviso de movimentação"
              onClick={() => setMovementError(null)}
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : null}

      {undoToast ? (
        <div className="pipeline-undo-toast" role="group" aria-label="Desfazer movimentação">
          <span>
            {undoToast.displayName} movido de {STAGE_LABELS[undoToast.fromStage]} para{' '}
            {STAGE_LABELS[undoToast.toStage]}.
          </span>
          <div className="pipeline-undo-actions">
            <button
              type="button"
              className="match-secondary-btn"
              onClick={() => void undoLastMove()}
              disabled={undoing || Boolean(movingProcessId)}
            >
              {undoing ? 'Desfazendo…' : 'Desfazer'}
            </button>
            <button
              type="button"
              className="pipeline-dismiss-btn"
              aria-label="Dispensar aviso de desfazer"
              onClick={() => setUndoToast(null)}
              disabled={undoing}
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : null}

      {/* Loading / Error / Empty / Board */}
      {loadStatus === 'loading' && processes.length === 0 ? (
        <div className="match-state-box" role="status">
          Carregando pipeline de processos…
        </div>
      ) : null}

      {loadStatus === 'error' ? (
        <div className="match-alert warning" role="alert">
          <strong>{loadError ?? 'Erro ao carregar processos.'}</strong>
          <button
            type="button"
            className="match-secondary-btn"
            onClick={() => void fetchBoardData()}
          >
            Tentar novamente
          </button>
        </div>
      ) : null}

      {loadStatus === 'ready' && processes.length === 0 ? (
        <div className="match-state-box">
          <strong>Nenhum processo encontrado</strong>
          <p>
            {hasActiveFilters
              ? 'Ajuste ou limpe os filtros para visualizar outros candidatos.'
              : 'Os processos cadastrados aparecerão distribuídos nas etapas do pipeline.'}
          </p>
        </div>
      ) : null}

      <div className="pipeline-board-viewport">
      <div
        className="process-board pipeline-board"
        aria-label="Quadro Kanban de processos"
      >
        {STAGES.map((stage) => {
          const cards = processesByStage[stage];
          const isColumnTerminal = isTerminalStageLocal(stage);
          return (
            <section
              className={`process-column pipeline-column${
                isColumnTerminal ? ' is-terminal' : ''
              }${dragOverStage === stage ? ' is-drag-over' : ''}`}
              key={stage}
              aria-label={`Etapa ${STAGE_LABELS[stage]} (${cards.length})`}
              onDragOver={(event) => handleDragOver(event, stage)}
              onDragLeave={() => {
                setDragOverStage((current) => (current === stage ? null : current));
              }}
              onDrop={(event) => handleDrop(event, stage)}
            >
              <header>
                <strong>{STAGE_LABELS[stage]}</strong>
                <span>{cards.length}</span>
              </header>

              <div className="pipeline-column-cards">
                {cards.length === 0 ? (
                  <p className="pipeline-column-empty">Sem candidatos</p>
                ) : (
                  cards.map((proc) => {
                    const dueFormatted = formatDueDate(proc.next_action?.due_at ?? null);
                    const nextActionText = proc.next_action
                      ? `${proc.next_action.title}${dueFormatted ? ` · ${dueFormatted}` : ''}`
                      : proc.suggested_next_action ?? 'Sem próxima ação definida';
                    const jobTitle = jobTitlesById.get(proc.job_id);
                    const hasAllowedTarget = STAGES.some((optionStage) =>
                      canMoveProcessToStage(proc, optionStage),
                    );
                    const isBusy = movingProcessId === proc.process_id;
                    const movementDisabled = Boolean(movingProcessId) || !hasAllowedTarget;
                    const canDrag = hasAllowedTarget && !movingProcessId;

                    return (
                      <article
                        className={`process-card pipeline-card${
                          draggedProcessId === proc.process_id ? ' is-dragging' : ''
                        }${isBusy ? ' is-busy' : ''}`}
                        key={proc.process_id}
                        draggable={canDrag}
                        aria-busy={isBusy}
                        onDragStart={(event) => handleDragStart(event, proc)}
                        onDragEnd={handleDragEnd}
                      >
                        <div className="pipeline-card-top">
                          <strong className="pipeline-card-name">{proc.display_name}</strong>
                          <span className="pipeline-card-version" title={`Versão ${proc.version}`}>
                            v{proc.version}
                          </span>
                        </div>

                        <div className="pipeline-card-meta">
                          <span>{jobTitle ?? 'Vaga não identificada'}</span>
                          <span className="pipeline-card-owner">
                            {proc.owner_recruiter_id ?? 'Sem responsável'}
                          </span>
                        </div>

                        <div className="pipeline-card-badges">
                          <span className={`pipeline-sla-badge ${proc.sla.sla_status}`}>
                            {SLA_LABELS[proc.sla.sla_status]}
                          </span>
                          {proc.sla.is_unresponsive ? (
                            <span className="pipeline-sla-badge unresponsive">
                              Sem resposta
                            </span>
                          ) : null}
                        </div>

                        <div
                          className={`pipeline-next-action${proc.next_action ? '' : ' is-suggested'}`}
                          title={proc.next_action ? 'Próxima ação definida' : 'Ação sugerida'}
                        >
                          <small>{proc.next_action ? 'Próxima ação' : 'Sugestão'}</small>
                          <span>{nextActionText}</span>
                        </div>

                        <select
                          aria-label={`Etapa de ${proc.display_name}`}
                          value={proc.stage}
                          disabled={movementDisabled}
                          aria-disabled={movementDisabled}
                          title={
                            !proc.canMoveStage
                              ? 'Movimentação indisponível para o ator autenticado.'
                              : movingProcessId
                                ? 'Aguarde a confirmação da movimentação em andamento.'
                                : 'Selecione a próxima etapa do processo.'
                          }
                          onChange={(event) => {
                            const targetStage = event.currentTarget.value as ProcessStage;
                            if (STAGES.includes(targetStage)) {
                              requestStageTransition(proc, targetStage);
                            }
                          }}
                        >
                          {STAGES.map((optionStage) => (
                            <option
                              key={optionStage}
                              value={optionStage}
                              disabled={
                                optionStage !== proc.stage &&
                                !canMoveProcessToStage(proc, optionStage)
                              }
                            >
                              {STAGE_LABELS[optionStage]}
                            </option>
                          ))}
                        </select>

                        <button
                          type="button"
                          className="pipeline-card-detail-btn"
                          onClick={() => onSelectProcess(proc.process_id)}
                        >
                          Abrir detalhes
                        </button>
                      </article>
                    );
                  })
                )}
              </div>
            </section>
          );
        })}
      </div>
      </div>
      </div>

      {pendingTransition ? (
        <div
          ref={modalBackdropRef}
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closePendingTransition();
          }}
        >
          <section
            ref={confirmationDialogRef}
            className="talent-modal pipeline-confirm-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="pipeline-confirm-title"
            aria-describedby="pipeline-confirm-description"
            tabIndex={-1}
            onKeyDown={handleConfirmationKeyDown}
          >
            <div className="pipeline-confirm-head">
              <div>
                <h2 id="pipeline-confirm-title">
                  {pendingTransition.isReopen
                    ? 'Confirmar reabertura de processo'
                    : 'Confirmar decisão definitiva'}
                </h2>
                <p id="pipeline-confirm-description">
                  {pendingTransition.process.display_name} será movido de{' '}
                  {STAGE_LABELS[pendingTransition.process.stage]} para{' '}
                  {STAGE_LABELS[pendingTransition.targetStage]}.
                </p>
              </div>
            </div>

            <div className="pipeline-confirm-fields">
              <label className="pipeline-confirm-field">
                <span>Motivo (opcional)</span>
                <textarea
                  ref={confirmationReasonRef}
                  value={confirmationReason}
                  onChange={(event) => setConfirmationReason(event.target.value)}
                  maxLength={1000}
                  disabled={Boolean(movingProcessId)}
                />
                <small className="pipeline-char-count">
                  {confirmationReason.length}/1000
                </small>
              </label>

              <label className="pipeline-confirm-check">
                <input
                  type="checkbox"
                  checked={confirmationChecked}
                  onChange={(event) => setConfirmationChecked(event.target.checked)}
                  disabled={Boolean(movingProcessId)}
                />
                <span>Confirmo que revisei esta movimentação definitiva.</span>
              </label>
            </div>

            <div className="pipeline-confirm-actions">
              <button
                type="button"
                className="match-secondary-btn"
                onClick={closePendingTransition}
                disabled={Boolean(movingProcessId)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="match-primary-btn"
                onClick={() => void confirmPendingTransition()}
                disabled={!confirmationChecked || Boolean(movingProcessId)}
              >
                {movingProcessId ? 'Confirmando…' : 'Confirmar movimentação'}
              </button>
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
}
