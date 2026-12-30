'use client';

import { useEffect, useRef, useState } from 'react';
import {
  BarChart2,
  FileSearch,
  Lock,
  Network,
  RefreshCw,
  Search,
  Shield,
  X,
} from 'lucide-react';
import type { MainView } from '@/components/layout/TopNavBar';

type HrTab = 'detalhes' | 'triagem' | 'constelacao' | 'match';

export interface PipelineStageSummary {
  label: string;
  count: number;
  danger?: boolean;
}

interface HrConsolePanelProps {
  open: boolean;
  onClose: () => void;
  onRefresh: () => void;
  onSelectView: (view: MainView) => void;
  onOpenMatchDrawer: () => void;
  onOpenConfirm: () => void;
  onRunQuickSearch: () => void;
  healthStatus: 'loading' | 'ready' | 'degraded' | 'error' | 'timeout';
  apiStatus: string | null;
  serviceStatus: string | null;
  persistenceStatus: string;
  pipelineSummary: PipelineStageSummary[] | null;
  constellationStats: { nodes: number; orphans: number; skills: string[] } | null;
  featuredMatch: { name: string; role: string; score: number } | null;
  featuredMatchStatus: 'loading' | 'ready' | 'empty' | 'error' | 'timeout';
}

export function HrConsolePanel({
  open,
  onClose,
  onRefresh,
  onSelectView,
  onOpenMatchDrawer,
  onOpenConfirm,
  onRunQuickSearch,
  healthStatus,
  apiStatus,
  serviceStatus,
  persistenceStatus,
  pipelineSummary,
  constellationStats,
  featuredMatch,
  featuredMatchStatus,
}: HrConsolePanelProps) {
  const [activeTab, setActiveTab] = useState<HrTab>('detalhes');
  const [toolQuery, setToolQuery] = useState('');
  const [isOverlayDrawer, setIsOverlayDrawer] = useState(false);
  const panelRef = useRef<HTMLElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const mediaQuery = window.matchMedia('(max-width: 1023px)');
    const syncDrawerMode = () => setIsOverlayDrawer(mediaQuery.matches);
    syncDrawerMode();
    mediaQuery.addEventListener('change', syncDrawerMode);
    return () => mediaQuery.removeEventListener('change', syncDrawerMode);
  }, []);

  useEffect(() => {
    if (!open || !isOverlayDrawer) return;
    const previousFocus = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const focusFrame = window.requestAnimationFrame(() => closeButtonRef.current?.focus());

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;

      const focusable = panelRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
      );
      if (!focusable?.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.removeEventListener('keydown', onKeyDown);
      previousFocus?.focus();
    };
  }, [isOverlayDrawer, onClose, open]);

  if (!open) return null;

  const tools = [
    {
      id: 'docs',
      keywords: 'listar documentos pdf',
      label: 'Listar Documentos',
      icon: FileSearch,
      tone: 'bg-blue-50 text-blue-600',
      hover: 'hover:border-blue-300 hover:bg-blue-50/50',
      onClick: onRunQuickSearch,
    },
    {
      id: 'match',
      keywords: 'match explicavel lgpd',
      label: 'Match Explicável',
      icon: BarChart2,
      tone: 'bg-emerald-50 text-emerald-600',
      hover: 'hover:border-emerald-300 hover:bg-emerald-50/50',
      onClick: onOpenMatchDrawer,
    },
    {
      id: 'graph',
      keywords: 'gerenciar grafo constelacao',
      label: 'Gerenciar Grafo',
      icon: Network,
      tone: 'bg-indigo-50 text-indigo-600',
      hover: 'hover:border-blue-300 hover:bg-blue-50/50',
      onClick: () => onSelectView('constellation'),
    },
    {
      id: 'audit',
      keywords: 'audit logs seguranca',
      label: 'Audit Logs',
      icon: Shield,
      tone: 'bg-amber-50 text-amber-600',
      hover: 'hover:border-amber-300 hover:bg-amber-50/50',
      onClick: () => onSelectView('architecture'),
    },
    {
      id: 'lock',
      keywords: 'one-time lock redis confirmacao',
      label: 'One-Time Lock',
      icon: Lock,
      tone: 'bg-purple-50 text-purple-600',
      hover: 'hover:border-blue-300 hover:bg-blue-50/50',
      onClick: onOpenConfirm,
    },
  ];

  const q = toolQuery.trim().toLowerCase();
  const visibleTools = q
    ? tools.filter((t) => t.keywords.includes(q) || t.label.toLowerCase().includes(q))
    : tools;
  const healthStateTone =
    healthStatus === 'ready'
      ? 'bg-emerald-500'
      : healthStatus === 'degraded'
        ? 'bg-amber-500'
        : healthStatus === 'loading'
          ? 'bg-slate-400 animate-pulse'
          : 'bg-red-500';
  const healthStateMessage =
    healthStatus === 'loading'
      ? 'Carregando status de saúde.'
      : healthStatus === 'timeout'
        ? 'Tempo limite excedido ao consultar a saúde.'
        : healthStatus === 'error'
          ? 'Status de saúde indisponível.'
          : healthStatus === 'degraded'
            ? 'O serviço de saúde respondeu em modo degradado.'
            : 'O serviço de saúde respondeu com sucesso.';
  const displayHealthField = (value: string | null) =>
    healthStatus === 'loading' ? 'CARREGANDO' : (value ?? 'INDISPONÍVEL');

  const tabs: Array<{ id: HrTab; label: string }> = [
    { id: 'detalhes', label: 'Detalhes' },
    { id: 'triagem', label: 'Triagem' },
    { id: 'constelacao', label: 'Constelação' },
    { id: 'match', label: 'Match' },
  ];

  return (
    <>
      {isOverlayDrawer && (
        <button
          type="button"
          className="fixed inset-x-0 bottom-0 top-14 z-30 bg-slate-900/40 backdrop-blur-[2px] lg:hidden"
          onClick={onClose}
          aria-label="Fechar HR Console pelo plano de fundo"
          tabIndex={-1}
        />
      )}
      <aside
        ref={panelRef}
        role={isOverlayDrawer ? 'dialog' : undefined}
        aria-modal={isOverlayDrawer || undefined}
        aria-label="HR Console"
        className="fixed bottom-0 right-0 top-14 z-40 flex w-[280px] max-w-[calc(100vw-48px)] flex-col border-l border-slate-200 bg-white shadow-2xl sm:w-[300px] lg:static lg:z-20 lg:shrink-0 lg:shadow-none"
      >
      <div className="p-3.5 border-b border-slate-200 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-900">HR Console</h2>
        <div className="flex items-center gap-1 text-slate-400">
          <button
            type="button"
            onClick={onRefresh}
            className="p-1 hover:bg-slate-100 rounded transition-colors"
            title="Sincronizar HR Console"
            aria-label="Sincronizar HR Console"
            disabled={healthStatus === 'loading'}
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            className="p-1 hover:bg-slate-100 rounded transition-colors"
            title="Fechar HR Console"
            aria-label="Fechar HR Console"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Tool Search */}
      <div className="p-3 border-b border-slate-100">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={toolQuery}
            onChange={(e) => setToolQuery(e.target.value)}
            placeholder="Buscar de tools..."
            aria-label="Buscar tools no HR Console"
            className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs outline-none focus:border-blue-400 text-slate-800 placeholder:text-slate-400"
          />
        </div>
      </div>

      {/* Tabs */}
      <div
        className="ui-tab-list flex border-b border-slate-100 px-3 text-[11px] font-medium"
        role="tablist"
        aria-label="Seções do HR Console"
      >
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(tab.id)}
              className={`py-2 px-2 border-b-2 transition-colors ${
                active
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      <div key={activeTab} className="ui-tab-panel p-3 flex-1 overflow-y-auto space-y-4">
        {activeTab === 'detalhes' && (
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-2">
              {visibleTools.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={item.onClick}
                    className={`docflow-motion-card flex flex-col items-center p-2.5 rounded-xl border border-slate-200 text-center gap-1.5 ${item.hover}`}
                  >
                    <div
                      className={`w-8 h-8 rounded-lg flex items-center justify-center ${item.tone}`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    <span className="text-[10px] font-medium text-slate-700 leading-tight">
                      {item.label}
                    </span>
                  </button>
                );
              })}
              {visibleTools.length === 0 && (
                <p className="col-span-3 py-3 text-center text-[10px] text-slate-500" role="status">
                  Nenhuma tool corresponde à busca.
                </p>
              )}
            </div>

            <div
              className="docflow-motion-card bg-slate-50 rounded-xl border border-slate-200 p-3"
              aria-live="polite"
              aria-busy={healthStatus === 'loading'}
            >
              <div className="flex items-center justify-between mb-2">
                <span className="text-[11px] font-semibold text-slate-800">
                  Status de Segurança
                </span>
                <span className={`w-2 h-2 rounded-full ${healthStateTone}`} />
              </div>
              <span className="sr-only">{healthStateMessage}</span>
              <div className="space-y-1.5 text-[10px] text-slate-600">
                <div className="flex justify-between gap-3">
                  <span>Serviço:</span>
                  <span className="font-mono text-slate-800 font-bold uppercase truncate">
                    {displayHealthField(serviceStatus)}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span>API:</span>
                  <span className="font-mono text-slate-800 font-bold uppercase truncate">
                    {displayHealthField(apiStatus)}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span>Persistência:</span>
                  <span className="font-mono text-slate-800 font-bold uppercase truncate">
                    {displayHealthField(persistenceStatus || null)}
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'triagem' && (
          <div className="space-y-3">
            <div className="docflow-motion-card bg-blue-50/60 border border-blue-100 rounded-xl p-3 text-xs">
              <div className="font-semibold text-blue-900 mb-1">Resumo da Pipeline</div>
              <p className="text-[10px] text-blue-700">
                Arraste os cards no ProcessBoard ou clique abaixo para abrir.
              </p>
            </div>
            <div className="space-y-2 text-xs">
              {pipelineSummary === null && (
                <p className="py-3 text-center text-[10px] text-slate-500" role="status">
                  Carregando resumo da pipeline...
                </p>
              )}
              {pipelineSummary?.map((stage) => (
                <div
                  key={stage.label}
                  className={`flex items-center justify-between p-2.5 border rounded-lg ${
                    stage.danger
                      ? 'bg-red-50 border-red-200'
                      : 'bg-white border-slate-200'
                  }`}
                >
                  <span
                    className={`font-medium ${stage.danger ? 'text-red-700' : 'text-slate-700'}`}
                  >
                    {stage.label}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                      stage.danger
                        ? 'bg-white text-red-600 border border-red-200'
                        : 'bg-slate-100 text-slate-700'
                    }`}
                  >
                    {stage.count}
                  </span>
                </div>
              ))}
              {pipelineSummary?.length === 0 && (
                <p className="py-3 text-center text-[10px] text-slate-500" role="status">
                  Nenhum processo foi retornado para esta conta.
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => onSelectView('board')}
              className="w-full py-2 bg-docflow-blue hover:bg-blue-700 text-white rounded-lg text-xs font-medium transition-colors"
            >
              Abrir ProcessBoard Completo
            </button>
          </div>
        )}

        {activeTab === 'constelacao' && (
          <div className="space-y-3">
            <div className="docflow-motion-card bg-slate-50 border border-slate-200 rounded-xl p-3 text-xs space-y-2">
              <div className="font-semibold text-slate-800">ContextualConstellation</div>
              {constellationStats ? (
                <>
                  <p className="text-[10px] text-slate-500">
                    {constellationStats.nodes} nós mapeados · {constellationStats.orphans} nó(s)
                    órfão(s) aguardando revisão.
                  </p>
                  <div className="flex flex-wrap gap-1.5 text-[10px]">
                    {constellationStats.skills.slice(0, 4).map((skill) => (
                      <span
                        key={skill}
                        className="px-2 py-0.5 rounded bg-blue-100 text-blue-700 font-medium"
                      >
                        {skill}
                      </span>
                    ))}
                  </div>
                </>
              ) : (
                <p className="text-[10px] text-slate-500" role="status">
                  Carregando resumo da constelação...
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => onSelectView('constellation')}
              className="w-full py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-medium transition-colors"
            >
              Explorar Grafo Interativo
            </button>
          </div>
        )}

        {activeTab === 'match' && (
          <div className="space-y-3">
            <div className="docflow-motion-card p-3 rounded-xl bg-emerald-50/70 border border-emerald-200 text-center">
              <div className="text-[10px] font-medium text-emerald-800">
                {featuredMatchStatus === 'loading' && 'Carregando match autorizado...'}
                {featuredMatchStatus === 'timeout' && 'Tempo limite ao carregar o match.'}
                {featuredMatchStatus === 'error' && 'Match indisponível.'}
                {featuredMatchStatus === 'empty' && 'Nenhum match foi retornado.'}
                {featuredMatchStatus === 'ready' && featuredMatch
                  ? `${featuredMatch.name} · ${featuredMatch.role}`
                  : null}
              </div>
              <div className="text-2xl font-bold text-slate-900 mt-0.5">
                {featuredMatch ? featuredMatch.score : '—'}
                {featuredMatch && (
                  <span className="text-sm text-slate-400 font-normal">/100</span>
                )}
              </div>
              <div className="text-[10px] text-emerald-700 mt-1">
                Explicabilidade LGPD · Art. 20
              </div>
            </div>
            <button
              type="button"
              onClick={onOpenMatchDrawer}
              className="w-full py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-medium transition-colors"
            >
              Abrir MatchExplainDrawer
            </button>
          </div>
        )}
      </div>
      </aside>
    </>
  );
}
