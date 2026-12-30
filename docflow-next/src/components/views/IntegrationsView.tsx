'use client';

import { useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock3,
  CloudCog,
  Database,
  Eye,
  FileJson,
  History,
  KeyRound,
  Link2,
  Loader2,
  LockKeyhole,
  Map,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Save,
  Send,
  ShieldAlert,
  TestTube2,
  Trash2,
  Unplug,
  X,
} from 'lucide-react';

const REQUEST_TIMEOUT_MS = 8_000;
const SYNC_OPERATION_TIMEOUT_MS = 45_000;
const DEFAULT_CONFIG: RestConfigForm = {
  base_origin: '',
  collection_path: '/v1/talents',
  items_path: '/data',
  next_cursor_path: '/meta/next_cursor',
  updated_at_path: '/meta/updated_at',
  deletion_path: '/meta/deleted',
  cursor_param: 'cursor',
  page_size_param: 'limit',
  updated_at_param: 'updated_at',
  page_size: 50,
  d7: {
    purpose: 'sincronizar talentos para recrutamento operacional',
    consent_reference: '',
    external_system_name: '',
    external_system_tenant_id: '',
    responsible_admin_id: '',
    retention_review_days: 365,
    policy_version: 'rest-d7-v1',
  },
};

const TARGET_FIELDS = [
  'external_id',
  'display_name',
  'role',
  'seniority',
  'skills',
  'domains',
  'summary',
  'availability',
  'location',
] as const;
const TRANSFORMS = ['text', 'list', 'seniority_enum'] as const;

type BusyAction =
  | 'create'
  | 'config'
  | 'credential'
  | 'mapping'
  | 'test'
  | 'preview'
  | 'confirm'
  | 'sync'
  | 'lifecycle'
  | null;

type ApiIssue = { path?: Array<string | number>; message?: string };
type ErrorPayload = {
  error?: string;
  message?: string;
  code?: string;
  run_id?: string;
  issues?: ApiIssue[];
};

type Integration = {
  integration_id: string;
  display_name: string;
  source_type: 'csv' | 'rest' | 'oauth' | 'webhook';
  status: 'connected' | 'paused' | 'error';
  last_sync_at: string | null;
  next_sync_at: string | null;
  imported: number;
  created: number;
  updated: number;
  ignored: number;
  errors: number;
};

type Readiness = {
  implementation_mode: 'local_fake_transport_only';
  local_implementation_approved: true;
  local_approval_date: '2026-12-25';
  dpo_accepted: false;
  external_egress_approved: false;
  production_blocked: true;
};

type PublicCredential = {
  credential_id: string;
  credential_type: 'api_key' | 'bearer_token';
  has_secret: boolean;
  key_version: string;
  rotated_at: string | null;
  revoked_at: string | null;
};

type PublicHeader = {
  name: string;
  kind: 'literal' | 'secret';
  has_value: boolean;
  value_fingerprint: string | null;
};

type RestPublicConfig = {
  base_origin: string;
  collection_path: string;
  items_path: string;
  next_cursor_path: string;
  updated_at_path: string;
  deletion_path: string;
  custom_headers: PublicHeader[];
  cursor_param: string;
  page_size_param: string;
  updated_at_param: string;
  page_size: number;
  request_timeout_ms: number;
  max_attempts: number;
  d7: RestConfigForm['d7'];
  readiness: Readiness;
  credential: PublicCredential | null;
  rest_checkpoint_v1: unknown | null;
};

type ConfigState =
  | { integration_id: string; configured: false; readiness: Readiness; config: null }
  | { integration_id: string; configured: true; config: RestPublicConfig };

type RestConfigForm = {
  base_origin: string;
  collection_path: string;
  items_path: string;
  next_cursor_path: string;
  updated_at_path: string;
  deletion_path: string;
  cursor_param: string;
  page_size_param: string;
  updated_at_param: string;
  page_size: number;
  d7: {
    purpose: 'sincronizar talentos para recrutamento operacional';
    consent_reference: string;
    external_system_name: string;
    external_system_tenant_id: string;
    responsible_admin_id: string;
    retention_review_days: 365;
    policy_version: 'rest-d7-v1';
  };
};

type HeaderRow = { id: number; name: string; value: string };

type Mapping = {
  source_field: string;
  target_field: (typeof TARGET_FIELDS)[number];
  transform: (typeof TRANSFORMS)[number];
  required: boolean;
};

type Preview = {
  preview_id: string;
  integration_id: string;
  status: 'staged' | 'confirmed' | 'consumed' | 'invalidated' | 'expired';
  preview_hash: string;
  page_number: 1;
  counts: {
    received: number;
    created: number;
    updated: number;
    ignored: number;
    duplicates: number;
    invalid: number;
    pii_blocked: number;
    deleted: number;
    reactivated: number;
    errors: number;
  };
  truncated: boolean;
  created_at: string;
  expires_at: string;
  confirmed_at: string | null;
  consumed_at: string | null;
};

type SyncRunBase = {
  run_id: string;
  integration_id: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  received: number;
  created: number;
  updated: number;
  ignored: number;
  duplicates: number;
  errors: number;
  started_at: string;
  finished_at: string | null;
};

type SyncRun = SyncRunBase & (
  | {
      history_status: 'verified';
      deleted: number;
      reactivated: number;
      completed_pages: number;
      attempt_count: number;
      error_class: string | null;
      terminal_reason: string | null;
      pages: Array<{
        page_number: number;
        status: string;
        cursor_after_fingerprint: string | null;
      }>;
    }
  | {
      history_status: 'legacy_unverified';
      deleted?: null;
      reactivated?: null;
      completed_pages?: null;
      attempt_count?: null;
      error_class?: null;
      terminal_reason?: null;
      pages?: [];
    }
);

type ViewMessage = { tone: 'error' | 'success' | 'info' | 'warning'; text: string };

