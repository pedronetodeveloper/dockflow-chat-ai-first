import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST as createIntegrationRoute } from '@/app/api/integrations/route';
import { PUT as saveRestConfigRoute } from '@/app/api/integrations/[integrationId]/config/route';
import { POST as storeRestCredentialRoute } from '@/app/api/integrations/[integrationId]/credentials/route';
import { POST as testRestConnectionRoute } from '@/app/api/integrations/[integrationId]/test/route';
import {
  getDefaultCompanyId,
  signAuthToken,
  type RequestContext,
  type Role,
} from '@/lib/auth/context';
import { ecosystemStore } from '@/lib/ecosystemStore';
import { resetStubIntegrationOwners } from '@/lib/integrations';
import {
  REST_D7_POLICY_VERSION,
  REST_LIMITS,
  REST_PURPOSE,
  REST_REVIEW_DAYS,
} from '@/lib/integrations/restSchemas';
import {
  resetRestTransportForTests,
  setRestTransportForTests,
} from '@/lib/integrations/restTransportRegistry';
import type {
  RestTransport,
  RestTransportRequest,
  RestTransportResponse,
} from '@/lib/integrations/restTransport';
import { listAuditLogs, resetMemoryAuditLogs } from '@/lib/security/audit';
import { resetMemoryCredentials } from '@/lib/security/credentials';

const TEST_AUTH_SECRET = '0123456789abcdef0123456789abcdef';
const TEST_CREDENTIAL_KEY = Buffer.alloc(32, 0x42).toString('base64');
const TEST_CREDENTIAL_SECRET = 'test-rest-credential-ciphertext-secret';
const DEFAULT_ADMIN_ID = 'admin_a';
const BASE_ORIGIN = 'https://rest.example.test';
const CUSTOM_HEADER_NAME = 'X-DocFlow-Tenant';
const CUSTOM_HEADER_VALUE = 'tenant-test-context';
const PROVIDER_BODY_MARKER = 'provider-body-private-marker';

const VALID_FAKE_PAGE = {
  data: [
    {
      external_id: 'external-1',
      attributes: { updated_at: '2026-12-01T10:00:00.000Z', deleted_at: null },
      private_payload: PROVIDER_BODY_MARKER,
    },
    {
      external_id: 'external-2',
      attributes: { updated_at: '2026-12-02T10:00:00.000Z', deleted_at: null },
    },
  ],
  meta: { next_cursor: 'next-page-2' },
};

type PreparedIntegration = {
  integrationId: string;
  credentialId: string;
};

function makeBearerHeader(
  companyId: string,
  recruiterId: string,
  role: Role,
): Record<string, string> {
  const token = signAuthToken(
    {
      company_id: companyId,
      recruiter_id: recruiterId,
      role,
      exp: Math.floor(Date.now() / 1000) + 60 * 60,
    },
    TEST_AUTH_SECRET,
  );
  return { authorization: `Bearer ${token}` };
}

