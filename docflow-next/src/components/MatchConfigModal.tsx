'use client';

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import type {
  MatchConfidenceLevel,
  MatchFactorKey,
  MatchPresetPublic,
  MatchPreviewDiff,
  MatchPreviewSummary,
  MatchWeights,
} from '@/lib/matching/schemas';

export interface MatchConfigModalJobOption {
  job_id: string;
  title: string;
  status: 'aberta' | 'pausada' | 'fechada';
}

interface MatchConfigModalProps {
  jobId: string;
  jobTitle: string;
  availableJobs: MatchConfigModalJobOption[];
  onClose: () => void;
  onSaved: (jobId: string) => Promise<void> | void;
}

type ModalTab = 'pesos' | 'presets' | 'preview' | 'historico' | 'lote';

interface RecommendedTemplate {
  slug: string;
  name: string;
  description: string;
  weights: MatchWeights;
}

interface ConfigHistoryItem {
  config_id: string;
  job_id: string;
  version: number;
  weights: MatchWeights;
  is_active: boolean;
  created_by: string;
  created_at: string;
  source: 'baseline' | 'manual' | 'preset' | 'batch';
  preset_id: string | null;
  preset_version: number | null;
  note: string | null;
}

interface BatchJobPreview {
  job_id: string;
  title: string;
  current_config_version: number;
  base_ranking_version: number;
  preview_hash: string;
  summary: MatchPreviewSummary;
}

interface BatchPreviewResult {
  preset_id: string;
  preset_version: number;
  weights: MatchWeights;
  algorithm_version: string;
  preview_hash: string;
  job_ids: string[];
  jobs: BatchJobPreview[];
}

interface BatchApplyResult {
  batch_id: string;
  preset_id: string;
  preset_version: number;
  preview_hash: string;
  applied_count: number;
  results: Array<{
    job_id: string;
    config_id: string;
    config_version: number;
    ranking_id: string;
    ranking_version: number;
    talent_count: number;
  }>;
}

interface ParsedApiError {
  status: number;
  message: string;
  suggestion?: string;
  code?: string;
}

const DEFAULT_WEIGHTS: MatchWeights = {
  technical_skills: 40,
  related_experience: 25,
  seniority: 15,
  location_availability: 10,
  job_context: 10,
};

const FACTOR_META: ReadonlyArray<{
  key: MatchFactorKey;
  label: string;
  color: string;
}> = [
  { key: 'technical_skills', label: 'Skills técnicas', color: '#2563eb' },
  { key: 'related_experience', label: 'Experiência relacionada', color: '#059669' },
  { key: 'seniority', label: 'Senioridade', color: '#0284c7' },
  { key: 'location_availability', label: 'Localização & disponibilidade', color: '#475569' },
  { key: 'job_context', label: 'Contexto da vaga', color: '#334155' },
];

const SOURCE_LABELS: Record<ConfigHistoryItem['source'], string> = {
  baseline: 'Baseline',
  manual: 'Manual',
  preset: 'Preset',
  batch: 'Lote',
};

const CONFIDENCE_LABELS: Record<MatchConfidenceLevel, string> = {
  high: 'Alta',
  medium: 'Média',
  low: 'Baixa',
};

function sumWeights(weights: MatchWeights): number {
  return (
    weights.technical_skills +
    weights.related_experience +
    weights.seniority +
    weights.location_availability +
    weights.job_context
  );
}

