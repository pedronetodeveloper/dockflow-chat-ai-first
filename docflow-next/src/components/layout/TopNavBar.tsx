'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';
import { Bell, Check, History, PanelRight, Search, X } from 'lucide-react';
import { DocFlowLogo } from '@/components/ui/DocFlowLogo';

export type MainView = 'chat' | 'constellation' | 'board' | 'architecture' | 'trace';
export type NotificationLoadStatus = 'loading' | 'ready' | 'degraded' | 'error' | 'timeout';

export interface NotificationItem {
  notification_id: string;
  process_id: string;
  type: 'candidate_unresponsive' | 'sla_breach' | 'task_overdue' | 'interview_upcoming';
  status: 'unread' | 'read' | 'dismissed';
  title: string;
  message: string;
  recipient_id: string | null;
  created_at: string;
  updated_at: string;
}

interface TopNavBarProps {
  mainView: MainView;
  onSelectView: (view: MainView) => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  onToggleHrConsole: () => void;
  healthBadge: string;
  unreadNotifications: number;
  notifications?: NotificationItem[];
  notificationsStatus?: NotificationLoadStatus;
  notificationActionId?: string | null;
  onNotificationAction?: (notificationId: string, status: 'read' | 'dismissed') => void;
  onRetryNotifications?: () => void;
  onNewChat?: () => void;
  onResumeSession?: (sessionId: string) => Promise<boolean>;
  activeSessionId?: string | null;
}

interface ChatSessionSummary {
  session_id: string;
  last_message_at: string;
}

const NAV_ITEMS: Array<{ id: MainView; label: string }> = [
  { id: 'chat', label: 'Ártemis Chat' },
  { id: 'constellation', label: 'Constelação' },
  { id: 'board', label: 'Pipeline' },
  { id: 'trace', label: 'Rastreio' },
  { id: 'architecture', label: 'Arquitetura' },
];

