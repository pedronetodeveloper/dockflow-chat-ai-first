'use client';

import { useEffect, useRef } from 'react';
import { CheckCircle2, LoaderCircle, TriangleAlert, UserCheck } from 'lucide-react';
import type { ToolConfirmationChallenge } from '@/lib/agent/confirmationContract';

export type PendingConfirmationChallenge = ToolConfirmationChallenge;

interface ConfirmHumanModalProps {
  open: boolean;
  challenge: PendingConfirmationChallenge | null;
  status?: 'pending' | 'busy' | 'expired' | 'completed' | 'failed';
  error?: string | null;
  onConfirm: () => void;
  onClose: () => void;
  title?: string;
  description?: string;
}

export function ConfirmHumanModal({
  open,
  challenge,
  status = 'pending',
  error,
  onConfirm,
  onClose,
  title = 'Confirmação Humana Obrigatória',
  description = 'Deseja registrar este candidato no sistema?',
}: ConfirmHumanModalProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const busyRef = useRef(status === 'busy');
  const onCloseRef = useRef(onClose);
  const busy = status === 'busy';
  const completed = status === 'completed';
  const expired = status === 'expired';
  const failed = status === 'failed';
  busyRef.current = busy;
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open || !challenge) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    closeButtonRef.current?.focus();

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        if (!busyRef.current) onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab' || !panelRef.current) return;
      const focusable = Array.from(
        panelRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusable.length === 0) {
        event.preventDefault();
        panelRef.current.focus();
        return;
      }
      if (!panelRef.current.contains(document.activeElement)) {
        event.preventDefault();
        focusable[0]!.focus();
        return;
      }
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      previouslyFocused?.focus();
    };
  }, [challenge, open]);

  useEffect(() => {
    if (open && challenge && (completed || expired || failed)) {
      closeButtonRef.current?.focus();
    }
  }, [challenge, completed, expired, failed, open]);

  if (!open || !challenge) return null;

  return (
    <div
      className="fixed inset-0 bg-slate-900/40 backdrop-blur-[2px] z-50 flex items-center justify-center p-4"
      onClick={() => !busy && onClose()}
      role="dialog"
      aria-modal="true"
      aria-busy={busy}
      aria-labelledby="confirm-modal-title"
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-sm p-6 text-center fade-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-12 h-12 rounded-full bg-blue-50 text-blue-600 flex items-center justify-center mx-auto mb-3 border border-blue-100">
          {busy ? (
            <LoaderCircle className="w-6 h-6 animate-spin" />
          ) : completed ? (
            <CheckCircle2 className="w-6 h-6 text-emerald-600" />
          ) : expired || failed ? (
            <TriangleAlert className="w-6 h-6 text-amber-600" />
          ) : (
            <UserCheck className="w-6 h-6" />
          )}
        </div>
        <h3 id="confirm-modal-title" className="text-base font-bold text-slate-900">
          {completed
            ? challenge.tool === 'talent_register_from_document'
              ? 'Registro concluído'
              : 'Operação concluída'
            : expired
              ? 'Confirmação expirada'
              : failed
                ? 'Confirmação encerrada'
                : title}
        </h3>
        <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">
          {completed
            ? 'A operação foi executada e registrada no audit trail.'
            : failed
              ? 'A confirmação foi encerrada e não pode ser repetida.'
              : expired
                ? 'O prazo desta confirmação terminou antes da autorização.'
                : challenge.review_summary || description}
        </p>
        {!completed && !expired && !failed ? (
          <p className="mt-3 rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-[11px] leading-relaxed text-blue-800">
            Esta ação será registrada nos audit_logs e protegida por confirmação única com Redis One-Time Lock.
          </p>
        ) : null}
        {!completed ? (
          <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3 text-left">
            <div className="text-[10px] font-semibold uppercase text-slate-500">Vaga alvo</div>
            <code className="mt-1 block break-all text-xs font-semibold text-slate-800">
              {challenge.review_details.target_job_id}
            </code>
            <dl className="mt-3 space-y-2">
              {challenge.review_details.fields.map((field) => (
                <div key={`${field.label}-${field.value}`}>
                  <dt className="flex items-center justify-between gap-2 text-[10px] text-slate-500">
                    <span>{field.label}</span>
                    <span
                      className={`rounded px-1.5 py-0.5 font-medium ${
                        field.sensitivity === 'masked'
                          ? 'bg-amber-50 text-amber-700'
                          : 'bg-emerald-50 text-emerald-700'
                      }`}
                    >
                      {field.sensitivity === 'masked' ? 'Mascarado' : 'Não sensível'}
                    </span>
                  </dt>
                  <dd className="mt-0.5 break-words text-xs font-medium text-slate-800">
                    {field.value}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        ) : null}
        {error ? (
          <p className="mt-3 rounded bg-red-50 px-3 py-2 text-xs text-red-700" role="alert">
            {error}
          </p>
        ) : null}
        <div className="mt-5 flex flex-col gap-2">
          {!completed && !expired && !failed ? (
            <button
              type="button"
              onClick={onConfirm}
              disabled={busy}
              className="w-full py-2.5 bg-docflow-blue hover:bg-blue-700 disabled:opacity-60 text-white rounded-xl text-xs font-semibold shadow-sm transition-colors"
            >
              {busy ? 'Confirmando...' : 'Confirmar'}
            </button>
          ) : null}
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            disabled={busy}
            className="w-full py-2.5 bg-white hover:bg-slate-50 disabled:opacity-60 text-slate-700 border border-slate-200 rounded-xl text-xs font-medium transition-colors"
          >
            {completed || expired || failed ? 'Fechar' : 'Cancelar'}
          </button>
        </div>
      </div>
    </div>
  );
}
