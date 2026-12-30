import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST as createIntegrationRoute } from '@/app/api/integrations/route';
import { PUT as saveRestConfigRoute } from '@/app/api/integrations/[integrationId]/config/route';
import { POST as storeRestCredentialRoute } from '@/app/api/integrations/[integrationId]/credentials/route';
import { PUT as saveRestMappingRoute } from '@/app/api/integrations/[integrationId]/mapping/route';
import { POST as createRestPreviewRoute } from '@/app/api/integrations/[integrationId]/preview/route';
import { POST as confirmRestPreviewRoute } from '@/app/api/integrations/[integrationId]/confirm/route';
import { POST as syncRestIntegrationRoute } from '@/app/api/integrations/[integrationId]/sync/route';
import { GET as getRunDetailRoute } from '@/app/api/integrations/[integrationId]/runs/[runId]/route';
import {
  getDefaultCompanyId,
  signAuthToken,
  type RequestContext,
} from '@/lib/auth/context';
import { ecosystemStore, type Talent } from '@/lib/ecosystemStore';
import { computeCanonicalContentHash } from '@/lib/imports/normalize';
import { resetStubIntegrationOwners } from '@/lib/integrations';
import {
  REST_D7_POLICY_VERSION,
  REST_PURPOSE,
  REST_REVIEW_DAYS,
} from '@/lib/integrations/restSchemas';
import {
  RestTransportNetworkError,
  type RestTransport,
  type RestTransportRequest,
  type RestTransportResponse,
} from '@/lib/integrations/restTransport';
import {
  resetRestTransportForTests,
  setRestTransportForTests,
} from '@/lib/integrations/restTransportRegistry';
import { resetMemoryAuditLogs } from '@/lib/security/audit';
import { resetMemoryCredentials } from '@/lib/security/credentials';
import {
  getTalent,
  registerStubTalentCompany,
  resetStubTalentCompanies,
  searchTalents,
} from '@/lib/talents';

const TEST_AUTH_SECRET = '0123456789abcdef0123456789abcdef';
const TEST_CREDENTIAL_KEY = Buffer.alloc(32, 0x42).toString('base64');
const TEST_CREDENTIAL_SECRET = 'fixed-rest-sync-test-credential';
const ADMIN_ID = 'admin_sync';
const BASE_ORIGIN = 'https://rest-sync.example.test';
const UPDATED_AT_V0 = '2026-12-01T10:00:00.000Z';
const UPDATED_AT_V1 = '2026-12-01T10:00:01.000Z';
const UPDATED_AT_V2 = '2026-12-01T10:00:02.000Z';
const UPDATED_AT_V3 = '2026-12-01T10:00:03.000Z';
const PAGE_2_CURSOR = 'page-2';

const baselineTalents = structuredClone(ecosystemStore.talents);

type SourceRecord = {
  source_id: string;
  meta: {
    updated_at: string;
    deleted: boolean;
  };
  candidate: NormalizedTalent;
};

type NormalizedTalent = {
  display_name: string;
  role: string;
  seniority: 'junior' | 'pleno' | 'senior' | 'staff';
  skills: string[];
  domains: string[];
  summary: string;
  availability: string;
  location: string;
};

type SourcePage = {
  records: SourceRecord[];
  nextCursor: string | null;
};

type PreviewPublic = {
  preview_hash: string;
  counts: Record<string, number>;
  truncated: boolean;
  status: string;
};

type SyncRunPublic = {
  run_id: string;
  status: string;
  created: number;
  updated: number;
  ignored: number;
  duplicates: number;
  received: number;
  deleted: number;
  reactivated: number;
};

type RunDetailPublic = {
  run: SyncRunPublic;
  items: Array<Record<string, unknown>>;
};

const CANDIDATE_A_V1: NormalizedTalent = {
  display_name: 'Candidate A',
  role: 'Backend Engineer',
  seniority: 'senior',
  skills: ['TypeScript'],
  domains: ['Recruiting'],
  summary: 'Version one candidate profile.',
  availability: 'Immediate',
  location: 'Remote',
};

const CANDIDATE_A_V2: NormalizedTalent = {
  ...CANDIDATE_A_V1,
  role: 'Staff Backend Engineer',
  seniority: 'staff',
  skills: ['TypeScript', 'Node.js'],
  summary: 'Version two candidate profile.',
};

