import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST as createIntegrationRoute } from '@/app/api/integrations/route';
import {
  GET as getRestConfigRoute,
  PUT as saveRestConfigRoute,
} from '@/app/api/integrations/[integrationId]/config/route';
import { POST as storeRestCredentialRoute } from '@/app/api/integrations/[integrationId]/credentials/route';
import { POST as rotateRestCredentialRoute } from '@/app/api/integrations/[integrationId]/credentials/[credentialId]/rotate/route';
import { POST as revokeRestCredentialRoute } from '@/app/api/integrations/[integrationId]/credentials/[credentialId]/revoke/route';
import { POST as assignRestOwnerRoute } from '@/app/api/integrations/[integrationId]/ownership/route';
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
  REST_PURPOSE,
  REST_REVIEW_DAYS,
} from '@/lib/integrations/restSchemas';
import { resetMemoryAuditLogs } from '@/lib/security/audit';
import {
  listCredentials,
  resetMemoryCredentials,
} from '@/lib/security/credentials';

const TEST_AUTH_SECRET = 'test-rest-api-auth-secret-32-bytes-ok';
const TEST_CREDENTIAL_KEY = Buffer.alloc(32, 0x42).toString('base64');
const LITERAL_HEADER_VALUE = 'literal-header-value';
const DEFAULT_ADMIN_ID = 'admin_a';

type LiteralHeaderInput = {
  kind: 'literal';
  name: string;
  value: string;
};

type RestCredentialBody = {
  credential_id: string;
  credential_type: 'api_key' | 'bearer_token';
  has_secret: boolean;
  key_version: string;
  rotated_at: string | null;
  revoked_at: string | null;
};

type RestConfigBody = {
  custom_headers: Array<{
    name: string;
    kind: 'literal' | 'secret';
    has_value: boolean;
    value_fingerprint: string | null;
  }>;
  readiness: {
    production_blocked: boolean;
  };
  credential: RestCredentialBody | null;
  d7: {
    responsible_admin_id: string;
  };
};

