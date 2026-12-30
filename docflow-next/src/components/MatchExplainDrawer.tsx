'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  MatchExplanationResponseSchema,
  type MatchConfidenceLevel,
  type MatchExplanationResponse,
  type MatchFactorKey,
  type MatchRankingItem,
} from '@/lib/matching/schemas';

interface MatchExplainDrawerProps {
  jobId: string;
  jobTitle: string;
  talentId: string;
  rankingVersion?: number | null;
  onClose: () => void;
}

const FACTOR_META: Record<MatchFactorKey, { label: string; color: string }> = {
  technical_skills: { label: 'Skills técnicas', color: '#2563eb' },
  related_experience: { label: 'Experiência relacionada', color: '#059669' },
  seniority: { label: 'Senioridade', color: '#0284c7' },
  location_availability: { label: 'Localização & disponibilidade', color: '#475569' },
  job_context: { label: 'Contexto da vaga', color: '#334155' },
};

const CONFIDENCE_LABELS: Record<MatchConfidenceLevel, string> = {
  high: 'Alta',
  medium: 'Média',
  low: 'Baixa',
};

const SENIORITY_LABELS: Record<MatchRankingItem['seniority'], string> = {
  junior: 'Júnior',
  pleno: 'Pleno',
  senior: 'Sênior',
  staff: 'Staff',
};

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

