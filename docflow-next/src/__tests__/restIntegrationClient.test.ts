import { describe, expect, it, vi } from 'vitest';
import {
  RestClientConfigurationError,
  RestClientJsonError,
  RestPaginationContractError,
  buildRestPageHeaders,
  buildRestPageUrl,
  parseRestPage,
  requestRestPage,
  type RestPageRequest,
} from '@/lib/integrations/restClient';
import {
  REST_D7_POLICY_VERSION,
  REST_LIMITS,
  REST_PURPOSE,
  REST_REVIEW_DAYS,
  RestConfigInputSchema,
  type RestConfig,
} from '@/lib/integrations/restSchemas';
import {
  RestTransportHttpError,
  RestTransportNetworkError,
  RestTransportTimeoutError,
  type RestTransport,
  type RestTransportRequest,
  type RestTransportResponse,
} from '@/lib/integrations/restTransport';

const BASE_ORIGIN = 'https://talents.example.test';
const COLLECTION_PATH = '/v1/talents';
const LITERAL_HEADER_VALUE = 'tenant-42';
const RESOLVED_HEADER_VALUE = 'resolved-secret-value';
const API_SECRET = 'api-secret-value';

function makeConfig(overrides: Record<string, unknown> = {}): RestConfig {
  return RestConfigInputSchema.parse({
    base_origin: BASE_ORIGIN,
    collection_path: COLLECTION_PATH,
    updated_at_path: '/attributes/updated_at',
    deletion_path: '/attributes/deleted_at',
    custom_headers: [
      { kind: 'literal', name: 'X-Tenant', value: LITERAL_HEADER_VALUE },
      { kind: 'secret', name: 'X-Secret', credential_id: 'cred-1' },
    ],
    d7: {
      purpose: REST_PURPOSE,
      consent_reference: 'Consent record RC-2026-REST-CLIENT',
      external_system_name: 'REST Client Talent Source',
      external_system_tenant_id: 'tenant-rest-client',
      responsible_admin_id: 'admin-rest-client',
      retention_review_days: REST_REVIEW_DAYS,
      policy_version: REST_D7_POLICY_VERSION,
    },
    ...overrides,
  });
}

function jsonResponse(
  status: number,
  payload: unknown,
  headers: Record<string, string> = {},
): RestTransportResponse {
  return {
    status,
    headers: { 'content-type': 'application/json', ...headers },
    body: Buffer.from(JSON.stringify(payload), 'utf8'),
  };
}

function makeRecordingTransport(
  ...outcomes: Array<RestTransportResponse | Error>
): { transport: RestTransport; requests: RestTransportRequest[] } {
  const queue = [...outcomes];
  const requests: RestTransportRequest[] = [];
  const request = vi.fn(async (input: RestTransportRequest) => {
    requests.push(input);
    const outcome = queue.shift();
    if (outcome === undefined) {
      throw new Error('Unexpected transport request.');
    }
    if (outcome instanceof Error) {
      throw outcome;
    }
    return outcome;
  });

  return { transport: { request }, requests };
}

function makePageRequest(
  transport: RestTransport,
  cursor: string | null = null,
  overrides: Partial<RestPageRequest> = {},
): RestPageRequest {
  return {
    config: makeConfig(),
    cursor,
    auth: { credential_type: 'api_key', secret: API_SECRET },
    transport,
    resolvedHeaders: { 'X-Secret': RESOLVED_HEADER_VALUE },
    ...overrides,
  };
}

async function captureRejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected the promise to reject.');
}

describe('REST page URL construction', () => {
  it('uses the configured origin and path with filters, cursor, page size, and updated_at', () => {
    const config = makeConfig({
      filters: {
        status: 'active',
        nullable: null,
        region: 'emea',
      },
      page_size: 25,
    });
    const updatedAt = '2026-12-01T10:00:00Z';

    const url = buildRestPageUrl(config, 'cursor-1', updatedAt);

    expect(url.origin).toBe(BASE_ORIGIN);
    expect(url.pathname).toBe(COLLECTION_PATH);
    expect(url.toString()).toBe(
      `${BASE_ORIGIN}${COLLECTION_PATH}?nullable=null&region=emea&status=active` +
        '&limit=25&cursor=cursor-1&updated_at=2026-12-01T10%3A00%3A00Z',
    );
  });
});

