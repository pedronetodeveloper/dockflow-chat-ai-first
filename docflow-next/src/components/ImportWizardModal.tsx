'use client';

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import {
  ImportBatchClientSchema,
  ImportBatchUploadResultClientSchema,
  ImportCommitResultClientSchema,
  ImportRowsPageClientSchema,
  type ImportBatchClient,
  type ImportCommitResultClient,
  type ImportMappingEntry,
  type ImportPreviewRow,
  type ImportRowAction,
  type ImportTargetField,
  type ImportTransform,
} from '@/lib/imports/schemas';

interface ImportWizardModalProps {
  integrationId: string;
  integrationName: string;
  initialFile?: File | null;
  onClose: () => void;
  onCommitted: () => Promise<void> | void;
}

type WizardStep = 1 | 2 | 3 | 4;
type ActionFilter = 'all' | Exclude<ImportRowAction, 'ignored'>;

interface MappingDraft {
  target_field: ImportTargetField | '';
  transform: ImportTransform;
}

const MAX_CSV_BYTES = 10 * 1024 * 1024;
const PREVIEW_PAGE_LIMIT = 25;
const UNSUPPORTED_SPREADSHEET_EXT_RE = /\.(xlsx|xls|xlsm|xlsb|ods)$/i;

const TARGET_FIELD_OPTIONS: ReadonlyArray<{
  value: ImportTargetField;
  label: string;
  defaultTransform: ImportTransform;
  required?: boolean;
}> = [
  { value: 'external_id', label: 'ID externo (obrigatório)', defaultTransform: 'text', required: true },
  { value: 'display_name', label: 'Nome completo', defaultTransform: 'text' },
  { value: 'role', label: 'Cargo', defaultTransform: 'text' },
  { value: 'seniority', label: 'Senioridade', defaultTransform: 'seniority_enum' },
  { value: 'skills', label: 'Skills', defaultTransform: 'list' },
  { value: 'domains', label: 'Domínios', defaultTransform: 'list' },
  { value: 'summary', label: 'Resumo', defaultTransform: 'text' },
  { value: 'availability', label: 'Disponibilidade', defaultTransform: 'text' },
  { value: 'location', label: 'Localização', defaultTransform: 'text' },
];

const TRANSFORM_OPTIONS: ReadonlyArray<{ value: ImportTransform; label: string }> = [
  { value: 'text', label: 'Texto' },
  { value: 'list', label: 'Lista' },
  { value: 'seniority_enum', label: 'Senioridade' },
];

const ACTION_LABELS: Record<ImportRowAction, string> = {
  create: 'Novo',
  update: 'Atualizado',
  duplicate: 'Duplicado',
  ignored: 'Ignorado',
  invalid: 'Inválido',
  pii_blocked: 'PII bloqueada',
};

const ACTION_FILTERS: ReadonlyArray<{ value: ActionFilter; label: string }> = [
  { value: 'all', label: 'Todos' },
  { value: 'create', label: 'Novos' },
  { value: 'update', label: 'Atualizados' },
  { value: 'duplicate', label: 'Duplicados' },
  { value: 'invalid', label: 'Inválidos' },
  { value: 'pii_blocked', label: 'PII bloqueada' },
];

const STEP_ITEMS: ReadonlyArray<{ step: WizardStep; title: string }> = [
  { step: 1, title: 'Arquivo CSV' },
  { step: 2, title: 'Colunas' },
  { step: 3, title: 'Revisão' },
  { step: 4, title: 'Publicação' },
];

const SENIORITY_LABELS: Record<string, string> = {
  junior: 'Júnior',
  pleno: 'Pleno',
  senior: 'Sênior',
  staff: 'Staff',
};

function defaultTransformForTarget(target: ImportTargetField | ''): ImportTransform {
  if (!target) return 'text';
  return TARGET_FIELD_OPTIONS.find((opt) => opt.value === target)?.defaultTransform ?? 'text';
}

