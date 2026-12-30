'use client';

import { CheckSquare, X } from 'lucide-react';

export interface ImportPreviewRow {
  id: string;
  name: string;
  rule: string;
  blocked: boolean;
  actionLabel: string;
}

interface PrototypeImportModalProps {
  open: boolean;
  onClose: () => void;
  onConfirm: (approvedCount: number, blockedCount: number) => void;
  rows: ImportPreviewRow[];
}

export function PrototypeImportModal({
  open,
  onClose,
  onConfirm,
  rows,
}: PrototypeImportModalProps) {
  if (!open) return null;

  const approvedCount = rows.filter((r) => !r.blocked).length;
  const blockedCount = rows.filter((r) => r.blocked).length;

  return (
    <div
      className="fixed inset-0 bg-slate-900/40 backdrop-blur-[2px] z-50 flex items-center justify-center p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="ImportWizardModal"
    >
      <div
        className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-2xl overflow-hidden fade-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="p-4 border-b border-slate-200 flex items-center justify-between bg-slate-50/70">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              ImportWizardModal · Importação CSV
            </h3>
            <p className="text-[11px] text-slate-500">
              Validação de PII automática antes da persistência
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 hover:bg-slate-200/70 rounded-lg text-slate-500 transition-colors"
            aria-label="Fechar modal de importação"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4">
          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-medium">
                  <th className="p-2.5">Status</th>
                  <th className="p-2.5">Candidato</th>
                  <th className="p-2.5">Validação / Regra</th>
                  <th className="p-2.5 text-right">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((row) =>
                  row.blocked ? (
                    <tr key={row.id} className="bg-red-50/70">
                      <td className="p-2.5">
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-100 text-red-700 font-mono text-[10px]">
                          pii_blocked
                        </span>
                      </td>
                      <td className="p-2.5 font-medium text-red-900">{row.name}</td>
                      <td className="p-2.5 text-red-700 font-medium">{row.rule}</td>
                      <td className="p-2.5 text-right text-red-600 font-medium">
                        {row.actionLabel}
                      </td>
                    </tr>
                  ) : (
                    <tr key={row.id} className="hover:bg-slate-50">
                      <td className="p-2.5">
                        <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                          <CheckSquare className="w-3.5 h-3.5" /> Aprovado
                        </span>
                      </td>
                      <td className="p-2.5 font-medium text-slate-800">{row.name}</td>
                      <td className="p-2.5 text-slate-500">{row.rule}</td>
                      <td className="p-2.5 text-right text-emerald-600 font-medium">
                        {row.actionLabel}
                      </td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="p-4 border-t border-slate-100 flex items-center justify-between bg-slate-50/50">
          <span className="text-[11px] text-slate-500">
            {approvedCount} registros aprovados · {blockedCount} bloqueado(s) por política PII
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-1.5 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-lg text-xs font-medium transition-colors"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={() => onConfirm(approvedCount, blockedCount)}
              className="px-4 py-1.5 bg-docflow-blue hover:bg-blue-700 text-white rounded-lg text-xs font-semibold shadow-sm transition-colors"
            >
              Confirmar
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