export function MatchExplainDrawer({
  jobId,
  jobTitle,
  talentId,
  rankingVersion,
  onClose,
}: MatchExplainDrawerProps) {
  const titleId = useId();
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [errorMessage, setErrorMessage] = useState('');
  const [data, setData] = useState<MatchExplanationResponse | null>(null);

  const fetchExplanation = useCallback(
    async (signal?: AbortSignal) => {
      setStatus('loading');
      setErrorMessage('');
      setData(null);
      try {
        const query = rankingVersion ? `?ranking_version=${encodeURIComponent(String(rankingVersion))}` : '';
        const response = await fetch(
          `/api/jobs/${encodeURIComponent(jobId)}/matches/explain/${encodeURIComponent(talentId)}${query}`,
          { cache: 'no-store', signal },
        );
        if (!response.ok) {
          let message = 'Não foi possível carregar a explicação do match.';
          try {
            const payload = (await response.json()) as Record<string, unknown>;
            if (typeof payload.error === 'string' && payload.error.trim().length > 0) {
              message = payload.error.trim();
            }
          } catch {
            // Keep default Portuguese message
          }
          setData(null);
          setErrorMessage(message);
          setStatus('error');
          return;
        }
        const payload = MatchExplanationResponseSchema.parse(await response.json());
        if (payload.job_id !== jobId || (payload.talent_id !== talentId && !payload.talent_id.includes('*'))) {
          throw new Error('A resposta da explicação não corresponde aos identificadores solicitados.');
        }
        if (
          rankingVersion !== undefined &&
          rankingVersion !== null &&
          payload.ranking?.ranking_version !== rankingVersion
        ) {
          throw new Error('A resposta da explicação não corresponde à versão de ranking solicitada.');
        }
        setData(payload);
        setStatus('ready');
      } catch (error) {
        if (!isAbortError(error)) {
          setData(null);
          setErrorMessage('Resposta inválida ou falha de rede ao carregar a explicação.');
          setStatus('error');
        }
      }
    },
    [jobId, rankingVersion, talentId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchExplanation(controller.signal);
    return () => controller.abort();
  }, [fetchExplanation]);

  useEffect(() => {
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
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
        if (document.activeElement === first || !drawerRef.current.contains(document.activeElement)) {
          event.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last || !drawerRef.current.contains(document.activeElement)) {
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

  const item = data?.item ?? null;
  const factorSum = item ? item.factors.reduce((acc, factor) => acc + factor.contribution, 0) : 0;

  return (
    <div className="match-drawer-backdrop" role="presentation" onClick={onClose}>
      <div
        ref={drawerRef}
        className="match-explain-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="match-drawer-head">
          <div className="match-drawer-title">
            <span className="match-drawer-eyebrow">
              Explicação do match · {jobTitle}
            </span>
            <h2 id={titleId}>{item ? item.display_name : talentId}</h2>
            {item ? (
              <p>
                {item.role} · {SENIORITY_LABELS[item.seniority]} · {item.location}
              </p>
            ) : null}
          </div>
          <button ref={closeButtonRef} type="button" aria-label="Fechar" onClick={onClose}>
            ×
          </button>
        </div>

        <div className="match-drawer-body">
          {status === 'loading' ? (
            <div className="match-state-box">Carregando decomposição do score…</div>
          ) : null}

          {status === 'error' ? (
            <div className="match-alert warning" role="alert">
              <strong>{errorMessage}</strong>
              <button
                type="button"
                className="match-secondary-btn"
                onClick={() => void fetchExplanation()}
              >
                Tentar novamente
              </button>
            </div>
          ) : null}

          {status === 'ready' && data && item ? (
            <>
              <section className="match-explain-summary">
                <div className="match-explain-score-card">
                  <span>Score Final</span>
                  <strong>{item.score}</strong>
                  <small>de 100</small>
                </div>
                <div className="match-explain-metrics">
                  <div>
                    <span>Rank atual</span>
                    <strong>
                      #{item.rank}
                      {item.previous_rank ? <small> (anterior #{item.previous_rank})</small> : null}
                    </strong>
                  </div>
                  <div>
                    <span>Δ Rank</span>
                    <strong
                      className={`match-delta ${
                        item.rank_delta !== null && item.rank_delta > 0
                          ? 'up'
                          : item.rank_delta !== null && item.rank_delta < 0
                            ? 'down'
                            : 'flat'
                      }`}
                    >
                      {formatRankDelta(item.rank_delta)}
                    </strong>
                  </div>
                  <div>
                    <span>Δ Score</span>
                    <strong>{formatScoreDelta(item.score_delta)}</strong>
                  </div>
                  <div>
                    <span>Algoritmo</span>
                    <strong>
                      <span className="match-tag">
                        {data.ranking?.algorithm_version ?? 'ats-explain-v1'}
                      </span>
                    </strong>
                  </div>
                </div>
              </section>

              <section className="match-explain-confidence">
                <div className="match-explain-confidence-head">
                  <span>Confiança dos dados</span>
                  <span className={`match-confidence-pill ${item.confidence.level}`}>
                    {CONFIDENCE_LABELS[item.confidence.level]} ({Math.round(item.confidence.score * 100)}%)
                  </span>
                </div>
                <div className="match-signals-grid">
                  <div>
                    <small>Sinais presentes ({item.confidence.present_signals.length})</small>
                    <div className="match-chip-list">
                      {item.confidence.present_signals.length > 0 ? (
                        item.confidence.present_signals.map((signal) => (
                          <span className="match-chip present" key={signal}>{signal}</span>
                        ))
                      ) : (
                        <span className="match-subtext">Nenhum sinal informado</span>
                      )}
                    </div>
                  </div>
                  <div>
                    <small>Sinais ausentes ({item.confidence.missing_signals.length})</small>
                    <div className="match-chip-list">
                      {item.confidence.missing_signals.length > 0 ? (
                        item.confidence.missing_signals.map((signal) => (
                          <span className="match-chip missing" key={signal}>{signal}</span>
                        ))
                      ) : (
                        <span className="match-subtext">Todos os sinais disponíveis</span>
                      )}
                    </div>
                  </div>
                </div>
              </section>

              <section className="match-subsection">
                <h3>Decomposição por fator</h3>
                <div className="match-factor-list">
                  {item.factors.map((factor) => {
                    const meta = FACTOR_META[factor.factor];
                    const fillPct = factor.weight > 0 ? Math.min(100, (factor.contribution / factor.weight) * 100) : 0;
                    return (
                      <article className="match-factor-card" key={factor.factor}>
                        <div className="match-factor-head">
                          <strong>{meta.label}</strong>
                          <span>
                            <b>{factor.contribution}</b> / {factor.weight} pts
                          </span>
                        </div>
                        <div className="match-weight-bar-track" aria-hidden="true">
                          <div
                            className="match-weight-bar-fill"
                            style={{ width: `${fillPct}%`, backgroundColor: meta.color }}
                          />
                        </div>
                        <p className="match-factor-rationale">{factor.rationale_pt}</p>
                        {(factor.matched_items.length > 0 || factor.missing_items.length > 0) ? (
                          <div className="match-factor-tags">
                            {factor.matched_items.map((tag) => (
                              <span className="match-chip matched" key={`m-${factor.factor}-${tag}`}>
                                {tag}
                              </span>
                            ))}
                            {factor.missing_items.map((tag) => (
                              <span className="match-chip missing" key={`x-${factor.factor}-${tag}`}>
                                {tag}
                              </span>
                            ))}
                          </div>
                        ) : null}
                      </article>
                    );
                  })}
                </div>
                <div className="match-reconciliation-line">
                  Soma das contribuições: <strong>{factorSum}</strong> = Score final (<strong>{item.score}</strong>)
                  {data.ranking ? <span> · Ranking v{data.ranking.ranking_version}</span> : <span> · Cálculo ao vivo</span>}
                </div>
              </section>

              <section className="match-subsection">
                <h3>Lacunas identificadas</h3>
                <div className="match-gaps-card">
                  <div>
                    <small>Skills ausentes</small>
                    {item.gaps.missing_skills.length > 0 ? (
                      <div className="match-chip-list">
                        {item.gaps.missing_skills.map((skill) => (
                          <span className="match-chip missing" key={skill}>{skill}</span>
                        ))}
                      </div>
                    ) : (
                      <span className="match-subtext">Nenhuma skill exigida ausente</span>
                    )}
                  </div>
                  <div>
                    <small>Senioridade</small>
                    <span>
                      {item.gaps.seniority_gap
                        ? `Vaga: ${SENIORITY_LABELS[item.gaps.seniority_gap.job]} · Talento: ${SENIORITY_LABELS[item.gaps.seniority_gap.talent]} (Δ ${item.gaps.seniority_gap.delta > 0 ? `+${item.gaps.seniority_gap.delta}` : item.gaps.seniority_gap.delta})`
                        : 'Alinhada com a vaga'}
                    </span>
                  </div>
                  <div>
                    <small>Localização</small>
                    <span>
                      {item.gaps.location_mismatch
                        ? 'Diferente do local/modalidade da vaga'
                        : 'Compatível'}
                    </span>
                  </div>
                  {item.gaps.data_gaps.length > 0 ? (
                    <div>
                      <small>Lacunas de dados</small>
                      <div className="match-chip-list">
                        {item.gaps.data_gaps.map((gap) => (
                          <span className="match-chip missing" key={gap}>{gap}</span>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              </section>

              <aside className="match-lgpd-notice" aria-label="Aviso de transparência LGPD">
                <span className="match-lgpd-badge">LGPD Art. 20</span>
                <p>
                  Apoio à decisão com supervisão humana. Este score é determinístico e não utiliza
                  atributos protegidos nem o texto livre do resumo.
                </p>
              </aside>

              <div className="match-drawer-actions">
                <button
                  type="button"
                  disabled
                  aria-disabled="true"
                  title="Prévia visual: o avanço do candidato ainda não executa uma ação neste drawer."
                >
                  Avançar Candidato
                </button>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