function formatDelimiterLabel(delimiter: string): string {
  if (delimiter === ',') return 'Vírgula (,)';
  if (delimiter === ';') return 'Ponto e vírgula (;)';
  if (delimiter === '\t') return 'Tabulação (TAB)';
  return delimiter;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function extractServerError(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const record = payload as Record<string, unknown>;
  if (typeof record.error === 'string' && record.error.trim().length > 0) {
    return record.error.trim();
  }
  if (typeof record.message === 'string' && record.message.trim().length > 0) {
    return record.message.trim();
  }
  return undefined;
}

function formatHttpError(status: number, serverMessage?: string): string {
  switch (status) {
    case 401:
      return 'Sessão expirada ou não autenticada (401). Faça login novamente.';
    case 403:
      return 'Você não tem permissão para importar talentos nesta integração (403).';
    case 404:
      return serverMessage ?? 'Integração ou lote de importação não encontrado (404).';
    case 409:
      return serverMessage ?? 'O lote expirou ou mudou de estado (409). Recarregue e tente novamente.';
    case 413:
      return serverMessage ?? 'O arquivo excede o limite máximo permitido de 10 MiB (413).';
    case 415:
      return serverMessage ?? 'Formato não suportado (415). Envie somente CSV (.csv). Excel (.xlsx) ainda não está habilitado.';
    case 422:
      return serverMessage ?? 'Não foi possível validar o arquivo ou o mapeamento (422).';
    default:
      return serverMessage ?? `Erro inesperado ao processar a requisição (HTTP ${status}).`;
  }
}

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const json: unknown = await response.json();
    return formatHttpError(response.status, extractServerError(json));
  } catch {
    return formatHttpError(response.status);
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

function buildInitialMappingDrafts(
  headers: readonly string[],
  blockedHeaders: ReadonlyArray<{ header: string; reason: string }>,
  suggested: readonly ImportMappingEntry[],
): Record<string, MappingDraft> {
  const blockedSet = new Set(blockedHeaders.map((item) => item.header));
  const suggestedMap = new Map<string, ImportMappingEntry>();
  for (const entry of suggested) {
    suggestedMap.set(entry.source_field, entry);
  }
  const drafts: Record<string, MappingDraft> = {};
  for (const header of headers) {
    if (blockedSet.has(header)) continue;
    const match = suggestedMap.get(header);
    if (match) {
      drafts[header] = {
        target_field: match.target_field,
        transform: match.transform,
      };
    } else {
      drafts[header] = { target_field: '', transform: 'text' };
    }
  }
  return drafts;
}

export function ImportWizardModal({
  integrationId,
  integrationName,
  initialFile = null,
  onClose,
  onCommitted,
}: ImportWizardModalProps) {
  const titleId = useId();
  const fileInputId = useId();
  const confirmCheckboxId = useId();
  const persistCheckboxId = useId();

  const dialogRef = useRef<HTMLElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const requestAbortRef = useRef<AbortController | null>(null);
  const rowsAbortRef = useRef<AbortController | null>(null);
  const commitInFlightRef = useRef(false);

  const [step, setStep] = useState<WizardStep>(1);
  const [selectedFile, setSelectedFile] = useState<File | null>(initialFile);
  const [isDragging, setIsDragging] = useState(false);

  const [batch, setBatch] = useState<ImportBatchClient | null>(null);
  const [blockedHeaders, setBlockedHeaders] = useState<Array<{ header: string; reason: string }>>([]);
  const [mappingDrafts, setMappingDrafts] = useState<Record<string, MappingDraft>>({});
  const [persistMapping, setPersistMapping] = useState(true);

  const [actionFilter, setActionFilter] = useState<ActionFilter>('all');
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<ImportPreviewRow[]>([]);
  const [rowsTotal, setRowsTotal] = useState(0);
  const [rowsLoading, setRowsLoading] = useState(false);
  const [rowsError, setRowsError] = useState<string | null>(null);

  const [confirmed, setConfirmed] = useState(false);
  const [commitResult, setCommitResult] = useState<ImportCommitResultClient | null>(null);
  const [commitReconciliationMessage, setCommitReconciliationMessage] = useState<string | null>(
    null,
  );
  const [commitReconciliationRequired, setCommitReconciliationRequired] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const basePath = `/api/integrations/${encodeURIComponent(integrationId)}/imports`;

  const abortAllRequests = useCallback(() => {
    requestAbortRef.current?.abort();
    requestAbortRef.current = null;
    rowsAbortRef.current?.abort();
    rowsAbortRef.current = null;
  }, []);

  useEffect(() => {
    dialogRef.current?.focus();
    return () => {
      abortAllRequests();
    };
  }, [abortAllRequests]);

  const handleSafeClose = useCallback(() => {
    if (commitInFlightRef.current) return;
    abortAllRequests();
    onClose();
  }, [abortAllRequests, onClose]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        handleSafeClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const root = dialogRef.current;
      if (!root) return;
      const focusables = Array.from(
        root.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusables.length === 0) {
        event.preventDefault();
        root.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || active === root) {
          event.preventDefault();
          last?.focus();
        }
      } else if (active === last) {
        event.preventDefault();
        first?.focus();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleSafeClose]);

  const blockedHeaderSet = useMemo(
    () => new Set(blockedHeaders.map((entry) => entry.header)),
    [blockedHeaders],
  );

  const mappableHeaders = useMemo(
    () => (batch ? batch.headers.filter((header) => !blockedHeaderSet.has(header)) : []),
    [batch, blockedHeaderSet],
  );

  const mappingValidation = useMemo(() => {
    const targetCounts = new Map<ImportTargetField, string[]>();
    for (const header of mappableHeaders) {
      const target = mappingDrafts[header]?.target_field;
      if (!target) continue;
      const list = targetCounts.get(target) ?? [];
      list.push(header);
      targetCounts.set(target, list);
    }

    const duplicates: Array<{ target: ImportTargetField; headers: string[] }> = [];
    for (const [target, headers] of targetCounts.entries()) {
      if (headers.length > 1) {
        duplicates.push({ target, headers });
      }
    }

    const hasExternalId = targetCounts.has('external_id');
    const missingRequiredFields: string[] = [];
    if (!targetCounts.has('display_name')) missingRequiredFields.push('display_name');
    if (!targetCounts.has('role')) missingRequiredFields.push('role');
    if (!targetCounts.has('seniority')) missingRequiredFields.push('seniority');
    return {
      hasExternalId,
      missingRequiredFields,
      duplicates,
      isValid: hasExternalId && duplicates.length === 0,
    };
  }, [mappableHeaders, mappingDrafts]);

  const fetchPreviewRows = useCallback(
    async (batchId: string, nextAction: ActionFilter, nextPage: number) => {
      rowsAbortRef.current?.abort();
      const controller = new AbortController();
      rowsAbortRef.current = controller;

      setRowsLoading(true);
      setRowsError(null);
      setRows([]);
      setRowsTotal(0);

      try {
        const params = new URLSearchParams({
          page: String(nextPage),
          limit: String(PREVIEW_PAGE_LIMIT),
        });
        if (nextAction !== 'all') {
          params.set('action', nextAction);
        }

        const response = await fetch(
          `${basePath}/${encodeURIComponent(batchId)}/rows?${params.toString()}`,
          { cache: 'no-store', signal: controller.signal },
        );

        if (!response.ok) {
          throw new Error(await readErrorMessage(response));
        }

        const data = ImportRowsPageClientSchema.parse(await response.json());
        if (
          data.integration_id !== integrationId ||
          data.batch_id !== batchId ||
          data.page !== nextPage
        ) {
          throw new Error('A resposta do preview não corresponde ao lote solicitado.');
        }
        if (controller.signal.aborted) return;
        setRows(data.rows);
        setRowsTotal(data.total);
      } catch (err) {
        if (isAbortError(err)) return;
        setRows([]);
        setRowsTotal(0);
        setRowsError(err instanceof Error ? err.message : 'Não foi possível carregar as linhas do preview.');
      } finally {
        if (rowsAbortRef.current === controller) {
          rowsAbortRef.current = null;
          setRowsLoading(false);
        }
      }
    },
    [basePath, integrationId],
  );

  function validateAndSelectFile(file: File | null) {
    setError(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    if (UNSUPPORTED_SPREADSHEET_EXT_RE.test(file.name)) {
      setSelectedFile(null);
      setError('Excel (.xlsx/.xls) ainda não está habilitado. Exporte a planilha como CSV (.csv) e tente novamente.');
      return;
    }
    if (!file.name.toLowerCase().endsWith('.csv') && file.type !== 'text/csv') {
      setSelectedFile(null);
      setError('Formato inválido. Selecione um arquivo CSV (.csv).');
      return;
    }
    if (file.size === 0) {
      setSelectedFile(null);
      setError('O arquivo selecionado está vazio.');
      return;
    }
    if (file.size > MAX_CSV_BYTES) {
      setSelectedFile(null);
      setError(`Arquivo muito grande (${formatBytes(file.size)}). O limite máximo é 10 MiB.`);
      return;
    }
    setSelectedFile(file);
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null;
    validateAndSelectFile(file);
    event.currentTarget.value = '';
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragging(false);
    const file = event.dataTransfer.files?.[0] ?? null;
    validateAndSelectFile(file);
  }

  async function handleUpload() {
    if (!selectedFile || isSubmitting) return;
    setError(null);
    setBatch(null);
    setBlockedHeaders([]);
    setMappingDrafts({});
    setRows([]);
    setRowsTotal(0);
    setCommitResult(null);
    setCommitReconciliationMessage(null);
    setCommitReconciliationRequired(false);

    if (selectedFile.size > MAX_CSV_BYTES) {
      setError(`Arquivo muito grande (${formatBytes(selectedFile.size)}). O limite máximo é 10 MiB.`);
      return;
    }

    requestAbortRef.current?.abort();
    const controller = new AbortController();
    requestAbortRef.current = controller;
    setIsSubmitting(true);

    try {
      const formData = new FormData();
      formData.append('file', selectedFile);

      const response = await fetch(basePath, {
        method: 'POST',
        body: formData,
        cache: 'no-store',
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(await readErrorMessage(response));
      }

      const result = ImportBatchUploadResultClientSchema.parse(await response.json());
      if (result.batch.integration_id !== integrationId) {
        throw new Error('A resposta de upload pertence a outra integração.');
      }
      if (controller.signal.aborted) return;

      const blocked = result.blocked_headers ?? result.batch.blocked_headers ?? [];
      setBatch(result.batch);
      setBlockedHeaders(blocked);
      setMappingDrafts(
        buildInitialMappingDrafts(
          result.batch.headers,
          blocked,
          result.suggested_mappings ?? [],
        ),
      );
      setConfirmed(false);
      setCommitResult(null);
      setStep(2);
    } catch (err) {
      if (isAbortError(err)) return;
      setBatch(null);
      setBlockedHeaders([]);
      setMappingDrafts({});
      setRows([]);
      setRowsTotal(0);
      setCommitResult(null);
      setError(
        err instanceof TypeError
          ? 'Falha de rede ao enviar o arquivo CSV. Verifique sua conexão e tente novamente.'
          : err instanceof Error
            ? err.message
            : 'Não foi possível enviar o arquivo CSV.',
      );
    } finally {
      if (requestAbortRef.current === controller) {
        requestAbortRef.current = null;
        setIsSubmitting(false);
      }
    }
  }

  function handleTargetChange(header: string, value: ImportTargetField | '') {
    setError(null);
    setMappingDrafts((current) => ({
      ...current,
      [header]: {
        target_field: value,
        transform: defaultTransformForTarget(value),
      },
    }));
  }

  function handleTransformChange(header: string, transform: ImportTransform) {
    setError(null);
    setMappingDrafts((current) => ({
      ...current,
      [header]: {
        target_field: current[header]?.target_field ?? '',
        transform,
      },
    }));
  }

  async function handleGeneratePreview() {
    if (!batch || !mappingValidation.isValid || isSubmitting) return;
    setError(null);
    setRows([]);
    setRowsTotal(0);
    setCommitResult(null);
    setCommitReconciliationMessage(null);
    setCommitReconciliationRequired(false);

    const mappings: ImportMappingEntry[] = [];
    for (const header of mappableHeaders) {
      const draft = mappingDrafts[header];
      if (!draft?.target_field) continue;
      mappings.push({
        source_field: header,
        target_field: draft.target_field,
        transform: draft.transform,
        required: draft.target_field === 'external_id',
      });
    }

    requestAbortRef.current?.abort();
    const controller = new AbortController();
    requestAbortRef.current = controller;
    setIsSubmitting(true);

    try {
      const response = await fetch(`${basePath}/${encodeURIComponent(batch.batch_id)}/mapping`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mappings,
          persist_to_integration: persistMapping,
        }),
        cache: 'no-store',
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(await readErrorMessage(response));
      }

      const updatedBatch = ImportBatchClientSchema.parse(await response.json());
      if (
        updatedBatch.integration_id !== integrationId ||
        updatedBatch.batch_id !== batch.batch_id ||
        updatedBatch.status !== 'previewed' ||
        !updatedBatch.preview_hash
      ) {
        throw new Error('A resposta do preview não corresponde ao lote solicitado.');
      }
      if (controller.signal.aborted) return;

      setBatch(updatedBatch);
      setActionFilter('all');
      setPage(1);
      setConfirmed(false);
      setStep(3);
      void fetchPreviewRows(updatedBatch.batch_id, 'all', 1);
    } catch (err) {
      if (isAbortError(err)) return;
      setRows([]);
      setRowsTotal(0);
      setCommitResult(null);
      setBatch((current) =>
        current
          ? {
              ...current,
              preview_hash: null,
              sync_run_id: null,
            }
          : null,
      );
      setError(
        err instanceof TypeError
          ? 'Falha de rede ao gerar o preview. Verifique sua conexão e tente novamente.'
          : err instanceof Error
            ? err.message
            : 'Não foi possível gerar o preview.',
      );
    } finally {
      if (requestAbortRef.current === controller) {
        requestAbortRef.current = null;
        setIsSubmitting(false);
      }
    }
  }

  function handleFilterChange(nextFilter: ActionFilter) {
    if (!batch || nextFilter === actionFilter) return;
    setActionFilter(nextFilter);
    setPage(1);
    void fetchPreviewRows(batch.batch_id, nextFilter, 1);
  }

  function handlePageChange(nextPage: number) {
    if (!batch || nextPage < 1) return;
    setPage(nextPage);
    void fetchPreviewRows(batch.batch_id, actionFilter, nextPage);
  }

  async function handleCancelDraft() {
    if (isSubmitting || commitInFlightRef.current) return;
    if (!batch) {
      handleSafeClose();
      return;
    }

    abortAllRequests();
    const controller = new AbortController();
    requestAbortRef.current = controller;
    setIsSubmitting(true);
    setError(null);

    try {
      const response = await fetch(`${basePath}/${encodeURIComponent(batch.batch_id)}`, {
        method: 'DELETE',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!response.ok && response.status !== 404) {
        throw new Error(await readErrorMessage(response));
      }
      if (response.ok) {
        const cancelled = ImportBatchClientSchema.parse(await response.json());
        if (
          cancelled.integration_id !== integrationId ||
          cancelled.batch_id !== batch.batch_id ||
          cancelled.status !== 'cancelled'
        ) {
          throw new Error('A resposta de cancelamento não corresponde ao lote solicitado.');
        }
      }
      if (!controller.signal.aborted) {
        onClose();
      }
    } catch (err) {
      if (isAbortError(err)) return;
      setError(err instanceof Error ? err.message : 'Não foi possível cancelar o rascunho.');
    } finally {
      if (requestAbortRef.current === controller) {
        requestAbortRef.current = null;
        setIsSubmitting(false);
      }
    }
  }

  async function reconcileUncertainCommit(batchId: string, signal: AbortSignal) {
    setCommitResult(null);
    setConfirmed(false);
    setCommitReconciliationRequired(true);
    setCommitReconciliationMessage('O resultado da publicação é incerto. Consultando o estado do lote…');

    try {
      const response = await fetch(`${basePath}/${encodeURIComponent(batchId)}`, {
        cache: 'no-store',
        signal,
      });
      if (!response.ok) {
        throw new Error(await readErrorMessage(response));
      }
      const reconciled = ImportBatchClientSchema.parse(await response.json());
      if (
        reconciled.integration_id !== integrationId ||
        reconciled.batch_id !== batchId
      ) {
        throw new Error('A reconciliação não corresponde ao lote solicitado.');
      }
      setBatch(reconciled);
      setCommitReconciliationMessage(
        reconciled.status === 'committed'
          ? `Publicação reconciliada como concluída pelo servidor (run ${reconciled.sync_run_id ?? 'indisponível'}). O comprovante original não foi recebido e o lote não será reenviado.`
          : 'O lote não está confirmado como publicado. O envio não será repetido automaticamente; revise o lote antes de qualquer nova operação.',
      );
    } catch (error) {
      if (isAbortError(error)) return;
      setCommitReconciliationMessage(
        'Não foi possível reconciliar o resultado. O envio não será repetido automaticamente; consulte o lote antes de publicar novamente.',
      );
    }
  }

  async function handleCommit() {
    if (
      !batch ||
      !batch.preview_hash ||
      !confirmed ||
      isSubmitting ||
      commitInFlightRef.current ||
      commitResult ||
      commitReconciliationRequired
    ) {
      return;
    }

    commitInFlightRef.current = true;
    requestAbortRef.current?.abort();
    const controller = new AbortController();
    requestAbortRef.current = controller;
    setIsSubmitting(true);
    setError(null);
    setRefreshError(null);
    setCommitResult(null);
    setCommitReconciliationMessage(null);
    setCommitReconciliationRequired(false);
    let response: Response | null = null;

    try {
      response = await fetch(`${basePath}/${encodeURIComponent(batch.batch_id)}/commit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          confirmed: true,
          preview_hash: batch.preview_hash,
        }),
        cache: 'no-store',
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(await readErrorMessage(response));
      }

      const result = ImportCommitResultClientSchema.parse(await response.json());
      if (
        result.batch_id !== batch.batch_id ||
        result.sync_run.integration_id !== integrationId
      ) {
        throw new Error('A resposta de commit não corresponde ao lote solicitado.');
      }
      if (controller.signal.aborted) return;

      setCommitResult(result);
      setBatch((current) =>
        current
          ? {
              ...current,
              status: 'committed',
              summary: result.summary,
              sync_run_id: result.sync_run.run_id,
              committed_at: result.sync_run.finished_at,
            }
          : current,
      );

      try {
        await onCommitted();
      } catch {
        setRefreshError('Publicação concluída, mas não foi possível atualizar a lista automaticamente.');
      }
    } catch (err) {
      if (isAbortError(err)) return;
      setCommitResult(null);
      if (err instanceof TypeError || response?.ok || (response?.status ?? 0) >= 500) {
        await reconcileUncertainCommit(batch.batch_id, controller.signal);
        return;
      }
      setRows([]);
      setRowsTotal(0);
      setConfirmed(false);
      setCommitReconciliationMessage(null);
      setCommitReconciliationRequired(false);
      setBatch((current) =>
        current
          ? {
              ...current,
              preview_hash: null,
              sync_run_id: null,
            }
          : null,
      );
      setError(
        err instanceof Error ? err.message : 'Não foi possível publicar os talentos.',
      );
    } finally {
      commitInFlightRef.current = false;
      if (requestAbortRef.current === controller) {
        requestAbortRef.current = null;
        setIsSubmitting(false);
      }
    }
  }

  const totalPages = Math.max(1, Math.ceil(rowsTotal / PREVIEW_PAGE_LIMIT));
  const summary = batch?.summary;
  const skippedCount = summary
    ? summary.duplicate + summary.ignored + summary.invalid + summary.pii_blocked
    : 0;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={() => handleSafeClose()}
    >
      <section
        ref={dialogRef}
        className="import-wizard-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="talent-modal-head">
          <div className="import-wizard-title-block">
            <h2 id={titleId}>Importar CSV · {integrationName}</h2>
            <span>Integração {integrationId}</span>
          </div>
          <button
            type="button"
            aria-label="Fechar assistente de importação"
            onClick={handleSafeClose}
            disabled={isSubmitting && step === 4 && !commitResult}
          >
            ×
          </button>
        </div>

        <nav className="import-stepper" aria-label="Etapas da importação">
          <ol>
            {STEP_ITEMS.map((item) => {
              const isCurrent = step === item.step;
              const isDone = step > item.step || (item.step === 4 && Boolean(commitResult));
              return (
                <li
                  key={item.step}
                  className={isCurrent ? 'current' : isDone ? 'done' : undefined}
                  aria-current={isCurrent ? 'step' : undefined}
                >
                  <span className="import-step-index" aria-hidden="true">
                    {isDone && !isCurrent ? '✓' : item.step}
                  </span>
                  <span>
                    Etapa {item.step} — {item.title}
                  </span>
                </li>
              );
            })}
          </ol>
        </nav>

        {error ? (
          <div className="job-form-error import-wizard-alert" role="alert">
            {error}
          </div>
        ) : null}

        <div className="import-wizard-body">
          {step === 1 ? (
            <div key="step-1" className="import-step-panel">
              <p className="import-helper-text">
                Somente CSV · máx. 10 MiB · Excel (.xlsx) ainda não habilitado
              </p>

              <div
                className={`import-dropzone ${isDragging ? 'dragging' : ''}`}
                onDragOver={(event) => {
                  event.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDrop}
              >
                <input
                  ref={fileInputRef}
                  id={fileInputId}
                  type="file"
                  accept=".csv,text/csv"
                  className="sr-only"
                  onChange={handleFileChange}
                  disabled={isSubmitting}
                />
                <strong>Arraste um arquivo CSV aqui</strong>
                <span>ou selecione do seu computador</span>
                <button
                  type="button"
                  className="import-secondary-btn"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isSubmitting}
                >
                  Selecionar arquivo CSV
                </button>
                {selectedFile ? (
                  <div className="import-selected-file" role="status" aria-live="polite">
                    <b>{selectedFile.name}</b>
                    <span>{formatBytes(selectedFile.size)}</span>
                  </div>
                ) : null}
              </div>

              <div className="integration-note">
                O arquivo passa por detecção automática de codificação, delimitador, PII e atributos protegidos antes da publicação.
              </div>
            </div>
          ) : null}

          {step === 2 && batch ? (
            <div key="step-2" className="import-step-panel">
              <div className="import-meta-strip">
                <div>
                  <span>Codificação</span>
                  <strong>{batch.encoding}</strong>
                </div>
                <div>
                  <span>Delimitador</span>
                  <strong>{formatDelimiterLabel(batch.delimiter)}</strong>
                </div>
                <div>
                  <span>Linhas detectadas</span>
                  <strong>{batch.total_rows}</strong>
                </div>
              </div>

              {blockedHeaders.length > 0 ? (
                <div className="import-blocked-banner" role="region" aria-label="Colunas bloqueadas por segurança">
                  <strong>Colunas bloqueadas (PII / atributos protegidos — nunca podem ser mapeadas)</strong>
                  <div className="import-blocked-chips">
                    {blockedHeaders.map((entry) => (
                      <span key={entry.header} title={entry.reason}>
                        {entry.header} · {entry.reason}
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="import-mapping-list">
                <div className="import-mapping-head" aria-hidden="true">
                  <span>Coluna do CSV</span>
                  <span>Campo de destino</span>
                  <span>Transformação</span>
                </div>
                {mappableHeaders.length === 0 ? (
                  <div className="state-panel">Nenhuma coluna elegível para mapeamento foi encontrada.</div>
                ) : (
                  mappableHeaders.map((header) => {
                    const draft = mappingDrafts[header] ?? { target_field: '', transform: 'text' };
                    const isDuplicate =
                      draft.target_field !== '' &&
                      mappingValidation.duplicates.some((dup) => dup.target === draft.target_field);
                    return (
                      <div className={`import-mapping-row ${isDuplicate ? 'duplicate' : ''}`} key={header}>
                        <span className="import-source-header" title={header}>
                          {header}
                        </span>
                        <select
                          aria-label={`Campo de destino para ${header}`}
                          value={draft.target_field}
                          onChange={(event) =>
                            handleTargetChange(header, event.target.value as ImportTargetField | '')
                          }
                          disabled={isSubmitting}
                        >
                          <option value="">Ignorar coluna</option>
                          {TARGET_FIELD_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        <select
                          aria-label={`Transformação para ${header}`}
                          value={draft.transform}
                          onChange={(event) =>
                            handleTransformChange(header, event.target.value as ImportTransform)
                          }
                          disabled={isSubmitting || !draft.target_field}
                        >
                          {TRANSFORM_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    );
                  })
                )}
              </div>

              {!mappingValidation.hasExternalId ? (
                <div className="import-inline-warning" role="status">
                  Mapeie uma coluna para <b>ID externo (external_id)</b> para gerar o preview.
                </div>
              ) : null}

              {mappingValidation.missingRequiredFields.length > 0 ? (
                <div className="import-inline-warning" role="status">
                  Campos obrigatórios de talento não mapeados:{' '}
                  <b>{mappingValidation.missingRequiredFields.join(', ')}</b>. Linhas sem esses
                  valores serão marcadas como <b>invalid</b> no preview.
                </div>
              ) : null}

              {mappingValidation.duplicates.length > 0 ? (
                <div className="job-form-error" role="alert">
                  Campos de destino duplicados:{' '}
                  {mappingValidation.duplicates.map((dup) => dup.target).join(', ')}. Cada campo só pode ser usado uma vez.
                </div>
              ) : null}

              <label className="import-checkbox-row" htmlFor={persistCheckboxId}>
                <input
                  id={persistCheckboxId}
                  type="checkbox"
                  checked={persistMapping}
                  onChange={(event) => setPersistMapping(event.target.checked)}
                  disabled={isSubmitting}
                />
                <span>Salvar mapeamento nesta integração</span>
              </label>
            </div>
          ) : null}

          {step === 3 && batch && summary ? (
            <div key="step-3" className="import-step-panel">
              <div className="import-summary-pills" role="status" aria-live="polite">
                <span className="pill total"><b>{summary.total_rows}</b> Total</span>
                <span className="pill create"><b>{summary.create}</b> Novos</span>
                <span className="pill update"><b>{summary.update}</b> Atualizados</span>
                <span className="pill duplicate"><b>{summary.duplicate}</b> Duplicados</span>
                <span className="pill invalid"><b>{summary.invalid}</b> Inválidos</span>
                <span className="pill pii"><b>{summary.pii_blocked}</b> PII bloqueada</span>
              </div>

              <div className="import-filter-bar" role="group" aria-label="Filtrar linhas por ação">
                {ACTION_FILTERS.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    className={actionFilter === item.value ? 'active' : undefined}
                    aria-pressed={actionFilter === item.value}
                    onClick={() => handleFilterChange(item.value)}
                    disabled={rowsLoading}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              {rowsError ? (
                <div className="job-form-error" role="alert">
                  {rowsError}
                </div>
              ) : null}

              <div className="import-preview-table-wrap">
                {rowsLoading ? (
                  <div className="state-panel" role="status" aria-live="polite">
                    Carregando linhas do preview…
                  </div>
                ) : rows.length === 0 ? (
                  <div className="state-panel">
                    Nenhuma linha encontrada para o filtro selecionado.
                  </div>
                ) : (
                  <table className="data-table import-preview-table">
                    <thead>
                      <tr>
                        <th>Status</th>
                        <th>Candidato</th>
                        <th>Validação</th>
                        <th>Ação</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => {
                        const piiBlocked = row.action === 'pii_blocked';
                        const normalized = piiBlocked ? null : row.normalized;
                        const candidateName = normalized?.display_name ?? 'Dados ocultados pelo servidor';
                        const candidateMeta = normalized
                          ? [
                              normalized.role,
                              SENIORITY_LABELS[normalized.seniority] ?? normalized.seniority,
                              normalized.location,
                            ]
                              .filter(Boolean)
                              .join(' · ')
                          : 'Conteúdo protegido por regra de PII';

                        return (
                          <tr
                            key={row.row_number}
                            className={piiBlocked ? 'pii-blocked' : undefined}
                          >
                            <td>
                              <span className={`import-action-badge action-${row.action}`}>
                                {row.action}
                              </span>
                            </td>
                            <td className="import-candidate-cell">
                              <strong>{candidateName}</strong>
                              <span>{candidateMeta}</span>
                            </td>
                            <td className="import-issues-cell">
                              {row.pii_types.length > 0 ? (
                                <span className="import-pii-tag">
                                  {row.pii_types.join(', ')}
                                </span>
                              ) : null}
                              {row.issues.map((issue, idx) => (
                                <span
                                  key={`${row.row_number}-${issue.code}-${idx}`}
                                  className={`import-issue-item ${issue.severity}`}
                                >
                                  {issue.message}
                                </span>
                              ))}
                              {row.pii_types.length === 0 && row.issues.length === 0 ? 'Válido' : null}
                            </td>
                            <td>
                              <span className="import-row-action">{ACTION_LABELS[row.action]}</span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>

              <div className="import-pagination">
                <span>
                  Página {page} de {totalPages} · {rowsTotal} registro(s)
                </span>
                <div>
                  <button
                    type="button"
                    onClick={() => handlePageChange(page - 1)}
                    disabled={page <= 1 || rowsLoading}
                  >
                    Anterior
                  </button>
                  <button
                    type="button"
                    onClick={() => handlePageChange(page + 1)}
                    disabled={page >= totalPages || rowsLoading}
                  >
                    Próxima
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {step === 4 && batch && summary ? (
            <div key="step-4" className="import-step-panel">
              {commitReconciliationMessage ? (
                <div className="import-inline-warning" role="status">
                  {commitReconciliationMessage}
                </div>
              ) : null}

              {commitResult ? (
                <div className="import-receipt" role="status" aria-live="polite">
                  <div className="import-receipt-head">
                    <strong>Importação publicada com sucesso</strong>
                    <span>Run ID: {commitResult.sync_run.run_id}</span>
                  </div>
                  <div className="import-receipt-grid">
                    <div><span>Recebidos</span><strong>{commitResult.sync_run.received}</strong></div>
                    <div><span>Criados</span><strong>{commitResult.sync_run.created}</strong></div>
                    <div><span>Atualizados</span><strong>{commitResult.sync_run.updated}</strong></div>
                    <div><span>Ignorados</span><strong>{commitResult.sync_run.ignored}</strong></div>
                    <div><span>Duplicados</span><strong>{commitResult.sync_run.duplicates}</strong></div>
                    <div><span>Erros</span><strong>{commitResult.sync_run.errors}</strong></div>
                  </div>
                  {refreshError ? (
                    <div className="import-inline-warning" role="status">
                      {refreshError}
                    </div>
                  ) : null}
                </div>
              ) : (
                <>
                  <div className="import-recap-card">
                    <strong>Resumo final antes da publicação</strong>
                    <p>
                      <b>{summary.create}</b> novos e <b>{summary.update}</b> atualizados serão publicados na base de talentos.
                    </p>
                    <p>
                      <b>{skippedCount}</b> registros (duplicados, ignorados, inválidos ou com PII bloqueada) serão ignorados ou registrados como erro, sem publicação de dados pessoais.
                    </p>
                  </div>

                  <div className="import-summary-pills">
                    <span className="pill create"><b>{summary.create}</b> Novos</span>
                    <span className="pill update"><b>{summary.update}</b> Atualizados</span>
                    <span className="pill duplicate"><b>{summary.duplicate}</b> Duplicados</span>
                    <span className="pill invalid"><b>{summary.invalid}</b> Inválidos</span>
                    <span className="pill pii"><b>{summary.pii_blocked}</b> PII bloqueada</span>
                  </div>

                  <label className="import-checkbox-row confirm" htmlFor={confirmCheckboxId}>
                    <input
                      id={confirmCheckboxId}
                      type="checkbox"
                      checked={confirmed}
                      onChange={(event) => setConfirmed(event.target.checked)}
                      disabled={isSubmitting}
                    />
                    <span>Confirmo que revisei o preview e autorizo a publicação destes talentos.</span>
                  </label>
                </>
              )}
            </div>
          ) : null}
        </div>

        <div className="talent-modal-actions import-wizard-footer">
          {step === 1 ? (
            <>
              <button type="button" onClick={handleSafeClose} disabled={isSubmitting}>
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void handleUpload()}
                disabled={!selectedFile || isSubmitting}
              >
                {isSubmitting ? 'Enviando…' : 'Enviar e analisar CSV'}
              </button>
            </>
          ) : null}

          {step === 2 ? (
            <>
              <button type="button" onClick={() => void handleCancelDraft()} disabled={isSubmitting}>
                Cancelar rascunho
              </button>
              <button
                type="button"
                onClick={() => void handleGeneratePreview()}
                disabled={!mappingValidation.isValid || isSubmitting}
              >
                {isSubmitting ? 'Gerando preview…' : 'Gerar preview'}
              </button>
            </>
          ) : null}

          {step === 3 ? (
            <>
              <button type="button" onClick={() => void handleCancelDraft()} disabled={isSubmitting}>
                Cancelar rascunho
              </button>
              <div className="import-footer-group">
                <button
                  type="button"
                  className="import-secondary-btn"
                  onClick={() => {
                    setError(null);
                    setStep(2);
                  }}
                  disabled={isSubmitting}
                >
                  Voltar ao mapeamento
                </button>
                <button
                  type="button"
                  className="import-primary-btn"
                  onClick={() => {
                    setError(null);
                    setConfirmed(false);
                    setStep(4);
                  }}
                  disabled={isSubmitting || !batch?.preview_hash}
                >
                  Avançar para confirmação
                </button>
              </div>
            </>
          ) : null}

          {step === 4 ? (
            commitResult ? (
              <button type="button" className="import-primary-btn" onClick={handleSafeClose}>
                Concluir
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setStep(3);
                  }}
                  disabled={isSubmitting}
                >
                  Voltar à revisão
                </button>
                <button
                  type="button"
                  onClick={() => void handleCommit()}
                  disabled={
                    !confirmed ||
                    isSubmitting ||
                    !batch?.preview_hash ||
                    commitReconciliationRequired
                  }
                >
                  {isSubmitting ? 'Publicando…' : 'Publicar talentos'}
                </button>
              </>
            )
          ) : null}
        </div>
      </section>
    </div>
  );
}
