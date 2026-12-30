'use client';

import { ShieldCheck, X } from 'lucide-react';

export interface MatchFactor {
  label: string;
  weight: string;
  value: string;
  percent: number;
  barClass: string;
  valueClass: string;
}

interface PrototypeMatchDrawerProps {
  open: boolean;
  onClose: () => void;
  onAdvance: () => void;
  candidateName: string;
  versionLabel?: string;
  finalScore: number;
  factors?: MatchFactor[];
}

const DEFAULT_FACTORS: MatchFactor[] = [
  {
    label: 'Fator 1: Competências',
    weight: '35%',
    value: '35%',
    percent: 100,
    barClass: 'bg-blue-600',
    valueClass: 'text-blue-600',
  },
  {
    label: 'Fator 2: Experiência',
    weight: '25%',
    value: '25%',
    percent: 100,
    barClass: 'bg-blue-500',
    valueClass: 'text-blue-600',
  },
  {
    label: 'Fator 3: Formação',
    weight: '15%',
    value: '12%',
    percent: 80,
    barClass: 'bg-indigo-500',
    valueClass: 'text-slate-700',
  },
  {
    label: 'Fator 4: Idiomas',
    weight: '15%',
    value: '10%',
    percent: 66,
    barClass: 'bg-sky-500',
    valueClass: 'text-slate-700',
  },
  {
    label: 'Fator 5: Match de Cultura',
    weight: '10%',
    value: '10%',
    percent: 100,
    barClass: 'bg-emerald-500',
    valueClass: 'text-slate-700',
  },
];

export function PrototypeMatchDrawer({
  open,
  onClose,
  onAdvance,
  candidateName,
  versionLabel = 'ats-explain-v1',
  finalScore,
  factors = DEFAULT_FACTORS,
}: PrototypeMatchDrawerProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-900/20 backdrop-blur-[1px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="MatchExplainDrawer"
    >
      <div
        className="w-full max-w-sm bg-white border-l border-slate-200 shadow-2xl h-full flex flex-col fade-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="p-4 border-b border-slate-200 flex items-center justify-between bg-slate-50/70">
          <div>
            <h3 className="text-sm font-bold text-slate-900">MatchExplainDrawer</h3>
            <p className="text-[10px] font-mono text-slate-500">
              {versionLabel} · {candidateName}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 hover:bg-slate-200/70 rounded-lg text-slate-500 transition-colors"
            aria-label="Fechar MatchExplainDrawer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {factors.map((f) => (
            <div key={f.label}>
              <div className="flex justify-between text-xs font-medium mb-1.5">
                <span className="text-slate-700">
                  {f.label} ({f.weight})
                </span>
                <span className={`font-bold ${f.valueClass}`}>{f.value}</span>
              </div>
              <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${f.barClass}`}
                  style={{ width: `${Math.min(100, Math.max(0, f.percent))}%` }}
                />
              </div>
            </div>
          ))}

          <div className="mt-6 p-4 rounded-xl bg-blue-50/70 border border-blue-200 text-center">
            <div className="text-xs font-medium text-blue-700 mb-1">Score Final</div>
            <div className="text-3xl font-bold text-slate-900">
              {finalScore}
              <span className="text-lg text-slate-400 font-normal">/100</span>
            </div>
            <div className="mt-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white border border-blue-200 text-[11px] font-medium text-blue-800">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
              Explicabilidade LGPD · Art. 20
            </div>
          </div>
        </div>

        <div className="p-4 border-t border-slate-200 bg-slate-50/50">
          <button
            type="button"
            onClick={onAdvance}
            className="w-full py-2.5 bg-docflow-blue hover:bg-blue-700 text-white rounded-xl text-xs font-semibold shadow-sm transition-colors"
          >
            Avançar Candidato
          </button>
        </div>
      </div>
    </div>
  );
}