function clampWeight(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function formatDatePt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

function formatRankDelta(delta: number | null): string {
  if (delta === null) return 'novo';
  if (delta > 0) return `+${delta} ▲`;
  if (delta < 0) return `${delta} ▼`;
  return '=';
}

function formatScoreDelta(delta: number | null): string {
  if (delta === null) return '—';
  if (delta > 0) return `+${delta}`;
  return String(delta);
}

async function parseApiError(response: Response, fallback: string): Promise<ParsedApiError> {
  try {
    const body = (await response.json()) as Record<string, unknown>;
    const message =
      typeof body.error === 'string' && body.error.trim().length > 0
        ? body.error.trim()
        : fallback;
    const suggestion =
      typeof body.suggestion_pt === 'string' && body.suggestion_pt.trim().length > 0
        ? body.suggestion_pt.trim()
        : undefined;
    const code = typeof body.code === 'string' ? body.code : undefined;
    return { status: response.status, message, suggestion, code };
  } catch {
    return { status: response.status, message: fallback };
  }
}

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

export function MatchConfigModal({
  jobId,
  jobTitle,
  availableJobs,
  onClose,
  onSaved,
}: MatchConfigModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const activeControllersRef = useRef<Set<AbortController>>(new Set());

  const [tab, setTab] = useState<ModalTab>('pesos');

  // Config & weights state
  const [weights, setWeights] = useState<MatchWeights>(DEFAULT_WEIGHTS);
  const [loadedVersion, setLoadedVersion] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [recalculateOnSave, setRecalculateOnSave] = useState(true);
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [savingConfig, setSavingConfig] = useState(false);
  const [configError, setConfigError] = useState<ParsedApiError | null>(null);
  const [configSuccess, setConfigSuccess] = useState<string | null>(null);
  const [appliedPresetId, setAppliedPresetId] = useState<string | null>(null);

  // Presets state
  const [presets, setPresets] = useState<MatchPresetPublic[]>([]);
  const [recommendedTemplates, setRecommendedTemplates] = useState<RecommendedTemplate[]>([]);
  const [loadingPresets, setLoadingPresets] = useState(true);
  const [presetsError, setPresetsError] = useState<ParsedApiError | null>(null);
  const [presetsSuccess, setPresetsSuccess] = useState<string | null>(null);
  const [newPresetName, setNewPresetName] = useState('');
  const [newPresetDescription, setNewPresetDescription] = useState('');
  const [creatingPreset, setCreatingPreset] = useState(false);
  const [archivingPresetId, setArchivingPresetId] = useState<string | null>(null);

  // Preview state
  const [preview, setPreview] = useState<MatchPreviewDiff | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<ParsedApiError | null>(null);

  // History state
  const [historyItems, setHistoryItems] = useState<ConfigHistoryItem[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historyError, setHistoryError] = useState<ParsedApiError | null>(null);
  const [historyLoaded, setHistoryLoaded] = useState(false);

  // Batch state
  const [batchPresetId, setBatchPresetId] = useState('');
  const [batchJobIds, setBatchJobIds] = useState<string[]>(() => {
    const initial = availableJobs.find((j) => j.job_id === jobId && j.status !== 'fechada');
    return initial ? [initial.job_id] : [];
  });
  const [batchPreview, setBatchPreview] = useState<BatchPreviewResult | null>(null);
  const [batchConfirmed, setBatchConfirmed] = useState(false);
  const [loadingBatchPreview, setLoadingBatchPreview] = useState(false);
  const [submittingBatch, setSubmittingBatch] = useState(false);
  const [batchError, setBatchError] = useState<ParsedApiError | null>(null);
  const [batchReceipt, setBatchReceipt] = useState<BatchApplyResult | null>(null);

  const totalWeight = useMemo(() => sumWeights(weights), [weights]);
  const isSumValid = totalWeight === 100;

  const trackController = useCallback((controller: AbortController) => {
    activeControllersRef.current.add(controller);
    return () => {
      activeControllersRef.current.delete(controller);
    };
  }, []);

  useEffect(() => {
    const controllers = activeControllersRef.current;
    return () => {
      for (const controller of controllers) {
        controller.abort();
      }
      controllers.clear();
    };
  }, []);

  // Accessible focus management, focus trap, Escape handling
  useEffect(() => {
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    if (dialog) {
      const focusables = getFocusableElements(dialog);
      focusables[0]?.focus();
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const focusables = getFocusableElements(dialogRef.current);
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey) {
        if (document.activeElement === first || !dialogRef.current.contains(document.activeElement)) {
          event.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last || !dialogRef.current.contains(document.activeElement)) {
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

  const loadConfig = useCallback(async () => {
    const controller = new AbortController();
    const untrack = trackController(controller);
    setLoadingConfig(true);
    setConfigError(null);
    try {
      const response = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/match-config`, {
        signal: controller.signal,
      });
      if (!response.ok) {
        setConfigError(await parseApiError(response, 'Não foi possível carregar os parâmetros de match.'));
        return;
      }
      const data = (await response.json()) as MatchWeights & { version: number };
      setWeights({
        technical_skills: data.technical_skills,
        related_experience: data.related_experience,
        seniority: data.seniority,
        location_availability: data.location_availability,
        job_context: data.job_context,
      });
      setLoadedVersion(typeof data.version === 'number' ? data.version : 1);
      setAppliedPresetId(null);
      setPreview(null);
    } catch (error) {
      if (!isAbortError(error)) {
        setConfigError({ status: 0, message: 'Erro de rede ao carregar parâmetros da vaga.' });
      }
    } finally {
      untrack();
      if (!controller.signal.aborted) {
        setLoadingConfig(false);
      }
    }
  }, [jobId, trackController]);

  const loadPresets = useCallback(async () => {
    const controller = new AbortController();
    const untrack = trackController(controller);
    setLoadingPresets(true);
    setPresetsError(null);
    try {
      const response = await fetch('/api/match-presets', { signal: controller.signal });
      if (!response.ok) {
        setPresetsError(await parseApiError(response, 'Não foi possível carregar os presets.'));
        return;
      }
      const data = (await response.json()) as {
        presets: MatchPresetPublic[];
        recommended_templates: RecommendedTemplate[];
      };
      const loadedPresets = Array.isArray(data.presets) ? data.presets : [];
      setPresets(loadedPresets);
      setRecommendedTemplates(Array.isArray(data.recommended_templates) ? data.recommended_templates : []);
      setBatchPresetId((current) => {
        if (current && loadedPresets.some((p) => p.preset_id === current)) return current;
        return loadedPresets[0]?.preset_id ?? '';
      });
    } catch (error) {
      if (!isAbortError(error)) {
        setPresetsError({ status: 0, message: 'Erro de rede ao carregar presets.' });
      }
    } finally {
      untrack();
      if (!controller.signal.aborted) {
        setLoadingPresets(false);
      }
    }
  }, [trackController]);

  const loadHistory = useCallback(async () => {
    const controller = new AbortController();
    const untrack = trackController(controller);
    setLoadingHistory(true);
    setHistoryError(null);
    try {
      const response = await fetch(
        `/api/jobs/${encodeURIComponent(jobId)}/match-config/history?limit=50`,
        { signal: controller.signal },
      );
      if (!response.ok) {
        setHistoryError(await parseApiError(response, 'Não foi possível carregar o histórico.'));
        return;
      }
      const data = (await response.json()) as { configs: ConfigHistoryItem[] };
      setHistoryItems(Array.isArray(data.configs) ? data.configs : []);
      setHistoryLoaded(true);
    } catch (error) {
      if (!isAbortError(error)) {
        setHistoryError({ status: 0, message: 'Erro de rede ao carregar o histórico.' });
      }
    } finally {
      untrack();
      if (!controller.signal.aborted) {
        setLoadingHistory(false);
      }
    }
  }, [jobId, trackController]);

  useEffect(() => {
    void loadConfig();
    void loadPresets();
  }, [loadConfig, loadPresets]);

  useEffect(() => {
    if (tab === 'historico' && !historyLoaded && !loadingHistory) {
      void loadHistory();
    }
  }, [tab, historyLoaded, loadingHistory, loadHistory]);

  function updateWeight(key: MatchFactorKey, rawValue: number) {
    const nextValue = clampWeight(rawValue);
    setWeights((current) => ({ ...current, [key]: nextValue }));
    setAppliedPresetId(null);
    setPreview(null);
    setConfigError(null);
    setConfigSuccess(null);
  }

  function applyWeightsToSliders(next: MatchWeights, presetId: string | null = null) {
    setWeights({ ...next });
    setAppliedPresetId(presetId);
    setPreview(null);
    setConfigError(null);
    setConfigSuccess(null);
    setTab('pesos');
  }

  async function handleGeneratePreview() {
    if (!isSumValid || loadingPreview) return;
    const controller = new AbortController();
    const untrack = trackController(controller);
    setLoadingPreview(true);
    setPreviewError(null);
    setConfigError(null);
    try {
      const payload: { weights: MatchWeights; preset_id?: string } = { weights };
      if (appliedPresetId) payload.preset_id = appliedPresetId;
      const response = await fetch(
        `/api/jobs/${encodeURIComponent(jobId)}/match-config/preview`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: controller.signal,
        },
      );
      if (!response.ok) {
        const parsed = await parseApiError(response, 'Não foi possível gerar o preview.');
        setPreviewError(parsed);
        setConfigError(parsed);
        return;
      }
      const data = (await response.json()) as MatchPreviewDiff;
      setPreview(data);
      setTab('preview');
    } catch (error) {
      if (!isAbortError(error)) {
        const netErr = { status: 0, message: 'Erro de rede ao gerar preview.' };
        setPreviewError(netErr);
        setConfigError(netErr);
      }
    } finally {
      untrack();
      if (!controller.signal.aborted) {
        setLoadingPreview(false);
      }
    }
  }

  async function saveWeights(options: {
    targetWeights: MatchWeights;
    recalculate: boolean;
    previewHash?: string;
    sourcePresetId?: string | null;
  }) {
    if (savingConfig) return;
    const controller = new AbortController();
    const untrack = trackController(controller);
    setSavingConfig(true);
    setConfigError(null);
    setPreviewError(null);
    setConfigSuccess(null);
    try {
      const payload: Record<string, unknown> = {
        ...options.targetWeights,
        recalculate: options.recalculate,
      };
      if (loadedVersion !== null) payload.expected_version = loadedVersion;
      if (note.trim().length > 0) payload.note = note.trim();
      if (options.previewHash) payload.preview_hash = options.previewHash;
      if (options.sourcePresetId) {
        payload.preset_id = options.sourcePresetId;
        payload.source = 'preset';
      }

      const response = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/match-config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!response.ok) {
        const parsed = await parseApiError(response, 'Não foi possível salvar a nova versão.');
        setConfigError(parsed);
        if (options.previewHash) setPreviewError(parsed);
        return;
      }

      const saved = (await response.json()) as MatchWeights & {
        version: number;
        ranking_version?: number;
      };
      setLoadedVersion(saved.version);
      setWeights({
        technical_skills: saved.technical_skills,
        related_experience: saved.related_experience,
        seniority: saved.seniority,
        location_availability: saved.location_availability,
        job_context: saved.job_context,
      });
      setPreview(null);
      setHistoryLoaded(false);
      setNote('');
      setConfigSuccess(
        saved.ranking_version
          ? `Configuração v${saved.version} salva e ranking v${saved.ranking_version} recalculado.`
          : `Configuração v${saved.version} salva com sucesso.`,
      );
      setTab('pesos');
      await onSaved(jobId);
    } catch (error) {
      if (!isAbortError(error)) {
        const netErr = { status: 0, message: 'Erro de rede ao salvar configuração.' };
        setConfigError(netErr);
        if (options.previewHash) setPreviewError(netErr);
      }
    } finally {
      untrack();
      if (!controller.signal.aborted) {
        setSavingConfig(false);
      }
    }
  }

  async function handleCreatePreset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isSumValid || creatingPreset || !newPresetName.trim()) return;
    const controller = new AbortController();
    const untrack = trackController(controller);
    setCreatingPreset(true);
    setPresetsError(null);
    setPresetsSuccess(null);
    try {
      const response = await fetch('/api/match-presets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newPresetName.trim(),
          description: newPresetDescription.trim(),
          weights,
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        setPresetsError(await parseApiError(response, 'Não foi possível criar o preset.'));
        return;
      }
      const created = (await response.json()) as MatchPresetPublic;
      setNewPresetName('');
      setNewPresetDescription('');
      setPresetsSuccess(`Preset "${created.name}" salvo.`);
      await loadPresets();
      setBatchPresetId(created.preset_id);
    } catch (error) {
      if (!isAbortError(error)) {
        setPresetsError({ status: 0, message: 'Erro de rede ao salvar preset.' });
      }
    } finally {
      untrack();
      if (!controller.signal.aborted) {
        setCreatingPreset(false);
      }
    }
  }

  async function handleArchivePreset(preset: MatchPresetPublic) {
    if (archivingPresetId) return;
    const controller = new AbortController();
    const untrack = trackController(controller);
    setArchivingPresetId(preset.preset_id);
    setPresetsError(null);
    setPresetsSuccess(null);
    try {
      const response = await fetch(
        `/api/match-presets/${encodeURIComponent(preset.preset_id)}`,
        { method: 'DELETE', signal: controller.signal },
      );
      if (!response.ok) {
        setPresetsError(await parseApiError(response, 'Não foi possível arquivar o preset.'));
        return;
      }
      setPresetsSuccess(`Preset "${preset.name}" arquivado.`);
      setBatchPreview(null);
      setBatchConfirmed(false);
      await loadPresets();
    } catch (error) {
      if (!isAbortError(error)) {
        setPresetsError({ status: 0, message: 'Erro de rede ao arquivar preset.' });
      }
    } finally {
      untrack();
      if (!controller.signal.aborted) {
        setArchivingPresetId(null);
      }
    }
  }

  function toggleBatchJob(targetJobId: string) {
    setBatchJobIds((current) =>
      current.includes(targetJobId)
        ? current.filter((id) => id !== targetJobId)
        : [...current, targetJobId],
    );
    setBatchPreview(null);
    setBatchConfirmed(false);
    setBatchReceipt(null);
    setBatchError(null);
  }

  async function handleGenerateBatchPreview() {
    if (!batchPresetId || batchJobIds.length === 0 || loadingBatchPreview) return;
    const controller = new AbortController();
    const untrack = trackController(controller);
    setLoadingBatchPreview(true);
    setBatchError(null);
    setBatchReceipt(null);
    setBatchConfirmed(false);
    try {
      const response = await fetch(
        `/api/match-presets/${encodeURIComponent(batchPresetId)}/preview-batch`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ job_ids: batchJobIds }),
          signal: controller.signal,
        },
      );
      if (!response.ok) {
        setBatchError(await parseApiError(response, 'Não foi possível gerar o preview do lote.'));
        return;
      }
      const data = (await response.json()) as BatchPreviewResult;
      setBatchPreview(data);
    } catch (error) {
      if (!isAbortError(error)) {
        setBatchError({ status: 0, message: 'Erro de rede ao gerar preview do lote.' });
      }
    } finally {
      untrack();
      if (!controller.signal.aborted) {
        setLoadingBatchPreview(false);
      }
    }
  }

  async function handleApplyBatch() {
    if (!batchPreview || !batchConfirmed || submittingBatch) return;
    const controller = new AbortController();
    const untrack = trackController(controller);
    setSubmittingBatch(true);
    setBatchError(null);
    try {
      const response = await fetch(
        `/api/match-presets/${encodeURIComponent(batchPreview.preset_id)}/apply-batch`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            job_ids: batchPreview.job_ids,
            confirmed: true,
            preview_hash: batchPreview.preview_hash,
          }),
          signal: controller.signal,
        },
      );
      if (!response.ok) {
        setBatchError(await parseApiError(response, 'Não foi possível aplicar o preset em lote. Nenhuma vaga foi alterada.'));
        return;
      }
      const result = (await response.json()) as BatchApplyResult;
      setBatchReceipt(result);
      setBatchPreview(null);
      setBatchConfirmed(false);
      setHistoryLoaded(false);
      if (result.results.some((r) => r.job_id === jobId)) {
        await loadConfig();
      }
      await onSaved(jobId);
    } catch (error) {
      if (!isAbortError(error)) {
        setBatchError({ status: 0, message: 'Erro de rede ao aplicar lote.' });
      }
    } finally {
      untrack();
      if (!controller.signal.aborted) {
        setSubmittingBatch(false);
      }
    }
  }

  const sumStatusText = isSumValid
    ? '100% válido'
    : totalWeight < 100
      ? `Faltam ${100 - totalWeight} pontos`
      : `Excede em ${totalWeight - 100} pontos`;

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        ref={dialogRef}
        className="match-config-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="talent-modal-head">
          <div className="match-config-title-block">
            <h2 id={titleId}>Score de Match Explicável</h2>
            <span>
              {jobId} · {jobTitle}
              {loadedVersion !== null ? ` · versão ativa v${loadedVersion}` : ''}
            </span>
          </div>
          <button type="button" aria-label="Fechar" onClick={onClose}>
            ×
          </button>
        </div>

        <div className="match-modal-tabs" role="tablist" aria-label="Configurações de match">
          {(
            [
              ['pesos', 'Pesos'],
              ['presets', 'Presets'],
              ['preview', 'Preview'],
              ['historico', 'Histórico'],
              ['lote', 'Lote'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              className={tab === key ? 'active' : ''}
              onClick={() => setTab(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="match-modal-body">
          {tab === 'pesos' ? (
            <div key="pesos" role="tabpanel" aria-label="Pesos" className="match-tab-panel">
              {loadingConfig ? (
                <div className="match-state-box">Carregando configuração ativa…</div>
              ) : (
                <>
                  <p className="match-helper-text">
                    Ajuste a importância de cada fator. A soma precisa ser exatamente 100 pontos.
                  </p>

                  {configError ? (
                    <div
                      className={`match-alert ${configError.status === 409 ? 'conflict' : 'warning'}`}
                      role="alert"
                    >
                      <strong>{configError.message}</strong>
                      {configError.suggestion ? <span>{configError.suggestion}</span> : null}
                      {configError.status === 409 ? (
                        <button
                          type="button"
                          className="match-secondary-btn"
                          onClick={() => void loadConfig()}
                        >
                          Recarregar configuração
                        </button>
                      ) : null}
                    </div>
                  ) : null}

                  {configSuccess ? (
                    <div className="match-alert success" role="status">
                      <strong>{configSuccess}</strong>
                    </div>
                  ) : null}

                  <div className="match-weights-list">
                    {FACTOR_META.map((factor) => {
                      const value = weights[factor.key];
                      const numberId = `${titleId}-${factor.key}-num`;
                      const rangeId = `${titleId}-${factor.key}-range`;
                      return (
                        <div className="match-weight-row" key={factor.key}>
                          <div className="match-weight-head">
                            <label htmlFor={rangeId}>{factor.label}</label>
                            <div className="match-weight-input-wrap">
                              <input
                                id={numberId}
                                type="number"
                                min={0}
                                max={100}
                                step={1}
                                value={value}
                                aria-label={`${factor.label} (valor numérico)`}
                                onChange={(event) =>
                                  updateWeight(factor.key, Number(event.target.value))
                                }
                              />
                              <span>%</span>
                            </div>
                          </div>
                          <div className="match-weight-bar-track" aria-hidden="true">
                            <div
                              className="match-weight-bar-fill"
                              style={{ width: `${value}%`, backgroundColor: factor.color }}
                            />
                          </div>
                          <input
                            id={rangeId}
                            className="match-weight-slider"
                            type="range"
                            min={0}
                            max={100}
                            step={1}
                            value={value}
                            style={{ accentColor: factor.color }}
                            onChange={(event) =>
                              updateWeight(factor.key, Number(event.target.value))
                            }
                          />
                        </div>
                      );
                    })}
                  </div>

                  <div className={`match-sum-pill ${isSumValid ? 'valid' : 'pending'}`} role="status">
                    <span>Soma atual: {totalWeight}%</span>
                    <strong>{sumStatusText}</strong>
                  </div>

                  <label className="match-note-field">
                    <span>Justificativa da alteração (opcional, até 400 caracteres)</span>
                    <textarea
                      maxLength={400}
                      rows={2}
                      value={note}
                      placeholder="Ex.: Priorização de experiência prática em sistemas distribuídos para esta rodada."
                      onChange={(event) => setNote(event.target.value)}
                    />
                  </label>

                  <label className="match-checkbox-row">
                    <input
                      type="checkbox"
                      checked={recalculateOnSave}
                      onChange={(event) => setRecalculateOnSave(event.target.checked)}
                    />
                    <span>Recalcular ranking ao salvar</span>
                  </label>

                  <div className="match-modal-actions">
                    <button
                      type="button"
                      className="match-ghost-btn"
                      onClick={() => applyWeightsToSliders(DEFAULT_WEIGHTS, null)}
                    >
                      Restaurar padrão
                    </button>
                    <div className="match-modal-actions-group">
                      <button
                        type="button"
                        className="match-secondary-btn"
                        disabled={!isSumValid || loadingPreview || savingConfig}
                        onClick={() => void handleGeneratePreview()}
                      >
                        {loadingPreview ? 'Gerando…' : 'Gerar preview'}
                      </button>
                      <button
                        type="button"
                        className="match-primary-btn"
                        disabled={!isSumValid || savingConfig || loadingConfig}
                        onClick={() =>
                          void saveWeights({
                            targetWeights: weights,
                            recalculate: recalculateOnSave,
                            sourcePresetId: appliedPresetId,
                          })
                        }
                      >
                        {savingConfig ? 'Salvando…' : 'Salvar nova versão'}
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          ) : null}

          {tab === 'presets' ? (
            <div key="presets" role="tabpanel" aria-label="Presets" className="match-tab-panel">
              {presetsError ? (
                <div className="match-alert warning" role="alert">
                  <strong>{presetsError.message}</strong>
                  {presetsError.suggestion ? <span>{presetsError.suggestion}</span> : null}
                </div>
              ) : null}
              {presetsSuccess ? (
                <div className="match-alert success" role="status">
                  <strong>{presetsSuccess}</strong>
                </div>
              ) : null}

              <section className="match-subsection">
                <h3>Modelos recomendados</h3>
                {loadingPresets ? (
                  <div className="match-state-box">Carregando modelos…</div>
                ) : (
                  <div className="match-preset-grid">
                    {recommendedTemplates.map((template) => (
                      <article className="match-preset-card" key={template.slug}>
                        <div className="match-preset-card-head">
                          <strong>{template.name}</strong>
                          <span className="match-tag">Template</span>
                        </div>
                        <p>{template.description}</p>
                        <div className="match-preset-weights">
                          {FACTOR_META.map((factor) => (
                            <span key={factor.key}>
                              {factor.label.split(' ')[0]}: {template.weights[factor.key]}%
                            </span>
                          ))}
                        </div>
                        <div className="match-preset-actions">
                          <button
                            type="button"
                            className="match-secondary-btn"
                            onClick={() => applyWeightsToSliders(template.weights, null)}
                          >
                            Aplicar nos sliders
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </section>

              <section className="match-subsection">
                <h3>Presets da empresa</h3>
                {loadingPresets ? (
                  <div className="match-state-box">Carregando presets salvos…</div>
                ) : presets.length === 0 ? (
                  <div className="match-state-box">
                    Nenhum preset salvo ainda. Salve os pesos atuais abaixo para reutilizar em outras vagas.
                  </div>
                ) : (
                  <div className="match-preset-grid">
                    {presets.map((preset) => (
                      <article className="match-preset-card" key={preset.preset_id}>
                        <div className="match-preset-card-head">
                          <strong>{preset.name}</strong>
                          <span className="match-tag">v{preset.version}</span>
                        </div>
                        {preset.description ? <p>{preset.description}</p> : null}
                        <div className="match-preset-weights">
                          {FACTOR_META.map((factor) => (
                            <span key={factor.key}>
                              {factor.label.split(' ')[0]}: {preset.weights[factor.key]}%
                            </span>
                          ))}
                        </div>
                        <div className="match-preset-actions">
                          <button
                            type="button"
                            className="match-secondary-btn"
                            onClick={() => applyWeightsToSliders(preset.weights, preset.preset_id)}
                          >
                            Carregar
                          </button>
                          <button
                            type="button"
                            className="match-ghost-btn"
                            disabled={archivingPresetId === preset.preset_id}
                            onClick={() => void handleArchivePreset(preset)}
                          >
                            {archivingPresetId === preset.preset_id ? 'Arquivando…' : 'Arquivar'}
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </section>

              <form className="match-subsection match-preset-form" onSubmit={(event) => void handleCreatePreset(event)}>
                <h3>Salvar pesos atuais como preset</h3>
                <p className="match-helper-text">
                  Pesos atuais: {totalWeight}% ({sumStatusText}).
                </p>
                <div className="match-form-grid">
                  <label>
                    <span>Nome do preset</span>
                    <input
                      type="text"
                      required
                      minLength={2}
                      maxLength={80}
                      value={newPresetName}
                      placeholder="Ex.: Engenharia Backend Pleno"
                      onChange={(event) => setNewPresetName(event.target.value)}
                    />
                  </label>
                  <label>
                    <span>Descrição (opcional)</span>
                    <input
                      type="text"
                      maxLength={300}
                      value={newPresetDescription}
                      placeholder="Quando utilizar este preset"
                      onChange={(event) => setNewPresetDescription(event.target.value)}
                    />
                  </label>
                </div>
                <div className="match-modal-actions">
                  <button
                    type="submit"
                    className="match-primary-btn"
                    disabled={!isSumValid || creatingPreset || newPresetName.trim().length < 2}
                  >
                    {creatingPreset ? 'Salvando preset…' : 'Salvar pesos atuais como preset'}
                  </button>
                </div>
              </form>
            </div>
          ) : null}

          {tab === 'preview' ? (
            <div key="preview" role="tabpanel" aria-label="Preview" className="match-tab-panel">
              {previewError ? (
                <div
                  className={`match-alert ${previewError.status === 409 ? 'conflict' : 'warning'}`}
                  role="alert"
                >
                  <strong>{previewError.message}</strong>
                  {previewError.suggestion ? <span>{previewError.suggestion}</span> : null}
                  {previewError.status === 409 ? (
                    <button
                      type="button"
                      className="match-secondary-btn"
                      onClick={() => void handleGeneratePreview()}
                    >
                      Gerar novo preview
                    </button>
                  ) : null}
                </div>
              ) : null}

              {loadingPreview ? (
                <div className="match-state-box">Calculando impacto sem alterar dados…</div>
              ) : !preview ? (
                <div className="match-state-box">
                  <p>Nenhum preview gerado ainda para os pesos atuais.</p>
                  <button
                    type="button"
                    className="match-secondary-btn"
                    disabled={!isSumValid}
                    onClick={() => void handleGeneratePreview()}
                  >
                    Gerar preview
                  </button>
                </div>
              ) : (
                <>
                  <div className="match-summary-pills">
                    <span className="match-pill up">
                      Subiram <b>{preview.summary.moved_up}</b>
                    </span>
                    <span className="match-pill down">
                      Desceram <b>{preview.summary.moved_down}</b>
                    </span>
                    <span className="match-pill neutral">
                      Estáveis <b>{preview.summary.unchanged}</b>
                    </span>
                    <span className="match-pill neutral">
                      Média <b>{preview.summary.avg_score_before} → {preview.summary.avg_score_after}</b>
                    </span>
                    <span className="match-pill neutral">
                      Hash <code>{preview.preview_hash.slice(0, 10)}</code>
                    </span>
                  </div>

                  <div className="match-preview-table-wrap">
                    <table className="match-preview-table">
                      <thead>
                        <tr>
                          <th>Talento</th>
                          <th>Rank anterior → novo</th>
                          <th>Δ Rank</th>
                          <th>Score anterior → novo</th>
                          <th>Δ Score</th>
                          <th>Confiança</th>
                        </tr>
                      </thead>
                      <tbody>
                        {preview.items.map((item) => (
                          <tr key={item.talent_id}>
                            <td>
                              <strong>{item.display_name}</strong>
                              <span className="match-subtext">{item.talent_id} · {item.role}</span>
                            </td>
                            <td>
                              {item.previous_rank ? `#${item.previous_rank}` : '—'} → #{item.rank}
                            </td>
                            <td>
                              <span
                                className={`match-delta ${
                                  item.rank_delta !== null && item.rank_delta > 0
                                    ? 'up'
                                    : item.rank_delta !== null && item.rank_delta < 0
                                      ? 'down'
                                      : 'flat'
                                }`}
                              >
                                {formatRankDelta(item.rank_delta)}
                              </span>
                            </td>
                            <td>
                              {item.previous_score !== null ? item.previous_score : '—'} → {item.score}
                            </td>
                            <td>{formatScoreDelta(item.score_delta)}</td>
                            <td>
                              <span className={`match-confidence-pill ${item.confidence.level}`}>
                                {CONFIDENCE_LABELS[item.confidence.level]} ({Math.round(item.confidence.score * 100)}%)
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="match-modal-actions">
                    <button
                      type="button"
                      className="match-ghost-btn"
                      onClick={() => setTab('pesos')}
                    >
                      Voltar aos pesos
                    </button>
                    <button
                      type="button"
                      className="match-primary-btn"
                      disabled={savingConfig}
                      onClick={() =>
                        void saveWeights({
                          targetWeights: preview.proposed_weights,
                          recalculate: true,
                          previewHash: preview.preview_hash,
                          sourcePresetId: appliedPresetId,
                        })
                      }
                    >
                      {savingConfig ? 'Aplicando…' : 'Aplicar estes pesos'}
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : null}

          {tab === 'historico' ? (
            <div key="historico" role="tabpanel" aria-label="Histórico" className="match-tab-panel">
              {historyError ? (
                <div className="match-alert warning" role="alert">
                  <strong>{historyError.message}</strong>
                </div>
              ) : null}
              <div className="match-subsection-head">
                <p className="match-helper-text">
                  Versões imutáveis aplicadas à vaga {jobId}.
                </p>
                <button
                  type="button"
                  className="match-ghost-btn"
                  disabled={loadingHistory}
                  onClick={() => void loadHistory()}
                >
                  Atualizar
                </button>
              </div>
              {loadingHistory ? (
                <div className="match-state-box">Carregando histórico…</div>
              ) : historyItems.length === 0 ? (
                <div className="match-state-box">
                  Nenhuma alteração salva ainda. A vaga utiliza os pesos padrão.
                </div>
              ) : (
                <div className="match-history-list">
                  {historyItems.map((entry) => (
                    <article className="match-history-card" key={entry.config_id}>
                      <div className="match-history-head">
                        <div className="match-history-badges">
                          <strong>v{entry.version}</strong>
                          <span className={`match-tag ${entry.is_active ? 'active' : ''}`}>
                            {entry.is_active ? 'Ativa' : 'Histórica'}
                          </span>
                          <span className="match-tag">{SOURCE_LABELS[entry.source]}</span>
                          {entry.preset_id ? (
                            <span className="match-subtext">Preset: {entry.preset_id}</span>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          className="match-secondary-btn"
                          onClick={() => applyWeightsToSliders(entry.weights, entry.preset_id)}
                        >
                          Copiar para sliders
                        </button>
                      </div>
                      <div className="match-history-meta">
                        <span>Por: {entry.created_by}</span>
                        <span>{formatDatePt(entry.created_at)}</span>
                      </div>
                      {entry.note ? <p className="match-history-note">{entry.note}</p> : null}
                      <div className="match-preset-weights">
                        {FACTOR_META.map((factor) => (
                          <span key={factor.key}>
                            {factor.label.split(' ')[0]}: {entry.weights[factor.key]}%
                          </span>
                        ))}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </div>
          ) : null}

          {tab === 'lote' ? (
            <div key="lote" role="tabpanel" aria-label="Aplicação em lote" className="match-tab-panel">
              <p className="match-helper-text">
                Aplique um preset salvo da empresa em múltiplas vagas abertas ou pausadas de forma atômica.
              </p>

              {batchError ? (
                <div
                  className={`match-alert ${batchError.status === 409 ? 'conflict' : 'warning'}`}
                  role="alert"
                >
                  <strong>{batchError.message}</strong>
                  {batchError.suggestion ? <span>{batchError.suggestion}</span> : null}
                </div>
              ) : null}

              {batchReceipt ? (
                <div className="match-receipt" role="status">
                  <div className="match-receipt-head">
                    <strong>Preset aplicado em lote com sucesso</strong>
                    <span>{batchReceipt.batch_id}</span>
                  </div>
                  <p>
                    {batchReceipt.applied_count} vaga(s) atualizada(s) com o preset {batchReceipt.preset_id} (v{batchReceipt.preset_version}).
                  </p>
                  <div className="match-receipt-list">
                    {batchReceipt.results.map((item) => (
                      <div key={item.job_id}>
                        <strong>{item.job_id}</strong>
                        <span>
                          Config v{item.config_version} · Ranking v{item.ranking_version} ({item.talent_count} talentos)
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              <label className="match-note-field">
                <span>Preset da empresa</span>
                <select
                  value={batchPresetId}
                  disabled={presets.length === 0}
                  onChange={(event) => {
                    setBatchPresetId(event.target.value);
                    setBatchPreview(null);
                    setBatchConfirmed(false);
                    setBatchReceipt(null);
                    setBatchError(null);
                  }}
                >
                  {presets.length === 0 ? (
                    <option value="">Crie um preset na aba Presets primeiro</option>
                  ) : (
                    presets.map((preset) => (
                      <option key={preset.preset_id} value={preset.preset_id}>
                        {preset.name} (v{preset.version})
                      </option>
                    ))
                  )}
                </select>
              </label>

              <fieldset className="match-batch-jobs">
                <legend>Selecione as vagas ({batchJobIds.length} selecionada(s))</legend>
                <div className="match-batch-jobs-list">
                  {availableJobs.map((job) => {
                    const closed = job.status === 'fechada';
                    const checked = !closed && batchJobIds.includes(job.job_id);
                    return (
                      <label
                        key={job.job_id}
                        className={`match-batch-job-row ${closed ? 'disabled' : ''}`}
                      >
                        <input
                          type="checkbox"
                          disabled={closed}
                          checked={checked}
                          onChange={() => toggleBatchJob(job.job_id)}
                        />
                        <span>
                          <strong>{job.title}</strong>
                          <small>
                            {job.job_id} · {closed ? 'Fechada (desabilitada)' : job.status}
                          </small>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>

              <div className="match-modal-actions">
                <button
                  type="button"
                  className="match-secondary-btn"
                  disabled={!batchPresetId || batchJobIds.length === 0 || loadingBatchPreview}
                  onClick={() => void handleGenerateBatchPreview()}
                >
                  {loadingBatchPreview ? 'Gerando preview…' : 'Gerar preview do lote'}
                </button>
              </div>

              {batchPreview ? (
                <div className="match-batch-preview">
                  <div className="match-summary-pills">
                    <span className="match-pill neutral">
                      Vagas <b>{batchPreview.jobs.length}</b>
                    </span>
                    <span className="match-pill neutral">
                      Hash <code>{batchPreview.preview_hash.slice(0, 10)}</code>
                    </span>
                  </div>

                  <div className="match-preview-table-wrap">
                    <table className="match-preview-table">
                      <thead>
                        <tr>
                          <th>Vaga</th>
                          <th>Config atual</th>
                          <th>Subiram</th>
                          <th>Desceram</th>
                          <th>Estáveis</th>
                          <th>Média antes → depois</th>
                        </tr>
                      </thead>
                      <tbody>
                        {batchPreview.jobs.map((entry) => (
                          <tr key={entry.job_id}>
                            <td>
                              <strong>{entry.title}</strong>
                              <span className="match-subtext">{entry.job_id}</span>
                            </td>
                            <td>v{entry.current_config_version}</td>
                            <td>{entry.summary.moved_up}</td>
                            <td>{entry.summary.moved_down}</td>
                            <td>{entry.summary.unchanged}</td>
                            <td>
                              {entry.summary.avg_score_before} → {entry.summary.avg_score_after}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <label className="match-checkbox-row confirm">
                    <input
                      type="checkbox"
                      checked={batchConfirmed}
                      onChange={(event) => setBatchConfirmed(event.target.checked)}
                    />
                    <span>Confirmo a aplicação deste preset nas vagas selecionadas.</span>
                  </label>

                  <div className="match-modal-actions">
                    <button
                      type="button"
                      className="match-primary-btn"
                      disabled={!batchConfirmed || submittingBatch}
                      onClick={() => void handleApplyBatch()}
                    >
                      {submittingBatch ? 'Aplicando lote…' : 'Aplicar em lote'}
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