describe('REST page headers', () => {
  it('builds API-key and bearer auth with literal, resolved, and server headers', () => {
    const configWithReservedLiterals = makeConfig({
      custom_headers: [
        { kind: 'literal', name: 'X-Tenant', value: LITERAL_HEADER_VALUE },
        { kind: 'secret', name: 'X-Secret', credential_id: 'cred-1' },
        { kind: 'literal', name: 'Accept', value: 'text/plain' },
        { kind: 'literal', name: 'X-API-Key', value: 'configured-key' },
      ],
    });

    const apiKeyHeaders = buildRestPageHeaders(
      configWithReservedLiterals,
      { credential_type: 'api_key', secret: API_SECRET },
      { resolvedHeaders: { 'X-Secret': RESOLVED_HEADER_VALUE } },
    );

    expect(apiKeyHeaders).toEqual({
      'X-Tenant': LITERAL_HEADER_VALUE,
      'X-Secret': RESOLVED_HEADER_VALUE,
      Accept: 'application/json',
      'User-Agent': 'DocFlow-REST/1',
      'X-API-Key': API_SECRET,
    });

    const bearerSecret = 'bearer-secret-value';
    const bearerHeaders = buildRestPageHeaders(
      makeConfig(),
      { credential_type: 'bearer_token', secret: bearerSecret },
      { resolvedHeaders: { 'X-Secret': RESOLVED_HEADER_VALUE } },
    );

    expect(bearerHeaders).toMatchObject({
      'X-Tenant': LITERAL_HEADER_VALUE,
      'X-Secret': RESOLVED_HEADER_VALUE,
      Authorization: `Bearer ${bearerSecret}`,
    });
    expect(bearerHeaders).not.toHaveProperty('X-API-Key');
  });

  it('rejects missing secret headers and resolved headers not declared in config', () => {
    const config = makeConfig();
    const auth = { credential_type: 'api_key' as const, secret: API_SECRET };

    expect(() => buildRestPageHeaders(config, auth)).toThrow(
      RestClientConfigurationError,
    );
    expect(() =>
      buildRestPageHeaders(config, auth, {
        resolvedHeaders: {
          'X-Secret': RESOLVED_HEADER_VALUE,
          'X-Not-Configured': 'extra-value',
        },
      }),
    ).toThrow(RestClientConfigurationError);
    expect(() =>
      buildRestPageHeaders(config, auth, {
        resolvedHeaders: {
          'X-Secret': RESOLVED_HEADER_VALUE,
          Authorization: 'Bearer raw-injected-value',
        },
      }),
    ).toThrow(RestClientConfigurationError);
  });
});