type RestConfigStateBody = {
  integration_id: string;
  configured: boolean;
  readiness?: {
    production_blocked: boolean;
  };
  config: RestConfigBody | null;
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

function makeValidRestConfig(customHeaders: LiteralHeaderInput[] = []) {
  return {
    base_origin: 'https://rest.example.test',
    collection_path: '/v1/talents',
    items_path: '/data',
    next_cursor_path: '/meta/next_cursor',
    updated_at_path: '/attributes/updated_at',
    deletion_path: '/attributes/deleted_at',
    filters: {},
    custom_headers: customHeaders,
    d7: {
      purpose: REST_PURPOSE,
      consent_reference: 'Consent record RC-2026-S2',
      external_system_name: 'S2 Talent Source',
      external_system_tenant_id: 'tenant-s2-primary',
      responsible_admin_id: DEFAULT_ADMIN_ID,
      retention_review_days: REST_REVIEW_DAYS,
      policy_version: REST_D7_POLICY_VERSION,
    },
  };
}

function resetRestMemoryStore(): void {
  ecosystemStore.integrations.splice(0);
  ecosystemStore.syncRuns.splice(0);
  ecosystemStore.syncItems.splice(0);
  ecosystemStore.fieldMappings.splice(0);
  ecosystemStore.externalIdentities.splice(0);
}

function integrationContext(integrationId: string) {
  return { params: Promise.resolve({ integrationId }) };
}

function credentialContext(integrationId: string, credentialId: string) {
  return { params: Promise.resolve({ integrationId, credentialId }) };
}

async function createRestIntegration(): Promise<string> {
  const headers = makeBearerHeader(
    getDefaultCompanyId(),
    DEFAULT_ADMIN_ID,
    'admin',
  );
  const response = await createIntegrationRoute(
    makeJsonRequest('http://localhost/api/integrations', 'POST', headers, {
      display_name: 'S2 REST API Integration',
      source_type: 'rest',
    }),
  );

  expect(response.status).toBe(201);
  const body = (await response.json()) as { integration_id: string };
  expect(body.integration_id).toEqual(expect.any(String));
  return body.integration_id;
}

async function configureRestIntegration(
  integrationId: string,
  headers: Record<string, string>,
  customHeaders: LiteralHeaderInput[] = [],
): Promise<Response> {
  return saveRestConfigRoute(
    makeJsonRequest(
      `http://localhost/api/integrations/${integrationId}/config`,
      'PUT',
      headers,
      makeValidRestConfig(customHeaders),
    ),
    integrationContext(integrationId),
  );
}

async function storeRestCredential(
  integrationId: string,
  headers: Record<string, string>,
  secret: string,
): Promise<Response> {
  return storeRestCredentialRoute(
    makeJsonRequest(
      `http://localhost/api/integrations/${integrationId}/credentials`,
      'POST',
      headers,
      {
        credential_type: 'api_key',
        secret,
        scopes: ['talents:read'],
      },
    ),
    integrationContext(integrationId),
  );
}

function expectCredentialPayloadRedacted(
  payload: RestCredentialBody,
  rawSecrets: string[],
): void {
  const serialized = JSON.stringify(payload);
  for (const rawSecret of rawSecrets) {
    expect(serialized).not.toContain(rawSecret);
  }
  expect(payload).not.toHaveProperty('secret');
  expect(payload).not.toHaveProperty('envelope');
  expect(payload).not.toHaveProperty('ciphertext');
  expect(payload).not.toHaveProperty('iv');
  expect(payload).not.toHaveProperty('auth_tag');
  expect(payload).not.toHaveProperty('company_id');
}

describe('REST integration S2 API', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '1');
    vi.stubEnv('DOCFLOW_DEFAULT_COMPANY_ID', 'default');
    vi.stubEnv('DOCFLOW_ALLOW_DEV_AUTH', '');
    vi.stubEnv('DOCFLOW_AUTH_SECRET', TEST_AUTH_SECRET);
    vi.stubEnv('DOCFLOW_CREDENTIALS_KEY', TEST_CREDENTIAL_KEY);
    vi.stubEnv('DOCFLOW_CREDENTIALS_KEYS', '');
    vi.stubEnv('DOCFLOW_CREDENTIALS_ACTIVE_KEY_VERSION', '');

    resetRestMemoryStore();
    resetStubIntegrationOwners();
    resetMemoryAuditLogs();
    resetMemoryCredentials();
  });

  afterEach(() => {
    resetRestMemoryStore();
    resetStubIntegrationOwners();
    resetMemoryAuditLogs();
    resetMemoryCredentials();
    vi.unstubAllEnvs();
  });

  it('exposes readiness and enforces config roles, validation, and tenant isolation', async () => {
    const integrationId = await createRestIntegration();
    const adminHeaders = makeBearerHeader(
      getDefaultCompanyId(),
      DEFAULT_ADMIN_ID,
      'admin',
    );
    const recruiterHeaders = makeBearerHeader(
      getDefaultCompanyId(),
      'recruiter_a',
      'recruiter',
    );
    const viewerHeaders = makeBearerHeader(
      getDefaultCompanyId(),
      'viewer_a',
      'viewer',
    );
    const companyBHeaders = makeBearerHeader('company_b', 'admin_b', 'admin');

    const unconfiguredResponse = await getRestConfigRoute(
      new NextRequest(
        `http://localhost/api/integrations/${integrationId}/config`,
        { headers: adminHeaders },
      ),
      integrationContext(integrationId),
    );
    expect(unconfiguredResponse.status).toBe(200);
    const unconfigured = (await unconfiguredResponse.json()) as RestConfigStateBody;
    expect(unconfigured).toMatchObject({
      integration_id: integrationId,
      configured: false,
      config: null,
      readiness: {
        production_blocked: true,
      },
    });

    const recruiterInitialResponse = await configureRestIntegration(
      integrationId,
      recruiterHeaders,
    );
    expect(recruiterInitialResponse.status).toBe(403);

    const saveResponse = await configureRestIntegration(
      integrationId,
      adminHeaders,
    );
    expect(saveResponse.status).toBe(200);
    const saved = (await saveResponse.json()) as RestConfigStateBody;
    expect(saved).toMatchObject({
      integration_id: integrationId,
      configured: true,
      config: {
        readiness: { production_blocked: true },
        credential: null,
      },
    });

    const recruiterUpdateResponse = await configureRestIntegration(
      integrationId,
      recruiterHeaders,
    );
    expect(recruiterUpdateResponse.status).toBe(200);

    const recruiterOwnerChange = {
      ...makeValidRestConfig(),
      d7: {
        ...makeValidRestConfig().d7,
        responsible_admin_id: 'recruiter_a',
      },
    };
    const recruiterOwnerChangeResponse = await saveRestConfigRoute(
      makeJsonRequest(
        `http://localhost/api/integrations/${integrationId}/config`,
        'PUT',
        recruiterHeaders,
        recruiterOwnerChange,
      ),
      integrationContext(integrationId),
    );
    expect(recruiterOwnerChangeResponse.status).toBe(422);

    const recruiterGetResponse = await getRestConfigRoute(
      new NextRequest(
        `http://localhost/api/integrations/${integrationId}/config`,
        { headers: recruiterHeaders },
      ),
      integrationContext(integrationId),
    );
    expect(recruiterGetResponse.status).toBe(200);
    const recruiterState = (await recruiterGetResponse.json()) as RestConfigStateBody;
    expect(recruiterState.configured).toBe(true);
    expect(recruiterState.config?.d7.responsible_admin_id).toBe(DEFAULT_ADMIN_ID);

    const viewerPutResponse = await configureRestIntegration(
      integrationId,
      viewerHeaders,
    );
    expect(viewerPutResponse.status).toBe(403);

    const invalidConfig = {
      ...makeValidRestConfig(),
      base_origin: 'http://rest.example.test',
    };
    const invalidPutResponse = await saveRestConfigRoute(
      makeJsonRequest(
        `http://localhost/api/integrations/${integrationId}/config`,
        'PUT',
        recruiterHeaders,
        invalidConfig,
      ),
      integrationContext(integrationId),
    );
    expect(invalidPutResponse.status).toBe(422);

    const crossTenantGetResponse = await getRestConfigRoute(
      new NextRequest(
        `http://localhost/api/integrations/${integrationId}/config`,
        { headers: companyBHeaders },
      ),
      integrationContext(integrationId),
    );
    expect(crossTenantGetResponse.status).toBe(404);
  });

  it('restricts credential storage to admins and redacts stored and config responses', async () => {
    const integrationId = await createRestIntegration();
    const adminHeaders = makeBearerHeader(
      getDefaultCompanyId(),
      DEFAULT_ADMIN_ID,
      'admin',
    );
    const recruiterHeaders = makeBearerHeader(
      getDefaultCompanyId(),
      'recruiter_a',
      'recruiter',
    );
    const configResponse = await configureRestIntegration(
      integrationId,
      adminHeaders,
      [
        {
          kind: 'literal',
          name: 'X-Tenant',
          value: LITERAL_HEADER_VALUE,
        },
      ],
    );
    expect(configResponse.status).toBe(200);

    const blockedSecret = 'recruiter-must-not-store-this';
    const recruiterStoreResponse = await storeRestCredential(
      integrationId,
      recruiterHeaders,
      blockedSecret,
    );
    expect(recruiterStoreResponse.status).toBe(403);

    const adminContext: RequestContext = {
      company_id: getDefaultCompanyId(),
      recruiter_id: DEFAULT_ADMIN_ID,
      role: 'admin',
      auth_source: 'bearer_hmac',
    };
    await expect(listCredentials(adminContext, integrationId)).resolves.toEqual([]);

    const rawSecret = 's2-api-key-raw-secret';
    const adminStoreResponse = await storeRestCredential(
      integrationId,
      adminHeaders,
      rawSecret,
    );
    expect(adminStoreResponse.status).toBe(201);
    const credential = (await adminStoreResponse.json()) as RestCredentialBody;
    expect(credential).toMatchObject({
      credential_type: 'api_key',
      has_secret: true,
      rotated_at: null,
      revoked_at: null,
    });
    expect(credential.credential_id).toEqual(expect.any(String));
    expectCredentialPayloadRedacted(credential, [blockedSecret, rawSecret]);

    const configGetResponse = await getRestConfigRoute(
      new NextRequest(
        `http://localhost/api/integrations/${integrationId}/config`,
        { headers: recruiterHeaders },
      ),
      integrationContext(integrationId),
    );
    expect(configGetResponse.status).toBe(200);
    const configState = (await configGetResponse.json()) as RestConfigStateBody;
    const serializedState = JSON.stringify(configState);
    expect(serializedState).not.toContain(rawSecret);
    expect(serializedState).not.toContain(LITERAL_HEADER_VALUE);
    expect(configState.config?.credential).toMatchObject({
      credential_id: credential.credential_id,
      has_secret: true,
    });
    expect(configState.config?.custom_headers).toEqual([
      {
        name: 'X-Tenant',
        kind: 'literal',
        has_value: true,
        value_fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
    ]);

    const configWithoutCustomHeaders = {
      ...makeValidRestConfig(),
      page_size: 25,
    } as Record<string, unknown>;
    delete configWithoutCustomHeaders.custom_headers;
    const recruiterOmittedHeadersResponse = await saveRestConfigRoute(
      makeJsonRequest(
        `http://localhost/api/integrations/${integrationId}/config`,
        'PUT',
        recruiterHeaders,
        configWithoutCustomHeaders,
      ),
      integrationContext(integrationId),
    );
    expect(recruiterOmittedHeadersResponse.status).toBe(200);

    const afterOmittedHeadersResponse = await getRestConfigRoute(
      new NextRequest(
        `http://localhost/api/integrations/${integrationId}/config`,
        { headers: adminHeaders },
      ),
      integrationContext(integrationId),
    );
    expect(afterOmittedHeadersResponse.status).toBe(200);
    const afterOmittedHeaders =
      (await afterOmittedHeadersResponse.json()) as RestConfigStateBody;
    expect(afterOmittedHeaders.config?.custom_headers).toEqual(
      configState.config?.custom_headers,
    );
    expect(afterOmittedHeaders.config?.credential).toMatchObject({
      credential_id: credential.credential_id,
      has_secret: true,
    });

    const clearHeadersResponse = await saveRestConfigRoute(
      makeJsonRequest(
        `http://localhost/api/integrations/${integrationId}/config`,
        'PUT',
        recruiterHeaders,
        makeValidRestConfig([]),
      ),
      integrationContext(integrationId),
    );
    expect(clearHeadersResponse.status).toBe(200);

    const afterClearHeadersResponse = await getRestConfigRoute(
      new NextRequest(
        `http://localhost/api/integrations/${integrationId}/config`,
        { headers: adminHeaders },
      ),
      integrationContext(integrationId),
    );
    expect(afterClearHeadersResponse.status).toBe(200);
    const afterClearHeaders =
      (await afterClearHeadersResponse.json()) as RestConfigStateBody;
    expect(afterClearHeaders.config?.custom_headers).toEqual([]);
    expect(afterClearHeaders.config?.credential).toMatchObject({
      credential_id: credential.credential_id,
      has_secret: true,
    });
  });

  it('rotates and revokes only through admin routes without exposing secrets', async () => {
    const integrationId = await createRestIntegration();
    const adminHeaders = makeBearerHeader(
      getDefaultCompanyId(),
      DEFAULT_ADMIN_ID,
      'admin',
    );
    const recruiterHeaders = makeBearerHeader(
      getDefaultCompanyId(),
      'recruiter_a',
      'recruiter',
    );
    await expect(configureRestIntegration(integrationId, adminHeaders)).resolves.toMatchObject({
      status: 200,
    });

    const initialSecret = 'initial-rest-api-secret';
    const storeResponse = await storeRestCredential(
      integrationId,
      adminHeaders,
      initialSecret,
    );
    expect(storeResponse.status).toBe(201);
    const stored = (await storeResponse.json()) as RestCredentialBody;

    const rotatedSecret = 'rotated-rest-api-secret';
    const recruiterRotateResponse = await rotateRestCredentialRoute(
      makeJsonRequest(
        `http://localhost/api/integrations/${integrationId}/credentials/${stored.credential_id}/rotate`,
        'POST',
        recruiterHeaders,
        { secret: rotatedSecret },
      ),
      credentialContext(integrationId, stored.credential_id),
    );
    expect(recruiterRotateResponse.status).toBe(403);

    const rotateResponse = await rotateRestCredentialRoute(
      makeJsonRequest(
        `http://localhost/api/integrations/${integrationId}/credentials/${stored.credential_id}/rotate`,
        'POST',
        adminHeaders,
        { secret: rotatedSecret },
      ),
      credentialContext(integrationId, stored.credential_id),
    );
    expect(rotateResponse.status).toBe(200);
    const rotated = (await rotateResponse.json()) as RestCredentialBody;
    expect(rotated).toMatchObject({
      credential_id: stored.credential_id,
      has_secret: true,
      rotated_at: expect.any(String),
      revoked_at: null,
    });
    expectCredentialPayloadRedacted(rotated, [initialSecret, rotatedSecret]);

    const afterRotateResponse = await getRestConfigRoute(
      new NextRequest(
        `http://localhost/api/integrations/${integrationId}/config`,
        { headers: recruiterHeaders },
      ),
      integrationContext(integrationId),
    );
    expect(afterRotateResponse.status).toBe(200);
    const afterRotate = (await afterRotateResponse.json()) as RestConfigStateBody;
    expect(afterRotate.config?.credential?.rotated_at).toEqual(expect.any(String));
    expect(JSON.stringify(afterRotate)).not.toContain(initialSecret);
    expect(JSON.stringify(afterRotate)).not.toContain(rotatedSecret);

    const revokeResponse = await revokeRestCredentialRoute(
      new NextRequest(
        `http://localhost/api/integrations/${integrationId}/credentials/${stored.credential_id}/revoke`,
        { method: 'POST', headers: adminHeaders },
      ),
      credentialContext(integrationId, stored.credential_id),
    );
    expect(revokeResponse.status).toBe(200);
    const revoked = (await revokeResponse.json()) as RestCredentialBody;
    expect(revoked).toMatchObject({
      credential_id: stored.credential_id,
      has_secret: false,
      revoked_at: expect.any(String),
    });
    expectCredentialPayloadRedacted(revoked, [initialSecret, rotatedSecret]);

    const afterRevokeResponse = await getRestConfigRoute(
      new NextRequest(
        `http://localhost/api/integrations/${integrationId}/config`,
        { headers: recruiterHeaders },
      ),
      integrationContext(integrationId),
    );
    expect(afterRevokeResponse.status).toBe(200);
    const afterRevoke = (await afterRevokeResponse.json()) as RestConfigStateBody;
    expect(afterRevoke.config?.credential).toBeNull();
    expect(JSON.stringify(afterRevoke)).not.toContain(initialSecret);
    expect(JSON.stringify(afterRevoke)).not.toContain(rotatedSecret);
  });

  it('allows ownership assignment only by the matching administrator', async () => {
    const integrationId = await createRestIntegration();
    const adminHeaders = makeBearerHeader(
      getDefaultCompanyId(),
      DEFAULT_ADMIN_ID,
      'admin',
    );
    const recruiterHeaders = makeBearerHeader(
      getDefaultCompanyId(),
      'recruiter_a',
      'recruiter',
    );
    await expect(configureRestIntegration(integrationId, adminHeaders)).resolves.toMatchObject({
      status: 200,
    });

    const recruiterResponse = await assignRestOwnerRoute(
      makeJsonRequest(
        `http://localhost/api/integrations/${integrationId}/ownership`,
        'POST',
        recruiterHeaders,
        { responsible_admin_id: DEFAULT_ADMIN_ID },
      ),
      integrationContext(integrationId),
    );
    expect(recruiterResponse.status).toBe(403);

    const wrongAdminResponse = await assignRestOwnerRoute(
      makeJsonRequest(
        `http://localhost/api/integrations/${integrationId}/ownership`,
        'POST',
        adminHeaders,
        { responsible_admin_id: 'admin_b' },
      ),
      integrationContext(integrationId),
    );
    expect(wrongAdminResponse.status).toBe(422);

    const ownAdminResponse = await assignRestOwnerRoute(
      makeJsonRequest(
        `http://localhost/api/integrations/${integrationId}/ownership`,
        'POST',
        adminHeaders,
        { responsible_admin_id: DEFAULT_ADMIN_ID },
      ),
      integrationContext(integrationId),
    );
    expect(ownAdminResponse.status).toBe(200);
    const owned = (await ownAdminResponse.json()) as RestConfigStateBody;
    expect(owned.config?.d7.responsible_admin_id).toBe(DEFAULT_ADMIN_ID);
  });

  it('returns 404 for cross-tenant config and credential mutations', async () => {
    const integrationId = await createRestIntegration();
    const defaultAdminHeaders = makeBearerHeader(
      getDefaultCompanyId(),
      DEFAULT_ADMIN_ID,
      'admin',
    );
    const companyBAdminHeaders = makeBearerHeader(
      'company_b',
      'admin_b',
      'admin',
    );
    const configured = await configureRestIntegration(
      integrationId,
      defaultAdminHeaders,
    );
    expect(configured.status).toBe(200);

    const crossTenantGetResponse = await getRestConfigRoute(
      new NextRequest(
        `http://localhost/api/integrations/${integrationId}/config`,
        { headers: companyBAdminHeaders },
      ),
      integrationContext(integrationId),
    );
    expect(crossTenantGetResponse.status).toBe(404);

    const crossTenantPutResponse = await configureRestIntegration(
      integrationId,
      companyBAdminHeaders,
    );
    expect(crossTenantPutResponse.status).toBe(404);

    const crossTenantCredentialResponse = await storeRestCredential(
      integrationId,
      companyBAdminHeaders,
      'company-b-must-not-store-this',
    );
    expect(crossTenantCredentialResponse.status).toBe(404);
  });
});
