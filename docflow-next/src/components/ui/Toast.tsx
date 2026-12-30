'use client';

import { AlertCircle, CheckCircle2, Info } from 'lucide-react';

export type ToastTone = 'success' | 'error' | 'info';

interface ToastProps {
  message: string | null;
  tone?: ToastTone;
}

export function Toast({ message, tone = 'success' }: ToastProps) {
  if (!message) return null;

  const Icon = tone === 'error' ? AlertCircle : tone === 'info' ? Info : CheckCircle2;
  const iconColor =
    tone === 'error' ? 'text-red-400' : tone === 'info' ? 'text-sky-400' : 'text-emerald-400';

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-5 right-5 z-[60] bg-slate-900 text-white px-4 py-2.5 rounded-xl shadow-lg text-xs font-medium flex items-center gap-2 fade-in"
    >
      <Icon className={`w-4 h-4 shrink-0 ${iconColor}`} />
      <span>{message}</span>
    </div>
  );
}
