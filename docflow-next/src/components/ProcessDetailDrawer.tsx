'use client';

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import type {
  InterviewStatus,
  InterviewType,
  NextActionType,
  ProcessInterviewPublic,
  ProcessMovementPublic,
  ProcessNotePublic,
  ProcessStage,
  ProcessTaskPublic,
  SlaStatus,
  TaskPriority,
  TaskStatus,
} from '@/lib/pipeline/schemas';
import type { ProcessPublic } from '@/lib/processes';

interface ProcessDetailDrawerProps {
  processId: string;
  onClose: () => void;
  onUpdated: () => void;
}

type DrawerTab = 'resumo' | 'historico' | 'notas' | 'tarefas' | 'entrevistas';

type ProcessDetailResponse = ProcessPublic & {
  can_undo: boolean;
  latest_movement: ProcessMovementPublic | null;
};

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

const NEXT_ACTION_LABELS: Record<NextActionType, string> = {
  call: 'Ligação',
  message: 'Mensagem',
  review: 'Revisão',
  interview: 'Entrevista',
  offer: 'Proposta',
  follow_up: 'Follow-up',
  other: 'Outro',
};

const TASK_PRIORITY_LABELS: Record<TaskPriority, string> = {
  low: 'Baixa',
  medium: 'Média',
  high: 'Alta',
};

const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  open: 'Aberta',
  done: 'Concluída',
  cancelled: 'Cancelada',
};

const INTERVIEW_TYPE_LABELS: Record<InterviewType, string> = {
  screening: 'Triagem',
  technical: 'Técnica',
  behavioral: 'Comportamental',
  final: 'Final',
};

const INTERVIEW_STATUS_LABELS: Record<InterviewStatus, string> = {
  scheduled: 'Agendada',
  completed: 'Concluída',
  cancelled: 'Cancelada',
  no_show: 'Não compareceu',
};

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const selector = [
    'a[href]',
    'button:not([disabled])',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
  ].join(',');
  return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => el.offsetParent !== null || el === document.activeElement,
  );
}

