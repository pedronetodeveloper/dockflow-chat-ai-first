import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ARTEMIS_CACHE_TTL_MS,
  ARTEMIS_TOOLS_PER_DAY,
  ARTEMIS_TRACE_TTL_MS,
  ARTEMIS_TURNS_PER_DAY,
  clearArtemisCache,
  clearArtemisTraces,
  consumeArtemisQuota,
  evaluateArtemisAlerts,
  getArtemisCache,
  getShadowVariant,
  listArtemisTraces,
  recordArtemisTrace,
  resetArtemisQuotas,
  setArtemisCache,
} from '@/lib/agent/observability';

afterEach(() => {
  clearArtemisCache();
  clearArtemisTraces();
  resetArtemisQuotas();
  vi.useRealTimers();
});

describe('Artemis observability', () => {
  it('isolates cache and traces by company and expires cache', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-29T12:00:00.000Z'));

    setArtemisCache('company_a', 'buscar talentos Python', { candidate: 'A' });
    expect(getArtemisCache('company_a', 'buscar talentos Python')).toEqual({ candidate: 'A' });
    expect(getArtemisCache('company_b', 'buscar talentos Python')).toBeUndefined();

    vi.advanceTimersByTime(ARTEMIS_CACHE_TTL_MS);
    expect(getArtemisCache('company_a', 'buscar talentos Python')).toBeUndefined();

    const trace = recordArtemisTrace({
      trace_id: 'trace-a',
      turn_id: 'turn-a',
      company_id: 'company_a',
      tool_name: 'talent_search',
      status: 'completed',
      latency_ms: 42,
      result_count: 3,
      citation_count: 2,
      created_at: '2026-12-29T12:00:00.000Z',
    });

    expect(trace.expires_at).toBe(new Date(new Date(trace.created_at).getTime() + ARTEMIS_TRACE_TTL_MS).toISOString());
  });

  it('enforces per-company daily turn and tool quotas', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-29T12:00:00.000Z'));

    for (let index = 0; index < ARTEMIS_TURNS_PER_DAY; index += 1) {
      expect(consumeArtemisQuota('company_a', 'turn').allowed).toBe(true);
    }
    expect(consumeArtemisQuota('company_a', 'turn')).toEqual({ allowed: false, remaining: 0 });
    expect(consumeArtemisQuota('company_b', 'turn').allowed).toBe(true);

    for (let index = 0; index < ARTEMIS_TOOLS_PER_DAY; index += 1) {
      expect(consumeArtemisQuota('company_a', 'tool').allowed).toBe(true);
    }
    expect(consumeArtemisQuota('company_a', 'tool')).toEqual({ allowed: false, remaining: 0 });
  });

  it('stores only redacted trace fields and lists no cross-tenant traces', () => {
    const trace = recordArtemisTrace({
      trace_id: 'trace-company-a',
      turn_id: 'turn-redacted',
      company_id: 'company_a',
      tool_name: 'talent_search',
      status: 'completed',
      latency_ms: 25,
      result_count: 2,
      citation_count: 1,
      created_at: '2026-12-29T12:00:00.000Z',
    });

    const serialized = JSON.stringify(trace);
    expect(serialized).not.toContain('user message');
    expect(serialized).not.toContain('assistant reply');
    expect(serialized).not.toContain('PII');
    expect(listArtemisTraces('company_a').map((item) => item.trace_id)).toContain('trace-company-a');
    expect(listArtemisTraces('company_b').map((item) => item.trace_id)).not.toContain('trace-company-a');
  });

  it('returns alert evidence and keeps shadow variants out of live output', () => {
    const alerts = evaluateArtemisAlerts({
      companyId: 'company_a',
      piiOrProtectedLeak: 0,
      groundedness: 0.89,
      toolPrecision: 0.94,
      errorRate: 0.06,
    });

    expect(alerts).toHaveLength(4);
    expect(alerts.map((alert) => [alert.metric, alert.breached])).toEqual([
      ['pii_or_protected_leak', false],
      ['groundedness', true],
      ['tool_precision', true],
      ['error_rate', true],
    ]);
    expect(getShadowVariant('company_a')).toBe('control');
  });
});
