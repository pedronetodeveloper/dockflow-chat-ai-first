'use client';

import { KeyRound, ShieldAlert, Zap } from 'lucide-react';

interface ArchitectureViewProps {
  persistenceStatus: string;
}

export function ArchitectureView({ persistenceStatus }: ArchitectureViewProps) {
  return (
    <div className="flex-1 flex flex-col h-full w-full overflow-y-auto p-6 bg-[#f8fafc] fade-in">
      <div className="max-w-4xl mx-auto w-full space-y-5">
        <div>
          <h2 className="text-base font-bold text-slate-900">
            Arquitetura em Camadas · DocFlow
          </h2>
          <p className="text-xs text-slate-500">
            Controle, rastreabilidade e velocidade em cada camada do sistema
          </p>
        </div>

        {/* Layer 1 */}
        <div className="docflow-motion-card bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2.5">
              <span className="w-7 h-7 rounded-lg bg-blue-600 text-white text-xs font-bold flex items-center justify-center">
                1
              </span>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Camada de Interface (React 19 · 100dvh)
                </h3>
                <p className="text-[11px] text-slate-500">
                  Next.js 16 · ToolLoopAgent · APIs REST auditadas
                </p>
              </div>
            </div>
            <span className="text-[10px] px-2 py-0.5 rounded bg-blue-50 text-blue-700 font-medium border border-blue-100">
              UI/UX
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100 font-medium text-slate-700">
              Ártemis Chat
            </div>
            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100 font-medium text-slate-700">
              HR Console
            </div>
            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100 font-medium text-slate-700">
              ContextualConstellation
            </div>
            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100 font-medium text-slate-700">
              MatchExplainDrawer
            </div>
          </div>
        </div>

        {/* Layer 2 */}
        <div className="docflow-motion-card bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2.5">
              <span className="w-7 h-7 rounded-lg bg-emerald-600 text-white text-xs font-bold flex items-center justify-center">
                2
              </span>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Camada de Fronteira & Segurança
                </h3>
                <p className="text-[11px] text-slate-500">
                  Política Fail-Closed · Autenticação HMAC-SHA256
                </p>
              </div>
            </div>
            <span className="text-[10px] px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 font-medium border border-emerald-100">
              Zero Trust
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="p-3 rounded-lg bg-slate-900 text-white flex items-center justify-between">
              <div>
                <div className="font-bold">FAIL-CLOSED</div>
                <div className="text-[10px] text-slate-400">HMAC-SHA256</div>
              </div>
              <ShieldAlert className="w-5 h-5 text-emerald-400" />
            </div>
            <div className="p-3 rounded-lg bg-blue-50 border border-blue-200 text-blue-900 flex items-center justify-between">
              <div>
                <div className="font-bold">Cofre AES-256-GCM</div>
                <div className="text-[10px] text-blue-700">Criptografia de PII</div>
              </div>
              <KeyRound className="w-5 h-5 text-blue-600" />
            </div>
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 flex items-center justify-between">
              <div>
                <div className="font-bold">Circuit Breaker</div>
                <div className="text-[10px] text-amber-700">Moderação · 5 falhas / 30s</div>
              </div>
              <Zap className="w-5 h-5 text-amber-600" />
            </div>
          </div>
        </div>

        {/* Layer 3 */}
        <div className="docflow-motion-card bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2.5">
              <span className="w-7 h-7 rounded-lg bg-slate-800 text-white text-xs font-bold flex items-center justify-center">
                3
              </span>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Persistência & Infraestrutura
                </h3>
                <p className="text-[11px] text-slate-500">
                  Armazenamento imutável e locks distribuídos ({persistenceStatus})
                </p>
              </div>
            </div>
            <span className="text-[10px] px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-medium border border-slate-200">
              Append-Only
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 flex items-center gap-3">
              <div className="w-8 h-8 rounded bg-emerald-100 text-emerald-700 flex items-center justify-center font-bold">
                M
              </div>
              <div>
                <div className="font-semibold text-slate-900">MongoDB 7</div>
                <div className="text-[10px] text-slate-500">audit_logs · Redação de PII</div>
              </div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 flex items-center gap-3">
              <div className="w-8 h-8 rounded bg-blue-100 text-blue-700 flex items-center justify-center font-bold">
                G
              </div>
              <div>
                <div className="font-semibold text-slate-900">GridFS</div>
                <div className="text-[10px] text-slate-500">documentos.pdf</div>
              </div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 flex items-center gap-3">
              <div className="w-8 h-8 rounded bg-red-100 text-red-700 flex items-center justify-center font-bold">
                R
              </div>
              <div>
                <div className="font-semibold text-slate-900">Redis 7</div>
                <div className="text-[10px] text-slate-500">One-Time Lock</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
