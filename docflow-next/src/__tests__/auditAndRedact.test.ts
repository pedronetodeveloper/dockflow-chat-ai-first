import { beforeEach, describe, expect, it } from 'vitest';
import type { RequestContext } from '@/lib/auth/context';
import {
  listAuditLogs,
  recordAuditEvent,
  resetMemoryAuditLogs,
} from '@/lib/security/audit';
import { REDACTED, redactString, redactValue } from '@/lib/security/redact';

const adminA: RequestContext = {
  company_id: 'company_a',
  recruiter_id: 'admin_a',
  role: 'admin',
  auth_source: 'bearer_hmac',
  request_id: 'req-audit-1',
};

const adminB: RequestContext = {
  company_id: 'company_b',
  recruiter_id: 'admin_b',
  role: 'admin',
  auth_source: 'bearer_hmac',
};

const recruiterA: RequestContext = {
  company_id: 'company_a',
  recruiter_id: 'rec_a',
  role: 'recruiter',
  auth_source: 'bearer_hmac',
};

const viewerA: RequestContext = {
  company_id: 'company_a',
  recruiter_id: 'view_a',
  role: 'viewer',
  auth_source: 'bearer_hmac',
};

describe('audit logs and redaction', () => {
  beforeEach(() => {
    resetMemoryAuditLogs();
  });

  it('redacts secret keys, tokens, DSN credentials, query params, and PII in strings and objects', () => {
    const fakeJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    const rawText = [
      'Authorization: Bearer super_secret_token_value',
      `jwt=${fakeJwt}`,
      'https://api.example.com/hook?access_token=tok_12345&ok=1',
      'mongodb+srv://appuser:s3cr3tPass@cluster.example.net/docflow',
      'redis://default:redisPass@cache.internal:6379/0',
      'email MR.ROBOT@example.com cpf 123.456.789-00 tel (11) 98765-4321',
    ].join(' | ');

    const sanitized = redactString(rawText, { redactPii: true });
    expect(sanitized).not.toContain('super_secret_token_value');
    expect(sanitized).not.toContain(fakeJwt);
    expect(sanitized).not.toContain('tok_12345');
    expect(sanitized).not.toContain('s3cr3tPass');
    expect(sanitized).not.toContain('redisPass');
    expect(sanitized).not.toContain('MR.ROBOT@example.com');
    expect(sanitized).not.toContain('123.456.789-00');
    expect(sanitized).not.toContain('98765-4321');
    expect(sanitized).toContain(REDACTED);
    expect(sanitized).toContain('ok=1');

    const redactedObj = redactValue({
      password: 'p',
      api_key: 'k',
      authorization: 'Bearer abc',
      cookie: 'session=xyz',
      refresh_token: 'rt',
      webhook_secret: 'whsec',
      DOCFLOW_CREDENTIALS_KEY: 'key',
      ciphertext: 'ct',
      auth_tag: 'tag',
      envelope: { iv: 'iv', ciphertext: 'ct' },
      safe_field: 'visible',
    }) as Record<string, unknown>;

    expect(redactedObj).toEqual({
      password: REDACTED,
      api_key: REDACTED,
      authorization: REDACTED,
      cookie: REDACTED,
      refresh_token: REDACTED,
      webhook_secret: REDACTED,
      DOCFLOW_CREDENTIALS_KEY: REDACTED,
      ciphertext: REDACTED,
      auth_tag: REDACTED,
      envelope: REDACTED,
      safe_field: 'visible',
    });
  });

  it('prevents prototype pollution and omits dangerous keys', () => {
    const hostile = JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":{"prototype":{"x":1}},"ok":"yes"}',
    ) as unknown;

    const result = redactValue(hostile) as Record<string, unknown>;
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).x).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(result, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(result, 'constructor')).toBe(false);
    expect(result.ok).toBe('yes');
  });

  it('handles circular references, depth caps, and Error serialization safely', () => {
    const circular: Record<string, unknown> = { name: 'root' };
    circular.self = circular;
    expect(redactValue(circular)).toEqual({ name: 'root', self: '[Circular]' });

    const deep = { a: { b: { c: { d: 'leaf' } } } };
    expect(redactValue(deep, { maxDepth: 2 })).toEqual({
      a: { b: '[MaxDepth]' },
    });

    const err = new Error('Failed with Bearer secret_err_token') as Error & {
      headers?: Record<string, string>;
      api_key?: string;
    };
    err.headers = { authorization: 'Bearer hidden' };
    err.api_key = 'should-be-stripped';

    const serialized = redactValue(err) as Record<string, unknown>;
    expect(serialized.name).toBe('Error');
    expect(String(serialized.message)).not.toContain('secret_err_token');
    expect(String(serialized.message)).toContain(REDACTED);
    expect(serialized).not.toHaveProperty('headers');
    expect(serialized).not.toHaveProperty('api_key');
  });

  it('records server-generated audit entries with deep redaction and enforces admin + tenant scoping on reads', async () => {
    const entryA = await recordAuditEvent({
      ctx: adminA,
      action: 'integration.updated',
      entity_type: 'integration',
      entity_id: 'INT_A',
      outcome: 'success',
      source: 'api',
      metadata: {
        webhook_secret: 'whsec_plain',
        email: 'MR.ROBOT@example.com',
        nested: { api_key: 'sk-12345678901234567890' },
      },
    });
    const entryB = await recordAuditEvent({
      ctx: adminB,
      action: 'integration.updated',
      entity_type: 'integration',
      entity_id: 'INT_B',
      outcome: 'success',
      source: 'api',
      metadata: { note: 'tenant b' },
    });

    expect(entryA.audit_id).toBeTruthy();
    expect(entryA.ts).toBeTruthy();
    expect(entryA.request_id).toBe('req-audit-1');
    expect(entryA.metadata).toEqual({
      webhook_secret: REDACTED,
      email: '***@***',
      nested: { api_key: REDACTED },
    });

    const logsA = await listAuditLogs(adminA);
    expect(logsA).toHaveLength(1);
    expect(logsA[0]?.audit_id).toBe(entryA.audit_id);

    const logsB = await listAuditLogs(adminB);
    expect(logsB).toHaveLength(1);
    expect(logsB[0]?.audit_id).toBe(entryB.audit_id);

    await expect(listAuditLogs(recruiterA)).rejects.toMatchObject({ statusCode: 403 });
    await expect(listAuditLogs(viewerA)).rejects.toMatchObject({ statusCode: 403 });
  });
});