interface IntegrationsViewProps {
  onToast?: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
    readonly retryAfter: number | null = null,
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

function formatDate(value: string | null): string {
  if (!value) return 'Nunca';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Data indisponível';
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat('pt-BR').format(value);
}

function sanitizedEvidenceCode(value: string | null): string | null {
  return value && /^[a-z][a-z0-9_]{0,127}$/i.test(value) ? value : null;
}

function shortEvidenceFingerprint(value: string | null): string | null {
  return value && /^[a-f0-9]{64}$/i.test(value) ? value.slice(0, 10) : null;
}

function messageForError(error: unknown): ViewMessage {
  if (error instanceof ApiRequestError) {
    if (error.message === 'timeout') {
      return { tone: 'error', text: 'A requisição excedeu o limite operacional.' };
    }
    if (error.status === 429) {
      const wait = error.retryAfter ? ` Aguarde ${error.retryAfter}s.` : '';
      return { tone: 'warning', text: `Limite de operação atingido.${wait}` };
    }
    if (error.status === 422 && error.code === 'blocked') {
      return {
        tone: 'warning',
        text: 'Operação bloqueada pela política local. Egress externo não está aprovado.',
      };
    }
    if (error.status === 422) {
      return { tone: 'warning', text: error.message || 'Revise os campos obrigatórios.' };
    }
    if (error.status === 401 || error.status === 403) {
      return { tone: 'error', text: 'Ação não permitida para o seu perfil de acesso.' };
    }
    return { tone: 'error', text: error.message || 'Não foi possível concluir a operação.' };
  }
  return { tone: 'error', text: 'Não foi possível concluir a operação.' };
}

async function sameOriginRequest<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const controller = new AbortController();
  const timeoutMs = path.split('?', 1)[0].endsWith('/sync')
    ? SYNC_OPERATION_TIMEOUT_MS
    : REQUEST_TIMEOUT_MS;
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  const externalTimeout = init.signal;
  if (externalTimeout) {
    externalTimeout.addEventListener('abort', () => controller.abort(), { once: true });
  }

  try {
    const response = await fetch(path, {
      ...init,
      cache: 'no-store',
      credentials: 'same-origin',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...init.headers,
      },
    });
    const payload = (await response.json().catch(() => ({}))) as T & ErrorPayload;
    if (!response.ok) {
      const retryAfterRaw = response.headers.get('Retry-After');
      const retryAfter = retryAfterRaw && /^\d+$/.test(retryAfterRaw)
        ? Number.parseInt(retryAfterRaw, 10)
        : null;
      const issueText = payload.issues
        ?.map((item) => item.message)
        .filter(Boolean)
        .slice(0, 2)
        .join(' ');
      throw new ApiRequestError(
        response.status,
        payload.code,
        issueText || payload.error || payload.message || 'A API não aceitou a solicitação.',
        retryAfter,
      );
    }
    return payload;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new ApiRequestError(0, 'timeout', 'timeout');
    }
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }
}

function StatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    connected: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    completed: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    confirmed: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    running: 'border-blue-200 bg-blue-50 text-blue-700',
    queued: 'border-slate-200 bg-slate-100 text-slate-600',
    staged: 'border-amber-200 bg-amber-50 text-amber-700',
    paused: 'border-slate-200 bg-slate-100 text-slate-600',
    failed: 'border-red-200 bg-red-50 text-red-700',
    error: 'border-red-200 bg-red-50 text-red-700',
    expired: 'border-red-200 bg-red-50 text-red-700',
    cancelled: 'border-slate-200 bg-slate-100 text-slate-600',
  };
  return (
    <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${styles[status] ?? 'border-slate-200 bg-slate-50 text-slate-600'}`}>
      {status}
    </span>
  );
}

function StateMessage({ message }: { message: ViewMessage | null }) {
  if (!message) return null;
  const classes = {
    error: 'border-red-200 bg-red-50 text-red-700',
    warning: 'border-amber-200 bg-amber-50 text-amber-800',
    success: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    info: 'border-blue-200 bg-blue-50 text-blue-700',
  };
  const Icon = message.tone === 'success' ? CheckCircle2 : AlertCircle;
  return (
    <div role={message.tone === 'error' ? 'alert' : 'status'} className={`flex items-start gap-2 rounded-md border px-3 py-2 text-xs ${classes[message.tone]}`}>
      <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{message.text}</span>
    </div>
  );
}

export function IntegrationsView({ onToast }: IntegrationsViewProps = {}) {
  const [integrations, setIntegrations] = useState<Integration[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [creatingOpen, setCreatingOpen] = useState(false);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [busy, setBusy] = useState<BusyAction>(null);
  const [listError, setListError] = useState<ViewMessage | null>(null);
  const [detailError, setDetailError] = useState<ViewMessage | null>(null);
  const [actionMessage, setActionMessage] = useState<ViewMessage | null>(null);
  const [configState, setConfigState] = useState<ConfigState | null>(null);
  const [configForm, setConfigForm] = useState<RestConfigForm>(DEFAULT_CONFIG);
  const [headerRows, setHeaderRows] = useState<HeaderRow[]>([]);
  const [headerSequence, setHeaderSequence] = useState(1);
  const [credentialType, setCredentialType] = useState<'api_key' | 'bearer_token'>('api_key');
  const [secret, setSecret] = useState('');
  const [credentialScope, setCredentialScope] = useState('talents:read');
  const [mappings, setMappings] = useState<Mapping[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirmedPhrase, setConfirmedPhrase] = useState('');
  const [runs, setRuns] = useState<SyncRun[]>([]);
  const [testSummary, setTestSummary] = useState<{ received: number; has_next: boolean } | null>(null);

  const selected = integrations.find((item) => item.integration_id === selectedId) ?? null;
  const isBusy = busy !== null;
  const configured = configState?.configured === true;
  const canOperate = configured && Boolean(configState.config.credential?.has_secret);
  const canConfirm = preview?.status === 'staged' && confirmedPhrase === 'CONFIRMAR PREVIEW';

  function notify(message: ViewMessage) {
    setActionMessage(message);
    onToast?.(message.text, message.tone === 'warning' || message.tone === 'info' ? 'info' : message.tone);
  }

  async function loadIntegrations(preferredId?: string) {
    setLoadingList(true);
    setListError(null);
    try {
      const response = await sameOriginRequest<Integration[]>('/api/integrations');
      const restIntegrations = response.filter((item) => item.source_type === 'rest');
      setIntegrations(restIntegrations);
      const nextId = preferredId && restIntegrations.some((item) => item.integration_id === preferredId)
        ? preferredId
        : restIntegrations[0]?.integration_id ?? null;
      setSelectedId(nextId);
    } catch (error) {
      setListError(messageForError(error));
    } finally {
      setLoadingList(false);
    }
  }

  async function loadDetail(integrationId: string) {
    setLoadingDetail(true);
    setDetailError(null);
    setActionMessage(null);
    setTestSummary(null);
    setConfirmedPhrase('');
    try {
      const [nextConfig, nextMapping, nextRuns, nextPreview] = await Promise.all([
        sameOriginRequest<ConfigState>(`/api/integrations/${encodeURIComponent(integrationId)}/config`),
        sameOriginRequest<{ mappings: Mapping[] }>(`/api/integrations/${encodeURIComponent(integrationId)}/mapping`),
        sameOriginRequest<SyncRun[]>(`/api/integrations/${encodeURIComponent(integrationId)}/runs?limit=20`),
        sameOriginRequest<Preview>(`/api/integrations/${encodeURIComponent(integrationId)}/preview`).catch((error) => {
          if (
            error instanceof ApiRequestError &&
            (error.status === 404 || error.status === 422) &&
            (error.code === 'validation_error' || error.code === 'not_found')
          ) return null;
          throw error;
        }),
      ]);
      setConfigState(nextConfig);
      setMappings(nextMapping.mappings.length > 0
        ? nextMapping.mappings
        : TARGET_FIELDS.map((targetField) => ({
          source_field: targetField,
          target_field: targetField,
          transform: targetField === 'skills' || targetField === 'domains'
            ? 'list'
            : targetField === 'seniority'
              ? 'seniority_enum'
              : 'text',
          required: targetField === 'external_id' ||
            targetField === 'display_name' ||
            targetField === 'role' ||
            targetField === 'seniority',
        })));
      setRuns(nextRuns);
      setPreview(nextPreview);
      if (nextConfig.configured) {
        const config = nextConfig.config;
        setConfigForm({
          base_origin: config.base_origin,
          collection_path: config.collection_path,
          items_path: config.items_path,
          next_cursor_path: config.next_cursor_path,
          updated_at_path: config.updated_at_path,
          deletion_path: config.deletion_path,
          cursor_param: config.cursor_param,
          page_size_param: config.page_size_param,
          updated_at_param: config.updated_at_param,
          page_size: config.page_size,
          d7: config.d7,
        });
      } else {
        setConfigForm(DEFAULT_CONFIG);
      }
      setHeaderRows([]);
      setHeaderSequence(1);
      setSecret('');
    } catch (error) {
      setDetailError(messageForError(error));
    } finally {
      setLoadingDetail(false);
    }
  }

  useEffect(() => {
    void loadIntegrations();
  }, []);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
  }, [selectedId]);

  async function createIntegration() {
    if (!newName.trim()) return;
    setBusy('create');
    setActionMessage(null);
    try {
      const created = await sameOriginRequest<Integration>('/api/integrations', {
        method: 'POST',
        body: JSON.stringify({ display_name: newName.trim(), source_type: 'rest' }),
      });
      setNewName('');
      setCreatingOpen(false);
      await loadIntegrations(created.integration_id);
      notify({ tone: 'success', text: 'Integração REST criada.' });
    } catch (error) {
      notify(messageForError(error));
    } finally {
      setBusy(null);
    }
  }

  async function saveConfig() {
    if (!selectedId) return;
    setBusy('config');
    setActionMessage(null);
    try {
      const literalHeaders = headerRows
        .filter((row) => row.name.trim() && row.value)
        .map((row) => ({ kind: 'literal' as const, name: row.name.trim(), value: row.value }));
      const state = await sameOriginRequest<ConfigState>(
        `/api/integrations/${encodeURIComponent(selectedId)}/config`,
        {
          method: 'PUT',
          body: JSON.stringify({
            contract_version: 'rest-v1',
            method: 'GET',
            ...configForm,
            ...(headerRows.length > 0 ? { custom_headers: literalHeaders } : {}),
            filters: {},
            request_timeout_ms: 8000,
            max_attempts: 3,
          }),
        },
      );
      setConfigState(state);
      setHeaderRows([]);
      notify({ tone: 'success', text: 'Configuração REST e D7 salvas.' });
    } catch (error) {
      notify(messageForError(error));
    } finally {
      setBusy(null);
    }
  }

  async function storeCredential() {
    if (!selectedId || !secret) return;
    setBusy('credential');
    setActionMessage(null);
    try {
      await sameOriginRequest(
        `/api/integrations/${encodeURIComponent(selectedId)}/credentials`,
        {
          method: 'POST',
          body: JSON.stringify({
            credential_type: credentialType,
            secret,
            scopes: credentialScope.split(',').map((scope) => scope.trim()).filter(Boolean),
          }),
        },
      );
      notify({ tone: 'success', text: 'Credencial armazenada com escrita protegida.' });
      await loadDetail(selectedId);
    } catch (error) {
      notify(messageForError(error));
    } finally {
      setSecret('');
      setBusy(null);
    }
  }

  async function saveMappings() {
    if (!selectedId || mappings.length === 0) return;
    setBusy('mapping');
    setActionMessage(null);
    try {
      await sameOriginRequest(`/api/integrations/${encodeURIComponent(selectedId)}/mapping`, {
        method: 'PUT',
        body: JSON.stringify({ mappings }),
      });
      notify({ tone: 'success', text: 'Mapeamentos de campo salvos.' });
    } catch (error) {
      notify(messageForError(error));
    } finally {
      setBusy(null);
    }
  }

  async function testConnection() {
    if (!selectedId) return;
    setBusy('test');
    setActionMessage(null);
    try {
      const result = await sameOriginRequest<{ received: number; has_next: boolean }>(
        `/api/integrations/${encodeURIComponent(selectedId)}/test`,
        { method: 'POST' },
      );
      setTestSummary(result);
      notify({ tone: 'success', text: 'Teste local concluído. Registros externos não foram exibidos.' });
    } catch (error) {
      notify(messageForError(error));
    } finally {
      setBusy(null);
    }
  }

  async function toggleLifecycle() {
    if (!selectedId || !selected) return;
    const action = selected.status === 'paused' ? 'resume' : 'pause';
    setBusy('lifecycle');
    setActionMessage(null);
    try {
      await sameOriginRequest(
        `/api/integrations/${encodeURIComponent(selectedId)}/${action}`,
        { method: 'POST' },
      );
      await Promise.all([
        loadIntegrations(selectedId),
        loadDetail(selectedId),
      ]);
      notify({
        tone: 'success',
        text: action === 'pause' ? 'Integração pausada.' : 'Integração retomada.',
      });
    } catch (error) {
      notify(messageForError(error));
    } finally {
      setBusy(null);
    }
  }

  async function createPreview() {
    if (!selectedId) return;
    setBusy('preview');
    setActionMessage(null);
    setConfirmedPhrase('');
    try {
      const result = await sameOriginRequest<Preview>(
        `/api/integrations/${encodeURIComponent(selectedId)}/preview`,
        { method: 'POST' },
      );
      setPreview(result);
      notify({ tone: 'info', text: 'Preview pronto. Revise somente os totais antes de confirmar.' });
    } catch (error) {
      notify(messageForError(error));
    } finally {
      setBusy(null);
    }
  }

  async function confirmPreview() {
    if (!selectedId || !preview || !canConfirm) return;
    setBusy('confirm');
    setActionMessage(null);
    try {
      const result = await sameOriginRequest<Preview>(
        `/api/integrations/${encodeURIComponent(selectedId)}/confirm`,
        {
          method: 'POST',
          body: JSON.stringify({ confirmed: true, preview_hash: preview.preview_hash }),
        },
      );
      setPreview(result);
      setConfirmedPhrase('');
      notify({ tone: 'success', text: 'Preview confirmado exatamente para a próxima sincronização.' });
    } catch (error) {
      notify(messageForError(error));
    } finally {
      setBusy(null);
    }
  }

  async function sync() {
    if (!selectedId) return;
    setBusy('sync');
    setActionMessage(null);
    try {
      const result = await sameOriginRequest<{ run_id?: string; status?: string }>(
        `/api/integrations/${encodeURIComponent(selectedId)}/sync`,
        { method: 'POST' },
      );
      notify({
        tone: result.status === 'failed' ? 'warning' : 'success',
        text: result.status === 'failed'
          ? 'A execução terminou com falha sanitizada. Consulte o histórico.'
          : 'Sincronização concluída. O histórico foi atualizado.',
      });
      const nextRuns = await sameOriginRequest<SyncRun[]>(
        `/api/integrations/${encodeURIComponent(selectedId)}/runs?limit=20`,
      );
      setRuns(nextRuns);
      await loadDetail(selectedId);
    } catch (error) {
      notify(messageForError(error));
    } finally {
      setBusy(null);
    }
  }

  function updateConfig(key: Exclude<keyof RestConfigForm, 'd7'>, value: string | number) {
    setConfigForm((current) => ({ ...current, [key]: value }));
  }

  function updateD7(key: keyof RestConfigForm['d7'], value: string) {
    setConfigForm((current) => ({ ...current, d7: { ...current.d7, [key]: value } }));
  }

  function addHeader() {
    setHeaderRows((current) => [...current, { id: headerSequence, name: '', value: '' }]);
    setHeaderSequence((current) => current + 1);
  }

  function updateMapping(index: number, patch: Partial<Mapping>) {
    setMappings((current) => current.map((mapping, itemIndex) => (
      itemIndex === index ? { ...mapping, ...patch } : mapping
    )));
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-slate-50 text-slate-900">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[10px] font-medium text-slate-400">
            <CloudCog className="h-3.5 w-3.5" /> Operações de dados
            <ChevronRight className="h-3 w-3" /> Integrações
          </div>
          <h1 className="mt-0.5 text-sm font-semibold text-slate-950">Workspace REST operacional</h1>
        </div>
        <button
          type="button"
          onClick={() => setCreatingOpen((open) => !open)}
          className="inline-flex h-8 items-center gap-1.5 rounded-md bg-slate-900 px-3 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          disabled={isBusy}
        >
          {creatingOpen ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
          {creatingOpen ? 'Fechar' : 'Nova REST'}
        </button>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[250px_minmax(0,1fr)]">
        <aside className="flex min-h-0 flex-col border-b border-slate-200 bg-white lg:border-b-0 lg:border-r" aria-label="Integrações REST">
          {creatingOpen && (
            <form
              className="space-y-2 border-b border-slate-200 bg-slate-50 p-3"
              onSubmit={(event) => {
                event.preventDefault();
                void createIntegration();
              }}
            >
              <label className="block text-[11px] font-medium text-slate-700" htmlFor="integration-name">
                Nome da integração
              </label>
              <input
                id="integration-name"
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                className="h-8 w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                placeholder="API de talentos"
                maxLength={160}
                autoFocus
              />
              <button
                type="submit"
                disabled={!newName.trim() || busy === 'create'}
                className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-md bg-blue-600 text-xs font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy === 'create' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                Criar integração
              </button>
            </form>
          )}

          <div className="flex items-center justify-between px-3 pb-2 pt-3">
            <span className="text-[10px] font-semibold uppercase text-slate-400">Integrações REST</span>
            <button
              type="button"
              onClick={() => void loadIntegrations(selectedId ?? undefined)}
              className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              aria-label="Recarregar integrações"
              title="Recarregar integrações"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingList ? 'animate-spin' : ''}`} />
            </button>
          </div>

          <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-3">
            {loadingList ? (
              <div className="flex items-center justify-center gap-2 py-10 text-xs text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin" /> Carregando
              </div>
            ) : listError ? (
              <div className="p-2"><StateMessage message={listError} /></div>
            ) : integrations.length === 0 ? (
              <div className="px-3 py-10 text-center">
                <Unplug className="mx-auto h-7 w-7 text-slate-300" />
                <p className="mt-2 text-xs font-medium text-slate-600">Nenhuma integração REST</p>
                <p className="mt-1 text-[11px] text-slate-400">Crie uma fonte para iniciar a configuração.</p>
              </div>
            ) : (
              integrations.map((integration) => {
                const active = integration.integration_id === selectedId;
                return (
                  <button
                    type="button"
                    key={integration.integration_id}
                    onClick={() => setSelectedId(integration.integration_id)}
                    className={`w-full rounded-md border px-2.5 py-2.5 text-left transition-colors ${
                      active
                        ? 'border-blue-200 bg-blue-50'
                        : 'border-transparent hover:border-slate-200 hover:bg-slate-50'
                    }`}
                    aria-current={active ? 'page' : undefined}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-slate-800">{integration.display_name}</p>
                        <p className="mt-0.5 text-[10px] text-slate-400">REST · {formatDate(integration.last_sync_at)}</p>
                      </div>
                      <StatusBadge status={integration.status} />
                    </div>
                    <div className="mt-2 flex items-center gap-3 text-[10px] text-slate-500">
                      <span>{formatNumber(integration.imported)} recebidos</span>
                      <span>{formatNumber(integration.errors)} erros</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        <main className="min-h-0 overflow-y-auto bg-slate-50">
          {!selected ? (
            <div className="flex h-full min-h-[320px] items-center justify-center p-6 text-center">
              <div>
                <Link2 className="mx-auto h-8 w-8 text-slate-300" />
                <h2 className="mt-3 text-sm font-semibold text-slate-700">Selecione uma integração</h2>
                <p className="mt-1 text-xs text-slate-400">A configuração, o preview e o histórico aparecem aqui.</p>
              </div>
            </div>
          ) : loadingDetail ? (
            <div className="flex h-full min-h-[320px] items-center justify-center gap-2 text-xs text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin" /> Carregando detalhe seguro
            </div>
          ) : detailError ? (
            <div className="p-4"><StateMessage message={detailError} /></div>
          ) : (
            <div className="mx-auto max-w-6xl space-y-3 p-3 md:p-4">
              <section className="border border-amber-300 bg-amber-50 px-3 py-2.5 text-amber-950" aria-label="Prontidão de produção">
                <div className="flex items-start gap-2.5">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold">Implementação local autorizada · produção bloqueada</p>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-amber-800">
                      Transporte fake somente. DPO, egress externo e aceite de produção permanecem pendentes.
                      A exceção local expira antes de qualquer teste externo real.
                    </p>
                  </div>
                  <span className="shrink-0 rounded border border-amber-300 bg-white/70 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">LOCAL</span>
                </div>
              </section>

              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-base font-semibold text-slate-950">{selected.display_name}</h2>
                    <StatusBadge status={selected.status} />
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    {configured ? 'Configuração REST segura carregada' : 'Integração aguardando configuração'}
                    {' · '}{formatDate(selected.last_sync_at)}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void toggleLifecycle()}
                    disabled={isBusy}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {busy === 'lifecycle' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : selected.status === 'paused' ? (
                      <Play className="h-3.5 w-3.5" />
                    ) : (
                      <Pause className="h-3.5 w-3.5" />
                    )}
                    {selected.status === 'paused' ? 'Retomar' : 'Pausar'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void testConnection()}
                    disabled={!canOperate || isBusy}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {busy === 'test' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <TestTube2 className="h-3.5 w-3.5 text-blue-600" />}
                    Testar
                  </button>
                  <button
                    type="button"
                    onClick={() => void createPreview()}
                    disabled={!canOperate || isBusy}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50 px-2.5 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {busy === 'preview' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Eye className="h-3.5 w-3.5" />}
                    Preview
                  </button>
                  <button
                    type="button"
                    onClick={() => void sync()}
                    disabled={!canOperate || preview?.status !== 'confirmed' || isBusy}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md bg-slate-900 px-2.5 text-xs font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {busy === 'sync' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                    Sincronizar
                  </button>
                </div>
              </div>

              <StateMessage message={actionMessage} />
              {testSummary && (
                <div className="flex items-center gap-3 border border-emerald-200 bg-white px-3 py-2 text-[11px] text-slate-600">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  <span><strong>{formatNumber(testSummary.received)}</strong> recebidos no teste</span>
                  <span>{testSummary.has_next ? 'Mais páginas disponíveis' : 'Primeira página completa'}</span>
                </div>
              )}

              <div className="grid gap-3 xl:grid-cols-[minmax(0,1.35fr)_minmax(300px,0.65fr)]">
                <section className="border border-slate-200 bg-white">
                  <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2.5">
                    <div className="flex items-center gap-2">
                      <Link2 className="h-4 w-4 text-blue-600" />
                      <h3 className="text-xs font-semibold">Configuração REST</h3>
                    </div>
                    <button
                      type="button"
                      onClick={() => void saveConfig()}
                      disabled={isBusy}
                      className="inline-flex h-7 items-center gap-1.5 rounded-md border border-slate-200 px-2 text-[11px] font-medium hover:bg-slate-50 disabled:opacity-50"
                    >
                      {busy === 'config' ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
                      Salvar
                    </button>
                  </div>
                  <div className="grid gap-3 p-3 sm:grid-cols-2">
                    <label className="block text-[10px] font-medium text-slate-500 sm:col-span-2">
                      Origem HTTPS
                      <input
                        value={configForm.base_origin}
                        onChange={(event) => updateConfig('base_origin', event.target.value)}
                        placeholder="https://api.exemplo.com"
                        inputMode="url"
                        className="mt-1 h-8 w-full rounded border border-slate-300 px-2.5 text-xs text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                        aria-label="Origem HTTPS da API"
                      />
                    </label>
                    {([
                      ['collection_path', 'Caminho da coleção'],
                      ['items_path', 'JSON Pointer dos itens'],
                      ['next_cursor_path', 'JSON Pointer do cursor'],
                      ['updated_at_path', 'JSON Pointer atualizado em'],
                      ['deletion_path', 'JSON Pointer de exclusão'],
                      ['cursor_param', 'Parâmetro do cursor'],
                      ['page_size_param', 'Parâmetro do tamanho'],
                      ['updated_at_param', 'Parâmetro incremental'],
                    ] as const).map(([key, label]) => (
                      <label key={key} className="block text-[10px] font-medium text-slate-500">
                        {label}
                        <input
                          value={configForm[key]}
                          onChange={(event) => updateConfig(key, event.target.value)}
                          className="mt-1 h-8 w-full rounded border border-slate-300 px-2.5 font-mono text-[11px] text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                        />
                      </label>
                    ))}
                    <label className="block text-[10px] font-medium text-slate-500">
                      Tamanho da página
                      <input
                        type="number"
                        min={1}
                        max={100}
                        value={configForm.page_size}
                        onChange={(event) => updateConfig('page_size', Number(event.target.value))}
                        className="mt-1 h-8 w-full rounded border border-slate-300 px-2.5 text-xs outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                      />
                    </label>
                  </div>

                  <div className="border-t border-slate-100 px-3 py-3">
                    <div className="mb-2 flex items-center justify-between">
                      <div>
                        <p className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-700">
                          <FileJson className="h-3.5 w-3.5" /> Headers literais customizados
                        </p>
                        <p className="mt-0.5 text-[10px] text-slate-400">Valores novos substituem os headers atualmente salvos.</p>
                      </div>
                      <button
                        type="button"
                        onClick={addHeader}
                        className="inline-flex h-7 items-center gap-1 rounded border border-slate-200 px-2 text-[10px] font-medium hover:bg-slate-50"
                      >
                        <Plus className="h-3 w-3" /> Adicionar
                      </button>
                    </div>
                    {configured && configState.config.custom_headers.length > 0 && headerRows.length === 0 && (
                      <div className="mb-2 flex flex-wrap gap-1.5">
                        {configState.config.custom_headers.map((header) => (
                          <span key={header.name} className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-1.5 py-1 text-[10px] text-slate-600">
                            <Check className="h-3 w-3 text-emerald-600" /> {header.name}
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="space-y-2">
                      {headerRows.length === 0 ? (
                        <p className="border border-dashed border-slate-200 px-2 py-2.5 text-center text-[10px] text-slate-400">
                          Nenhum header literal pendente
                        </p>
                      ) : headerRows.map((row) => (
                        <div key={row.id} className="grid grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)_28px] gap-2">
                          <input
                            value={row.name}
                            onChange={(event) => setHeaderRows((current) => current.map((item) => item.id === row.id ? { ...item, name: event.target.value } : item))}
                            placeholder="X-Tenant"
                            aria-label="Nome do header literal"
                            className="h-8 min-w-0 rounded border border-slate-300 px-2 font-mono text-[11px] outline-none focus:border-blue-500"
                          />
                          <input
                            value={row.value}
                            onChange={(event) => setHeaderRows((current) => current.map((item) => item.id === row.id ? { ...item, value: event.target.value } : item))}
                            placeholder="valor literal"
                            aria-label={`Valor do header ${row.name || 'sem nome'}`}
                            className="h-8 min-w-0 rounded border border-slate-300 px-2 font-mono text-[11px] outline-none focus:border-blue-500"
                          />
                          <button
                            type="button"
                            onClick={() => setHeaderRows((current) => current.filter((item) => item.id !== row.id))}
                            className="flex h-8 w-7 items-center justify-center rounded text-slate-400 hover:bg-red-50 hover:text-red-600"
                            aria-label={`Remover header ${row.name || 'sem nome'}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                </section>

                <div className="space-y-3">
                  <section className="border border-slate-200 bg-white">
                    <div className="flex items-center gap-2 border-b border-slate-100 px-3 py-2.5">
                      <KeyRound className="h-4 w-4 text-amber-600" />
                      <h3 className="text-xs font-semibold">Credencial write-only</h3>
                    </div>
                    <div className="space-y-3 p-3">
                      <div className="flex items-center justify-between rounded border border-slate-200 bg-slate-50 px-2.5 py-2">
                        <div>
                          <p className="text-[10px] font-medium text-slate-500">Estado armazenado</p>
                          <p className="mt-0.5 text-xs font-semibold text-slate-700">
                            {configured && configState.config.credential?.has_secret ? 'Credencial ativa' : 'Sem credencial'}
                          </p>
                        </div>
                        {configured && configState.config.credential?.has_secret ? (
                          <LockKeyhole className="h-4 w-4 text-emerald-600" />
                        ) : (
                          <Unplug className="h-4 w-4 text-slate-300" />
                        )}
                      </div>
                      <label className="block text-[10px] font-medium text-slate-500">
                        Tipo
                        <select
                          value={credentialType}
                          onChange={(event) => setCredentialType(event.target.value as 'api_key' | 'bearer_token')}
                          className="mt-1 h-8 w-full rounded border border-slate-300 bg-white px-2 text-xs outline-none focus:border-blue-500"
                        >
                          <option value="api_key">API key</option>
                          <option value="bearer_token">Bearer token</option>
                        </select>
                      </label>
                      <label className="block text-[10px] font-medium text-slate-500">
                        Segredo
                        <input
                          type="password"
                          value={secret}
                          onChange={(event) => setSecret(event.target.value)}
                          autoComplete="new-password"
                          className="mt-1 h-8 w-full rounded border border-slate-300 px-2.5 text-xs outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                          aria-describedby="credential-help"
                        />
                      </label>
                      <label className="block text-[10px] font-medium text-slate-500">
                        Escopos separados por vírgula
                        <input
                          value={credentialScope}
                          onChange={(event) => setCredentialScope(event.target.value)}
                          className="mt-1 h-8 w-full rounded border border-slate-300 px-2.5 font-mono text-[11px] outline-none focus:border-blue-500"
                        />
                      </label>
                      <p id="credential-help" className="text-[10px] leading-relaxed text-slate-400">
                        Somente administradores podem gravar. O campo é limpo após o POST e o segredo nunca retorna à tela.
                      </p>
                      <button
                        type="button"
                        onClick={() => void storeCredential()}
                        disabled={!selectedId || !secret || busy === 'credential' || isBusy}
                        className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-md bg-slate-900 text-xs font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        {busy === 'credential' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <LockKeyhole className="h-3.5 w-3.5" />}
                        Armazenar credencial
                      </button>
                    </div>
                  </section>

                  <section className="border border-slate-200 bg-white">
                    <div className="flex items-center gap-2 border-b border-slate-100 px-3 py-2.5">
                      <ShieldAlert className="h-4 w-4 text-blue-600" />
                      <h3 className="text-xs font-semibold">D7 operacional</h3>
                    </div>
                    <div className="space-y-2.5 p-3">
                      {([
                        ['external_system_name', 'Sistema externo'],
                        ['external_system_tenant_id', 'Tenant de origem'],
                        ['consent_reference', 'Referência de consentimento'],
                        ['responsible_admin_id', 'Administrador responsável'],
                      ] as const).map(([key, label]) => (
                        <label key={key} className="block text-[10px] font-medium text-slate-500">
                          {label}
                          <input
                            value={configForm.d7[key]}
                            onChange={(event) => updateD7(key, event.target.value)}
                            className="mt-1 h-8 w-full rounded border border-slate-300 px-2.5 text-xs outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                          />
                        </label>
                      ))}
                      <div className="grid grid-cols-2 gap-2 text-[10px]">
                        <div className="border border-slate-200 bg-slate-50 p-2">
                          <p className="text-slate-400">Retenção</p>
                          <p className="mt-0.5 font-semibold text-slate-700">Revisão em 365 dias</p>
                        </div>
                        <div className="border border-slate-200 bg-slate-50 p-2">
                          <p className="text-slate-400">Política</p>
                          <p className="mt-0.5 font-semibold text-slate-700">REST D7 v1</p>
                        </div>
                      </div>
                    </div>
                  </section>
                </div>
              </div>

              <section className="border border-slate-200 bg-white">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3 py-2.5">
                  <div className="flex items-center gap-2">
                    <Map className="h-4 w-4 text-violet-600" />
                    <h3 className="text-xs font-semibold">Mapeamento de campos</h3>
                    <span className="text-[10px] text-slate-400">{mappings.length}/50</span>
                  </div>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => setMappings((current) => [...current, {
                        source_field: '',
                        target_field: 'display_name',
                        transform: 'text',
                        required: false,
                      }])}
                      disabled={mappings.length >= 50}
                      className="inline-flex h-7 items-center gap-1 rounded border border-slate-200 px-2 text-[10px] font-medium hover:bg-slate-50 disabled:opacity-40"
                    >
                      <Plus className="h-3 w-3" /> Linha
                    </button>
                    <button
                      type="button"
                      onClick={() => void saveMappings()}
                      disabled={mappings.length === 0 || isBusy}
                      className="inline-flex h-7 items-center gap-1 rounded border border-slate-200 px-2 text-[10px] font-medium hover:bg-slate-50 disabled:opacity-40"
                    >
                      {busy === 'mapping' ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
                      Salvar mapa
                    </button>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[680px] text-left text-[11px]">
                    <thead className="bg-slate-50 text-[10px] text-slate-400">
                      <tr>
                        <th className="px-3 py-2 font-medium">Campo de origem ou JSON Pointer</th>
                        <th className="px-3 py-2 font-medium">Destino</th>
                        <th className="px-3 py-2 font-medium">Transformação</th>
                        <th className="px-3 py-2 text-center font-medium">Obrigatório</th>
                        <th className="w-10 px-2 py-2"><span className="sr-only">Ações</span></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {mappings.length === 0 ? (
                        <tr><td colSpan={5} className="px-3 py-8 text-center text-xs text-slate-400">Nenhum mapeamento configurado</td></tr>
                      ) : mappings.map((mapping, index) => (
                        <tr key={`${index}-${mapping.target_field}`}>
                          <td className="px-3 py-2">
                            <input
                              value={mapping.source_field}
                              onChange={(event) => updateMapping(index, { source_field: event.target.value })}
                              placeholder="source_id ou /candidate/name"
                              aria-label={`Campo de origem ${index + 1}`}
                              className="h-7 w-full rounded border border-slate-200 px-2 font-mono text-[11px] outline-none focus:border-blue-500"
                            />
                          </td>
                          <td className="px-3 py-2">
                            <select
                              value={mapping.target_field}
                              onChange={(event) => updateMapping(index, { target_field: event.target.value as Mapping['target_field'] })}
                              aria-label={`Campo de destino ${index + 1}`}
                              className="h-7 w-full rounded border border-slate-200 bg-white px-2 outline-none focus:border-blue-500"
                            >
                              {TARGET_FIELDS.map((field) => <option key={field} value={field}>{field}</option>)}
                            </select>
                          </td>
                          <td className="px-3 py-2">
                            <select
                              value={mapping.transform}
                              onChange={(event) => updateMapping(index, { transform: event.target.value as Mapping['transform'] })}
                              aria-label={`Transformação ${index + 1}`}
                              className="h-7 w-full rounded border border-slate-200 bg-white px-2 outline-none focus:border-blue-500"
                            >
                              {TRANSFORMS.map((transform) => <option key={transform} value={transform}>{transform}</option>)}
                            </select>
                          </td>
                          <td className="px-3 py-2 text-center">
                            <input
                              type="checkbox"
                              checked={mapping.required}
                              onChange={(event) => updateMapping(index, { required: event.target.checked })}
                              aria-label={`Campo ${mapping.target_field} obrigatório`}
                              className="h-3.5 w-3.5 accent-blue-600"
                            />
                          </td>
                          <td className="px-2 py-2">
                            <button
                              type="button"
                              onClick={() => setMappings((current) => current.filter((_, itemIndex) => itemIndex !== index))}
                              className="flex h-7 w-7 items-center justify-center rounded text-slate-400 hover:bg-red-50 hover:text-red-600"
                              aria-label={`Remover mapeamento ${index + 1}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                <section className="border border-slate-200 bg-white">
                  <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2.5">
                    <div className="flex items-center gap-2">
                      <Eye className="h-4 w-4 text-blue-600" />
                      <h3 className="text-xs font-semibold">Preview e confirmação exata</h3>
                    </div>
                    {preview && <StatusBadge status={preview.status} />}
                  </div>
                  {!preview ? (
                    <div className="px-3 py-8 text-center text-xs text-slate-400">
                      Execute um preview para inspecionar totais agregados.
                    </div>
                  ) : (
                    <div className="p-3">
                      <div className="grid grid-cols-2 gap-px overflow-hidden border border-slate-200 bg-slate-200 sm:grid-cols-5">
                        {([
                          ['Recebidos', preview.counts.received],
                          ['Criar', preview.counts.created],
                          ['Atualizar', preview.counts.updated],
                          ['Ignorar', preview.counts.ignored],
                          ['Duplicar', preview.counts.duplicates],
                          ['Inválidos', preview.counts.invalid],
                          ['PII bloqueados', preview.counts.pii_blocked],
                          ['Excluir', preview.counts.deleted],
                          ['Reativar', preview.counts.reactivated],
                          ['Erros', preview.counts.errors],
                        ] as const).map(([label, value]) => (
                          <div key={label} className="bg-white px-2 py-2">
                            <p className="text-[10px] text-slate-400">{label}</p>
                            <p className="mt-0.5 text-sm font-semibold text-slate-800">{formatNumber(value)}</p>
                          </div>
                        ))}
                      </div>
                      <div className="mt-2 flex items-center gap-2 text-[10px] text-slate-400">
                        <Clock3 className="h-3.5 w-3.5" /> Expira em {formatDate(preview.expires_at)}
                        {preview.truncated && <span className="text-amber-700">· Preview truncado pelo limite seguro</span>}
                      </div>
                      {preview.status === 'staged' ? (
                        <div className="mt-3 border border-amber-200 bg-amber-50 p-2.5">
                          <p className="text-[11px] font-medium text-amber-900">Confirmação literal</p>
                          <p className="mt-0.5 text-[10px] leading-relaxed text-amber-800">
                            Digite exatamente <strong>CONFIRMAR PREVIEW</strong>. O hash opaco é enviado ao servidor sem ser exibido.
                          </p>
                          <div className="mt-2 flex gap-2">
                            <input
                              value={confirmedPhrase}
                              onChange={(event) => setConfirmedPhrase(event.target.value)}
                              aria-label="Digite CONFIRMAR PREVIEW"
                              autoComplete="off"
                              className="h-8 min-w-0 flex-1 rounded border border-amber-300 bg-white px-2.5 font-mono text-[11px] outline-none focus:ring-2 focus:ring-amber-100"
                            />
                            <button
                              type="button"
                              onClick={() => void confirmPreview()}
                              disabled={!canConfirm || busy === 'confirm' || isBusy}
                              className="inline-flex h-8 items-center gap-1.5 rounded bg-amber-700 px-3 text-[11px] font-medium text-white hover:bg-amber-800 disabled:cursor-not-allowed disabled:opacity-45"
                            >
                              {busy === 'confirm' ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                              Confirmar
                            </button>
                          </div>
                        </div>
                      ) : (
                        <p className="mt-3 flex items-center gap-1.5 text-[11px] text-slate-500">
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                          {preview.status === 'confirmed' ? 'Preview confirmado e pronto para uma sincronização.' : 'Este preview não está mais pendente de confirmação.'}
                        </p>
                      )}
                    </div>
                  )}
                </section>

                <section className="border border-slate-200 bg-white">
                  <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2.5">
                    <div className="flex items-center gap-2">
                      <History className="h-4 w-4 text-slate-600" />
                      <h3 className="text-xs font-semibold">Histórico de execuções</h3>
                    </div>
                    <span className="text-[10px] text-slate-400">últimas 20</span>
                  </div>
                  {runs.length === 0 ? (
                    <div className="px-3 py-8 text-center">
                      <Database className="mx-auto h-6 w-6 text-slate-300" />
                      <p className="mt-2 text-xs text-slate-400">Nenhuma execução registrada</p>
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {runs.map((run) => {
                        const isLegacyUnverified = run.history_status === 'legacy_unverified';
                        const checkpointPage = isLegacyUnverified
                          ? undefined
                          : run.pages
                              ?.filter((page) => page.status === 'completed')
                              .findLast((page) => shortEvidenceFingerprint(page.cursor_after_fingerprint));
                        const checkpointFingerprint = checkpointPage
                          ? shortEvidenceFingerprint(checkpointPage.cursor_after_fingerprint)
                          : null;
                        const errorClass = sanitizedEvidenceCode(run.error_class ?? null);
                        const terminalReason = sanitizedEvidenceCode(run.terminal_reason ?? null);

                        return (
                          <div key={run.run_id} className="flex items-start justify-between gap-3 px-3 py-2.5">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <StatusBadge status={run.status} />
                                <span className="text-[10px] text-slate-400">{formatDate(run.started_at)}</span>
                              </div>
                              <p className="mt-1.5 text-[11px] text-slate-600">
                                {formatNumber(run.received)} recebidos · {formatNumber(run.created)} criados ·{' '}
                                {formatNumber(run.updated)} atualizados · {formatNumber(run.errors)} erros
                              </p>
                              {isLegacyUnverified ? (
                                <div className="mt-1 flex items-center gap-1.5 text-[10px] text-amber-700">
                                  <ShieldAlert className="h-3 w-3 shrink-0" aria-hidden="true" />
                                  <span>Evidência REST legada não verificável</span>
                                </div>
                              ) : run.completed_pages != null && (
                                <div className="mt-1 space-y-0.5 text-[10px] text-slate-500">
                                  <p>
                                    {formatNumber(run.completed_pages)} páginas completas ·{' '}
                                    {formatNumber(run.attempt_count ?? 0)} tentativas ·{' '}
                                    {formatNumber(run.deleted ?? 0)} excluídos ·{' '}
                                    {formatNumber(run.reactivated ?? 0)} reativados
                                  </p>
                                  {checkpointPage && checkpointFingerprint && (
                                    <p>
                                      Checkpoint observado: página {checkpointPage.page_number} · {checkpointFingerprint}
                                    </p>
                                  )}
                                  {run.status === 'failed' && (errorClass || terminalReason) && (
                                    <p className="text-red-700">
                                      Falha sanitizada: {[errorClass, terminalReason].filter(Boolean).join(' / ')}
                                    </p>
                                  )}
                                </div>
                              )}
                            </div>
                            <div className="shrink-0 text-right text-[10px] text-slate-400">
                              <p>{run.ignored} ignorados</p>
                              <p>{run.duplicates} duplicados</p>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border border-slate-200 bg-white px-3 py-2 text-[10px] text-slate-400">
                <span className="inline-flex items-center gap-1.5"><LockKeyhole className="h-3 w-3" /> Tenant-scoped · sem cursores, amostras ou segredos na interface</span>
                <span className="inline-flex items-center gap-1.5"><Clock3 className="h-3 w-3" /> 8s por tentativa · 45s por operação</span>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

export default IntegrationsView;
