'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ChevronDown,
  CircleCheck,
  Clock3,
  Database,
  MessageSquare,
  RefreshCw,
  ShieldCheck,
  Wrench,
} from 'lucide-react';

interface SessionSummary {
  session_id: string;
  title: string;
  last_message_at: string;
  job_id: string | null;
}

interface SessionMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  created_at: string;
}

interface ArtemisTrace {
  trace_id: string;
  turn_id: string;
  tool_name: string | null;
  tool_names?: string[];
  tool_timings?: Array<{ tool_name: string; latency_ms: number; status: 'completed' | 'failed' }>;
  llm_latency_ms?: number | null;
  llm_response_chars?: number | null;
  status: 'started' | 'completed' | 'failed' | 'cancelled';
  latency_ms: number | null;
  result_count: number | null;
  citation_count: number;
  created_at: string;
}

interface AuditEntry {
  audit_id: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  outcome: 'success' | 'denied' | 'error';
  source: 'api' | 'agent_tool' | 'migration' | 'system';
  metadata: Record<string, unknown>;
  ts: string;
}

interface TraceViewProps {
  activeSessionId: string | null;
}

interface TimelineItem {
  id: string;
  kind: 'message' | 'trace' | 'audit';
  at: string;
  role: 'user' | 'assistant' | 'system' | 'trace' | 'audit';
  title: string;
  detail: string;
  tone: 'blue' | 'emerald' | 'amber' | 'red' | 'slate';
}

function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Data indisponível';
  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'medium',
  }).format(date);
}

function auditMatchesSession(entry: AuditEntry, sessionId: string) {
  if (entry.entity_id === sessionId) return true;
  const metadata = entry.metadata;
  return metadata.session_id === sessionId || metadata.sessionId === sessionId || metadata.turn_id === sessionId;
}

function formatTraceText(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/_([^_\n]+)_/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*[-+]\s+/gm, '• ')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/\bJOB_[A-Z0-9_-]+\b/g, 'a vaga disponível')
    .replace(/\bTAL_[A-Z0-9_-]+\b/g, 'o candidato');
}

function statusLabel(status: ArtemisTrace['status']) {
  if (status === 'completed') return 'Concluído';
  if (status === 'failed') return 'Falhou';
  if (status === 'cancelled') return 'Cancelado';
  return 'Iniciado';
}