const CANDIDATE_B: NormalizedTalent = {
  display_name: 'Candidate B',
  role: 'Product Designer',
  seniority: 'pleno',
  skills: ['Research'],
  domains: ['Talent'],
  summary: 'Existing candidate profile.',
  availability: 'Two weeks',
  location: 'Sao Paulo',
};

const MAPPINGS = [
  { source_field: 'source_id', target_field: 'external_id', transform: 'text', required: true },
  {
    source_field: '/candidate/display_name',
    target_field: 'display_name',
    transform: 'text',
    required: true,
  },
  { source_field: '/candidate/role', target_field: 'role', transform: 'text', required: true },
  {
    source_field: '/candidate/seniority',
    target_field: 'seniority',
    transform: 'seniority_enum',
    required: true,
  },
  { source_field: '/candidate/skills', target_field: 'skills', transform: 'list', required: false },
  { source_field: '/candidate/domains', target_field: 'domains', transform: 'list', required: false },
  { source_field: '/candidate/summary', target_field: 'summary', transform: 'text', required: false },
  {
    source_field: '/candidate/availability',
    target_field: 'availability',
    transform: 'text',
    required: false,
  },
  { source_field: '/candidate/location', target_field: 'location', transform: 'text', required: false },
] as const;

class ScriptedRestTransport implements RestTransport {
  readonly requests: RestTransportRequest[] = [];
  firstPage: SourcePage;
  page2: SourcePage;
  page2FailuresRemaining = 0;

  constructor(firstPage: SourcePage, page2: SourcePage) {
    this.firstPage = firstPage;
    this.page2 = page2;
  }

  setPages(firstPage: SourcePage, page2: SourcePage): void {
    this.firstPage = firstPage;
    this.page2 = page2;
  }

  async request(input: RestTransportRequest): Promise<RestTransportResponse> {
    this.requests.push(structuredClone(input));
    const cursor = new URL(input.url).searchParams.get('cursor');
    if (cursor === PAGE_2_CURSOR && this.page2FailuresRemaining > 0) {
      this.page2FailuresRemaining -= 1;
      throw new RestTransportNetworkError();
    }

    const page = cursor === PAGE_2_CURSOR ? this.page2 : this.firstPage;
    return {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(JSON.stringify({
        data: page.records,
        meta: { next_cursor: page.nextCursor },
      })),
    };
  }
}

function makeAdminHeaders(): Record<string, string> {
  const token = signAuthToken(
    {
      company_id: getDefaultCompanyId(),
      recruiter_id: ADMIN_ID,
      role: 'admin',
      exp: Math.floor(Date.now() / 1000) + 60 * 60,
    },
    TEST_AUTH_SECRET,
  );
  return { authorization: `Bearer ${token}` };
}