export function TopNavBar({
  mainView,
  onSelectView,
  searchQuery,
  onSearchChange,
  searchInputRef,
  onToggleHrConsole,
  healthBadge,
  unreadNotifications,
  notifications = [],
  notificationsStatus = 'loading',
  notificationActionId = null,
  onNotificationAction,
  onRetryNotifications,
  onNewChat,
  onResumeSession,
  activeSessionId = null,
}: TopNavBarProps) {
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyStatus, setHistoryStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [chatSessions, setChatSessions] = useState<ChatSessionSummary[]>([]);
  const [resumingSessionId, setResumingSessionId] = useState<string | null>(null);
  const [resumedSessionId, setResumedSessionId] = useState<string | null>(null);
  const historyAbortRef = useRef<AbortController | null>(null);

  const toggleNotifications = () => {
    setHistoryOpen(false);
    setNotificationsOpen((open) => !open);
  };

  const loadChatSessions = async () => {
    historyAbortRef.current?.abort();
    const controller = new AbortController();
    historyAbortRef.current = controller;
    setHistoryStatus('loading');
    try {
      const response = await fetch('/api/chat/sessions?limit=20', {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!response.ok) throw new Error('history_unavailable');
      const payload = await response.json() as { sessions?: unknown[] };
      if (!Array.isArray(payload.sessions)) throw new Error('invalid_history');

      const sessions: ChatSessionSummary[] = [];
      for (const item of payload.sessions) {
        if (!item || typeof item !== 'object') continue;
        const session = item as Record<string, unknown>;
        if (
          typeof session.session_id !== 'string' ||
          typeof session.last_message_at !== 'string' ||
          Number.isNaN(Date.parse(session.last_message_at))
        ) continue;
        sessions.push({
          session_id: session.session_id,
          last_message_at: session.last_message_at,
        });
      }
      if (!controller.signal.aborted) {
        setChatSessions(sessions);
        setHistoryStatus('ready');
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      if (!controller.signal.aborted) {
        setChatSessions([]);
        setHistoryStatus('error');
      }
    }
  };

  useEffect(() => {
    if (historyOpen && mainView === 'chat') void loadChatSessions();
    if (!historyOpen) historyAbortRef.current?.abort();
    return () => historyAbortRef.current?.abort();
  }, [historyOpen, mainView]);
  const healthBadgeTone =
    healthBadge === 'LIVE'
      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
      : healthBadge === 'DEG'
        ? 'bg-amber-50 text-amber-700 border-amber-200'
        : healthBadge === '...'
          ? 'bg-slate-50 text-slate-600 border-slate-200'
          : 'bg-red-50 text-red-700 border-red-200';

  return (
    <header className="h-14 bg-white border-b border-slate-200 flex items-center justify-between px-2 sm:px-4 shrink-0 z-30">
      {/* Brand */}
      <div className="flex items-center gap-1.5 sm:gap-3 w-auto sm:w-56 shrink-0">
        <div className="w-8 h-8 flex items-center justify-center">
          <DocFlowLogo className="w-8 h-5" strokeWidth={5.5} />
        </div>
        <span className="font-bold text-base sm:text-lg tracking-tight text-slate-900">DocFlow</span>
        <span
          className={`hidden sm:inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium border ${healthBadgeTone}`}
          title="Status de saúde da API"
          aria-live="polite"
        >
          {healthBadge}
        </span>
      </div>

      {/* Global Search */}
      <div className="flex-1 max-w-xl mx-4 hidden md:block">
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search candidatos, vagas, audit_logs..."
            aria-label="Busca global"
            className="w-full pl-9 pr-12 py-1.5 bg-slate-100 hover:bg-slate-200/70 focus:bg-white border border-transparent focus:border-blue-500 rounded-lg text-sm text-slate-800 placeholder:text-slate-400 outline-none transition-all"
          />
          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[10px] text-slate-400 border border-slate-300 rounded px-1.5 py-0.5 bg-white">
            ⌘K
          </span>
        </div>
      </div>

      {/* Right Controls */}
      <div className="flex items-center gap-1 sm:gap-3 shrink-0">
        <div className="hidden lg:flex items-center bg-slate-100 p-1 rounded-lg border border-slate-200/80 text-xs font-medium">
          {NAV_ITEMS.map((item) => {
            const active = mainView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectView(item.id)}
                className={`px-2.5 py-1 rounded-md transition-all ${
                  active
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        {mainView === 'chat' && (
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setNotificationsOpen(false);
                setHistoryOpen((open) => !open);
              }}
              className="flex items-center gap-1.5 px-1.5 sm:px-2.5 py-1.5 text-slate-600 hover:bg-slate-100 rounded-lg text-xs font-medium transition-colors"
              aria-label="Histórico de chats"
              aria-expanded={historyOpen}
              aria-controls="docflow-chat-history-menu"
            >
              <History className="w-4 h-4" />
              <span className="hidden sm:inline">Histórico</span>
            </button>

            {historyOpen && (
              <div
                id="docflow-chat-history-menu"
                className="header-dropdown notice-dropdown fixed right-3 top-[58px] w-[min(320px,calc(100vw-24px))] md:absolute md:right-0 md:top-[calc(100%+8px)] md:w-[320px]"
                role="dialog"
                aria-label="Histórico de chats"
              >
                <div className="flex items-center justify-between gap-2 mb-2">
                  <strong>Histórico</strong>
                  <button
                    type="button"
                    className="!w-auto !px-2 !py-1 border border-slate-200 rounded-md text-xs text-blue-700 hover:bg-blue-50"
                    onClick={() => {
                      setHistoryOpen(false);
                      setResumedSessionId(null);
                      onNewChat?.();
                    }}
                  >
                    Novo chat
                  </button>
                </div>

                {historyStatus === 'loading' && (
                  <p className="notification-state" role="status">Carregando chats recentes...</p>
                )}
                {historyStatus === 'error' && (
                  <>
                    <p className="notification-state notification-state-error" role="alert">
                      Histórico indisponível.
                    </p>
                    <button type="button" className="notification-retry" onClick={() => void loadChatSessions()}>
                      Tentar novamente
                    </button>
                  </>
                )}
                {historyStatus === 'ready' && chatSessions.length === 0 && (
                  <p className="notification-state" role="status">Nenhum chat recente.</p>
                )}

                {historyStatus === 'ready' && chatSessions.map((session) => {
                  const isActive =
                    session.session_id === (activeSessionId ?? resumedSessionId);
                  return (
                    <button
                      key={session.session_id}
                      type="button"
                      disabled={resumingSessionId !== null}
                      className={`notification-card !w-full !text-left text-left disabled:opacity-60 ${isActive ? '!border-blue-300 !bg-blue-50' : ''}`}
                      aria-current={isActive ? 'true' : undefined}
                      onClick={async () => {
                        setResumingSessionId(session.session_id);
                        const resumed = await onResumeSession?.(session.session_id);
                        setResumingSessionId(null);
                        if (resumed) {
                          setResumedSessionId(session.session_id);
                          setHistoryOpen(false);
                        }
                      }}
                    >
                      <div className="notification-card-copy">
                        <b className="truncate">Conversa recente</b>
                        <time dateTime={session.last_message_at}>
                          {new Intl.DateTimeFormat('pt-BR', {
                            dateStyle: 'short',
                            timeStyle: 'short',
                          }).format(new Date(session.last_message_at))}
                        </time>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        <div className="relative">
          <button
            type="button"
            onClick={toggleNotifications}
            className="p-1.5 sm:p-2 text-slate-500 hover:bg-slate-100 rounded-lg relative transition-colors"
            title="Notificações de Auditoria"
            aria-label={`Notificações de Auditoria, ${unreadNotifications} não lidas`}
            aria-expanded={notificationsOpen}
            aria-controls="docflow-notifications-menu"
          >
            <Bell className="w-4 h-4" />
            {unreadNotifications > 0 && (
              <span
                className="absolute right-1.5 top-1.5 w-2 h-2 rounded-full bg-red-500 ring-2 ring-white"
                aria-hidden="true"
              />
            )}
          </button>

          {notificationsOpen && (
            <div
              id="docflow-notifications-menu"
              className="header-dropdown notice-dropdown"
              role="dialog"
              aria-label="Notificações não lidas"
            >
              <div className="flex items-center justify-between gap-2 mb-2">
                <strong>Notificações</strong>
                <span className="notification-state-label">{unreadNotifications} não lidas</span>
              </div>

              {notificationsStatus === 'loading' && (
                <p className="notification-state" role="status">Carregando notificações...</p>
              )}
              {notificationsStatus === 'timeout' && (
                <p className="notification-state notification-state-error" role="alert">
                  Tempo limite excedido ao carregar notificações.
                </p>
              )}
              {notificationsStatus === 'error' && (
                <p className="notification-state notification-state-error" role="alert">
                  Notificações indisponíveis.
                </p>
              )}
              {notificationsStatus === 'ready' && notifications.length === 0 && (
                <p className="notification-state" role="status">Nenhuma notificação não lida.</p>
              )}

              {(notificationsStatus === 'error' || notificationsStatus === 'timeout') && (
                <button type="button" className="notification-retry" onClick={onRetryNotifications}>
                  Tentar novamente
                </button>
              )}

              {notificationsStatus === 'ready' && notifications.map((notification) => {
                const busy = notificationActionId !== null;
                const updatingThisNotification =
                  notificationActionId === notification.notification_id;
                return (
                  <article
                    key={notification.notification_id}
                    className="notification-card"
                    aria-busy={busy}
                  >
                    <div className="notification-card-copy">
                      <b>{notification.title}</b>
                      <p>{notification.message}</p>
                      <time dateTime={notification.created_at}>
                        {new Intl.DateTimeFormat('pt-BR', {
                          dateStyle: 'short',
                          timeStyle: 'short',
                        }).format(new Date(notification.created_at))}
                      </time>
                    </div>
                    <div className="notification-actions">
                      <button
                        type="button"
                        onClick={() => onNotificationAction?.(notification.notification_id, 'read')}
                        disabled={busy || !onNotificationAction}
                        title="Marcar notificação como lida"
                      >
                        <Check className="w-3.5 h-3.5" aria-hidden="true" />
                        Lida
                      </button>
                      <button
                        type="button"
                        onClick={() => onNotificationAction?.(notification.notification_id, 'dismissed')}
                        disabled={busy || !onNotificationAction}
                        title="Dispensar notificação"
                      >
                        <X className="w-3.5 h-3.5" aria-hidden="true" />
                        Dispensar
                      </button>
                      {updatingThisNotification && (
                        <span className="sr-only" role="status">Atualizando notificação...</span>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onToggleHrConsole}
          className="flex items-center gap-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors"
          title="Abrir/Fechar HR Console"
          aria-label="Abrir ou fechar HR Console"
        >
          <PanelRight className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">HR Console</span>
        </button>

        <div
          className="hidden sm:flex w-8 h-8 rounded-full bg-blue-100 text-blue-700 font-semibold text-xs items-center justify-center border border-blue-200"
          title="Sessão DocFlow autenticada; identidade não exposta nesta interface"
          aria-label="Sessão DocFlow autenticada; identidade não exposta"
        >
          D
        </div>
      </div>
    </header>
  );
}