describe('REST page requests', () => {
  it('handles 200 responses and builds page 2 from the returned cursor, never next_url', async () => {
    const sourceNextUrl = 'https://attacker.example.test/redirected-page?token=raw';
    const firstResponse = jsonResponse(200, {
      data: [{ external_id: 'talent-1' }],
      meta: { next_cursor: 'cursor-2' },
      next_url: sourceNextUrl,
    });
    const secondResponse = jsonResponse(200, {
      data: [{ external_id: 'talent-2' }],
      meta: { next_cursor: null },
    });
    const { transport, requests } = makeRecordingTransport(
      firstResponse,
      secondResponse,
    );

    const firstPage = await requestRestPage(makePageRequest(transport));
    const secondPage = await requestRestPage(
      makePageRequest(transport, firstPage.next_cursor),
    );

    expect(firstPage).toEqual({
      records: [{ external_id: 'talent-1' }],
      next_cursor: 'cursor-2',
      attempt_count: 1,
    });
    expect(secondPage).toEqual({
      records: [{ external_id: 'talent-2' }],
      next_cursor: null,
      attempt_count: 1,
    });
    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({
      origin: BASE_ORIGIN,
      method: 'GET',
      timeoutMs: 8_000,
    });
    expect(new URL(requests[0].url).pathname).toBe(COLLECTION_PATH);
    expect(new URL(requests[1].url).searchParams.get('cursor')).toBe('cursor-2');
    expect(requests.map(({ url }) => url)).not.toContain(sourceNextUrl);
    expect(requests.every(({ url }) => url.startsWith(BASE_ORIGIN))).toBe(true);
  });

  it('treats a null next cursor as terminal without a follow-up request', async () => {
    const { transport, requests } = makeRecordingTransport(
      jsonResponse(200, {
        data: [{ external_id: 'talent-final' }],
        meta: { next_cursor: null },
      }),
    );

    await expect(requestRestPage(makePageRequest(transport))).resolves.toEqual({
      records: [{ external_id: 'talent-final' }],
      next_cursor: null,
      attempt_count: 1,
    });
    expect(requests).toHaveLength(1);
  });

  it('retries 429 and 500, caps Retry-After at five seconds, then returns 200', async () => {
    const { transport, requests } = makeRecordingTransport(
      jsonResponse(429, { data: [], meta: { next_cursor: null } }, { 'retry-after': '60' }),
      jsonResponse(500, { data: [], meta: { next_cursor: null } }),
      jsonResponse(200, {
        data: [{ external_id: 'talent-retried' }],
        meta: { next_cursor: null },
      }),
    );
    const sleep = vi.fn(async (_milliseconds: number) => undefined);
    const random = vi.fn(() => 0);

    await expect(
      requestRestPage(makePageRequest(transport, null, { sleep, random })),
    ).resolves.toEqual({
      records: [{ external_id: 'talent-retried' }],
      next_cursor: null,
      attempt_count: REST_LIMITS.maxAttempts,
    });

    expect(requests).toHaveLength(REST_LIMITS.maxAttempts);
    expect(sleep).toHaveBeenNthCalledWith(1, REST_LIMITS.retryAfterMaxMs);
    expect(sleep).toHaveBeenNthCalledWith(2, 0);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('honors max_attempts 1 after a retryable response', async () => {
    const { transport, requests } = makeRecordingTransport(
      jsonResponse(429, {}, { 'retry-after': '0' }),
      jsonResponse(200, { data: [], meta: { next_cursor: null } }),
    );
    const sleep = vi.fn(async (_milliseconds: number) => undefined);

    const thrown = await captureRejection(
      requestRestPage(
        makePageRequest(transport, null, {
          config: makeConfig({ max_attempts: 1 }),
          sleep,
          random: () => 0,
        }),
      ),
    );

    expect(thrown).toMatchObject({ code: 'http', status: 429 });
    expect(requests).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('honors max_attempts 2 across retryable responses', async () => {
    const { transport, requests } = makeRecordingTransport(
      jsonResponse(429, {}, { 'retry-after': '0' }),
      jsonResponse(503, {}, { 'retry-after': '0' }),
      jsonResponse(200, { data: [], meta: { next_cursor: null } }),
    );
    const sleep = vi.fn(async (_milliseconds: number) => undefined);

    const thrown = await captureRejection(
      requestRestPage(
        makePageRequest(transport, null, {
          config: makeConfig({ max_attempts: 2 }),
          sleep,
          random: () => 0,
        }),
      ),
    );

    expect(thrown).toMatchObject({ code: 'http', status: 503 });
    expect(requests).toHaveLength(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('throws on the third 429 without making a fourth request', async () => {
    const { transport, requests } = makeRecordingTransport(
      jsonResponse(429, {}, { 'retry-after': '0' }),
      jsonResponse(429, {}, { 'retry-after': '0' }),
      jsonResponse(429, {}, { 'retry-after': '0' }),
      jsonResponse(200, { data: [], meta: { next_cursor: null } }),
    );
    const sleep = vi.fn(async (_milliseconds: number) => undefined);

    const thrown = await captureRejection(
      requestRestPage(makePageRequest(transport, null, { sleep, random: () => 0 })),
    );

    expect(thrown).toBeInstanceOf(RestTransportHttpError);
    expect(thrown).toMatchObject({ code: 'http', status: 429 });
    expect(requests).toHaveLength(REST_LIMITS.maxAttempts);
    expect(sleep).toHaveBeenCalledTimes(REST_LIMITS.maxAttempts - 1);
  });

  it('does not retry a permanent 401 response', async () => {
    const { transport, requests } = makeRecordingTransport(
      jsonResponse(401, { error: 'unauthorized' }),
    );
    const sleep = vi.fn(async (_milliseconds: number) => undefined);

    await expect(
      requestRestPage(makePageRequest(transport, null, { sleep, random: () => 0 })),
    ).rejects.toMatchObject({ code: 'http', status: 401 });
    expect(requests).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('retries timeout and network errors three times without exposing secrets', async () => {
    const scenarios = [
      {
        code: 'timeout',
        makeError: () => new RestTransportTimeoutError(),
      },
      {
        code: 'network',
        makeError: () => new RestTransportNetworkError(),
      },
    ];

    for (const scenario of scenarios) {
      const rawSecret = `${scenario.code}-raw-secret-value`;
      const { transport, requests } = makeRecordingTransport(
        scenario.makeError(),
        scenario.makeError(),
        scenario.makeError(),
      );
      const sleep = vi.fn(async (_milliseconds: number) => undefined);

      const thrown = await captureRejection(
        requestRestPage(
          makePageRequest(transport, null, {
            auth: { credential_type: 'api_key', secret: rawSecret },
            sleep,
            random: () => 0,
          }),
        ),
      );

      expect(thrown).toMatchObject({ code: scenario.code });
      expect(String(thrown)).not.toContain(rawSecret);
      expect(requests).toHaveLength(REST_LIMITS.maxAttempts);
      expect(sleep).toHaveBeenCalledTimes(REST_LIMITS.maxAttempts - 1);
      expect(sleep).toHaveBeenNthCalledWith(1, 0);
      expect(sleep).toHaveBeenNthCalledWith(2, 0);
    }
  });
});

describe('REST page parsing', () => {
  it('rejects invalid JSON', () => {
    expect(() =>
      parseRestPage(makeConfig(), {
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from('{not-json', 'utf8'),
      }),
    ).toThrow(RestClientJsonError);
  });

  it('rejects non-object items and pages larger than the configured size', () => {
    const config = makeConfig({ page_size: 2 });

    expect(() =>
      parseRestPage(
        config,
        jsonResponse(200, {
          data: [{ external_id: 'valid' }, 42, null],
          meta: { next_cursor: null },
        }),
      ),
    ).toThrow(RestPaginationContractError);

    expect(() =>
      parseRestPage(
        config,
        jsonResponse(200, {
          data: [
            { external_id: 'talent-1' },
            { external_id: 'talent-2' },
            { external_id: 'talent-3' },
          ],
          meta: { next_cursor: null },
        }),
      ),
    ).toThrow(RestPaginationContractError);
  });

  it('rejects repeated, invalid, and empty-page cursors', () => {
    const config = makeConfig();

    expect(() =>
      parseRestPage(
        config,
        jsonResponse(200, {
          data: [{ external_id: 'talent-1' }],
          meta: { next_cursor: 'cursor-same' },
        }),
        'cursor-same',
      ),
    ).toThrow(RestPaginationContractError);

    expect(() =>
      parseRestPage(
        config,
        jsonResponse(200, {
          data: [{ external_id: 'talent-1' }],
          meta: { next_cursor: 'cursor with spaces' },
        }),
      ),
    ).toThrow(RestPaginationContractError);

    expect(() =>
      parseRestPage(
        config,
        jsonResponse(200, {
          data: [],
          meta: { next_cursor: 'cursor-next' },
        }),
        null,
      ),
    ).toThrow(RestPaginationContractError);
  });

  it('accepts null next_cursor as a completed page', () => {
    expect(
      parseRestPage(
        makeConfig(),
        jsonResponse(200, {
          data: [{ external_id: 'talent-final' }],
          meta: { next_cursor: null },
        }),
      ),
    ).toEqual({
      records: [{ external_id: 'talent-final' }],
      next_cursor: null,
      attempt_count: 1,
    });
  });
});