export function TraceView({ activeSessionId }: TraceViewProps) {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState(activeSessionId ?? '');
  const [messages, setMessages] = useState<SessionMessage[]>([]);
  const [traces, setTraces] = useState<ArtemisTrace[]>([]);
  const [audits, setAudits] = useState<AuditEntry[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [errorMessage, setErrorMessage] = useState('');

  const loadTraceData = useCallback(async (sessionId?: string) => {
    setStatus('loading');
    setErrorMessage('');

    try {
      const [sessionsResponse, tracesResponse, auditResponse] = await Promise.all([
        fetch('/api/chat/sessions?limit=100', { cache: 'no-store' }),
        fetch('/api/chat/traces?limit=500', { cache: 'no-store' }),
        fetch('/api/audit-logs?limit=200', { cache: 'no-store' }),
      ]);

      if (!sessionsResponse.ok) throw new Error('Não foi possível listar as sessões da conversa.');

      const sessionsPayload = await sessionsResponse.json() as {
        sessions?: Array<Partial<SessionSummary>>;
      };
      const nextSessions = (sessionsPayload.sessions ?? []).filter((item): item is SessionSummary =>
        typeof item.session_id === 'string' &&
        typeof item.last_message_at === 'string' &&
        typeof item.title === 'string',
      );
      setSessions(nextSessions);

      const nextSelected = sessionId && nextSessions.some((item) => item.session_id === sessionId)
        ? sessionId
        : nextSessions.some((item) => item.session_id === activeSessionId)
          ? activeSessionId!
          : nextSessions[0]?.session_id ?? '';
      setSelectedSessionId(nextSelected);

      if (tracesResponse.ok) {
        const tracesPayload = await tracesResponse.json() as { traces?: ArtemisTrace[] };
        setTraces(Array.isArray(tracesPayload.traces) ? tracesPayload.traces : []);
      } else {
        setTraces([]);
      }

      if (auditResponse.ok) {
        const auditPayload = await auditResponse.json() as AuditEntry[];
        setAudits(Array.isArray(auditPayload) ? auditPayload : []);
      } else {
        setAudits([]);
      }

      if (nextSelected) {
        const sessionResponse = await fetch(`/api/chat/sessions/${encodeURIComponent(nextSelected)}`, {
          cache: 'no-store',
        });
        if (sessionResponse.ok) {
          const sessionPayload = await sessionResponse.json() as {
            messages?: SessionMessage[];
          };
          setMessages(Array.isArray(sessionPayload.messages) ? sessionPayload.messages : []);
        } else {
          setMessages([]);
        }
      } else {
        setMessages([]);
      }

      setStatus('ready');
    } catch (error) {
      setStatus('error');
      setErrorMessage(error instanceof Error ? error.message : 'Falha ao carregar o rastreio da conversa.');
    }
  }, [activeSessionId]);

  useEffect(() => {
    void loadTraceData(activeSessionId ?? undefined);
  }, [activeSessionId, loadTraceData]);

  const selectedSession = sessions.find((item) => item.session_id === selectedSessionId) ?? null;
  const selectedTraces = traces.filter((item) => item.turn_id === selectedSessionId);
  const selectedAudits = audits.filter((item) => auditMatchesSession(item, selectedSessionId));

  const timeline = useMemo<TimelineItem[]>(() => {
    const items: TimelineItem[] = messages.map((message) => ({
      id: `message-${message.id}`,
      kind: 'message',
      at: message.created_at,
      role: message.role,
      title: message.role === 'user' ? 'Usuário' : message.role === 'assistant' ? 'Ártemis' : 'Sistema',
      detail: formatTraceText(message.content),
      tone: message.role === 'user' ? 'slate' : message.role === 'assistant' ? 'blue' : 'amber',
    }));

    for (const trace of selectedTraces) {
      items.push({
        id: `trace-${trace.trace_id}`,
        kind: 'trace',
        at: trace.created_at,
        role: 'trace',
        title: trace.tool_names?.length
          ? `Tools · ${trace.tool_names.join(', ')}`
          : trace.tool_name
            ? `Tool · ${trace.tool_name}`
            : `Turno da Ártemis · ${statusLabel(trace.status)}`,
        detail: [
          trace.status === 'completed' ? 'Concluído' : statusLabel(trace.status),
          trace.llm_latency_ms == null ? null : `LLM ${trace.llm_latency_ms} ms`,
          trace.llm_response_chars == null ? null : `Resposta ${trace.llm_response_chars} caracteres`,
          ...(trace.tool_timings ?? []).map((timing) =>
            `${timing.tool_name} ${timing.latency_ms} ms (${timing.status === 'completed' ? 'ok' : 'falha'})`,
          ),
          trace.latency_ms === null ? null : `${trace.latency_ms} ms`,
          trace.result_count === null ? null : `${trace.result_count} resultados`,
          `${trace.citation_count} citações`,
        ].filter(Boolean).join(' · '),
        tone: trace.status === 'failed' || trace.status === 'cancelled' ? 'red' : trace.status === 'completed' ? 'emerald' : 'amber',
      });
    }

    for (const audit of selectedAudits) {
      items.push({
        id: `audit-${audit.audit_id}`,
        kind: 'audit',
        at: audit.ts,
        role: 'audit',
        title: audit.action,
        detail: `${audit.entity_type}${audit.entity_id ? ` · ${audit.entity_id}` : ''} · ${audit.outcome}`,
        tone: audit.outcome === 'success' ? 'emerald' : audit.outcome === 'denied' ? 'amber' : 'red',
      });
    }

    return items.sort((a, b) => {
      const timeDifference = Date.parse(a.at) - Date.parse(b.at);
      return Number.isNaN(timeDifference) ? 0 : timeDifference;
    });
  }, [messages, selectedAudits, selectedTraces]);

  const handleSessionChange = (sessionId: string) => {
    setSelectedSessionId(sessionId);
    void loadTraceData(sessionId);
  };

  const totalLatencies = selectedTraces.reduce(
    (total, trace) => total + (trace.latency_ms ?? 0),
    0,
  );

  const toneClasses: Record<TimelineItem['tone'], string> = {
    blue: 'border-blue-200 bg-blue-50 text-blue-800',
    emerald: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    amber: 'border-amber-200 bg-amber-50 text-amber-800',
    red: 'border-red-200 bg-red-50 text-red-800',
    slate: 'border-slate-200 bg-slate-50 text-slate-700',
  };

  return (
    <div className="trace-view-root flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-[#f8fafc]">
      <header className="flex h-16 shrink-0 items-center justify-between border-b border-slate-200 bg-white px-5">
        <div>
          <h1 className="text-base font-bold text-slate-950">Rastreio da conversa</h1>
          <p className="mt-0.5 text-xs text-slate-500">Mensagens, turns da Ártemis e eventos de auditoria</p>
        </div>
        <button
          type="button"
          onClick={() => void loadTraceData(selectedSessionId)}
          className="inline-flex h-9 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          disabled={status === 'loading'}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${status === 'loading' ? 'animate-spin' : ''}`} />
          Atualizar
        </button>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[240px_minmax(0,1fr)]">
        <aside className="border-b border-slate-200 bg-white lg:border-b-0 lg:border-r" aria-label="Conversas disponíveis">
          <div className="border-b border-slate-200 p-3">
            <label className="mb-1.5 block text-[11px] font-semibold text-slate-600" htmlFor="trace-session">
              Sessão
            </label>
            <div className="relative">
              <select
                id="trace-session"
                value={selectedSessionId}
                onChange={(event) => handleSessionChange(event.target.value)}
                className="h-10 w-full appearance-none rounded-lg border border-slate-200 bg-slate-50 px-3 pr-9 text-xs text-slate-800 outline-none focus:border-blue-500"
                disabled={status === 'loading' || sessions.length === 0}
              >
                {sessions.length === 0 && <option value="">Nenhuma sessão</option>}
                {sessions.map((session) => (
                  <option key={session.session_id} value={session.session_id}>
                    {session.title || session.session_id}
                  </option>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            </div>
          </div>

          <div className="max-h-52 space-y-1 overflow-y-auto p-2 lg:max-h-none lg:flex-1">
            {sessions.map((session) => {
              const active = session.session_id === selectedSessionId;
              return (
                <button
                  key={session.session_id}
                  type="button"
                  onClick={() => handleSessionChange(session.session_id)}
                  className={`w-full rounded-lg border px-3 py-2.5 text-left transition-colors ${
                    active
                      ? 'border-blue-200 bg-blue-50'
                      : 'border-transparent hover:border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <span className={`block truncate text-xs font-semibold ${active ? 'text-blue-900' : 'text-slate-800'}`}>
                    {session.title || session.session_id}
                  </span>
                  <span className="mt-1 block text-[10px] text-slate-500">
                    {formatDate(session.last_message_at)}
                  </span>
                </button>
              );
            })}
          </div>
        </aside>

        <main className="min-h-0 overflow-y-auto p-5">
          {status === 'loading' && (
            <div className="flex h-full items-center justify-center text-sm text-slate-500">
              Carregando rastreio...
            </div>
          )}

          {status === 'error' && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800" role="alert">
              <div className="flex items-center gap-2 font-semibold"><AlertCircle className="h-4 w-4" />Rastreio indisponível</div>
              <p className="mt-1">{errorMessage}</p>
              <button
                type="button"
                onClick={() => void loadTraceData(selectedSessionId)}
                className="mt-3 rounded-lg border border-red-200 bg-white px-3 py-2 text-xs font-semibold"
              >
                Tentar novamente
              </button>
            </div>
          )}

          {status === 'ready' && !selectedSession && (
            <div className="flex h-full items-center justify-center text-sm text-slate-500">
              Nenhuma conversa disponível para rastrear.
            </div>
          )}

          {status === 'ready' && selectedSession && (
            <>
              <section className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4" aria-label="Resumo do rastreio">
                <div className="rounded-lg border border-slate-200 bg-white p-3">
                  <MessageSquare className="h-4 w-4 text-blue-600" />
                  <strong className="mt-2 block text-xl text-slate-950">{messages.length}</strong>
                  <span className="text-[11px] text-slate-500">mensagens</span>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white p-3">
                  <Wrench className="h-4 w-4 text-emerald-600" />
                  <strong className="mt-2 block text-xl text-slate-950">{selectedTraces.length}</strong>
                  <span className="text-[11px] text-slate-500">traces da sessão</span>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white p-3">
                  <Clock3 className="h-4 w-4 text-amber-600" />
                  <strong className="mt-2 block text-xl text-slate-950">{totalLatencies}</strong>
                  <span className="text-[11px] text-slate-500">ms acumulados</span>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white p-3">
                  <ShieldCheck className="h-4 w-4 text-slate-600" />
                  <strong className="mt-2 block text-xl text-slate-950">{selectedAudits.length}</strong>
                  <span className="text-[11px] text-slate-500">eventos auditados</span>
                </div>
              </section>

              <section className="rounded-lg border border-slate-200 bg-white" aria-label="Timeline da conversa">
                <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
                  <div>
                    <h2 className="text-sm font-bold text-slate-950">Linha do tempo</h2>
                    <p className="mt-0.5 text-[11px] text-slate-500">{selectedSession.session_id}</p>
                  </div>
                  <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-[10px] font-semibold text-emerald-700">
                    <CircleCheck className="h-3 w-3" /> Dados autorizados
                  </span>
                </div>

                {timeline.length === 0 ? (
                  <div className="flex min-h-64 flex-col items-center justify-center p-8 text-center">
                    <Database className="h-5 w-5 text-slate-400" />
                    <p className="mt-2 text-sm font-semibold text-slate-700">Nenhum evento nesta sessão</p>
                    <p className="mt-1 max-w-sm text-xs text-slate-500">Envie uma mensagem ou execute uma tool para gerar rastreabilidade.</p>
                  </div>
                ) : (
                  <ol className="divide-y divide-slate-100">
                    {timeline.map((item) => (
                      <li key={item.id} className="grid grid-cols-[92px_minmax(0,1fr)] gap-3 px-4 py-3 md:grid-cols-[132px_minmax(0,1fr)]">
                        <time className="text-[10px] leading-5 text-slate-400">{formatDate(item.at)}</time>
                        <article className={`min-w-0 rounded-lg border px-3 py-2.5 ${toneClasses[item.tone]}`}>
                          <div className="flex items-center gap-2">
                            {item.kind === 'message' ? <MessageSquare className="h-3.5 w-3.5 shrink-0" /> : item.kind === 'trace' ? <Activity className="h-3.5 w-3.5 shrink-0" /> : <ShieldCheck className="h-3.5 w-3.5 shrink-0" />}
                            <h3 className="truncate text-xs font-bold">{item.title}</h3>
                          </div>
                          <p className="mt-1 whitespace-pre-wrap break-words text-xs leading-5">{item.detail}</p>
                        </article>
                      </li>
                    ))}
                  </ol>
                )}
              </section>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