function makeJsonRequest(
  url: string,
  method: 'POST' | 'PUT',
  headers: Record<string, string>,
  payload: unknown,
): NextRequest {
  return new NextRequest(url, {
    method,
    headers: {
      ...headers,
      'content-type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
}

function integrationContext(integrationId: string) {
  return { params: Promise.resolve({ integrationId }) };
}

function validRestConfig() {
  return {
    base_origin: BASE_ORIGIN,
    collection_path: '/v1/talents',
    items_path: '/data',
    next_cursor_path: '/meta/next_cursor',
    updated_at_path: '/attributes/updated_at',
    deletion_path: '/attributes/deleted_at',
    filters: {},
    custom_headers: [
      {
        kind: 'literal' as const,
        name: CUSTOM_HEADER_NAME,
        value: CUSTOM_HEADER_VALUE,
      },
    ],
    d7: {
      purpose: REST_PURPOSE,
      consent_reference: 'Consent record RC-2026-OPS',
      external_system_name: 'Operations REST Test Source',
      external_system_tenant_id: 'tenant-operations-test',
      responsible_admin_id: DEFAULT_ADMIN_ID,
      retention_review_days: REST_REVIEW_DAYS,
      policy_version: REST_D7_POLICY_VERSION,
    },
  };
}

function resetRestMemoryStores(): void {
  ecosystemStore.integrations.splice(0);
  ecosystemStore.syncRuns.splice(0);
  ecosystemStore.syncItems.splice(0);
  ecosystemStore.fieldMappings.splice(0);
  ecosystemStore.externalIdentities.splice(0);
}

function findIntegration(integrationId: string) {
  const integration = ecosystemStore.integrations.find(
    (entry) => entry.integration_id === integrationId,
  );
  if (!integration) {
    throw new Error(`Expected integration ${integrationId} in the memory store.`);
  }
  return integration;
}

function fakePageResponse(): RestTransportResponse {
  return {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from(JSON.stringify(VALID_FAKE_PAGE)),
  };
}

function recordingTransport(requests: RestTransportRequest[]): RestTransport {
  return {
    async request(input: RestTransportRequest) {
      requests.push(input);
      return fakePageResponse();
    },
  };
}

async function createConfiguredIntegration(): Promise<PreparedIntegration> {
  const adminHeaders = makeBearerHeader(
    getDefaultCompanyId(),
    DEFAULT_ADMIN_ID,
    'admin',
  );
  const createResponse = await createIntegrationRoute(
    makeJsonRequest('http://localhost/api/integrations', 'POST', adminHeaders, {
      display_name: 'REST Operations Test Integration',
      source_type: 'rest',
    }),
  );
  expect(createResponse.status).toBe(201);
  const created = (await createResponse.json()) as { integration_id: string };

  const configResponse = await saveRestConfigRoute(
    makeJsonRequest(
      `http://localhost/api/integrations/${created.integration_id}/config`,
      'PUT',
      adminHeaders,
      validRestConfig(),
    ),
    integrationContext(created.integration_id),
  );
  expect(configResponse.status).toBe(200);

  const credentialResponse = await storeRestCredentialRoute(
    makeJsonRequest(
      `http://localhost/api/integrations/${created.integration_id}/credentials`,
      'POST',
      adminHeaders,
      {
        credential_type: 'api_key',
        secret: TEST_CREDENTIAL_SECRET,
        scopes: ['talents:read'],
      },
    ),
    integrationContext(created.integration_id),
  );
  expect(credentialResponse.status).toBe(201);
  const credential = (await credentialResponse.json()) as {
    credential_id: string;
  };

  return {
    integrationId: created.integration_id,
    credentialId: credential.credential_id,
  };
}

function postConnectionTest(
  integrationId: string,
  headers: Record<string, string>,
): Promise<Response> {
  return testRestConnectionRoute(
    new NextRequest(
      `http://localhost/api/integrations/${integrationId}/test`,
      { method: 'POST', headers },
    ),
    integrationContext(integrationId),
  );
}

function operationSnapshot(integrationId: string) {
  const integration = findIntegration(integrationId);
  return {
    syncRuns: structuredClone(ecosystemStore.syncRuns),
    syncItems: structuredClone(ecosystemStore.syncItems),
    externalIdentities: structuredClone(ecosystemStore.externalIdentities),
    talents: structuredClone(ecosystemStore.talents),
    checkpoint: structuredClone(integration.rest_checkpoint_v1 ?? null),
  };
}

describe('REST integration operations', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '1');
    vi.stubEnv('DOCFLOW_DEFAULT_COMPANY_ID', 'default');
    vi.stubEnv('DOCFLOW_ALLOW_DEV_AUTH', '');
    vi.stubEnv('DOCFLOW_AUTH_SECRET', TEST_AUTH_SECRET);
    vi.stubEnv('DOCFLOW_CREDENTIALS_KEY', TEST_CREDENTIAL_KEY);
    vi.stubEnv('DOCFLOW_CREDENTIALS_KEYS', '');
    vi.stubEnv('DOCFLOW_CREDENTIALS_ACTIVE_KEY_VERSION', '');

    resetRestTransportForTests();
    resetRestMemoryStores();
    resetStubIntegrationOwners();
    resetMemoryCredentials();
    resetMemoryAuditLogs();
  });

  afterEach(() => {
    resetRestTransportForTests();
    resetRestMemoryStores();
    resetStubIntegrationOwners();
    resetMemoryCredentials();
    resetMemoryAuditLogs();
    vi.unstubAllEnvs();
  });

  it('lets admins and recruiters test with resolved headers without exposing provider data', async () => {
    const { integrationId } = await createConfiguredIntegration();
    const requests: RestTransportRequest[] = [];
    setRestTransportForTests(recordingTransport(requests));
    const before = operationSnapshot(integrationId);

    const actorHeaders = [
      makeBearerHeader(getDefaultCompanyId(), DEFAULT_ADMIN_ID, 'admin'),
      makeBearerHeader(getDefaultCompanyId(), 'recruiter_a', 'recruiter'),
    ];
    const responses: Response[] = [];
    for (const headers of actorHeaders) {
      responses.push(await postConnectionTest(integrationId, headers));
    }

    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    for (const response of responses) {
      const body = (await response.json()) as Record<string, unknown>;
      expect(body).toEqual({
        status: 'ok',
        received: 2,
        has_next: true,
        production_blocked: true,
        external_egress_approved: false,
      });
      expect(body).not.toHaveProperty('body');
      expect(JSON.stringify(body)).not.toContain(TEST_CREDENTIAL_SECRET);
      expect(JSON.stringify(body)).not.toContain(PROVIDER_BODY_MARKER);
    }

    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request.headers['X-API-Key']).toBe(TEST_CREDENTIAL_SECRET);
      expect(request.headers[CUSTOM_HEADER_NAME]).toBe(CUSTOM_HEADER_VALUE);
    }

    expect(operationSnapshot(integrationId)).toEqual(before);

    const adminContext: RequestContext = {
      company_id: getDefaultCompanyId(),
      recruiter_id: DEFAULT_ADMIN_ID,
      role: 'admin',
      auth_source: 'bearer_hmac',
    };
    const audits = await listAuditLogs(adminContext, {
      entity_type: 'integration',
      entity_id: integrationId,
      action: 'integration.rest_connection_tested',
      limit: 100,
    });
    expect(audits).toHaveLength(2);
    expect(audits.map((entry) => entry.recruiter_id).sort()).toEqual([
      DEFAULT_ADMIN_ID,
      'recruiter_a',
    ]);
    for (const audit of audits) {
      expect(audit).toMatchObject({
        outcome: 'success',
        metadata: {
          config_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
          canonical_host: 'rest.example.test',
          received: 2,
          has_next: true,
        },
      });
    }
    const serializedAudit = JSON.stringify(audits);
    expect(serializedAudit).not.toContain(TEST_CREDENTIAL_SECRET);
    expect(serializedAudit).not.toContain(CUSTOM_HEADER_VALUE);
    expect(serializedAudit).not.toContain(PROVIDER_BODY_MARKER);
    expect(serializedAudit).not.toContain('resolvedHeaders');
  });

  it('uses the blocked default transport and returns 422 before network access', async () => {
    const { integrationId } = await createConfiguredIntegration();

    const response = await postConnectionTest(
      integrationId,
      makeBearerHeader(getDefaultCompanyId(), DEFAULT_ADMIN_ID, 'admin'),
    );

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({
      error: 'External REST egress is blocked.',
      code: 'blocked',
    });

    const adminContext: RequestContext = {
      company_id: getDefaultCompanyId(),
      recruiter_id: DEFAULT_ADMIN_ID,
      role: 'admin',
      auth_source: 'bearer_hmac',
    };
    const audits = await listAuditLogs(adminContext, {
      entity_id: integrationId,
      action: 'integration.rest_connection_tested',
      limit: 10,
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      outcome: 'error',
      metadata: {
        received: 0,
        has_next: false,
        error_code: 'transport_blocked',
      },
    });
  });

  it('rejects an active lease and an exhausted rate window before transport use', async () => {
    const { integrationId } = await createConfiguredIntegration();
    const requests: RestTransportRequest[] = [];
    setRestTransportForTests(recordingTransport(requests));
    const integration = findIntegration(integrationId);
    const nowMs = Date.now();

    integration.rest_operation_epoch = 1;
    integration.rest_active_operation = {
      operation_id: 'operation-existing-lease',
      operation_kind: 'test',
      lease_epoch: 1,
      acquired_at: new Date(nowMs).toISOString(),
      expires_at: new Date(nowMs + REST_LIMITS.operationDeadlineMs).toISOString(),
    };

    const leaseResponse = await postConnectionTest(
      integrationId,
      makeBearerHeader(getDefaultCompanyId(), DEFAULT_ADMIN_ID, 'admin'),
    );
    expect(leaseResponse.status).toBe(409);
    expect(requests).toHaveLength(0);

    integration.rest_active_operation = null;
    integration.rest_rate_window = {
      window_started_at: new Date(nowMs).toISOString(),
      request_count: REST_LIMITS.rateLimitRequestsPerMinute,
      updated_at: new Date(nowMs).toISOString(),
    };

    const rateResponse = await postConnectionTest(
      integrationId,
      makeBearerHeader(getDefaultCompanyId(), DEFAULT_ADMIN_ID, 'admin'),
    );
    expect(rateResponse.status).toBe(429);
    await expect(rateResponse.json()).resolves.toMatchObject({ code: 'rate_limit' });
    expect(requests).toHaveLength(0);
  });

  it('rejects viewers and cross-tenant admins before transport use', async () => {
    const { integrationId } = await createConfiguredIntegration();
    const requests: RestTransportRequest[] = [];
    setRestTransportForTests(recordingTransport(requests));

    const viewerResponse = await postConnectionTest(
      integrationId,
      makeBearerHeader(getDefaultCompanyId(), 'viewer_a', 'viewer'),
    );
    const crossTenantResponse = await postConnectionTest(
      integrationId,
      makeBearerHeader('company_b', 'admin_b', 'admin'),
    );

    expect(viewerResponse.status).toBe(403);
    expect(crossTenantResponse.status).toBe(404);
    expect(requests).toHaveLength(0);
  });
});
