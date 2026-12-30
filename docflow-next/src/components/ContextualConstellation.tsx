'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { Maximize2, ZoomIn, ZoomOut } from 'lucide-react';
import { computeConstellationLayout } from '@/lib/constellation/layout';
import {
  CONSTELLATION_VIEWBOX,
  type ConstellationDensity,
  type ConstellationEdge,
  type ConstellationEdgeKind,
  type ConstellationNodeJob,
  type ConstellationNodeTalent,
  type ConstellationSnapshot,
  type ConstellationStaleReason,
} from '@/lib/constellation/schemas';
import type { MatchSeniorityLevel } from '@/lib/matching/schemas';
import type { ProcessStage, SlaStatus } from '@/lib/pipeline/schemas';

export interface ContextualConstellationProps {
  selectedJobId: string;
  selectedTalentId: string | null;
  searchQuery?: string;
  refreshTick: number;
  onSelectJob?: (jobId: string) => void;
  onSelectTalent?: (talentId: string) => void;
  onOpenMatches?: (jobId: string) => void;
  onOpenMatchConfig?: (jobId: string) => void;
  onOpenProcessesForJob?: (jobId: string) => void;
  onOpenTalentDetails?: (talentId: string) => void;
  onOpenExplain?: (jobId: string, talentId: string) => void;
  onToggleShortlist?: (
    talentId: string,
    currentlyShortlisted: boolean,
  ) => Promise<void> | void;
  onAskArtemis?: (prompt: string, jobId?: string) => void;
  onSnapshotSummary?: (summary: { nodes: number; orphans: number }) => void;
}

type FocusModeLocal = 'overview' | 'job' | 'talent';

const REDUCED_MOTION_STORAGE_KEY = 'docflow.constellation.reducedMotion';

const DENSITY_OPTIONS: ReadonlyArray<{
  value: ConstellationDensity;
  label: string;
}> = [
  { value: 'compact', label: 'Compacta' },
  { value: 'balanced', label: 'Equilibrada' },
  { value: 'expanded', label: 'Expandida' },
];

const SENIORITY_LABELS: Record<MatchSeniorityLevel, string> = {
  junior: 'Júnior',
  pleno: 'Pleno',
  senior: 'Sênior',
  staff: 'Staff',
};

const JOB_STATUS_LABELS: Record<ConstellationNodeJob['status'], string> = {
  aberta: 'Aberta',
  pausada: 'Pausada',
  fechada: 'Fechada',
};