function jsonRequest(
  url: string,
  method: 'POST' | 'PUT',
  payload?: unknown,
): NextRequest {
  const headers = makeAdminHeaders();
  return new NextRequest(url, {
    method,
    headers: payload === undefined
      ? headers
      : { ...headers, 'content-type': 'application/json' },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
}

function getRequest(url: string): NextRequest {
  return new NextRequest(url, { method: 'GET', headers: makeAdminHeaders() });
}

function integrationContext(integrationId: string) {
  return { params: Promise.resolve({ integrationId }) };
}

function runContext(integrationId: string, runId: string) {
  return { params: Promise.resolve({ integrationId, runId }) };
}

function validConfig() {
  return {
    base_origin: BASE_ORIGIN,
    collection_path: '/v1/talents',
    items_path: '/data',
    next_cursor_path: '/meta/next_cursor',
    updated_at_path: '/meta/updated_at',
    deletion_path: '/meta/deleted',
    filters: {},
    cursor_param: 'cursor',
    page_size_param: 'limit',
    updated_at_param: 'updated_at',
    page_size: 100,
    custom_headers: [],
    d7: {
      purpose: REST_PURPOSE,
      consent_reference: 'Consent record RC-SYNC-2026',
      external_system_name: 'REST Sync Test Source',
      external_system_tenant_id: 'tenant-sync-test',
      responsible_admin_id: ADMIN_ID,
      retention_review_days: REST_REVIEW_DAYS,
      policy_version: REST_D7_POLICY_VERSION,
    },
  };
}

function sourceRecord(externalId: string, updatedAt: string, candidate: NormalizedTalent): SourceRecord {
  return {
    source_id: externalId,
    meta: { updated_at: updatedAt, deleted: false },
    candidate,
  };
}

async function createConfiguredIntegration(displayName: string): Promise<string> {
  const createResponse = await createIntegrationRoute(jsonRequest(
    'http://localhost/api/integrations',
    'POST',
    { display_name: displayName, source_type: 'rest' },
  ));
  expect(createResponse.status).toBe(201);
  const created = (await createResponse.json()) as { integration_id: string };
  const integrationId = created.integration_id;

  const configResponse = await saveRestConfigRoute(
    jsonRequest(
      `http://localhost/api/integrations/${integrationId}/config`,
      'PUT',
      validConfig(),
    ),
    integrationContext(integrationId),
  );
  expect(configResponse.status).toBe(200);

  const credentialResponse = await storeRestCredentialRoute(
    jsonRequest(
      `http://localhost/api/integrations/${integrationId}/credentials`,
      'POST',
      {
        credential_type: 'api_key',
        secret: TEST_CREDENTIAL_SECRET,
        scopes: ['talents:read'],
      },
    ),
    integrationContext(integrationId),
  );
  expect(credentialResponse.status).toBe(201);

  const mappingResponse = await saveRestMappingRoute(
    jsonRequest(
      `http://localhost/api/integrations/${integrationId}/mapping`,
      'PUT',
      { mappings: MAPPINGS },
    ),
    integrationContext(integrationId),
  );
  expect(mappingResponse.status).toBe(200);

  return integrationId;
}

function preseedExistingCandidateB(integrationId: string): Talent {
  const nowIso = '2026-12-01T11:00:00.000Z';
  const talent: Talent = {
    talent_id: 'TAL_990001',
    ...CANDIDATE_B,
    shortlisted: true,
    match_ats: 87,
    source_updated_at: UPDATED_AT_V2,
    sync_status: 'synced',
  };
  ecosystemStore.talents.push(talent);
  registerStubTalentCompany(talent.talent_id, getDefaultCompanyId());
  ecosystemStore.externalIdentities.push({
    identity_id: 'EXT_SYNC_B',
    company_id: getDefaultCompanyId(),
    talent_id: talent.talent_id,
    source_id: integrationId,
    source_type: 'rest',
    source_talent_id: 'candidate-b',
    content_hash: computeCanonicalContentHash(CANDIDATE_B),
    source_state: 'active',
    source_updated_at: UPDATED_AT_V2,
    inactive_at: null,
    inactive_reason: null,
    reactivated_at: null,
    retention_review_due_at: null,
    policy_version: REST_D7_POLICY_VERSION,
    created_at: nowIso,
    updated_at: nowIso,
  });
  return talent;
}

async function createAndConfirmPreview(integrationId: string): Promise<PreviewPublic> {
  const previewResponse = await createRestPreviewRoute(
    jsonRequest(`http://localhost/api/integrations/${integrationId}/preview`, 'POST'),
    integrationContext(integrationId),
  );
  expect(previewResponse.status).toBe(201);
  const preview = (await previewResponse.json()) as PreviewPublic;

  const confirmResponse = await confirmRestPreviewRoute(
    jsonRequest(
      `http://localhost/api/integrations/${integrationId}/confirm`,
      'POST',
      { confirmed: true, preview_hash: preview.preview_hash },
    ),
    integrationContext(integrationId),
  );
  expect(confirmResponse.status).toBe(200);
  await expect(confirmResponse.json()).resolves.toMatchObject({ status: 'confirmed' });
  return preview;
}

async function syncIntegration(integrationId: string): Promise<Response> {
  return syncRestIntegrationRoute(
    jsonRequest(`http://localhost/api/integrations/${integrationId}/sync`, 'POST'),
    integrationContext(integrationId),
  );
}

async function getRunDetail(integrationId: string, runId: string): Promise<RunDetailPublic> {
  const response = await getRunDetailRoute(
    getRequest(`http://localhost/api/integrations/${integrationId}/runs/${runId}`),
    runContext(integrationId, runId),
  );
  expect(response.status).toBe(200);
  return (await response.json()) as RunDetailPublic;
}

function getStoredRun(integrationId: string, runId: string): Record<string, unknown> {
  const run = ecosystemStore.syncRuns.find(
    (entry) => entry.integration_id === integrationId && entry.sync_run_id === runId,
  );
  if (!run) throw new Error(`Expected stored run ${runId}.`);
  return run;
}

function getStoredIntegration(integrationId: string) {
  const integration = ecosystemStore.integrations.find(
    (entry) => entry.integration_id === integrationId,
  );
  if (!integration) throw new Error(`Expected integration ${integrationId}.`);
  return integration;
}

function resetMemoryState(): void {
  ecosystemStore.talents.splice(0, ecosystemStore.talents.length, ...structuredClone(baselineTalents));
  ecosystemStore.integrations.splice(0);
  ecosystemStore.syncRuns.splice(0);
  ecosystemStore.syncItems.splice(0);
  ecosystemStore.fieldMappings.splice(0);
  ecosystemStore.externalIdentities.splice(0);
  ecosystemStore.matchRankings.splice(0);
  ecosystemStore.matchRankingItems.splice(0);
  resetRestTransportForTests();
  resetMemoryCredentials();
  resetMemoryAuditLogs();
  resetStubIntegrationOwners();
  resetStubTalentCompanies();
}

function countIdentities(integrationId: string): Array<Record<string, unknown>> {
  return ecosystemStore.externalIdentities.filter(
    (identity) => identity.source_id === integrationId && identity.source_type === 'rest',
  );
}

describe('REST integration synchronization', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '1');
    vi.stubEnv('DOCFLOW_DEFAULT_COMPANY_ID', 'default');
    vi.stubEnv('DOCFLOW_ALLOW_DEV_AUTH', '');
    vi.stubEnv('DOCFLOW_AUTH_SECRET', TEST_AUTH_SECRET);
    vi.stubEnv('DOCFLOW_CREDENTIALS_KEY', TEST_CREDENTIAL_KEY);
    vi.stubEnv('DOCFLOW_CREDENTIALS_KEYS', '');
    vi.stubEnv('DOCFLOW_CREDENTIALS_ACTIVE_KEY_VERSION', '');
    resetMemoryState();
  });

  afterEach(() => {
    resetMemoryState();
    vi.unstubAllEnvs();
  });

  it('commits two pages and replays the same source window idempotently', async () => {
    const integrationId = await createConfiguredIntegration('REST Sync Pagination');
    const existingB = preseedExistingCandidateB(integrationId);
    const page1 = {
      records: [sourceRecord('candidate-a', UPDATED_AT_V1, CANDIDATE_A_V1)],
      nextCursor: PAGE_2_CURSOR,
    };
    const page2 = {
      records: [
        sourceRecord('candidate-a', UPDATED_AT_V2, CANDIDATE_A_V2),
        sourceRecord('candidate-b', UPDATED_AT_V2, CANDIDATE_B),
      ],
      nextCursor: null,
    };
    const transport = new ScriptedRestTransport(page1, page2);
    setRestTransportForTests(transport);

    const preview = await createAndConfirmPreview(integrationId);
    expect(preview).toMatchObject({
      counts: expect.objectContaining({ created: 1 }),
      truncated: true,
    });

    const syncResponse = await syncIntegration(integrationId);
    expect(syncResponse.status).toBe(200);
    const syncRun = (await syncResponse.json()) as SyncRunPublic;
    expect(syncRun).toMatchObject({
      run_kind: 'sync',
      status: 'completed',
      completed_pages: 2,
      attempt_count: 2,
      cursor_before_fingerprint: null,
      cursor_after_fingerprint: null,
      received: 3,
      created: 1,
      updated: 1,
      ignored: 1,
      duplicates: 0,
      deleted: 0,
      reactivated: 0,
      errors: 0,
      pages: [
        {
          page_number: 1,
          status: 'completed',
          cursor_before_fingerprint: null,
          cursor_after_fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          page_number: 2,
          status: 'completed',
          cursor_before_fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
          cursor_after_fingerprint: null,
        },
      ],
    });
    const publicSyncJson = JSON.stringify(syncRun);
    expect(publicSyncJson).not.toContain(PAGE_2_CURSOR);
    expect(publicSyncJson).not.toContain('cursor_before"');
    expect(publicSyncJson).not.toContain('cursor_after"');
    expect(transport.requests).toHaveLength(3);
    expect(transport.requests.slice(0, 2).map((request) => request.url)).toEqual([
      transport.requests[0]!.url,
      transport.requests[0]!.url,
    ]);
    expect(new URL(transport.requests[2]!.url).searchParams.get('cursor')).toBe(PAGE_2_CURSOR);
    expect(new URL(transport.requests[2]!.url).searchParams.get('updated_at')).toBe(UPDATED_AT_V1);

    const firstDetail = await getRunDetail(integrationId, syncRun.run_id);
    expect(firstDetail.run).toMatchObject({ created: 1, updated: 1, ignored: 1 });
    expect(firstDetail.items.map((item) => item.status)).toEqual([
      'created',
      'updated',
      'ignored',
    ]);
    expect(firstDetail.items.every((item) => !('external_id' in item))).toBe(true);
    expect(getStoredRun(integrationId, syncRun.run_id).pages).toMatchObject([
      { page_number: 1, status: 'completed' },
      { page_number: 2, status: 'completed' },
    ]);

    const candidateATalents = ecosystemStore.talents.filter(
      (talent) => talent.display_name === 'Candidate A',
    );
    expect(candidateATalents).toHaveLength(1);
    expect(candidateATalents[0]).toMatchObject({
      ...CANDIDATE_A_V2,
      source_updated_at: UPDATED_AT_V2,
      sync_status: 'synced',
    });
    expect(ecosystemStore.talents.find((talent) => talent.talent_id === existingB.talent_id)).toMatchObject({
      shortlisted: true,
      match_ats: 87,
      ...CANDIDATE_B,
    });

    const replayPage = {
      records: [
        sourceRecord('candidate-a', UPDATED_AT_V2, CANDIDATE_A_V2),
        sourceRecord('candidate-b', UPDATED_AT_V2, CANDIDATE_B),
      ],
      nextCursor: null,
    };
    transport.setPages(replayPage, replayPage);
    const replayPreview = await createAndConfirmPreview(integrationId);
    expect(replayPreview).toMatchObject({
      counts: expect.objectContaining({ created: 0, updated: 0, ignored: 2 }),
      truncated: false,
    });

    const replayResponse = await syncIntegration(integrationId);
    expect(replayResponse.status).toBe(200);
    const replayRun = (await replayResponse.json()) as SyncRunPublic;
    expect(replayRun).toMatchObject({
      status: 'completed',
      received: 2,
      created: 0,
      updated: 0,
      ignored: 2,
      duplicates: 0,
    });
    const replayDetail = await getRunDetail(integrationId, replayRun.run_id);
    expect(replayDetail.items.map((item) => item.status)).toEqual(['ignored', 'ignored']);
    expect(ecosystemStore.talents.filter((talent) => talent.display_name === 'Candidate A')).toHaveLength(1);
    expect(countIdentities(integrationId)).toHaveLength(2);
    expect(new Set(countIdentities(integrationId).map((identity) => identity.source_talent_id))).toEqual(
      new Set(['candidate-a', 'candidate-b']),
    );
  });

  it('keeps page one committed, resumes from page two, and preserves confirmation after a failure', async () => {
    const integrationId = await createConfiguredIntegration('REST Sync Retry');
    preseedExistingCandidateB(integrationId);
    const page1 = {
      records: [sourceRecord('candidate-a', UPDATED_AT_V1, CANDIDATE_A_V1)],
      nextCursor: PAGE_2_CURSOR,
    };
    const page2 = {
      records: [
        sourceRecord('candidate-a', UPDATED_AT_V2, CANDIDATE_A_V2),
        sourceRecord('candidate-b', UPDATED_AT_V2, CANDIDATE_B),
      ],
      nextCursor: null,
    };
    const transport = new ScriptedRestTransport(page1, page2);
    transport.page2FailuresRemaining = 3;
    setRestTransportForTests(transport);

    await createAndConfirmPreview(integrationId);
    const failedResponse = await syncIntegration(integrationId);
    expect(failedResponse.status).toBe(502);
    const failedBody = await failedResponse.json();
    expect(failedBody).toMatchObject({ code: 'transport_network', run_id: expect.any(String) });
    expect(JSON.stringify(failedBody)).not.toContain(PAGE_2_CURSOR);

    const failedRunId = failedBody.run_id as string;
    expect(transport.requests.filter((request) =>
      new URL(request.url).searchParams.get('cursor') === PAGE_2_CURSOR
    )).toHaveLength(3);
    const failedDetail = await getRunDetail(integrationId, failedRunId);
    expect(failedDetail.run).toMatchObject({
      status: 'failed',
      created: 1,
      updated: 0,
      ignored: 0,
    });
    expect(JSON.stringify(failedDetail)).not.toContain(PAGE_2_CURSOR);
    expect(getStoredRun(integrationId, failedRunId).pages).toMatchObject([
      { page_number: 1, status: 'completed', created: 1 },
      { page_number: 2, status: 'failed', error_class: 'transport' },
    ]);

    const integrationAfterFailure = getStoredIntegration(integrationId);
    expect(integrationAfterFailure.rest_checkpoint_v1).toMatchObject({
      continuation_token: PAGE_2_CURSOR,
      watermark: { updated_at: UPDATED_AT_V1, external_id: 'candidate-a' },
    });
    expect(integrationAfterFailure.rest_preview).toMatchObject({ status: 'confirmed' });
    expect(ecosystemStore.talents.find((talent) => talent.display_name === 'Candidate A')).toMatchObject({
      ...CANDIDATE_A_V1,
      source_updated_at: UPDATED_AT_V1,
    });
    expect(ecosystemStore.talents.find((talent) => talent.display_name === 'Candidate A')).not.toMatchObject(CANDIDATE_A_V2);

    const requestCountBeforeRetry = transport.requests.length;
    transport.page2FailuresRemaining = 0;
    const retryResponse = await syncIntegration(integrationId);
    expect(retryResponse.status).toBe(200);
    const retryRun = (await retryResponse.json()) as SyncRunPublic;
    expect(retryRun).toMatchObject({
      status: 'completed',
      received: 2,
      created: 0,
      updated: 1,
      ignored: 1,
      duplicates: 0,
    });
    expect(transport.requests.slice(requestCountBeforeRetry)).toHaveLength(1);
    const retryUrl = new URL(transport.requests.at(-1)!.url);
    expect(retryUrl.searchParams.get('cursor')).toBe(PAGE_2_CURSOR);
    expect(retryUrl.searchParams.get('updated_at')).toBe(UPDATED_AT_V1);

    const retryDetail = await getRunDetail(integrationId, retryRun.run_id);
    expect(retryDetail.items.map((item) => item.status)).toEqual(['updated', 'ignored']);
    expect(ecosystemStore.talents.filter((talent) => talent.display_name === 'Candidate A')).toHaveLength(1);
    expect(ecosystemStore.talents.find((talent) => talent.display_name === 'Candidate A')).toMatchObject({
      ...CANDIDATE_A_V2,
      source_updated_at: UPDATED_AT_V2,
    });
    expect(countIdentities(integrationId)).toHaveLength(2);
    expect(getStoredIntegration(integrationId).rest_checkpoint_v1).toMatchObject({
      continuation_token: null,
      watermark: { updated_at: UPDATED_AT_V2, external_id: 'candidate-b' },
    });
    expect(getStoredIntegration(integrationId).rest_preview).toMatchObject({ status: 'consumed' });
  });

  it('fails a later page whose watermark regresses while retaining the committed page', async () => {
    const integrationId = await createConfiguredIntegration('REST Sync Watermark Regression');
    const page1 = {
      records: [sourceRecord('candidate-a', UPDATED_AT_V1, CANDIDATE_A_V1)],
      nextCursor: PAGE_2_CURSOR,
    };
    const page2 = {
      records: [sourceRecord('candidate-a', UPDATED_AT_V0, CANDIDATE_A_V2)],
      nextCursor: null,
    };
    const transport = new ScriptedRestTransport(page1, page2);
    setRestTransportForTests(transport);

    const preview = await createAndConfirmPreview(integrationId);
    expect(preview).toMatchObject({
      counts: expect.objectContaining({ created: 1 }),
      truncated: true,
    });

    const failedResponse = await syncIntegration(integrationId);
    expect(failedResponse.status).toBe(422);
    const failedBody = await failedResponse.json();
    expect(failedBody).toMatchObject({
      code: 'validation',
      run_id: expect.any(String),
    });
    expect(JSON.stringify(failedBody)).not.toContain(PAGE_2_CURSOR);

    expect(transport.requests).toHaveLength(3);
    expect(transport.requests[0]!.url).toBe(transport.requests[1]!.url);
    expect(new URL(transport.requests[0]!.url).searchParams.get('cursor')).toBeNull();
    expect(new URL(transport.requests[2]!.url).searchParams.get('cursor')).toBe(PAGE_2_CURSOR);
    expect(new URL(transport.requests[2]!.url).searchParams.get('updated_at')).toBe(UPDATED_AT_V1);

    const failedRunId = failedBody.run_id as string;
    const failedDetail = await getRunDetail(integrationId, failedRunId);
    expect(failedDetail.run).toMatchObject({
      run_kind: 'sync',
      status: 'failed',
      completed_pages: 1,
      attempt_count: 2,
      received: 1,
      created: 1,
      updated: 0,
      ignored: 0,
      duplicates: 0,
      deleted: 0,
      reactivated: 0,
      errors: 0,
      error_class: 'validation',
      terminal_reason: 'validation_failed',
      pages: [
        {
          page_number: 1,
          status: 'completed',
          attempt_count: 1,
          created: 1,
        },
        {
          page_number: 2,
          status: 'failed',
          attempt_count: 1,
          error_class: 'validation',
          terminal_reason: 'validation_failed',
          cursor_before_fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
          cursor_after_fingerprint: null,
        },
      ],
    });
    expect(JSON.stringify(failedDetail)).not.toContain(PAGE_2_CURSOR);
    expect(getStoredRun(integrationId, failedRunId).pages).toMatchObject([
      { page_number: 1, status: 'completed', created: 1 },
      { page_number: 2, status: 'failed', error_class: 'validation' },
    ]);

    const candidateA = ecosystemStore.talents.find(
      (talent) => talent.display_name === 'Candidate A',
    );
    expect(candidateA).toMatchObject({
      ...CANDIDATE_A_V1,
      source_updated_at: UPDATED_AT_V1,
      sync_status: 'synced',
    });
    expect(candidateA).not.toMatchObject(CANDIDATE_A_V2);
    expect(ecosystemStore.syncItems).toHaveLength(1);
    expect(ecosystemStore.syncItems[0]).toMatchObject({
      page_number: 1,
      status: 'created',
      source_record_id: 'candidate-a:1:1',
    });
    expect(getStoredIntegration(integrationId).rest_checkpoint_v1).toMatchObject({
      continuation_token: PAGE_2_CURSOR,
      watermark: { updated_at: UPDATED_AT_V1, external_id: 'candidate-a' },
      last_committed_page: 1,
    });
    expect(getStoredIntegration(integrationId).rest_preview).toMatchObject({ status: 'confirmed' });
  });

  it('hides tombstoned talents and reactivates the same identity without duplicates', async () => {
    const integrationId = await createConfiguredIntegration('REST Sync Tombstone');
    const activePage = {
      records: [sourceRecord('candidate-a', UPDATED_AT_V1, CANDIDATE_A_V1)],
      nextCursor: null,
    };
    const transport = new ScriptedRestTransport(activePage, activePage);
    setRestTransportForTests(transport);
    const ctx: RequestContext = {
      company_id: getDefaultCompanyId(),
      recruiter_id: ADMIN_ID,
      role: 'admin',
      auth_source: 'memory_stub',
    };

    await createAndConfirmPreview(integrationId);
    const initialSyncResponse = await syncIntegration(integrationId);
    expect(initialSyncResponse.status).toBe(200);
    await expect(initialSyncResponse.json()).resolves.toMatchObject({
      status: 'completed',
      created: 1,
      deleted: 0,
      reactivated: 0,
    });

    const storedCandidate = ecosystemStore.talents.find(
      (talent) => talent.display_name === CANDIDATE_A_V1.display_name,
    );
    if (!storedCandidate) throw new Error('Expected the synchronized candidate to exist.');
    const candidateId = storedCandidate.talent_id;
    storedCandidate.shortlisted = true;
    storedCandidate.match_ats = 93;
    ecosystemStore.matchRankings.push({
      ranking_id: 'RANK_REST_SYNC_TOMBSTONE',
      talent_id: candidateId,
      job_id: 'JOB_SYNC_TOMBSTONE',
      created_at: UPDATED_AT_V1,
    });
    ecosystemStore.matchRankingItems.push({
      ranking_item_id: 'RANK_ITEM_REST_SYNC_TOMBSTONE',
      ranking_id: 'RANK_REST_SYNC_TOMBSTONE',
      talent_id: candidateId,
      score: 93,
    });
    const matchHistoryBefore = structuredClone({
      rankings: ecosystemStore.matchRankings,
      items: ecosystemStore.matchRankingItems,
    });

    await expect(searchTalents({}, ctx)).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ talent_id: candidateId })]),
    );

    const tombstoneRecord = sourceRecord('candidate-a', UPDATED_AT_V2, CANDIDATE_A_V1);
    tombstoneRecord.meta.deleted = true;
    const tombstonePage = { records: [tombstoneRecord], nextCursor: null };
    transport.setPages(tombstonePage, tombstonePage);
    const tombstonePreview = await createAndConfirmPreview(integrationId);
    expect(tombstonePreview.counts).toMatchObject({ deleted: 1 });
    const tombstoneSyncResponse = await syncIntegration(integrationId);
    expect(tombstoneSyncResponse.status).toBe(200);
    const tombstoneRun = (await tombstoneSyncResponse.json()) as SyncRunPublic;
    expect(tombstoneRun).toMatchObject({ status: 'completed', received: 1, deleted: 1 });

    await expect(searchTalents({}, ctx)).resolves.not.toEqual(
      expect.arrayContaining([expect.objectContaining({ talent_id: candidateId })]),
    );
    await expect(getTalent(candidateId, ctx)).resolves.toMatchObject({
      talent_id: candidateId,
      shortlisted: true,
      match_ats: 93,
    });
    const inactiveIdentity = countIdentities(integrationId).find(
      (identity) => identity.source_talent_id === 'candidate-a',
    );
    expect(inactiveIdentity).toMatchObject({
      talent_id: candidateId,
      source_state: 'inactive',
      inactive_reason: 'source_deleted',
      source_updated_at: UPDATED_AT_V2,
      inactive_at: expect.any(String),
      reactivated_at: null,
      retention_review_due_at: expect.any(String),
    });
    const inactiveAt = inactiveIdentity?.inactive_at;
    const reviewDueAt = inactiveIdentity?.retention_review_due_at;
    if (typeof inactiveAt !== 'string' || typeof reviewDueAt !== 'string') {
      throw new Error('Expected the inactive identity to carry its retention review timestamps.');
    }
    expect(new Date(reviewDueAt).getTime()).toBe(
      new Date(inactiveAt).getTime() + REST_REVIEW_DAYS * 24 * 60 * 60 * 1000,
    );
    expect(ecosystemStore.matchRankings).toEqual(matchHistoryBefore.rankings);
    expect(ecosystemStore.matchRankingItems).toEqual(matchHistoryBefore.items);

    const reactivatedPage = {
      records: [sourceRecord('candidate-a', UPDATED_AT_V3, CANDIDATE_A_V2)],
      nextCursor: null,
    };
    transport.setPages(reactivatedPage, reactivatedPage);
    const reactivatedPreview = await createAndConfirmPreview(integrationId);
    expect(reactivatedPreview.counts).toMatchObject({ reactivated: 1 });
    const reactivatedSyncResponse = await syncIntegration(integrationId);
    expect(reactivatedSyncResponse.status).toBe(200);
    const reactivatedRun = (await reactivatedSyncResponse.json()) as SyncRunPublic;
    expect(reactivatedRun).toMatchObject({
      status: 'completed',
      received: 1,
      reactivated: 1,
      created: 0,
    });

    await expect(searchTalents({}, ctx)).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          talent_id: candidateId,
          ...CANDIDATE_A_V2,
          shortlisted: true,
          match_ats: 93,
        }),
      ]),
    );
    expect(ecosystemStore.talents.filter(
      (talent) => talent.display_name === CANDIDATE_A_V2.display_name,
    )).toHaveLength(1);
    expect(countIdentities(integrationId).filter(
      (identity) => identity.source_talent_id === 'candidate-a',
    )).toHaveLength(1);
    expect(countIdentities(integrationId).find(
      (identity) => identity.source_talent_id === 'candidate-a',
    )).toMatchObject({
      talent_id: candidateId,
      source_state: 'active',
      source_updated_at: UPDATED_AT_V3,
      inactive_at: null,
      inactive_reason: null,
      reactivated_at: expect.any(String),
      retention_review_due_at: null,
    });
    expect(ecosystemStore.matchRankings).toEqual(matchHistoryBefore.rankings);
    expect(ecosystemStore.matchRankingItems).toEqual(matchHistoryBefore.items);
  });
});
