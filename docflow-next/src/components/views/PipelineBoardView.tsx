'use client';

import { useState } from 'react';
import {
  CheckCircle,
  FileSpreadsheet,
  FileText,
  ShieldCheck,
  Upload,
} from 'lucide-react';

export type BoardColumnId = 'aplicado' | 'triagem' | 'entrevista' | 'bloqueado';

export interface PipelineCardItem {
  id: string;
  name: string;
  role: string;
  score: string;
  source: 'pdf' | 'csv' | 'audit' | 'interview' | 'pii';
  metaLabel: string;
  column: BoardColumnId;
}

interface PipelineBoardViewProps {
  cards: PipelineCardItem[];
  onMoveCard: (cardId: string, toColumn: BoardColumnId) => void;
  onOpenImport: () => void;
  onOpenMatchDrawer: () => void;
}

const COLUMNS: Array<{ id: BoardColumnId; title: string; danger?: boolean }> = [
  { id: 'aplicado', title: 'Aplicado' },
  { id: 'triagem', title: 'Triagem' },
  { id: 'entrevista', title: 'Entrevista' },
  { id: 'bloqueado', title: 'Bloqueado (PII)', danger: true },
];

export function PipelineBoardView({
  cards,
  onMoveCard,
  onOpenImport,
  onOpenMatchDrawer,
}: PipelineBoardViewProps) {
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<BoardColumnId | null>(null);

  return (
    <div className="flex-1 flex flex-col h-full w-full overflow-hidden bg-[#f8fafc] fade-in">
      <div className="p-4 border-b border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            ProcessBoard · Pipeline de Talentos
          </h2>
          <p className="text-[11px] text-slate-500">
            Acompanhamento de candidatos com rastreabilidade completa
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenImport}
            className="px-3 py-1.5 bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors"
          >
            <Upload className="w-3.5 h-3.5" /> Importar CSV
          </button>
          <button
            type="button"
            onClick={onOpenMatchDrawer}
            className="px-3 py-1.5 bg-white text-slate-700 hover:bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" /> Explicabilidade LGPD
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-x-auto p-4">
        <div className="flex gap-4 h-full min-w-[820px]">
          {COLUMNS.map((col) => {
            const colCards = cards.filter((c) => c.column === col.id);
            const isOver = dragOverCol === col.id;
            const colBase = col.danger
              ? 'bg-red-50/60 border-red-200/80'
              : 'bg-slate-100/80 border-slate-200/80';

            return (
              <div
                key={col.id}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOverCol(col.id);
                }}
                onDragLeave={() => setDragOverCol((cur) => (cur === col.id ? null : cur))}
                onDrop={(e) => {
                  e.preventDefault();
                  const id = e.dataTransfer.getData('text/plain') || draggedId;
                  setDragOverCol(null);
                  setDraggedId(null);
                  if (id) onMoveCard(id, col.id);
                }}
                className={`w-64 flex flex-col rounded-xl border p-2.5 transition-colors ${colBase} ${
                  isOver ? 'ring-2 ring-blue-400 bg-blue-50/70' : ''
                }`}
              >
                <div className="flex items-center justify-between px-1 pb-2.5">
                  <span
                    className={`text-xs font-semibold ${
                      col.danger ? 'text-red-700' : 'text-slate-700'
                    }`}
                  >
                    {col.title}
                  </span>
                  <span
                    className={`text-[10px] bg-white px-2 py-0.5 rounded-full font-medium border ${
                      col.danger
                        ? 'text-red-600 border-red-200'
                        : 'text-slate-500 border-slate-200'
                    }`}
                  >
                    {colCards.length}
                  </span>
                </div>

                <div className="space-y-2.5 flex-1 min-h-[120px]">
                  {colCards.map((card) => {
                    const isDragged = draggedId === card.id;
                    const isPii = card.source === 'pii';
                    return (
                      <div
                        key={card.id}
                        draggable
                        onDragStart={(e) => {
                          setDraggedId(card.id);
                          e.dataTransfer.setData('text/plain', card.id);
                        }}
                        onDragEnd={() => {
                          setDraggedId(null);
                          setDragOverCol(null);
                        }}
                        onClick={() => {
                          if (!isPii) onOpenMatchDrawer();
                        }}
                        className={`bg-white p-3 rounded-lg border shadow-sm cursor-grab active:cursor-grabbing transition-all ${
                          isPii
                            ? 'border-red-200 hover:border-red-400'
                            : 'border-slate-200 hover:border-blue-400'
                        } ${isDragged ? 'opacity-50 scale-95 ring-2 ring-blue-400' : ''}`}
                      >
                        <div className="flex items-center justify-between mb-1.5">
                          <span className="text-xs font-semibold text-slate-900">
                            {card.name}
                          </span>
                          <span
                            className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                              isPii
                                ? 'font-mono bg-red-100 text-red-700 font-medium'
                                : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            }`}
                          >
                            {card.score}
                          </span>
                        </div>
                        <p
                          className={`text-[11px] mb-2 ${
                            isPii ? 'text-red-600 text-[10px]' : 'text-slate-500'
                          }`}
                        >
                          {card.role}
                        </p>
                        {!isPii && (
                          <div className="flex items-center justify-between text-[10px] text-slate-400">
                            {card.source === 'pdf' && (
                              <span className="flex items-center gap-1">
                                <FileText className="w-3 h-3" /> {card.metaLabel}
                              </span>
                            )}
                            {card.source === 'csv' && (
                              <span className="flex items-center gap-1">
                                <FileSpreadsheet className="w-3 h-3" /> {card.metaLabel}
                              </span>
                            )}
                            {card.source === 'audit' && (
                              <span className="inline-flex items-center gap-1 text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded">
                                <CheckCircle className="w-3 h-3 text-emerald-500" />{' '}
                                {card.metaLabel}
                              </span>
                            )}
                            {card.source === 'interview' && (
                              <span className="text-blue-600 font-medium">
                                {card.metaLabel}
                              </span>
                            )}
                            {card.source === 'pdf' && (
                              <span className="text-blue-600 font-medium">Ver Match →</span>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