const RANKING_SOURCE_LABELS: Record<ConstellationNodeJob['ranking_source'], string> = {
  persisted: 'Persistido',
  computed_live: 'Cálculo ao vivo',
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

const STALE_REASON_LABELS: Record<ConstellationStaleReason, string> = {
  no_ranking_snapshot: 'Sem snapshot de ranking salvo',
  ranking_older_than_threshold: 'Ranking acima do limite de dias',
  source_newer_than_ranking: 'Dados atualizados após o último ranking',
  process_sla_breached: 'SLA do processo atrasado',
  process_unresponsive: 'Candidato sem resposta no pipeline',
};

const EDGE_LABELS: Record<ConstellationEdgeKind, string> = {
  strong_match: 'Matches fortes',
  shortlist: 'Shortlist',
  pipeline: 'No pipeline',
};

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

function truncateText(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, Math.max(1, maxLength - 1))}…`;
}

function shortTalentLabel(displayName: string): string {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return truncateText(displayName, 16);
  const first = parts[0]!;
  const lastInitial = parts[parts.length - 1]![0] ?? '';
  return truncateText(`${first} ${lastInitial}.`, 16);
}

function readStoredReducedMotion(): boolean | null {
  try {
    const raw = window.localStorage.getItem(REDUCED_MOTION_STORAGE_KEY);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    return null;
  } catch {
    return null;
  }
}

function writeStoredReducedMotion(value: boolean): void {
  try {
    window.localStorage.setItem(REDUCED_MOTION_STORAGE_KEY, value ? 'true' : 'false');
  } catch {
    // Ignore storage failures (private mode / quota exceeded).
  }
}

function getEdgeStroke(edge: ConstellationEdge): string {
  if (edge.is_stale) return '#d97706';
  if (edge.kind === 'pipeline') return '#059669';
  if (edge.kind === 'shortlist') return '#0284c7';
  return '#2563eb';
}

function getEdgeDashArray(edge: ConstellationEdge): string | undefined {
  if (edge.is_stale) return '4 3';
  if (edge.kind === 'shortlist') return '5 4';
  return undefined;
}

function getJobFill(status: ConstellationNodeJob['status']): string {
  if (status === 'aberta') return '#1d4ed8';
  if (status === 'pausada') return '#0284c7';
  return '#64748b';
}

function formatStaleReasons(reasons: ConstellationStaleReason[]): string[] {
  return reasons.map((reason) => STALE_REASON_LABELS[reason]);
}

export function ContextualConstellation({
  selectedJobId,
  selectedTalentId,
  searchQuery = '',
  refreshTick,
  onSelectJob,
  onSelectTalent,
  onOpenMatches,
  onOpenMatchConfig,
  onOpenProcessesForJob,
  onOpenTalentDetails,
  onOpenExplain,
  onToggleShortlist,
  onAskArtemis,
  onSnapshotSummary,
}: ContextualConstellationProps) {
  const [density, setDensity] = useState<ConstellationDensity>('balanced');
  const [minScore, setMinScore] = useState(70);
  const [zoom, setZoom] = useState(1);
  const [shortlistedOnly, setShortlistedOnly] = useState(false);
  const [includeClosed, setIncludeClosed] = useState(false);
  const [includeStale, setIncludeStale] = useState(true);
  const [showEdges, setShowEdges] = useState<Record<ConstellationEdgeKind, boolean>>({
    strong_match: true,
    shortlist: true,
    pipeline: true,
  });

  const [focusMode, setFocusMode] = useState<FocusModeLocal>(() => {
    if (selectedTalentId) return 'talent';
    if (selectedJobId) return 'job';
    return 'overview';
  });
  const [focusJobId, setFocusJobId] = useState<string>(selectedJobId);
  const [focusTalentId, setFocusTalentId] = useState<string | null>(selectedTalentId);

  const [systemReducedMotion, setSystemReducedMotion] = useState(false);
  const [userReducedMotion, setUserReducedMotion] = useState<boolean | null>(null);
  const [showMapOnMobile, setShowMapOnMobile] = useState(false);

  const [snapshot, setSnapshot] = useState<ConstellationSnapshot | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [localRefreshTick, setLocalRefreshTick] = useState(0);
  const [shortlistBusyId, setShortlistBusyId] = useState<string | null>(null);
  const [shortlistError, setShortlistError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const reducedMotion = userReducedMotion ?? systemReducedMotion;

  useEffect(() => {
    setUserReducedMotion(readStoredReducedMotion());
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setSystemReducedMotion(mq.matches);
    const handler = (event: MediaQueryListEvent) => {
      setSystemReducedMotion(event.matches);
    };
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  useEffect(() => {
    if (selectedJobId && selectedJobId !== focusJobId && focusMode === 'job') {
      setFocusJobId(selectedJobId);
    } else if (!selectedJobId && focusMode === 'job' && focusJobId) {
      setFocusJobId('');
      setFocusMode('overview');
    }
  }, [selectedJobId, focusJobId, focusMode]);

  useEffect(() => {
    if (selectedTalentId !== focusTalentId && focusMode === 'talent') {
      setFocusTalentId(selectedTalentId);
      if (!selectedTalentId) {
        setFocusMode(selectedJobId ? 'job' : 'overview');
      }
    }
  }, [selectedTalentId, focusTalentId, focusMode, selectedJobId]);

  const fetchSnapshot = useCallback(
    async (externalSignal?: AbortSignal) => {
      abortRef.current?.abort();
      const controller = externalSignal ? null : new AbortController();
      if (controller) abortRef.current = controller;
      const signal = externalSignal ?? controller?.signal;

      setStatus('loading');
      setErrorMessage(null);

      const params = new URLSearchParams();
      params.set('density', density);
      params.set('min_score', String(minScore));
      params.set('shortlisted_only', shortlistedOnly ? 'true' : 'false');
      params.set('include_closed', includeClosed ? 'true' : 'false');
      params.set('include_stale', includeStale ? 'true' : 'false');
      if (focusMode === 'job' && focusJobId) {
        params.set('job_id', focusJobId);
      } else if (focusMode === 'talent' && focusTalentId) {
        params.set('talent_id', focusTalentId);
      }

      try {
        const response = await fetch(`/api/constellation?${params.toString()}`, {
          signal,
          cache: 'no-store',
        });

        if (!response.ok) {
          let message = 'Não foi possível carregar a constelação contextual.';
          try {
            const payload = (await response.json()) as Record<string, unknown>;
            if (typeof payload.error === 'string' && payload.error.trim().length > 0) {
              message = payload.error.trim();
            }
          } catch {
            // Keep default PT-BR message.
          }
          setErrorMessage(message);
          setStatus('error');
          return;
        }

        const data = (await response.json()) as ConstellationSnapshot;
        const connectedIds = new Set<string>();
        for (const edge of data.edges) {
          connectedIds.add(`job:${edge.job_id}`);
          connectedIds.add(`talent:${edge.talent_id}`);
        }
        const nodeIds = [
          ...data.jobs.map((job) => `job:${job.job_id}`),
          ...data.talents.map((talent) => `talent:${talent.talent_id}`),
        ];
        setSnapshot(data);
        onSnapshotSummary?.({
          nodes: nodeIds.length,
          orphans: nodeIds.filter((id) => !connectedIds.has(id)).length,
        });
        setStatus('ready');
      } catch (error) {
        if (!isAbortError(error)) {
          setErrorMessage('Erro de rede ao carregar a constelação contextual.');
          setStatus('error');
        }
      }
    },
    [
      density,
      minScore,
      shortlistedOnly,
      includeClosed,
      includeStale,
      focusMode,
      focusJobId,
      focusTalentId,
      onSnapshotSummary,
    ],
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchSnapshot(controller.signal);
    return () => {
      controller.abort();
      abortRef.current?.abort();
    };
  }, [fetchSnapshot, refreshTick, localRefreshTick]);

  const handleResetFocus = useCallback(() => {
    setFocusMode('overview');
    setFocusJobId('');
    setFocusTalentId(null);
    setZoom(1);
    onSelectJob?.('');
    setShortlistError(null);
  }, [onSelectJob]);

  const handleResetFilters = useCallback(() => {
    setDensity('balanced');
    setMinScore(70);
    setShortlistedOnly(false);
    setIncludeClosed(false);
    setIncludeStale(true);
    setShowEdges({ strong_match: true, shortlist: true, pipeline: true });
    setFocusMode('overview');
    setFocusJobId('');
    setFocusTalentId(null);
    setZoom(1);
    onSelectJob?.('');
    setShortlistError(null);
  }, [onSelectJob]);

  const handleFocusJob = useCallback(
    (jobId: string) => {
      if (!jobId) {
        handleResetFocus();
        return;
      }
      setFocusMode('job');
      setFocusJobId(jobId);
      setFocusTalentId(null);
      setZoom(1);
      setShortlistError(null);
      onSelectJob?.(jobId);
    },
    [handleResetFocus, onSelectJob],
  );

  const handleFocusTalent = useCallback(
    (talentId: string) => {
      if (!talentId) {
        handleResetFocus();
        return;
      }
      setFocusMode('talent');
      setFocusTalentId(talentId);
      setZoom(1);
      setShortlistError(null);
      onSelectTalent?.(talentId);
    },
    [handleResetFocus, onSelectTalent],
  );

  const handleToggleReducedMotion = useCallback((checked: boolean) => {
    setUserReducedMotion(checked);
    writeStoredReducedMotion(checked);
  }, []);

  const handleZoomIn = useCallback(() => {
    setZoom((current) => Math.min(1.5, Number((current + 0.1).toFixed(2))));
  }, []);

  const handleZoomOut = useCallback(() => {
    setZoom((current) => Math.max(0.6, Number((current - 0.1).toFixed(2))));
  }, []);

  const handleResetZoom = useCallback(() => setZoom(1), []);

  const handleToggleEdge = useCallback((kind: ConstellationEdgeKind) => {
    setShowEdges((prev) => ({ ...prev, [kind]: !prev[kind] }));
  }, []);

  const handleRootKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Escape') {
        if (focusMode !== 'overview' || focusJobId || focusTalentId) {
          event.stopPropagation();
          handleResetFocus();
        }
      }
    },
    [focusMode, focusJobId, focusTalentId, handleResetFocus],
  );

  const handleNodeKeyDown = useCallback(
    (event: KeyboardEvent<SVGGElement>, onActivate: () => void) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        event.stopPropagation();
        onActivate();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        handleResetFocus();
      }
    },
    [handleResetFocus],
  );

  const handleShortlistClick = useCallback(
    async (talent: ConstellationNodeTalent) => {
      if (shortlistBusyId || !onToggleShortlist) return;
      setShortlistBusyId(talent.talent_id);
      setShortlistError(null);
      try {
        await onToggleShortlist(talent.talent_id, talent.shortlisted);
        setLocalRefreshTick((tick) => tick + 1);
      } catch {
        setShortlistError('Não foi possível atualizar a shortlist agora.');
      } finally {
        setShortlistBusyId(null);
      }
    },
    [onToggleShortlist, shortlistBusyId],
  );

  const normalizedSearch = searchQuery.trim().toLowerCase();

  const layout = useMemo(() => {
    if (!snapshot) return null;
    return computeConstellationLayout(snapshot, {
      jobId: focusMode === 'job' ? focusJobId || null : selectedJobId || null,
      talentId: focusMode === 'talent' ? focusTalentId : null,
    });
  }, [snapshot, focusMode, focusJobId, focusTalentId, selectedJobId]);

  const jobMap = useMemo(() => {
    const map = new Map<string, ConstellationNodeJob>();
    for (const job of snapshot?.jobs ?? []) {
      map.set(job.job_id, job);
    }
    return map;
  }, [snapshot]);

  const talentMap = useMemo(() => {
    const map = new Map<string, ConstellationNodeTalent>();
    for (const talent of snapshot?.talents ?? []) {
      map.set(talent.talent_id, talent);
    }
    return map;
  }, [snapshot]);

  const edgeMap = useMemo(() => {
    const map = new Map<string, ConstellationEdge>();
    for (const edge of snapshot?.edges ?? []) {
      map.set(edge.id, edge);
    }
    return map;
  }, [snapshot]);

  const matchingJobIds = useMemo(() => {
    if (!normalizedSearch || !snapshot) return null;
    const set = new Set<string>();
    for (const job of snapshot.jobs) {
      const hay = `${job.job_id} ${job.title} ${job.team} ${job.seniority}`.toLowerCase();
      if (hay.includes(normalizedSearch)) set.add(job.job_id);
    }
    return set;
  }, [normalizedSearch, snapshot]);

  const matchingTalentIds = useMemo(() => {
    if (!normalizedSearch || !snapshot) return null;
    const set = new Set<string>();
    for (const talent of snapshot.talents) {
      const hay = `${talent.talent_id} ${talent.display_name} ${talent.role} ${talent.seniority}`.toLowerCase();
      if (hay.includes(normalizedSearch)) set.add(talent.talent_id);
    }
    return set;
  }, [normalizedSearch, snapshot]);

  const visibleJobs = useMemo(() => {
    const list = snapshot?.jobs ?? [];
    if (!matchingJobIds) return list;
    return list.filter((job) => matchingJobIds.has(job.job_id));
  }, [snapshot, matchingJobIds]);

  const visibleTalents = useMemo(() => {
    const list = snapshot?.talents ?? [];
    if (!matchingTalentIds) return list;
    return list.filter((talent) => matchingTalentIds.has(talent.talent_id));
  }, [snapshot, matchingTalentIds]);

  const edgesByJobCount = useMemo(() => {
    const map = new Map<string, number>();
    for (const edge of snapshot?.edges ?? []) {
      map.set(edge.job_id, (map.get(edge.job_id) ?? 0) + 1);
    }
    return map;
  }, [snapshot]);

  const edgesByTalentCount = useMemo(() => {
    const map = new Map<string, number>();
    for (const edge of snapshot?.edges ?? []) {
      map.set(edge.talent_id, (map.get(edge.talent_id) ?? 0) + 1);
    }
    return map;
  }, [snapshot]);

  const focusedJob =
    focusMode === 'job' && focusJobId ? (jobMap.get(focusJobId) ?? null) : null;
  const focusedTalent =
    focusMode === 'talent' && focusTalentId ? (talentMap.get(focusTalentId) ?? null) : null;

  const isBaseEmpty =
    snapshot !== null &&
    snapshot.meta.total_jobs === 0 &&
    snapshot.meta.total_talents === 0;
  const isFilteredEmpty =
    snapshot !== null &&
    !isBaseEmpty &&
    visibleJobs.length === 0 &&
    visibleTalents.length === 0;

  const canExplainTalent = Boolean(
    selectedJobId && jobMap.has(selectedJobId) && onOpenExplain,
  );
  const mapTransform = `translate(${CONSTELLATION_VIEWBOX.centerX} ${CONSTELLATION_VIEWBOX.centerY}) scale(${zoom}) translate(${-CONSTELLATION_VIEWBOX.centerX} ${-CONSTELLATION_VIEWBOX.centerY})`;
  const showOverviewOrbits = snapshot?.focus_mode !== 'overview';

  return (
    <div
      className="ctx-constellation-root"
      role="region"
      aria-label="Constelação contextual de vagas e talentos"
      data-reduced-motion={reducedMotion ? 'true' : 'false'}
      onKeyDown={handleRootKeyDown}
    >
      <header className="ctx-constellation-header">
        <div>
          <h2>ContextualConstellation · Constelação Contextual</h2>
          <p>Grafo de afinidade semântica entre talentos, vagas e competências auditadas</p>
        </div>
        <div className="ctx-constellation-header-legend" aria-label="Legenda da constelação">
          <span className="is-orphan">
            <i aria-hidden="true" /> Nó Desconectado (Órfão)
          </span>
          <span className="is-affinity">
            <i aria-hidden="true" /> Alta Afinidade
          </span>
          <span className="ctx-constellation-sr-only">
            shortlist (flag global do talento — não por vaga)
          </span>
        </div>
      </header>

      <div className="ctx-constellation-controls">
        <div className="ctx-constellation-control-row">
          <div className="ctx-constellation-group" role="group" aria-label="Densidade do mapa">
            <span className="ctx-constellation-label">Densidade</span>
            <div className="ctx-constellation-segmented">
              {DENSITY_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={density === option.value ? 'is-active' : ''}
                  aria-pressed={density === option.value}
                  onClick={() => setDensity(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          <label className="ctx-constellation-slider">
            <span className="ctx-constellation-label">
              Score mín. <strong>{minScore}%</strong>
            </span>
            <input
              type="range"
              min={50}
              max={90}
              step={1}
              value={minScore}
              aria-label="Score mínimo para exibir matches fortes"
              onChange={(event) => setMinScore(Number(event.target.value))}
            />
          </label>

          <div className="ctx-constellation-focus-selects">
            <label className="ctx-constellation-select">
              <span className="ctx-constellation-label">Focar vaga</span>
              <select
                aria-label="Focar vaga na constelação"
                value={focusMode === 'job' ? focusJobId : ''}
                onChange={(event) => handleFocusJob(event.target.value)}
              >
                <option value="">Todas as vagas</option>
                {(snapshot?.jobs ?? []).map((job) => (
                  <option key={job.job_id} value={job.job_id}>
                    {job.job_id} · {truncateText(job.title, 28)}
                  </option>
                ))}
              </select>
            </label>

            <label className="ctx-constellation-select">
              <span className="ctx-constellation-label">Focar talento</span>
              <select
                aria-label="Focar talento na constelação"
                value={focusMode === 'talent' ? (focusTalentId ?? '') : ''}
                onChange={(event) => handleFocusTalent(event.target.value)}
              >
                <option value="">Todos os talentos</option>
                {(snapshot?.talents ?? []).map((talent, talentIndex) => (
                  <option key={`talent-option:${talent.talent_id}:${talentIndex}:${talent.display_name}`} value={talent.talent_id}>
                    {talent.display_name} ({talent.talent_id})
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              className="ctx-constellation-btn"
              disabled={focusMode === 'overview' && !focusJobId && !focusTalentId}
              onClick={handleResetFocus}
            >
              Resetar foco
            </button>
          </div>
        </div>

        <div className="ctx-constellation-control-row ctx-constellation-toggles-row">
          <div className="ctx-constellation-toggles" role="group" aria-label="Filtros da constelação">
            <label className="ctx-constellation-check">
              <input
                type="checkbox"
                checked={shortlistedOnly}
                onChange={(event) => setShortlistedOnly(event.target.checked)}
              />
              <span>Somente shortlist</span>
            </label>
            <label className="ctx-constellation-check">
              <input
                type="checkbox"
                checked={includeClosed}
                onChange={(event) => setIncludeClosed(event.target.checked)}
              />
              <span>Incluir fechadas</span>
            </label>
            <label className="ctx-constellation-check">
              <input
                type="checkbox"
                checked={includeStale}
                onChange={(event) => setIncludeStale(event.target.checked)}
              />
              <span>Mostrar desatualizados</span>
            </label>
            <label className="ctx-constellation-check">
              <input
                type="checkbox"
                checked={reducedMotion}
                onChange={(event) => handleToggleReducedMotion(event.target.checked)}
              />
              <span>Reduzir movimento</span>
            </label>
          </div>

          <div className="ctx-constellation-edge-toggles" role="group" aria-label="Visibilidade das conexões">
            {(['strong_match', 'shortlist', 'pipeline'] as const).map((kind) => (
              <button
                key={kind}
                type="button"
                className={`ctx-constellation-chip is-${kind}${showEdges[kind] ? ' is-active' : ''}`}
                aria-pressed={showEdges[kind]}
                onClick={() => handleToggleEdge(kind)}
              >
                <span className="ctx-constellation-chip-dot" aria-hidden="true" />
                {EDGE_LABELS[kind]}
              </button>
            ))}
          </div>
        </div>
      </div>

      {snapshot?.meta.truncated ? (
        <div className="ctx-constellation-banner is-warn" role="status">
          <strong>Visualização truncada:</strong> exibindo {snapshot.meta.returned_jobs} de{' '}
          {snapshot.meta.total_jobs} vagas, {snapshot.meta.returned_talents} de{' '}
          {snapshot.meta.total_talents} talentos e {snapshot.meta.returned_edges} conexões.
          Ajuste a densidade ou filtre por vaga/talento para ver mais detalhes.
        </div>
      ) : null}

      {status === 'error' ? (
        <div className="ctx-constellation-state is-error" role="alert">
          <p>{errorMessage ?? 'Não foi possível carregar a constelação contextual.'}</p>
          <button
            type="button"
            className="ctx-constellation-btn is-primary"
            onClick={() => void fetchSnapshot()}
          >
            Tentar novamente
          </button>
        </div>
      ) : status === 'loading' && !snapshot ? (
        <div className="ctx-constellation-state" role="status">
          Carregando constelação contextual…
        </div>
      ) : isBaseEmpty ? (
        <div className="ctx-constellation-state">
          <p>Sem vagas ou talentos para exibir.</p>
        </div>
      ) : isFilteredEmpty ? (
        <div className="ctx-constellation-state">
          <p>Nenhum item corresponde aos filtros atuais.</p>
          <button
            type="button"
            className="ctx-constellation-btn"
            onClick={handleResetFilters}
          >
            Resetar filtros
          </button>
        </div>
      ) : (
        <>
          <div className="ctx-constellation-mobile-bar">
            <span>
              {visibleJobs.length} vagas · {visibleTalents.length} talentos
            </span>
            <button
              type="button"
              className="ctx-constellation-btn"
              aria-expanded={showMapOnMobile}
              onClick={() => setShowMapOnMobile((prev) => !prev)}
            >
              {showMapOnMobile ? 'Ocultar mapa' : 'Ver mapa'}
            </button>
          </div>

          <div
            className={`ctx-constellation-workspace${showMapOnMobile ? ' is-map-open' : ''}`}
          >
            <div className="ctx-constellation-stage">
              {status === 'loading' ? (
                <span className="ctx-constellation-updating" role="status">
                  Atualizando…
                </span>
              ) : null}

              <svg
                className="ctx-constellation-svg"
                viewBox={`0 0 ${CONSTELLATION_VIEWBOX.width} ${CONSTELLATION_VIEWBOX.height}`}
                role="img"
                aria-label={`Mapa de relações com ${snapshot?.jobs.length ?? 0} vagas e ${snapshot?.talents.length ?? 0} talentos`}
              >
                <defs>
                  <radialGradient id="ctx-job-glow" cx="50%" cy="50%" r="50%">
                    <stop offset="0%" stopColor="#1d4ed8" stopOpacity="0.34" />
                    <stop offset="55%" stopColor="#3b82f6" stopOpacity="0.16" />
                    <stop offset="100%" stopColor="#bfdbfe" stopOpacity="0" />
                  </radialGradient>
                  <radialGradient id="ctx-talent-glow" cx="50%" cy="50%" r="50%">
                    <stop offset="0%" stopColor="#3b82f6" stopOpacity="0.45" />
                    <stop offset="55%" stopColor="#93c5fd" stopOpacity="0.2" />
                    <stop offset="100%" stopColor="#bfdbfe" stopOpacity="0" />
                  </radialGradient>
                  <radialGradient id="ctx-bg-aura" cx="50%" cy="50%" r="50%">
                    <stop offset="0%" stopColor="#eff6ff" stopOpacity="0.95" />
                    <stop offset="100%" stopColor="#f8fafc" stopOpacity="0" />
                  </radialGradient>
                </defs>

                <rect
                  x="0"
                  y="0"
                  width={CONSTELLATION_VIEWBOX.width}
                  height={CONSTELLATION_VIEWBOX.height}
                  fill="url(#ctx-bg-aura)"
                />

                {showOverviewOrbits ? (
                  <g className="ctx-constellation-orbits" aria-hidden="true">
                    <ellipse
                      cx={CONSTELLATION_VIEWBOX.centerX}
                      cy={CONSTELLATION_VIEWBOX.centerY}
                      rx={165}
                      ry={115}
                    />
                    <ellipse
                      cx={CONSTELLATION_VIEWBOX.centerX}
                      cy={CONSTELLATION_VIEWBOX.centerY}
                      rx={290}
                      ry={185}
                    />
                    <ellipse
                      cx={CONSTELLATION_VIEWBOX.centerX}
                      cy={CONSTELLATION_VIEWBOX.centerY}
                      rx={400}
                      ry={232}
                    />
                  </g>
                ) : null}

                <g className="ctx-constellation-map" transform={mapTransform}>
                <g className="ctx-constellation-edges" aria-hidden="true">
                  {(layout?.edges ?? []).map((layoutEdge) => {
                    const edge = edgeMap.get(layoutEdge.id);
                    if (!edge || !showEdges[edge.kind]) return null;
                    const searchMatch =
                      (!matchingJobIds && !matchingTalentIds) ||
                      matchingJobIds?.has(edge.job_id) ||
                      matchingTalentIds?.has(edge.talent_id);
                    const strokeWidth =
                      edge.kind === 'strong_match'
                        ? 1.1 + edge.strength * 2.2
                        : edge.kind === 'pipeline'
                          ? 2
                          : 1.4;
                    const opacity = !searchMatch
                      ? 0.08
                      : layoutEdge.dimmed
                        ? 0.14
                        : layoutEdge.highlighted
                          ? 0.92
                          : 0.45 + edge.strength * 0.35;

                    return (
                      <line
                        key={`${layoutEdge.kind}:${layoutEdge.id}:${layoutEdge.x1}:${layoutEdge.y1}:${layoutEdge.x2}:${layoutEdge.y2}`}
                        className="ctx-constellation-edge"
                        x1={layoutEdge.x1}
                        y1={layoutEdge.y1}
                        x2={layoutEdge.x2}
                        y2={layoutEdge.y2}
                        stroke={getEdgeStroke(edge)}
                        strokeWidth={strokeWidth}
                        strokeDasharray={getEdgeDashArray(edge)}
                        strokeOpacity={opacity}
                        strokeLinecap="round"
                      />
                    );
                  })}
                </g>

                <g className="ctx-constellation-nodes">
                  {(layout?.nodeList ?? []).map((layoutNode) => {
                    if (layoutNode.kind === 'job') {
                      const jobId = layoutNode.id.replace(/^job:/, '');
                      const job = jobMap.get(jobId);
                      if (!job) return null;
                      const isSearchDimmed =
                        matchingJobIds !== null && !matchingJobIds.has(job.job_id);
                      const effectiveDimmed = layoutNode.dimmed || isSearchDimmed;
                      const haloRadius = layoutNode.r + 12 + job.glow_intensity * 16;
                      const isSelected =
                        layoutNode.selected ||
                        (focusMode === 'job' && focusJobId === job.job_id);

                      return (
                        <g
                          key={`${layoutNode.kind}:${layoutNode.id}:${layoutNode.x}:${layoutNode.y}`}
                          className={`ctx-constellation-node is-job${isSelected ? ' is-selected' : ''}${effectiveDimmed ? ' is-dimmed' : ''}`}
                          style={{
                            transform: `translate(${layoutNode.x}px, ${layoutNode.y}px)`,
                          }}
                          role="button"
                          tabIndex={0}
                          aria-pressed={isSelected}
                          aria-label={`Vaga ${job.title} (${job.job_id}), status ${JOB_STATUS_LABELS[job.status]}, ${job.strong_match_count} matches fortes, ${job.active_process_count} processos ativos${job.is_stale ? ', dados desatualizados' : ''}`}
                          onClick={() => handleFocusJob(job.job_id)}
                          onKeyDown={(event) =>
                            handleNodeKeyDown(event, () => handleFocusJob(job.job_id))
                          }
                        >
                          <circle
                            r={haloRadius}
                            fill="url(#ctx-job-glow)"
                            opacity={0.45 + job.glow_intensity * 0.55}
                          />
                          {job.is_stale ? (
                            <circle
                              r={layoutNode.r + 6}
                              fill="none"
                              stroke="#d97706"
                              strokeWidth={1.8}
                              strokeDasharray="4 3"
                            />
                          ) : null}
                          {isSelected ? (
                            <circle
                              r={layoutNode.r + 4}
                              fill="none"
                              stroke="#1d4ed8"
                              strokeWidth={2}
                            />
                          ) : null}
                          <circle
                            className="ctx-constellation-node-core"
                            r={layoutNode.r}
                            fill={getJobFill(job.status)}
                            stroke="#ffffff"
                            strokeWidth={2}
                          />
                          <circle r={Math.max(3.5, layoutNode.r * 0.28)} fill="#ffffff" />
                          <text
                            y={layoutNode.r + 15}
                            textAnchor="middle"
                            className="ctx-constellation-node-label is-job"
                          >
                            {truncateText(job.title, 20)}
                          </text>
                          <text
                            y={layoutNode.r + 26}
                            textAnchor="middle"
                            className="ctx-constellation-node-sub"
                          >
                            {job.job_id}
                          </text>
                        </g>
                      );
                    }

                    const talentId = layoutNode.id.replace(/^talent:/, '');
                    const talent = talentMap.get(talentId);
                    if (!talent) return null;
                    const isSearchDimmed =
                      matchingTalentIds !== null && !matchingTalentIds.has(talent.talent_id);
                    const effectiveDimmed = layoutNode.dimmed || isSearchDimmed;
                    const haloRadius = layoutNode.r + 8 + talent.glow_intensity * 18;
                    const haloOpacity = 0.2 + talent.glow_intensity * 0.75;
                    const isSelected =
                      layoutNode.selected ||
                      (focusMode === 'talent' && focusTalentId === talent.talent_id);
                    const coreFill = talent.shortlisted
                      ? '#1d4ed8'
                      : talent.glow_intensity >= 0.7
                        ? '#2563eb'
                        : talent.glow_intensity >= 0.4
                          ? '#3b82f6'
                          : '#93c5fd';

                    return (
                      <g
                        key={`${layoutNode.kind}:${layoutNode.id}:${layoutNode.x}:${layoutNode.y}`}
                        className={`ctx-constellation-node is-talent${isSelected ? ' is-selected' : ''}${effectiveDimmed ? ' is-dimmed' : ''}`}
                        style={{
                          transform: `translate(${layoutNode.x}px, ${layoutNode.y}px)`,
                        }}
                        role="button"
                        tabIndex={0}
                        aria-pressed={isSelected}
                        aria-label={`Talento ${talent.display_name} (${talent.talent_id}), ${talent.role}${talent.best_score !== null ? `, melhor score ${talent.best_score}%` : ''}${talent.shortlisted ? ', na shortlist' : ''}${talent.is_new ? ', novo talento' : ''}${talent.is_stale ? ', dados desatualizados' : ''}`}
                        onClick={() => handleFocusTalent(talent.talent_id)}
                        onKeyDown={(event) =>
                          handleNodeKeyDown(event, () => handleFocusTalent(talent.talent_id))
                        }
                      >
                        <circle
                          r={haloRadius}
                          fill="url(#ctx-talent-glow)"
                          opacity={haloOpacity}
                        />
                        {talent.is_new ? (
                          <circle
                            className="ctx-constellation-pulse"
                            r={layoutNode.r + 3}
                            fill="none"
                            stroke="#3b82f6"
                            strokeWidth={1.6}
                          />
                        ) : null}
                        {talent.is_stale ? (
                          <circle
                            r={layoutNode.r + 5}
                            fill="none"
                            stroke="#d97706"
                            strokeWidth={1.6}
                            strokeDasharray="3 2.5"
                          />
                        ) : null}
                        {isSelected ? (
                          <circle
                            r={layoutNode.r + 3.5}
                            fill="none"
                            stroke="#1d4ed8"
                            strokeWidth={1.8}
                          />
                        ) : null}
                        <circle
                          className="ctx-constellation-node-core"
                          r={layoutNode.r}
                          fill={coreFill}
                          stroke="#ffffff"
                          strokeWidth={1.6}
                        />
                        <text
                          y={layoutNode.r + 12}
                          textAnchor="middle"
                          className="ctx-constellation-node-label"
                        >
                          {shortTalentLabel(talent.display_name)}
                        </text>
                      </g>
                    );
                  })}
                </g>
                </g>
              </svg>

              <div className="ctx-constellation-zoom" role="group" aria-label="Controles de zoom">
                <button
                  type="button"
                  onClick={handleZoomIn}
                  disabled={zoom >= 1.5}
                  aria-label="Aumentar zoom"
                  title="Aumentar zoom"
                >
                  <ZoomIn aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={handleZoomOut}
                  disabled={zoom <= 0.6}
                  aria-label="Diminuir zoom"
                  title="Diminuir zoom"
                >
                  <ZoomOut aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={handleResetZoom}
                  disabled={zoom === 1}
                  aria-label="Ajustar e centralizar grafo"
                  title="Ajustar e centralizar grafo"
                >
                  <Maximize2 aria-hidden="true" />
                </button>
              </div>

            </div>

            <aside className="ctx-constellation-inspector" aria-label="Detalhes e ações rápidas">
              {focusedJob ? (
                <div className="ctx-constellation-inspector-body">
                  <div className="ctx-constellation-inspector-head">
                    <span className="ctx-constellation-badge is-job">Vaga em foco</span>
                    <span className={`ctx-constellation-status is-${focusedJob.status}`}>
                      {JOB_STATUS_LABELS[focusedJob.status]}
                    </span>
                  </div>
                  <h3>{focusedJob.title}</h3>
                  <p className="ctx-constellation-meta">
                    {focusedJob.job_id} · {focusedJob.team} · {SENIORITY_LABELS[focusedJob.seniority]}
                  </p>
                  <dl className="ctx-constellation-dl">
                    <div>
                      <dt>Matches fortes</dt>
                      <dd>{focusedJob.strong_match_count}</dd>
                    </div>
                    <div>
                      <dt>Processos ativos</dt>
                      <dd>{focusedJob.active_process_count}</dd>
                    </div>
                    <div>
                      <dt>Origem do ranking</dt>
                      <dd>
                        {RANKING_SOURCE_LABELS[focusedJob.ranking_source]}
                        {focusedJob.ranking_version !== null
                          ? ` (v${focusedJob.ranking_version})`
                          : ''}
                      </dd>
                    </div>
                  </dl>
                  {focusedJob.is_stale && focusedJob.stale_reasons.length > 0 ? (
                    <div className="ctx-constellation-stale-box">
                      <strong>Dados desatualizados</strong>
                      <ul>
                        {formatStaleReasons(focusedJob.stale_reasons).map((reason) => (
                          <li key={reason}>{reason}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  <div className="ctx-constellation-actions">
                    <button
                      type="button"
                      className="ctx-constellation-btn is-primary"
                      disabled={!onOpenMatches}
                      onClick={() => onOpenMatches?.(focusedJob.job_id)}
                    >
                      Ver matches
                    </button>
                    <button
                      type="button"
                      className="ctx-constellation-btn"
                      disabled={!onOpenMatchConfig}
                      onClick={() => onOpenMatchConfig?.(focusedJob.job_id)}
                    >
                      Parâmetros
                    </button>
                    <button
                      type="button"
                      className="ctx-constellation-btn"
                      disabled={!onOpenProcessesForJob}
                      onClick={() => onOpenProcessesForJob?.(focusedJob.job_id)}
                    >
                      Filtrar processos
                    </button>
                  </div>
                </div>
              ) : focusedTalent ? (
                <div className="ctx-constellation-inspector-body">
                  <div className="ctx-constellation-inspector-head">
                    <span className="ctx-constellation-badge is-talent">Talento em foco</span>
                    <div className="ctx-constellation-badges-inline">
                      {focusedTalent.is_new ? (
                        <span className="ctx-constellation-badge is-new">Novo</span>
                      ) : null}
                      {focusedTalent.shortlisted ? (
                        <span className="ctx-constellation-badge is-shortlist">Shortlist</span>
                      ) : null}
                    </div>
                  </div>
                  <h3>{focusedTalent.display_name}</h3>
                  <p className="ctx-constellation-meta">
                    {focusedTalent.talent_id} · {focusedTalent.role} ·{' '}
                    {SENIORITY_LABELS[focusedTalent.seniority]}
                  </p>
                  <dl className="ctx-constellation-dl">
                    <div>
                      <dt>Melhor score</dt>
                      <dd>
                        {focusedTalent.best_score !== null
                          ? `${focusedTalent.best_score}%`
                          : '—'}
                      </dd>
                    </div>
                    <div>
                      <dt>Score em foco</dt>
                      <dd>
                        {focusedTalent.focus_score !== null
                          ? `${focusedTalent.focus_score}%`
                          : '—'}
                      </dd>
                    </div>
                    <div>
                      <dt>Etapa ativa</dt>
                      <dd>
                        {focusedTalent.active_stage
                          ? STAGE_LABELS[focusedTalent.active_stage]
                          : 'Sem processo ativo'}
                      </dd>
                    </div>
                    <div>
                      <dt>SLA</dt>
                      <dd>
                        {focusedTalent.sla_status
                          ? SLA_LABELS[focusedTalent.sla_status]
                          : '—'}
                      </dd>
                    </div>
                  </dl>
                  {focusedTalent.is_stale && focusedTalent.stale_reasons.length > 0 ? (
                    <div className="ctx-constellation-stale-box">
                      <strong>Dados desatualizados</strong>
                      <ul>
                        {formatStaleReasons(focusedTalent.stale_reasons).map((reason) => (
                          <li key={reason}>{reason}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {shortlistError ? (
                    <p className="ctx-constellation-error-inline" role="alert">
                      {shortlistError}
                    </p>
                  ) : null}
                  <div className="ctx-constellation-actions">
                    <button
                      type="button"
                      className="ctx-constellation-btn is-primary"
                      disabled={!onOpenTalentDetails}
                      onClick={() => onOpenTalentDetails?.(focusedTalent.talent_id)}
                    >
                      Ver detalhes
                    </button>
                    <button
                      type="button"
                      className="ctx-constellation-btn"
                      disabled={!canExplainTalent}
                      title={
                        canExplainTalent
                          ? 'Abrir explicação do match com a vaga selecionada'
                          : 'Selecione uma vaga primeiro para ver a explicação'
                      }
                      onClick={() => {
                        if (canExplainTalent) {
                          onOpenExplain?.(selectedJobId, focusedTalent.talent_id);
                        }
                      }}
                    >
                      Ver explicação
                    </button>
                    <button
                      type="button"
                      className="ctx-constellation-btn"
                      disabled={
                        !onToggleShortlist || shortlistBusyId === focusedTalent.talent_id
                      }
                      onClick={() => void handleShortlistClick(focusedTalent)}
                    >
                      {shortlistBusyId === focusedTalent.talent_id
                        ? 'Salvando…'
                        : focusedTalent.shortlisted
                          ? 'Remover da shortlist'
                          : 'Adicionar à shortlist'}
                    </button>
                    <button
                      type="button"
                      className="ctx-constellation-btn"
                      disabled={!onAskArtemis}
                      onClick={() => {
                        const jobContext = canExplainTalent
                          ? ` para a vaga ${selectedJobId}`
                          : '';
                        onAskArtemis?.(
                          `Resuma a aderência de ${focusedTalent.display_name} (${focusedTalent.talent_id})${jobContext} e destaque eventuais lacunas.`,
                          canExplainTalent ? selectedJobId : undefined,
                        );
                      }}
                    >
                      Perguntar à Ártemis
                    </button>
                  </div>
                </div>
              ) : (
                <div className="ctx-constellation-inspector-empty">
                  <h3>Inspetor contextual</h3>
                  <p>
                    Selecione uma vaga ou talento no mapa ou nos cartões abaixo para inspecionar
                    métricas e executar ações rápidas.
                  </p>
                  <p className="ctx-constellation-hint">
                    Dica: use <kbd>Tab</kbd> + <kbd>Enter</kbd> para navegar pelos nós e{' '}
                    <kbd>Esc</kbd> para resetar o foco.
                  </p>
                </div>
              )}
            </aside>
          </div>

          <section
            className="ctx-constellation-cards"
            aria-label="Lista sincronizada de vagas e talentos"
          >
            <div className="ctx-constellation-cards-group">
              <h4>Vagas ({visibleJobs.length})</h4>
              <div className="ctx-constellation-card-grid">
                {visibleJobs.map((job) => {
                  const isActive = focusMode === 'job' && focusJobId === job.job_id;
                  return (
                    <button
                      key={job.job_id}
                      type="button"
                      className={`ctx-constellation-card is-job${isActive ? ' is-selected' : ''}${job.is_stale ? ' is-stale' : ''}`}
                      aria-pressed={isActive}
                      onClick={() => handleFocusJob(job.job_id)}
                    >
                      <div className="ctx-constellation-card-top">
                        <strong>{job.title}</strong>
                        <span className={`ctx-constellation-status is-${job.status}`}>
                          {JOB_STATUS_LABELS[job.status]}
                        </span>
                      </div>
                      <span className="ctx-constellation-card-sub">
                        {job.job_id} · {job.team}
                      </span>
                      <div className="ctx-constellation-card-meta">
                        <span>{job.strong_match_count} matches fortes</span>
                        <span>{job.active_process_count} ativos</span>
                        <span>{edgesByJobCount.get(job.job_id) ?? 0} conexões</span>
                        {job.is_stale ? (
                          <span className="ctx-constellation-badge is-stale">Desatualizado</span>
                        ) : null}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="ctx-constellation-cards-group">
              <h4>Talentos ({visibleTalents.length})</h4>
              <div className="ctx-constellation-card-grid">
                {visibleTalents.map((talent, talentIndex) => {
                  const isActive =
                    focusMode === 'talent' && focusTalentId === talent.talent_id;
                  return (
                    <button
                      key={`talent-card:${talent.talent_id}:${talentIndex}:${talent.display_name}`}
                      type="button"
                      className={`ctx-constellation-card is-talent${isActive ? ' is-selected' : ''}${talent.is_stale ? ' is-stale' : ''}`}
                      aria-pressed={isActive}
                      onClick={() => handleFocusTalent(talent.talent_id)}
                    >
                      <div className="ctx-constellation-card-top">
                        <strong>{talent.display_name}</strong>
                        {talent.best_score !== null ? (
                          <span className="ctx-constellation-card-score">
                            {talent.best_score}%
                          </span>
                        ) : null}
                      </div>
                      <span className="ctx-constellation-card-sub">
                        {talent.talent_id} · {talent.role}
                      </span>
                      <div className="ctx-constellation-card-meta">
                        <span>{edgesByTalentCount.get(talent.talent_id) ?? 0} conexões</span>
                        {talent.active_stage ? (
                          <span>{STAGE_LABELS[talent.active_stage]}</span>
                        ) : null}
                        {talent.shortlisted ? (
                          <span className="ctx-constellation-badge is-shortlist">
                            Shortlist
                          </span>
                        ) : null}
                        {talent.is_new ? (
                          <span className="ctx-constellation-badge is-new">Novo</span>
                        ) : null}
                        {talent.is_stale ? (
                          <span className="ctx-constellation-badge is-stale">
                            Desatualizado
                          </span>
                        ) : null}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
