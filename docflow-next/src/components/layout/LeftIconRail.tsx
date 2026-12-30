'use client';

import {
  Kanban,
  Layers,
  MessageSquare,
  Network,
  Settings,
  ShieldCheck,
  Activity,
} from 'lucide-react';
import type { MainView } from '@/components/layout/TopNavBar';

interface LeftIconRailProps {
  mainView: MainView;
  onSelectView: (view: MainView) => void;
  onOpenMatchDrawer: () => void;
  onStatusClick: () => void;
}

export function LeftIconRail({
  mainView,
  onSelectView,
  onOpenMatchDrawer,
  onStatusClick,
}: LeftIconRailProps) {
  const railBtn = (active: boolean) =>
    `w-9 h-9 rounded-lg flex items-center justify-center transition-colors ${
      active
        ? 'bg-blue-50 text-blue-600 border border-blue-100'
        : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900'
    }`;

  return (
    <aside className="w-12 bg-white border-r border-slate-200 flex flex-col items-center py-3 gap-2 shrink-0 z-20">
      <button
        type="button"
        onClick={() => onSelectView('chat')}
        className={railBtn(mainView === 'chat')}
        title="Ártemis Chat & Recrutamento Auditável"
        aria-label="Ártemis Chat & Recrutamento Auditável"
      >
        <MessageSquare className="w-4 h-4" />
      </button>

      <button
        type="button"
        onClick={() => onSelectView('constellation')}
        className={railBtn(mainView === 'constellation')}
        title="ContextualConstellation (Grafo)"
        aria-label="ContextualConstellation (Grafo)"
      >
        <Network className="w-4 h-4" />
      </button>

      <button
        type="button"
        onClick={() => onSelectView('board')}
        className={railBtn(mainView === 'board')}
        title="ProcessBoard (Pipeline de Talentos)"
        aria-label="ProcessBoard (Pipeline de Talentos)"
      >
        <Kanban className="w-4 h-4" />
      </button>

      <button
        type="button"
        onClick={() => onSelectView('trace')}
        className={railBtn(mainView === 'trace')}
        title="Rastreio de conversas, tools e auditoria"
        aria-label="Rastreio de conversas, tools e auditoria"
      >
        <Activity className="w-4 h-4" />
      </button>

      <button
        type="button"
        onClick={() => onSelectView('architecture')}
        className={railBtn(mainView === 'architecture')}
        title="Arquitetura & Segurança (Audit Logs)"
        aria-label="Arquitetura & Segurança (Audit Logs)"
      >
        <Layers className="w-4 h-4" />
      </button>

      <div className="mt-auto flex flex-col gap-2">
        <button
          type="button"
          onClick={onOpenMatchDrawer}
          className="w-9 h-9 rounded-lg flex items-center justify-center text-emerald-600 hover:bg-emerald-50 transition-colors"
          title="MatchExplainDrawer (LGPD Art. 20)"
          aria-label="MatchExplainDrawer (LGPD Art. 20)"
        >
          <ShieldCheck className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onStatusClick}
          className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition-colors"
          title="Status de saúde e sessão"
          aria-label="Status de saúde e sessão"
        >
          <Settings className="w-4 h-4" />
        </button>
      </div>
    </aside>
  );
}