function formatDateTimePt(iso: string | null): string {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function toDatetimeLocalValue(iso: string | null): string {
  if (!iso) return '';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}T${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`;
}

function localInputToIso(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

function isSafeHttpsUrl(raw: string): boolean {
  if (!raw.startsWith('https://')) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

async function parseErrorResponse(
  response: Response,
  fallback: string,
): Promise<{ message: string; suggestionPt: string | null }> {
  try {
    const payload = (await response.json()) as Record<string, unknown>;
    const message =
      typeof payload.error === 'string' && payload.error.trim().length > 0
        ? payload.error.trim()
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

export function ProcessDetailDrawer({
  processId,
  onClose,
  onUpdated,
}: ProcessDetailDrawerProps) {
  const titleId = useId();
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  const [activeTab, setActiveTab] = useState<DrawerTab>('resumo');
  const [processStatus, setProcessStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [processError, setProcessError] = useState<string | null>(null);
  const [processData, setProcessData] = useState<ProcessDetailResponse | null>(null);

  // Resumo form
  const [ownerInput, setOwnerInput] = useState('');
  const [nextActionType, setNextActionType] = useState<NextActionType>('follow_up');
  const [nextActionTitle, setNextActionTitle] = useState('');
  const [nextActionDueAt, setNextActionDueAt] = useState('');
  const [nextActionAssignee, setNextActionAssignee] = useState('');
  const [summarySaving, setSummarySaving] = useState(false);
  const [summaryFeedback, setSummaryFeedback] = useState<{
    kind: 'success' | 'error';
    message: string;
    suggestionPt?: string | null;
  } | null>(null);

  // Histórico
  const [movements, setMovements] = useState<ProcessMovementPublic[]>([]);
  const [movementsStatus, setMovementsStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [movementsError, setMovementsError] = useState<string | null>(null);

  // Notas
  const [notes, setNotes] = useState<ProcessNotePublic[]>([]);
  const [notesStatus, setNotesStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [notesError, setNotesError] = useState<string | null>(null);
  const [noteBody, setNoteBody] = useState('');
  const [noteSubmitting, setNoteSubmitting] = useState(false);
  const [noteFormError, setNoteFormError] = useState<{
    message: string;
    suggestionPt: string | null;
  } | null>(null);
  const [archivingNoteId, setArchivingNoteId] = useState<string | null>(null);

  // Tarefas
  const [tasks, setTasks] = useState<ProcessTaskPublic[]>([]);
  const [tasksStatus, setTasksStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [tasksError, setTasksError] = useState<string | null>(null);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskDescription, setTaskDescription] = useState('');
  const [taskAssignee, setTaskAssignee] = useState('');
  const [taskDueAt, setTaskDueAt] = useState('');
  const [taskPriority, setTaskPriority] = useState<TaskPriority>('medium');
  const [taskSubmitting, setTaskSubmitting] = useState(false);
  const [taskFormError, setTaskFormError] = useState<{
    message: string;
    suggestionPt: string | null;
  } | null>(null);
  const [updatingTaskId, setUpdatingTaskId] = useState<string | null>(null);

  // Entrevistas
  const [interviews, setInterviews] = useState<ProcessInterviewPublic[]>([]);
  const [interviewsStatus, setInterviewsStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [interviewsError, setInterviewsError] = useState<string | null>(null);
  const [interviewType, setInterviewType] = useState<InterviewType>('technical');
  const [interviewScheduledAt, setInterviewScheduledAt] = useState('');
  const [interviewDuration, setInterviewDuration] = useState(60);
  const [interviewersInput, setInterviewersInput] = useState('');
  const [interviewMeetingRef, setInterviewMeetingRef] = useState('');
  const [interviewNotes, setInterviewNotes] = useState('');
  const [interviewSubmitting, setInterviewSubmitting] = useState(false);
  const [interviewFormError, setInterviewFormError] = useState<{
    message: string;
    suggestionPt: string | null;
  } | null>(null);
  const [updatingInterviewId, setUpdatingInterviewId] = useState<string | null>(null);

  const syncFormFromProcess = useCallback((proc: ProcessDetailResponse) => {
    setOwnerInput(proc.owner_recruiter_id ?? '');
    if (proc.next_action) {
      setNextActionType(proc.next_action.type);
      setNextActionTitle(proc.next_action.title);
      setNextActionDueAt(toDatetimeLocalValue(proc.next_action.due_at));
      setNextActionAssignee(proc.next_action.assignee_id ?? '');
    } else {
      setNextActionType('follow_up');
      setNextActionTitle('');
      setNextActionDueAt('');
      setNextActionAssignee('');
    }
  }, []);

  const fetchProcess = useCallback(
    async (signal?: AbortSignal) => {
      setProcessStatus('loading');
      setProcessError(null);
      try {
        const response = await fetch(`/api/processes/${encodeURIComponent(processId)}`, {
          signal,
        });
        if (!response.ok) {
          const parsed = await parseErrorResponse(
            response,
            'Não foi possível carregar os detalhes do processo.',
          );
          setProcessError(parsed.message);
          setProcessStatus('error');
          return;
        }
        const payload = (await response.json()) as ProcessDetailResponse;
        setProcessData(payload);
        syncFormFromProcess(payload);
        setProcessStatus('ready');
      } catch (error) {
        if (!isAbortError(error)) {
          setProcessError('Erro de rede ao carregar os detalhes do processo.');
          setProcessStatus('error');
        }
      }
    },
    [processId, syncFormFromProcess],
  );

  const fetchMovements = useCallback(
    async (signal?: AbortSignal) => {
      setMovementsStatus('loading');
      setMovementsError(null);
      try {
        const response = await fetch(
          `/api/processes/${encodeURIComponent(processId)}/movements`,
          { signal },
        );
        if (!response.ok) {
          const parsed = await parseErrorResponse(
            response,
            'Não foi possível carregar o histórico.',
          );
          setMovementsError(parsed.message);
          setMovementsStatus('error');
          return;
        }
        const rows = (await response.json()) as ProcessMovementPublic[];
        setMovements(Array.isArray(rows) ? rows : []);
        setMovementsStatus('ready');
      } catch (error) {
        if (!isAbortError(error)) {
          setMovementsError('Erro de rede ao carregar o histórico.');
          setMovementsStatus('error');
        }
      }
    },
    [processId],
  );

  const fetchNotes = useCallback(
    async (signal?: AbortSignal) => {
      setNotesStatus('loading');
      setNotesError(null);
      try {
        const response = await fetch(
          `/api/processes/${encodeURIComponent(processId)}/notes`,
          { signal },
        );
        if (!response.ok) {
          const parsed = await parseErrorResponse(
            response,
            'Não foi possível carregar as notas.',
          );
          setNotesError(parsed.message);
          setNotesStatus('error');
          return;
        }
        const rows = (await response.json()) as ProcessNotePublic[];
        setNotes(Array.isArray(rows) ? rows : []);
        setNotesStatus('ready');
      } catch (error) {
        if (!isAbortError(error)) {
          setNotesError('Erro de rede ao carregar as notas.');
          setNotesStatus('error');
        }
      }
    },
    [processId],
  );

  const fetchTasks = useCallback(
    async (signal?: AbortSignal) => {
      setTasksStatus('loading');
      setTasksError(null);
      try {
        const response = await fetch(
          `/api/processes/${encodeURIComponent(processId)}/tasks`,
          { signal },
        );
        if (!response.ok) {
          const parsed = await parseErrorResponse(
            response,
            'Não foi possível carregar as tarefas.',
          );
          setTasksError(parsed.message);
          setTasksStatus('error');
          return;
        }
        const rows = (await response.json()) as ProcessTaskPublic[];
        setTasks(Array.isArray(rows) ? rows : []);
        setTasksStatus('ready');
      } catch (error) {
        if (!isAbortError(error)) {
          setTasksError('Erro de rede ao carregar as tarefas.');
          setTasksStatus('error');
        }
      }
    },
    [processId],
  );

  const fetchInterviews = useCallback(
    async (signal?: AbortSignal) => {
      setInterviewsStatus('loading');
      setInterviewsError(null);
      try {
        const response = await fetch(
          `/api/processes/${encodeURIComponent(processId)}/interviews`,
          { signal },
        );
        if (!response.ok) {
          const parsed = await parseErrorResponse(
            response,
            'Não foi possível carregar as entrevistas.',
          );
          setInterviewsError(parsed.message);
          setInterviewsStatus('error');
          return;
        }
        const rows = (await response.json()) as ProcessInterviewPublic[];
        setInterviews(Array.isArray(rows) ? rows : []);
        setInterviewsStatus('ready');
      } catch (error) {
        if (!isAbortError(error)) {
          setInterviewsError('Erro de rede ao carregar as entrevistas.');
          setInterviewsStatus('error');
        }
      }
    },
    [processId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchProcess(controller.signal);
    return () => controller.abort();
  }, [fetchProcess]);

  useEffect(() => {
    const controller = new AbortController();
    if (activeTab === 'historico') void fetchMovements(controller.signal);
    if (activeTab === 'notas') void fetchNotes(controller.signal);
    if (activeTab === 'tarefas') void fetchTasks(controller.signal);
    if (activeTab === 'entrevistas') void fetchInterviews(controller.signal);
    return () => controller.abort();
  }, [activeTab, fetchMovements, fetchNotes, fetchTasks, fetchInterviews]);

  useEffect(() => {
    openerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeButtonRef.current?.focus();

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab' || !drawerRef.current) return;
      const focusables = getFocusableElements(drawerRef.current);
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey) {
        if (
          document.activeElement === first ||
          !drawerRef.current.contains(document.activeElement)
        ) {
          event.preventDefault();
          last.focus();
        }
      } else if (
        document.activeElement === last ||
        !drawerRef.current.contains(document.activeElement)
      ) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      openerRef.current?.focus();
    };
  }, [onClose]);

  async function handleSaveSummary(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!processData || summarySaving) return;
    setSummarySaving(true);
    setSummaryFeedback(null);

    const trimmedTitle = nextActionTitle.trim();
    const body: Record<string, unknown> = {
      owner_recruiter_id: ownerInput.trim() || null,
      expected_version: processData.version,
      next_action: trimmedTitle
        ? {
            type: nextActionType,
            title: trimmedTitle,
            due_at: localInputToIso(nextActionDueAt),
            assignee_id: nextActionAssignee.trim() || null,
          }
        : null,
    };

    try {
      const response = await fetch(`/api/processes/${encodeURIComponent(processId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        const parsed = await parseErrorResponse(
          response,
          'Não foi possível salvar os dados do processo.',
        );
        setSummaryFeedback({
          kind: 'error',
          message: parsed.message,
          suggestionPt: parsed.suggestionPt,
        });
        return;
      }
      await fetchProcess();
      onUpdated();
      setSummaryFeedback({
        kind: 'success',
        message: 'Resumo atualizado com sucesso.',
      });
    } catch {
      setSummaryFeedback({
        kind: 'error',
        message: 'Erro de rede ao salvar o resumo.',
      });
    } finally {
      setSummarySaving(false);
    }
  }

  async function handleRecordCandidateResponse() {
    if (!processData || summarySaving) return;
    setSummarySaving(true);
    setSummaryFeedback(null);
    try {
      const response = await fetch(`/api/processes/${encodeURIComponent(processId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          last_candidate_response_at: new Date().toISOString(),
          expected_version: processData.version,
        }),
      });
      if (!response.ok) {
        const parsed = await parseErrorResponse(
          response,
          'Não foi possível registrar a resposta do candidato.',
        );
        setSummaryFeedback({
          kind: 'error',
          message: parsed.message,
          suggestionPt: parsed.suggestionPt,
        });
        return;
      }
      await fetchProcess();
      onUpdated();
      setSummaryFeedback({
        kind: 'success',
        message: 'Resposta do candidato registrada.',
      });
    } catch {
      setSummaryFeedback({
        kind: 'error',
        message: 'Erro de rede ao registrar a resposta.',
      });
    } finally {
      setSummarySaving(false);
    }
  }

  async function handleUndoMovement() {
    if (!processData || !processData.can_undo || summarySaving) return;
    setSummarySaving(true);
    setSummaryFeedback(null);
    try {
      const response = await fetch(
        `/api/processes/${encodeURIComponent(processId)}/undo`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ expected_version: processData.version }),
        },
      );
      if (!response.ok) {
        const parsed = await parseErrorResponse(
          response,
          'Não foi possível desfazer a última movimentação.',
        );
        setSummaryFeedback({
          kind: 'error',
          message: parsed.message,
          suggestionPt: parsed.suggestionPt,
        });
        return;
      }
      await fetchProcess();
      if (movementsStatus === 'ready') void fetchMovements();
      onUpdated();
      setSummaryFeedback({
        kind: 'success',
        message: 'Última movimentação desfeita.',
      });
    } catch {
      setSummaryFeedback({
        kind: 'error',
        message: 'Erro de rede ao desfazer movimentação.',
      });
    } finally {
      setSummarySaving(false);
    }
  }

  async function handleAddNote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = noteBody.trim();
    if (!trimmed || noteSubmitting) return;
    setNoteSubmitting(true);
    setNoteFormError(null);
    try {
      const response = await fetch(
        `/api/processes/${encodeURIComponent(processId)}/notes`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ body: trimmed }),
        },
      );
      if (!response.ok) {
        const parsed = await parseErrorResponse(
          response,
          'Não foi possível adicionar a nota.',
        );
        setNoteFormError(parsed);
        return;
      }
      setNoteBody('');
      await fetchNotes();
      onUpdated();
    } catch {
      setNoteFormError({
        message: 'Erro de rede ao adicionar nota.',
        suggestionPt: null,
      });
    } finally {
      setNoteSubmitting(false);
    }
  }

  async function handleArchiveNote(noteId: string) {
    if (archivingNoteId) return;
    setArchivingNoteId(noteId);
    setNotesError(null);
    try {
      const response = await fetch(
        `/api/processes/${encodeURIComponent(processId)}/notes/${encodeURIComponent(noteId)}`,
        { method: 'DELETE' },
      );
      if (!response.ok) {
        const parsed = await parseErrorResponse(
          response,
          'Não foi possível arquivar a nota.',
        );
        setNotesError(parsed.message);
        return;
      }
      setNotes((current) => current.filter((item) => item.note_id !== noteId));
      onUpdated();
    } catch {
      setNotesError('Erro de rede ao arquivar a nota.');
    } finally {
      setArchivingNoteId(null);
    }
  }

  async function handleCreateTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedTitle = taskTitle.trim();
    if (!trimmedTitle || taskSubmitting) return;
    setTaskSubmitting(true);
    setTaskFormError(null);
    try {
      const response = await fetch(
        `/api/processes/${encodeURIComponent(processId)}/tasks`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: trimmedTitle,
            description: taskDescription.trim() || null,
            assignee_id: taskAssignee.trim() || null,
            due_at: localInputToIso(taskDueAt),
            priority: taskPriority,
          }),
        },
      );
      if (!response.ok) {
        const parsed = await parseErrorResponse(
          response,
          'Não foi possível criar a tarefa.',
        );
        setTaskFormError(parsed);
        return;
      }
      setTaskTitle('');
      setTaskDescription('');
      setTaskAssignee('');
      setTaskDueAt('');
      setTaskPriority('medium');
      await fetchTasks();
      onUpdated();
    } catch {
      setTaskFormError({
        message: 'Erro de rede ao criar tarefa.',
        suggestionPt: null,
      });
    } finally {
      setTaskSubmitting(false);
    }
  }

  async function handleUpdateTaskStatus(taskId: string, status: TaskStatus) {
    if (updatingTaskId) return;
    setUpdatingTaskId(taskId);
    setTasksError(null);
    try {
      const response = await fetch(
        `/api/processes/${encodeURIComponent(processId)}/tasks/${encodeURIComponent(taskId)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status }),
        },
      );
      if (!response.ok) {
        const parsed = await parseErrorResponse(
          response,
          'Não foi possível atualizar o status da tarefa.',
        );
        setTasksError(parsed.message);
        return;
      }
      const updated = (await response.json()) as ProcessTaskPublic;
      setTasks((current) =>
        current.map((item) => (item.task_id === taskId ? updated : item)),
      );
      onUpdated();
    } catch {
      setTasksError('Erro de rede ao atualizar tarefa.');
    } finally {
      setUpdatingTaskId(null);
    }
  }

  async function handleCreateInterview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const scheduledIso = localInputToIso(interviewScheduledAt);
    if (!scheduledIso || interviewSubmitting) {
      if (!scheduledIso) {
        setInterviewFormError({
          message: 'Informe uma data e horário válidos para a entrevista.',
          suggestionPt: null,
        });
      }
      return;
    }
    setInterviewSubmitting(true);
    setInterviewFormError(null);

    const interviewerIds = interviewersInput
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);

    try {
      const response = await fetch(
        `/api/processes/${encodeURIComponent(processId)}/interviews`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type: interviewType,
            scheduled_at: scheduledIso,
            duration_minutes: Math.min(480, Math.max(15, Math.trunc(interviewDuration))),
            interviewer_ids: interviewerIds,
            meeting_ref: interviewMeetingRef.trim() || null,
            notes: interviewNotes.trim() || null,
          }),
        },
      );
      if (!response.ok) {
        const parsed = await parseErrorResponse(
          response,
          'Não foi possível agendar a entrevista.',
        );
        setInterviewFormError(parsed);
        return;
      }
      setInterviewScheduledAt('');
      setInterviewDuration(60);
      setInterviewersInput('');
      setInterviewMeetingRef('');
      setInterviewNotes('');
      await fetchInterviews();
      onUpdated();
    } catch {
      setInterviewFormError({
        message: 'Erro de rede ao agendar entrevista.',
        suggestionPt: null,
      });
    } finally {
      setInterviewSubmitting(false);
    }
  }

  async function handleUpdateInterviewStatus(
    interviewId: string,
    status: InterviewStatus,
  ) {
    if (updatingInterviewId) return;
    setUpdatingInterviewId(interviewId);
    setInterviewsError(null);
    try {
      const response = await fetch(
        `/api/processes/${encodeURIComponent(processId)}/interviews/${encodeURIComponent(interviewId)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status }),
        },
      );
      if (!response.ok) {
        const parsed = await parseErrorResponse(
          response,
          'Não foi possível atualizar o status da entrevista.',
        );
        setInterviewsError(parsed.message);
        return;
      }
      const updated = (await response.json()) as ProcessInterviewPublic;
      setInterviews((current) =>
        current.map((item) => (item.interview_id === interviewId ? updated : item)),
      );
      onUpdated();
    } catch {
      setInterviewsError('Erro de rede ao atualizar entrevista.');
    } finally {
      setUpdatingInterviewId(null);
    }
  }

  const tabs: Array<{ id: DrawerTab; label: string }> = [
    { id: 'resumo', label: 'Resumo' },
    { id: 'historico', label: 'Histórico' },
    { id: 'notas', label: 'Notas' },
    { id: 'tarefas', label: 'Tarefas' },
    { id: 'entrevistas', label: 'Entrevistas' },
  ];

  return (
    <div className="match-drawer-backdrop" role="presentation" onClick={onClose}>
      <div
        ref={drawerRef}
        className="match-explain-drawer process-detail-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="match-drawer-head">
          <div className="match-drawer-title">
            <span className="match-drawer-eyebrow">
              Processo · {processId}
              {processData ? ` · v${processData.version}` : ''}
            </span>
            <h2 id={titleId}>{processData ? processData.display_name : processId}</h2>
            {processData ? (
              <p>
                {processData.job_id} · {processData.talent_id} ·{' '}
                {STAGE_LABELS[processData.stage]}
              </p>
            ) : null}
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            aria-label="Fechar"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <div className="match-modal-tabs process-drawer-tabs" role="tablist" aria-label="Seções do processo">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              className={activeTab === tab.id ? 'active' : ''}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="match-drawer-body">
          {processStatus === 'loading' && !processData ? (
            <div className="match-state-box">Carregando detalhes do processo…</div>
          ) : null}

          {processStatus === 'error' ? (
            <div className="match-alert warning" role="alert">
              <strong>{processError ?? 'Erro ao carregar processo.'}</strong>
              <button
                type="button"
                className="match-secondary-btn"
                onClick={() => void fetchProcess()}
              >
                Tentar novamente
              </button>
            </div>
          ) : null}

          {/* TAB: Resumo */}
          {activeTab === 'resumo' && processData ? (
            <div key="resumo" className="pipeline-drawer-section" role="tabpanel" aria-label="Resumo">
              <div className="pipeline-detail-badges">
                <span className="match-tag active">{STAGE_LABELS[processData.stage]}</span>
                <span className={`pipeline-sla-badge ${processData.sla.sla_status}`}>
                  {SLA_LABELS[processData.sla.sla_status]}
                </span>
                {processData.sla.is_unresponsive ? (
                  <span className="pipeline-sla-badge unresponsive">Sem resposta</span>
                ) : null}
                <span className="match-tag">v{processData.version}</span>
              </div>

              <div className="pipeline-summary-grid">
                <div>
                  <span>Vaga</span>
                  <strong>{processData.job_id}</strong>
                </div>
                <div>
                  <span>Talento</span>
                  <strong>{processData.talent_id}</strong>
                </div>
                <div>
                  <span>Na etapa há</span>
                  <strong>{processData.sla.stage_age_hours}h</strong>
                </div>
                <div>
                  <span>Última resposta</span>
                  <strong>{formatDateTimePt(processData.last_candidate_response_at)}</strong>
                </div>
              </div>

              <div className="pipeline-quick-actions">
                <button
                  type="button"
                  className="match-secondary-btn"
                  disabled={summarySaving}
                  onClick={() => void handleRecordCandidateResponse()}
                >
                  Registrar resposta do candidato
                </button>
                {processData.can_undo ? (
                  <button
                    type="button"
                    className="match-ghost-btn"
                    disabled={summarySaving}
                    onClick={() => void handleUndoMovement()}
                  >
                    Desfazer última movimentação
                  </button>
                ) : null}
              </div>

              {summaryFeedback ? (
                <div
                  className={`match-alert ${summaryFeedback.kind === 'success' ? 'success' : 'warning'}`}
                  role={summaryFeedback.kind === 'error' ? 'alert' : 'status'}
                >
                  <strong>{summaryFeedback.message}</strong>
                  {summaryFeedback.suggestionPt ? (
                    <p className="pipeline-suggestion-text">
                      {summaryFeedback.suggestionPt}
                    </p>
                  ) : null}
                </div>
              ) : null}

              <form className="pipeline-drawer-form" onSubmit={(event) => void handleSaveSummary(event)}>
                <h3>Responsável &amp; próxima ação</h3>
                <label className="match-note-field">
                  <span>Recrutador responsável</span>
                  <input
                    type="text"
                    maxLength={128}
                    value={ownerInput}
                    onChange={(event) => setOwnerInput(event.target.value)}
                    placeholder="Ex.: MR.ROBOT"
                    disabled={summarySaving}
                  />
                </label>

                <div className="match-form-grid">
                  <label className="match-note-field">
                    <span>Tipo de próxima ação</span>
                    <select
                      value={nextActionType}
                      onChange={(event) =>
                        setNextActionType(event.target.value as NextActionType)
                      }
                      disabled={summarySaving}
                    >
                      {(Object.keys(NEXT_ACTION_LABELS) as NextActionType[]).map((key) => (
                        <option key={key} value={key}>
                          {NEXT_ACTION_LABELS[key]}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="match-note-field">
                    <span>Prazo da próxima ação</span>
                    <input
                      type="datetime-local"
                      value={nextActionDueAt}
                      onChange={(event) => setNextActionDueAt(event.target.value)}
                      disabled={summarySaving}
                    />
                  </label>
                </div>

                <label className="match-note-field">
                  <span>Título da próxima ação (deixe vazio para remover)</span>
                  <input
                    type="text"
                    maxLength={160}
                    value={nextActionTitle}
                    onChange={(event) => setNextActionTitle(event.target.value)}
                    placeholder={processData.suggested_next_action ?? 'Ex.: Agendar conversa técnica'}
                    disabled={summarySaving}
                  />
                </label>

                <label className="match-note-field">
                  <span>Responsável pela ação</span>
                  <input
                    type="text"
                    maxLength={128}
                    value={nextActionAssignee}
                    onChange={(event) => setNextActionAssignee(event.target.value)}
                    placeholder="Ex.: MR.ROBOT"
                    disabled={summarySaving}
                  />
                </label>

                <button
                  type="submit"
                  className="match-primary-btn"
                  disabled={summarySaving}
                >
                  {summarySaving ? 'Salvando…' : 'Salvar alterações'}
                </button>
              </form>
            </div>
          ) : null}

          {/* TAB: Histórico */}
          {activeTab === 'historico' ? (
            <div key="historico" className="pipeline-drawer-section" role="tabpanel" aria-label="Histórico">
              {movementsStatus === 'loading' ? (
                <div className="match-state-box">Carregando histórico…</div>
              ) : null}
              {movementsStatus === 'error' ? (
                <div className="match-alert warning" role="alert">
                  <strong>{movementsError ?? 'Erro ao carregar histórico.'}</strong>
                  <button
                    type="button"
                    className="match-secondary-btn"
                    onClick={() => void fetchMovements()}
                  >
                    Tentar novamente
                  </button>
                </div>
              ) : null}
              {movementsStatus === 'ready' && movements.length === 0 ? (
                <div className="match-state-box">
                  Nenhuma movimentação registrada ainda.
                </div>
              ) : null}
              {movements.length > 0 ? (
                <ol className="pipeline-timeline">
                  {movements.map((mov) => (
                    <li key={mov.movement_id} className="pipeline-timeline-item">
                      <div className="pipeline-timeline-head">
                        <strong>
                          {mov.from_stage ? STAGE_LABELS[mov.from_stage] : 'Início'} →{' '}
                          {STAGE_LABELS[mov.to_stage]}
                        </strong>
                        <div className="pipeline-timeline-badges">
                          {mov.is_undo ? (
                            <span className="match-tag active">Undo</span>
                          ) : null}
                          {mov.confirmed ? (
                            <span className="match-tag">Confirmado</span>
                          ) : null}
                        </div>
                      </div>
                      <div className="pipeline-timeline-meta">
                        <span>{mov.moved_by}</span>
                        <span>{formatDateTimePt(mov.moved_at)}</span>
                        <span>v{mov.process_version_after}</span>
                      </div>
                      {mov.reason ? (
                        <p className="pipeline-timeline-reason">{mov.reason}</p>
                      ) : null}
                    </li>
                  ))}
                </ol>
              ) : null}
            </div>
          ) : null}

          {/* TAB: Notas */}
          {activeTab === 'notas' ? (
            <div key="notas" className="pipeline-drawer-section" role="tabpanel" aria-label="Notas">
              <form className="pipeline-drawer-form" onSubmit={(event) => void handleAddNote(event)}>
                <h3>Nova nota interna</h3>
                {noteFormError ? (
                  <div className="match-alert warning" role="alert">
                    <strong>{noteFormError.message}</strong>
                    {noteFormError.suggestionPt ? (
                      <p className="pipeline-suggestion-text">
                        {noteFormError.suggestionPt}
                      </p>
                    ) : null}
                  </div>
                ) : null}
                <label className="match-note-field">
                  <span>Conteúdo da nota</span>
                  <textarea
                    rows={3}
                    maxLength={4000}
                    required
                    value={noteBody}
                    onChange={(event) => setNoteBody(event.target.value)}
                    placeholder="Registre observações objetivas sobre o processo…"
                    disabled={noteSubmitting}
                  />
                </label>
                <button
                  type="submit"
                  className="match-primary-btn"
                  disabled={noteSubmitting || !noteBody.trim()}
                >
                  {noteSubmitting ? 'Salvando…' : 'Adicionar nota'}
                </button>
              </form>

              {notesStatus === 'loading' ? (
                <div className="match-state-box">Carregando notas…</div>
              ) : null}
              {notesStatus === 'error' ? (
                <div className="match-alert warning" role="alert">
                  <strong>{notesError ?? 'Erro ao carregar notas.'}</strong>
                  <button
                    type="button"
                    className="match-secondary-btn"
                    onClick={() => void fetchNotes()}
                  >
                    Tentar novamente
                  </button>
                </div>
              ) : null}
              {notesStatus === 'ready' && notes.length === 0 ? (
                <div className="match-state-box">Nenhuma nota cadastrada.</div>
              ) : null}
              {notes.length > 0 ? (
                <div className="pipeline-item-list">
                  {notes.map((note) => (
                    <article key={note.note_id} className="pipeline-item-card">
                      <p className="pipeline-note-body">{note.body}</p>
                      <div className="pipeline-item-footer">
                        <span>
                          {note.created_by} · {formatDateTimePt(note.created_at)}
                        </span>
                        <button
                          type="button"
                          className="match-ghost-btn pipeline-inline-btn"
                          disabled={archivingNoteId === note.note_id}
                          onClick={() => void handleArchiveNote(note.note_id)}
                        >
                          {archivingNoteId === note.note_id ? 'Arquivando…' : 'Arquivar'}
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* TAB: Tarefas */}
          {activeTab === 'tarefas' ? (
            <div key="tarefas" className="pipeline-drawer-section" role="tabpanel" aria-label="Tarefas">
              <form className="pipeline-drawer-form" onSubmit={(event) => void handleCreateTask(event)}>
                <h3>Nova tarefa</h3>
                {taskFormError ? (
                  <div className="match-alert warning" role="alert">
                    <strong>{taskFormError.message}</strong>
                    {taskFormError.suggestionPt ? (
                      <p className="pipeline-suggestion-text">
                        {taskFormError.suggestionPt}
                      </p>
                    ) : null}
                  </div>
                ) : null}
                <label className="match-note-field">
                  <span>Título</span>
                  <input
                    type="text"
                    required
                    maxLength={160}
                    value={taskTitle}
                    onChange={(event) => setTaskTitle(event.target.value)}
                    placeholder="Ex.: Enviar feedback da etapa técnica"
                    disabled={taskSubmitting}
                  />
                </label>
                <label className="match-note-field">
                  <span>Descrição (opcional)</span>
                  <textarea
                    rows={2}
                    maxLength={2000}
                    value={taskDescription}
                    onChange={(event) => setTaskDescription(event.target.value)}
                    disabled={taskSubmitting}
                  />
                </label>
                <div className="match-form-grid">
                  <label className="match-note-field">
                    <span>Responsável</span>
                    <input
                      type="text"
                      maxLength={128}
                      value={taskAssignee}
                      onChange={(event) => setTaskAssignee(event.target.value)}
                      placeholder="Ex.: MR.ROBOT"
                      disabled={taskSubmitting}
                    />
                  </label>
                  <label className="match-note-field">
                    <span>Prioridade</span>
                    <select
                      value={taskPriority}
                      onChange={(event) =>
                        setTaskPriority(event.target.value as TaskPriority)
                      }
                      disabled={taskSubmitting}
                    >
                      {(Object.keys(TASK_PRIORITY_LABELS) as TaskPriority[]).map((p) => (
                        <option key={p} value={p}>
                          {TASK_PRIORITY_LABELS[p]}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <label className="match-note-field">
                  <span>Prazo (opcional)</span>
                  <input
                    type="datetime-local"
                    value={taskDueAt}
                    onChange={(event) => setTaskDueAt(event.target.value)}
                    disabled={taskSubmitting}
                  />
                </label>
                <button
                  type="submit"
                  className="match-primary-btn"
                  disabled={taskSubmitting || !taskTitle.trim()}
                >
                  {taskSubmitting ? 'Criando…' : 'Criar tarefa'}
                </button>
              </form>

              {tasksStatus === 'loading' ? (
                <div className="match-state-box">Carregando tarefas…</div>
              ) : null}
              {tasksStatus === 'error' ? (
                <div className="match-alert warning" role="alert">
                  <strong>{tasksError ?? 'Erro ao carregar tarefas.'}</strong>
                  <button
                    type="button"
                    className="match-secondary-btn"
                    onClick={() => void fetchTasks()}
                  >
                    Tentar novamente
                  </button>
                </div>
              ) : null}
              {tasksStatus === 'ready' && tasks.length === 0 ? (
                <div className="match-state-box">Nenhuma tarefa cadastrada.</div>
              ) : null}
              {tasks.length > 0 ? (
                <div className="pipeline-item-list">
                  {tasks.map((task) => (
                    <article key={task.task_id} className="pipeline-item-card">
                      <div className="pipeline-timeline-head">
                        <strong>{task.title}</strong>
                        <span className={`match-tag ${task.priority === 'high' ? 'active' : ''}`}>
                          {TASK_PRIORITY_LABELS[task.priority]}
                        </span>
                      </div>
                      {task.description ? (
                        <p className="pipeline-note-body">{task.description}</p>
                      ) : null}
                      <div className="pipeline-item-footer">
                        <span>
                          {task.assignee_id ?? 'Sem responsável'} ·{' '}
                          {task.due_at ? formatDateTimePt(task.due_at) : 'Sem prazo'}
                        </span>
                        <select
                          aria-label={`Status da tarefa ${task.title}`}
                          value={task.status}
                          disabled={updatingTaskId === task.task_id}
                          onChange={(event) =>
                            void handleUpdateTaskStatus(
                              task.task_id,
                              event.target.value as TaskStatus,
                            )
                          }
                        >
                          {(Object.keys(TASK_STATUS_LABELS) as TaskStatus[]).map((st) => (
                            <option key={st} value={st}>
                              {TASK_STATUS_LABELS[st]}
                            </option>
                          ))}
                        </select>
                      </div>
                    </article>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* TAB: Entrevistas */}
          {activeTab === 'entrevistas' ? (
            <div key="entrevistas" className="pipeline-drawer-section" role="tabpanel" aria-label="Entrevistas">
              <form
                className="pipeline-drawer-form"
                onSubmit={(event) => void handleCreateInterview(event)}
              >
                <h3>Agendar entrevista</h3>
                {interviewFormError ? (
                  <div className="match-alert warning" role="alert">
                    <strong>{interviewFormError.message}</strong>
                    {interviewFormError.suggestionPt ? (
                      <p className="pipeline-suggestion-text">
                        {interviewFormError.suggestionPt}
                      </p>
                    ) : null}
                  </div>
                ) : null}
                <div className="match-form-grid">
                  <label className="match-note-field">
                    <span>Tipo</span>
                    <select
                      value={interviewType}
                      onChange={(event) =>
                        setInterviewType(event.target.value as InterviewType)
                      }
                      disabled={interviewSubmitting}
                    >
                      {(Object.keys(INTERVIEW_TYPE_LABELS) as InterviewType[]).map((t) => (
                        <option key={t} value={t}>
                          {INTERVIEW_TYPE_LABELS[t]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="match-note-field">
                    <span>Duração (min)</span>
                    <input
                      type="number"
                      min={15}
                      max={480}
                      required
                      value={interviewDuration}
                      onChange={(event) =>
                        setInterviewDuration(Number(event.target.value) || 60)
                      }
                      disabled={interviewSubmitting}
                    />
                  </label>
                </div>
                <label className="match-note-field">
                  <span>Data e horário</span>
                  <input
                    type="datetime-local"
                    required
                    value={interviewScheduledAt}
                    onChange={(event) => setInterviewScheduledAt(event.target.value)}
                    disabled={interviewSubmitting}
                  />
                </label>
                <label className="match-note-field">
                  <span>Entrevistadores (IDs separados por vírgula)</span>
                  <input
                    type="text"
                    value={interviewersInput}
                    onChange={(event) => setInterviewersInput(event.target.value)}
                    placeholder="Ex.: MR.ROBOT, bruno.tech"
                    disabled={interviewSubmitting}
                  />
                </label>
                <label className="match-note-field">
                  <span>Referência da reunião (link https:// ou sala)</span>
                  <input
                    type="text"
                    maxLength={500}
                    value={interviewMeetingRef}
                    onChange={(event) => setInterviewMeetingRef(event.target.value)}
                    placeholder="https://meet.exemplo.com/sala"
                    disabled={interviewSubmitting}
                  />
                </label>
                <label className="match-note-field">
                  <span>Observações (opcional)</span>
                  <textarea
                    rows={2}
                    maxLength={2000}
                    value={interviewNotes}
                    onChange={(event) => setInterviewNotes(event.target.value)}
                    disabled={interviewSubmitting}
                  />
                </label>
                <button
                  type="submit"
                  className="match-primary-btn"
                  disabled={interviewSubmitting || !interviewScheduledAt}
                >
                  {interviewSubmitting ? 'Agendando…' : 'Agendar entrevista'}
                </button>
              </form>

              {interviewsStatus === 'loading' ? (
                <div className="match-state-box">Carregando entrevistas…</div>
              ) : null}
              {interviewsStatus === 'error' ? (
                <div className="match-alert warning" role="alert">
                  <strong>{interviewsError ?? 'Erro ao carregar entrevistas.'}</strong>
                  <button
                    type="button"
                    className="match-secondary-btn"
                    onClick={() => void fetchInterviews()}
                  >
                    Tentar novamente
                  </button>
                </div>
              ) : null}
              {interviewsStatus === 'ready' && interviews.length === 0 ? (
                <div className="match-state-box">Nenhuma entrevista agendada.</div>
              ) : null}
              {interviews.length > 0 ? (
                <div className="pipeline-item-list">
                  {interviews.map((interview) => {
                    const meetingRef = interview.meeting_ref?.trim() ?? '';
                    const isHttpsMeeting = meetingRef.length > 0 && isSafeHttpsUrl(meetingRef);
                    return (
                      <article key={interview.interview_id} className="pipeline-item-card">
                        <div className="pipeline-timeline-head">
                          <strong>
                            {INTERVIEW_TYPE_LABELS[interview.type]} ·{' '}
                            {formatDateTimePt(interview.scheduled_at)}
                          </strong>
                          <span className="match-tag">{interview.duration_minutes} min</span>
                        </div>
                        {interview.interviewer_ids.length > 0 ? (
                          <div className="pipeline-timeline-meta">
                            <span>Entrevistadores: {interview.interviewer_ids.join(', ')}</span>
                          </div>
                        ) : null}
                        {meetingRef ? (
                          <div className="pipeline-meeting-ref">
                            <span>Reunião: </span>
                            {isHttpsMeeting ? (
                              <a
                                href={meetingRef}
                                target="_blank"
                                rel="noopener noreferrer nofollow"
                              >
                                {meetingRef}
                              </a>
                            ) : (
                              <span>{meetingRef}</span>
                            )}
                          </div>
                        ) : null}
                        {interview.notes ? (
                          <p className="pipeline-note-body">{interview.notes}</p>
                        ) : null}
                        <div className="pipeline-item-footer">
                          <span>{INTERVIEW_STATUS_LABELS[interview.status]}</span>
                          <select
                            aria-label={`Status da entrevista ${INTERVIEW_TYPE_LABELS[interview.type]}`}
                            value={interview.status}
                            disabled={updatingInterviewId === interview.interview_id}
                            onChange={(event) =>
                              void handleUpdateInterviewStatus(
                                interview.interview_id,
                                event.target.value as InterviewStatus,
                              )
                            }
                          >
                            {(Object.keys(INTERVIEW_STATUS_LABELS) as InterviewStatus[]).map(
                              (st) => (
                                <option key={st} value={st}>
                                  {INTERVIEW_STATUS_LABELS[st]}
                                </option>
                              ),
                            )}
                          </select>
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
