import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET as listAuditLogsRoute } from '@/app/api/audit-logs/route';
import { DELETE as cancelChatTurnRoute } from '@/app/api/chat/[sessionId]/turn/route';
import { GET as listChatSessionsRoute } from '@/app/api/chat/sessions/route';
import { GET as getDocumentChunksRoute } from '@/app/api/documents/[documentId]/chunks/route';
import { GET as getDocumentFileRoute } from '@/app/api/documents/[documentId]/file/route';
import {
  DELETE as deleteDocumentRoute,
  GET as getDocumentRoute,
} from '@/app/api/documents/[documentId]/route';
import { GET as searchDocumentRoute } from '@/app/api/documents/[documentId]/search/route';
import {
  GET as listIntegrationsRoute,
  POST as createIntegrationRoute,
} from '@/app/api/integrations/route';
import { POST as pauseIntegrationRoute } from '@/app/api/integrations/[integrationId]/pause/route';
import { GET as listIntegrationRunsRoute } from '@/app/api/integrations/[integrationId]/runs/route';
import { POST as syncIntegrationRoute } from '@/app/api/integrations/[integrationId]/sync/route';
import {
  DELETE as deleteJobRoute,
  GET as getJobRoute,
} from '@/app/api/jobs/[jobId]/route';
import {
  GET as getMatchConfigRoute,
  PUT as saveMatchConfigRoute,
} from '@/app/api/jobs/[jobId]/match-config/route';
import { POST as createJobRoute } from '@/app/api/jobs/route';
import {
  GET as listProcessesRoute,
  PATCH as updateProcessRoute,
  POST as createProcessRoute,
} from '@/app/api/processes/route';
import { GET as getTalentRoute } from '@/app/api/talents/[talentId]/route';
import {
  AuthConfigurationError,
  AuthError,
  requireRequestContext,
  signAuthToken,
  signProxyHeaders,
  type RequestContext,
  type Role,
} from '@/lib/auth/context';
import { clearDocumentStore, ingestDocument } from '@/lib/documents';
import { ecosystemStore } from '@/lib/ecosystemStore';
import {
  recordSyncItem,
  recordWebhookEvent,
  registerExternalIdentity,
  resetStubIntegrationOwners,
} from '@/lib/integrations';
import { createJob, resetStubJobCompanies } from '@/lib/jobs';
import { listAuditLogs, resetMemoryAuditLogs } from '@/lib/security/audit';
import { resetMemoryCredentials, storeCredential } from '@/lib/security/credentials';
import { appendTurnToLtm, resetMemoryLtm } from '@/lib/session/ltm';
import { createTalent, resetStubTalentCompanies, shortlistTalent } from '@/lib/talents';

const TEST_AUTH_SECRET = 'test-auth-secret-phase1-32-bytes-ok';
const TEST_PROXY_SECRET = 'test-proxy-secret-phase1-32-bytes-ok';
const TEST_CRED_KEY = Buffer.alloc(32, 0x42).toString('base64');

const initialTalentsSnapshot = ecosystemStore.talents.map((item) => ({
  ...item,
  skills: [...item.skills],
  domains: [...item.domains],
}));
const initialJobsSnapshot = ecosystemStore.jobs.map((item) => ({
  ...item,
  skills: [...item.skills],
}));
const initialProcessesSnapshot = ecosystemStore.processes.map((item) => ({ ...item }));

function makeBearerHeader(
  companyId: string,
  recruiterId: string,
  role: Role,
  options?: { secret?: string; exp?: number },
): Record<string, string> {
  const token = signAuthToken(
    {
      company_id: companyId,
      recruiter_id: recruiterId,
      role,
      exp: options?.exp ?? Math.floor(Date.now() / 1000) + 300,
    },
    options?.secret ?? TEST_AUTH_SECRET,
  );
  return { authorization: `Bearer ${token}` };
}

function makeCtx(companyId: string, recruiterId: string, role: Role): RequestContext {
  return {
    company_id: companyId,
    recruiter_id: recruiterId,
    role,
    auth_source: 'bearer_hmac',
  };
}

function createTextPdf(text: string): Buffer {
  const escapedText = text.replace(/([\\()])/g, '\\$1');
  const stream = `BT /F1 12 Tf 72 720 Td (${escapedText}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });

  const xrefOffset = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  offsets.forEach((offset) => {
    pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`;
  pdf += `startxref\n${xrefOffset}\n%%EOF`;

  return Buffer.from(pdf, 'latin1');
}

describe('auth and multi-tenant isolation', () => {
  beforeEach(() => {
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '1');
    vi.stubEnv('DOCFLOW_AUTH_SECRET', TEST_AUTH_SECRET);
    vi.stubEnv('DOCFLOW_PROXY_HMAC_SECRET', TEST_PROXY_SECRET);
    vi.stubEnv('DOCFLOW_CREDENTIALS_KEY', TEST_CRED_KEY);

    ecosystemStore.integrations.splice(0);
    ecosystemStore.syncRuns.splice(0);
    ecosystemStore.matchConfigHistory.clear();
    ecosystemStore.processVersions.clear();
    ecosystemStore.talents.splice(
      0,
      ecosystemStore.talents.length,
      ...initialTalentsSnapshot.map((item) => ({
        ...item,
        skills: [...item.skills],
        domains: [...item.domains],
      })),
    );
    ecosystemStore.jobs.splice(
      0,
      ecosystemStore.jobs.length,
      ...initialJobsSnapshot.map((item) => ({ ...item, skills: [...item.skills] })),
    );
    ecosystemStore.processes.splice(
      0,
      ecosystemStore.processes.length,
      ...initialProcessesSnapshot.map((item) => ({ ...item })),
    );
    clearDocumentStore();
    resetMemoryAuditLogs();
    resetMemoryCredentials();
    resetMemoryLtm();
    resetStubTalentCompanies();
    resetStubJobCompanies();
    resetStubIntegrationOwners();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    ecosystemStore.talents.splice(
      0,
      ecosystemStore.talents.length,
      ...initialTalentsSnapshot.map((item) => ({
        ...item,
        skills: [...item.skills],
        domains: [...item.domains],
      })),
    );
    ecosystemStore.jobs.splice(
      0,
      ecosystemStore.jobs.length,
      ...initialJobsSnapshot.map((item) => ({ ...item, skills: [...item.skills] })),
    );
    ecosystemStore.processes.splice(
      0,
      ecosystemStore.processes.length,
      ...initialProcessesSnapshot.map((item) => ({ ...item })),
    );
  });

  it('resolves exact context from a valid HMAC Bearer token', async () => {
    const req = new NextRequest('http://localhost/api/jobs', {
      headers: {
        ...makeBearerHeader('acme', 'rec_01', 'recruiter'),
        'x-request-id': 'req-123',
      },
    });
    const ctx = await requireRequestContext(req);
    expect(ctx).toEqual({
      company_id: 'acme',
      recruiter_id: 'rec_01',
      role: 'recruiter',
      auth_source: 'bearer_hmac',
      request_id: 'req-123',
    });
  });

  it('always rejects expired, tampered, malformed, or wrong-secret Bearer tokens even in stub mode', async () => {
    const expired = makeBearerHeader('acme', 'MR.ROBOT', 'admin', {
      exp: Math.floor(Date.now() / 1000) - 10,
    });
    await expect(
      requireRequestContext(new NextRequest('http://localhost/api/jobs', { headers: expired })),
    ).rejects.toMatchObject({ statusCode: 401 });

    const validHeader = makeBearerHeader('acme', 'MR.ROBOT', 'admin').authorization!;
    const tampered = `${validHeader.slice(0, -2)}aa`;
    await expect(
      requireRequestContext(
        new NextRequest('http://localhost/api/jobs', {
          headers: { authorization: tampered },
        }),
      ),
    ).rejects.toMatchObject({ statusCode: 401 });

    await expect(
      requireRequestContext(
        new NextRequest('http://localhost/api/jobs', {
          headers: { authorization: 'Bearer not-a-valid-token' },
        }),
      ),
    ).rejects.toMatchObject({ statusCode: 401 });

    const wrongSecret = makeBearerHeader('acme', 'MR.ROBOT', 'admin', {
      secret: 'wrong-secret-value-for-test-only',
    });
    await expect(
      requireRequestContext(
        new NextRequest('http://localhost/api/jobs', { headers: wrongSecret }),
      ),
    ).rejects.toMatchObject({ statusCode: 401 });

    const malformedScheme = new NextRequest('http://localhost/api/jobs', {
      headers: { authorization: 'Basic dXNlcjpwYXNz' },
    });
    await expect(requireRequestContext(malformedScheme)).rejects.toMatchObject({
      statusCode: 401,
    });
  });

  it('returns 401 in production for unauthenticated requests even with spoofed headers', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '');
    vi.stubEnv('DOCFLOW_ALLOW_DEV_AUTH', '');

    const res = await listIntegrationsRoute(
      new NextRequest('http://localhost/api/integrations', {
        headers: {
          'x-docflow-company-id': 'victim',
          'x-docflow-recruiter-id': 'admin',
          'x-docflow-role': 'admin',
        },
      }),
    );
    expect(res.status).toBe(401);
  });

  it('fails closed in production when DOCFLOW_ALLOW_DEV_AUTH=1 or DOCFLOW_MEMORY_STUB=1', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '');
    vi.stubEnv('DOCFLOW_ALLOW_DEV_AUTH', '1');

    await expect(
      requireRequestContext(new NextRequest('http://localhost/api/jobs')),
    ).rejects.toBeInstanceOf(AuthConfigurationError);

    vi.stubEnv('DOCFLOW_ALLOW_DEV_AUTH', '');
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '1');

    await expect(
      requireRequestContext(new NextRequest('http://localhost/api/jobs')),
    ).rejects.toBeInstanceOf(AuthConfigurationError);
  });

  it('accepts signed proxy headers only when enabled, fresh, and validly signed', async () => {
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '');
    vi.stubEnv('DOCFLOW_ALLOW_DEV_AUTH', '');
    vi.stubEnv('DOCFLOW_TRUST_PROXY_HEADERS', '1');

    const freshHeaders = signProxyHeaders(
      { company_id: 'proxy_co', recruiter_id: 'bob', role: 'recruiter' },
      TEST_PROXY_SECRET,
    );
    const ctx = await requireRequestContext(
      new NextRequest('http://localhost/api/jobs', { headers: freshHeaders }),
    );
    expect(ctx).toMatchObject({
      company_id: 'proxy_co',
      recruiter_id: 'bob',
      role: 'recruiter',
      auth_source: 'trusted_proxy',
    });

    const staleHeaders = signProxyHeaders(
      {
        company_id: 'proxy_co',
        recruiter_id: 'bob',
        role: 'recruiter',
        timestamp: Math.floor(Date.now() / 1000) - 300,
      },
      TEST_PROXY_SECRET,
    );
    await expect(
      requireRequestContext(
        new NextRequest('http://localhost/api/jobs', { headers: staleHeaders }),
      ),
    ).rejects.toMatchObject({ statusCode: 401 });

    const badSigHeaders = {
      ...freshHeaders,
      'x-docflow-proxy-signature': `${freshHeaders['x-docflow-proxy-signature']!.slice(0, -2)}zz`,
    };
    await expect(
      requireRequestContext(
        new NextRequest('http://localhost/api/jobs', { headers: badSigHeaders }),
      ),
    ).rejects.toMatchObject({ statusCode: 401 });

    vi.stubEnv('DOCFLOW_TRUST_PROXY_HEADERS', '');
    await expect(
      requireRequestContext(
        new NextRequest('http://localhost/api/jobs', { headers: freshHeaders }),
      ),
    ).rejects.toMatchObject({ statusCode: 401 });
  });

  it('enforces cross-tenant isolation across integrations, processes, match configs, talents, jobs, and documents', async () => {
    const headersA = makeBearerHeader('company_a', 'alice', 'admin');
    const headersB = makeBearerHeader('company_b', 'bob', 'admin');
    const ctxB = makeCtx('company_b', 'bob', 'admin');

    // Integrations
    const createIntRes = await createIntegrationRoute(
      new NextRequest('http://localhost/api/integrations', {
        method: 'POST',
        headers: { ...headersB, 'content-type': 'application/json' },
        body: JSON.stringify({ display_name: 'Tenant B CSV', source_type: 'csv' }),
      }),
    );
    expect(createIntRes.status).toBe(201);
    const integrationB = (await createIntRes.json()) as { integration_id: string };

    const listARes = await listIntegrationsRoute(
      new NextRequest('http://localhost/api/integrations', { headers: headersA }),
    );
    await expect(listARes.json()).resolves.toEqual([]);

    const pauseARes = await pauseIntegrationRoute(
      new NextRequest(`http://localhost/api/integrations/${integrationB.integration_id}/pause`, {
        method: 'POST',
        headers: headersA,
      }),
      { params: Promise.resolve({ integrationId: integrationB.integration_id }) },
    );
    expect(pauseARes.status).toBe(404);

    const syncARes = await syncIntegrationRoute(
      new NextRequest(`http://localhost/api/integrations/${integrationB.integration_id}/sync`, {
        method: 'POST',
        headers: headersA,
      }),
      { params: Promise.resolve({ integrationId: integrationB.integration_id }) },
    );
    expect(syncARes.status).toBe(404);

    const runsARes = await listIntegrationRunsRoute(
      new NextRequest(`http://localhost/api/integrations/${integrationB.integration_id}/runs`, {
        headers: headersA,
      }),
      { params: Promise.resolve({ integrationId: integrationB.integration_id }) },
    );
    expect(runsARes.status).toBe(404);

    // Processes
    const createProcRes = await createProcessRoute(
      new NextRequest('http://localhost/api/processes', {
        method: 'POST',
        headers: { ...headersB, 'content-type': 'application/json' },
        body: JSON.stringify({
          talent_id: 'TAL_B_1',
          display_name: 'Candidato B',
          job_id: 'JOB_B_1',
          stage: 'aplicado',
        }),
      }),
    );
    expect(createProcRes.status).toBe(201);
    const procB = (await createProcRes.json()) as { process_id: string };

    const listProcARes = await listProcessesRoute(
      new NextRequest('http://localhost/api/processes', { headers: headersA }),
    );
    const procsA = (await listProcARes.json()) as Array<{ process_id: string }>;
    expect(procsA.some((p) => p.process_id === procB.process_id)).toBe(false);

    const patchProcARes = await updateProcessRoute(
      new NextRequest('http://localhost/api/processes', {
        method: 'PATCH',
        headers: { ...headersA, 'content-type': 'application/json' },
        body: JSON.stringify({ process_id: procB.process_id, stage: 'entrevista' }),
      }),
    );
    expect(patchProcARes.status).toBe(404);

    // Match configs (CF-1/D5: seed jobs explicitly; stubJobCompanies maps one job_id to one tenant)
    const ctxA = makeCtx('company_a', 'alice', 'admin');
    await createJob(
      {
        job_id: 'JOB_SHARED',
        title: 'Vaga Compartilhada B',
        team: 'Platform',
        seniority: 'senior',
      },
      ctxB,
    );
    await createJob(
      {
        job_id: 'JOB_TENANT_A',
        title: 'Vaga Isolada A',
        team: 'Platform',
        seniority: 'senior',
      },
      ctxA,
    );

    const saveMcBRes = await saveMatchConfigRoute(
      new NextRequest('http://localhost/api/jobs/JOB_SHARED/match-config', {
        method: 'PUT',
        headers: { ...headersB, 'content-type': 'application/json' },
        body: JSON.stringify({
          technical_skills: 50,
          related_experience: 20,
          seniority: 10,
          location_availability: 10,
          job_context: 10,
        }),
      }),
      { params: Promise.resolve({ jobId: 'JOB_SHARED' }) },
    );
    expect(saveMcBRes.status).toBe(200);

    // Cross-tenant access to Company B's job returns uniform 404 (CF-1 / AC-01)
    const getMcCrossRes = await getMatchConfigRoute(
      new NextRequest('http://localhost/api/jobs/JOB_SHARED/match-config', {
        headers: headersA,
      }),
      { params: Promise.resolve({ jobId: 'JOB_SHARED' }) },
    );
    expect(getMcCrossRes.status).toBe(404);

    // Company A's own job remains at default baseline v1
    const getMcARes = await getMatchConfigRoute(
      new NextRequest('http://localhost/api/jobs/JOB_TENANT_A/match-config', {
        headers: headersA,
      }),
      { params: Promise.resolve({ jobId: 'JOB_TENANT_A' }) },
    );
    expect(getMcARes.status).toBe(200);
    await expect(getMcARes.json()).resolves.toMatchObject({
      technical_skills: 40,
      version: 1,
    });

    // Company B reads its saved v2 config
    const getMcBRes = await getMatchConfigRoute(
      new NextRequest('http://localhost/api/jobs/JOB_SHARED/match-config', {
        headers: headersB,
      }),
      { params: Promise.resolve({ jobId: 'JOB_SHARED' }) },
    );
    expect(getMcBRes.status).toBe(200);
    await expect(getMcBRes.json()).resolves.toMatchObject({
      technical_skills: 50,
      version: 2,
    });

    // Talents
    const talentB = await createTalent(
      {
        talent_id: 'TAL_9901',
        display_name: 'Talent B',
        role: 'Engineer',
        seniority: 'senior',
        skills: ['TypeScript'],
        domains: ['saas'],
        summary: 'Backend',
        availability: 'imediata',
        location: 'remoto',
      },
      ctxB,
    );
    const getTalentARes = await getTalentRoute(
      new NextRequest(`http://localhost/api/talents/${talentB.talent_id}`, {
        headers: headersA,
      }),
      { params: Promise.resolve({ talentId: talentB.talent_id }) },
    );
    expect(getTalentARes.status).toBe(404);

    // Jobs
    const createJobBRes = await createJobRoute(
      new NextRequest('http://localhost/api/jobs', {
        method: 'POST',
        headers: { ...headersB, 'content-type': 'application/json' },
        body: JSON.stringify({
          job_id: 'JOB_TENANT_B',
          title: 'Vaga B',
          team: 'Core',
          seniority: 'senior',
        }),
      }),
    );
    expect(createJobBRes.status).toBe(201);

    const getJobARes = await getJobRoute(
      new NextRequest('http://localhost/api/jobs/JOB_TENANT_B', { headers: headersA }),
      { params: Promise.resolve({ jobId: 'JOB_TENANT_B' }) },
    );
    expect(getJobARes.status).toBe(404);

    const delJobARes = await deleteJobRoute(
      new NextRequest('http://localhost/api/jobs/JOB_TENANT_B', {
        method: 'DELETE',
        headers: headersA,
      }),
      { params: Promise.resolve({ jobId: 'JOB_TENANT_B' }) },
    );
    expect(delJobARes.status).toBe(404);

    // Documents
    const pdf = createTextPdf(
      'Curriculo de candidato isolado para empresa B com experiencia em TypeScript, Node.js, Docker e cloud computing.',
    );
    const docB = await ingestDocument(
      pdf,
      { contentType: 'application/pdf', filename: 'cv-b.pdf' },
      ctxB,
    );

    const getDocARes = await getDocumentRoute(
      new NextRequest(`http://localhost/api/documents/${docB.document_id}`, {
        headers: headersA,
      }),
      { params: Promise.resolve({ documentId: docB.document_id }) },
    );
    expect(getDocARes.status).toBe(404);

    const delDocARes = await deleteDocumentRoute(
      new NextRequest(`http://localhost/api/documents/${docB.document_id}`, {
        method: 'DELETE',
        headers: headersA,
      }),
      { params: Promise.resolve({ documentId: docB.document_id }) },
    );
    expect(delDocARes.status).toBe(404);
  });

  it('blocks cross-recruiter session listing with audit event and prevents LTM session hijacking', async () => {
    const headersAlice = makeBearerHeader('company_a', 'alice', 'recruiter');
    const adminCtx = makeCtx('company_a', 'admin_a', 'admin');

    const deniedRes = await listChatSessionsRoute(
      new NextRequest('http://localhost/api/chat/sessions?recruiter_id=bob', {
        headers: headersAlice,
      }),
    );
    expect(deniedRes.status).toBe(403);

    const audits = await listAuditLogs(adminCtx, { action: 'session.list_denied' });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      company_id: 'company_a',
      recruiter_id: 'alice',
      action: 'session.list_denied',
      outcome: 'denied',
    });

    await appendTurnToLtm(
      {
        sessionId: 'sess-owned-by-alice',
        userMessage: 'Buscar senior TypeScript',
        assistantReply: 'Encontrei candidatos.',
      },
      makeCtx('company_a', 'alice', 'recruiter'),
    );

    await expect(
      appendTurnToLtm(
        {
          sessionId: 'sess-owned-by-alice',
          userMessage: 'Tentativa outro recrutador',
          assistantReply: 'Nao deveria gravar',
        },
        makeCtx('company_a', 'bob', 'recruiter'),
      ),
    ).rejects.toMatchObject({ statusCode: 403 });

    await expect(
      appendTurnToLtm(
        {
          sessionId: 'sess-owned-by-alice',
          userMessage: 'Tentativa outra empresa',
          assistantReply: 'Nao deveria gravar',
        },
        makeCtx('company_b', 'alice', 'admin'),
      ),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('enforces RBAC restrictions for viewer and recruiter roles', async () => {
    const viewerHeaders = makeBearerHeader('default', 'viewer_1', 'viewer');
    const viewerCtx = makeCtx('default', 'viewer_1', 'viewer');
    const recruiterHeaders = makeBearerHeader('default', 'rec_1', 'recruiter');
    const recruiterCtx = makeCtx('default', 'rec_1', 'recruiter');

    // Viewer cannot mutate jobs, talents, processes, match-configs, or integrations
    const viewerJobRes = await createJobRoute(
      new NextRequest('http://localhost/api/jobs', {
        method: 'POST',
        headers: { ...viewerHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Vaga', team: 'Core' }),
      }),
    );
    expect(viewerJobRes.status).toBe(403);

    await expect(shortlistTalent('TAL_042', 'nota', viewerCtx)).rejects.toBeInstanceOf(
      AuthError,
    );
    await expect(shortlistTalent('TAL_042', 'nota', viewerCtx)).rejects.toMatchObject({
      statusCode: 403,
    });

    const viewerProcessRes = await createProcessRoute(
      new NextRequest('http://localhost/api/processes', {
        method: 'POST',
        headers: { ...viewerHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({
          talent_id: 'TAL_042',
          display_name: 'Camila R.',
          job_id: 'JOB_101',
        }),
      }),
    );
    expect(viewerProcessRes.status).toBe(403);

    const viewerMatchRes = await saveMatchConfigRoute(
      new NextRequest('http://localhost/api/jobs/JOB_101/match-config', {
        method: 'PUT',
        headers: { ...viewerHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({
          technical_skills: 40,
          related_experience: 25,
          seniority: 15,
          location_availability: 10,
          job_context: 10,
        }),
      }),
      { params: Promise.resolve({ jobId: 'JOB_101' }) },
    );
    expect(viewerMatchRes.status).toBe(403);

    const viewerIntRes = await createIntegrationRoute(
      new NextRequest('http://localhost/api/integrations', {
        method: 'POST',
        headers: { ...viewerHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ display_name: 'Base', source_type: 'csv' }),
      }),
    );
    expect(viewerIntRes.status).toBe(403);

    // Recruiter cannot read audit logs, delete jobs, or store credentials
    const recAuditRes = await listAuditLogsRoute(
      new NextRequest('http://localhost/api/audit-logs', { headers: recruiterHeaders }),
    );
    expect(recAuditRes.status).toBe(403);

    const recDeleteJobRes = await deleteJobRoute(
      new NextRequest('http://localhost/api/jobs/JOB_101', {
        method: 'DELETE',
        headers: recruiterHeaders,
      }),
      { params: Promise.resolve({ jobId: 'JOB_101' }) },
    );
    expect(recDeleteJobRes.status).toBe(403);

    await expect(
      storeCredential(recruiterCtx, {
        integration_id: 'INT_1',
        credential_type: 'api_key',
        secret: 'sk-test-secret',
      }),
    ).rejects.toMatchObject({ statusCode: 403 });

    // Viewer cannot invoke internal integration ingestion helpers
    await expect(
      registerExternalIdentity(viewerCtx, {
        talent_id: 'TAL_042',
        integration_id: 'INT_1',
        source_type: 'csv',
        external_id: 'EXT_1',
      }),
    ).rejects.toMatchObject({ statusCode: 403 });

    await expect(
      recordSyncItem(viewerCtx, {
        run_id: 'RUN_1',
        integration_id: 'INT_1',
        external_id: 'EXT_1',
        status: 'created',
      }),
    ).rejects.toMatchObject({ statusCode: 403 });

    await expect(
      recordWebhookEvent(viewerCtx, {
        integration_id: 'INT_1',
        event_id: 'EVT_1',
        event_type: 'talent.updated',
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('protects document chunks, search, and file routes against unauthenticated and cross-tenant access', async () => {
    const headersA = makeBearerHeader('company_a', 'alice', 'admin');
    const ctxB = makeCtx('company_b', 'bob', 'admin');

    const pdf = createTextPdf(
      'Curriculo de candidato isolado para subrotas da empresa B com TypeScript e Node.js.',
    );
    const docB = await ingestDocument(
      pdf,
      { contentType: 'application/pdf', filename: 'cv-subroutes.pdf' },
      ctxB,
    );

    const chunksCrossRes = await getDocumentChunksRoute(
      new NextRequest(`http://localhost/api/documents/${docB.document_id}/chunks`, {
        headers: headersA,
      }),
      { params: Promise.resolve({ documentId: docB.document_id }) },
    );
    expect(chunksCrossRes.status).toBe(404);

    const searchCrossRes = await searchDocumentRoute(
      new NextRequest(
        `http://localhost/api/documents/${docB.document_id}/search?q=TypeScript&limit=5`,
        { headers: headersA },
      ),
      { params: Promise.resolve({ documentId: docB.document_id }) },
    );
    expect(searchCrossRes.status).toBe(404);

    const fileCrossRes = await getDocumentFileRoute(
      new NextRequest(`http://localhost/api/documents/${docB.document_id}/file`, {
        headers: headersA,
      }),
      { params: Promise.resolve({ documentId: docB.document_id }) },
    );
    expect(fileCrossRes.status).toBe(404);

    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '');
    vi.stubEnv('DOCFLOW_ALLOW_DEV_AUTH', '');

    const chunksUnauthRes = await getDocumentChunksRoute(
      new NextRequest(`http://localhost/api/documents/${docB.document_id}/chunks`),
      { params: Promise.resolve({ documentId: docB.document_id }) },
    );
    expect(chunksUnauthRes.status).toBe(401);

    const searchUnauthRes = await searchDocumentRoute(
      new NextRequest(`http://localhost/api/documents/${docB.document_id}/search?q=TypeScript`),
      { params: Promise.resolve({ documentId: docB.document_id }) },
    );
    expect(searchUnauthRes.status).toBe(401);

    const fileUnauthRes = await getDocumentFileRoute(
      new NextRequest(`http://localhost/api/documents/${docB.document_id}/file`),
      { params: Promise.resolve({ documentId: docB.document_id }) },
    );
    expect(fileUnauthRes.status).toBe(401);
  });

  it('rejects cross-tenant DELETE /api/chat/[sessionId]/turn with 404 in stub mode', async () => {
    const headersB = makeBearerHeader('company_b', 'bob', 'recruiter');
    const headersOtherRec = makeBearerHeader('company_a', 'charlie', 'recruiter');

    await appendTurnToLtm(
      {
        sessionId: 'sess-turn-cancel-alice',
        userMessage: 'Buscar dev senior',
        assistantReply: 'Aqui estão os candidatos.',
      },
      makeCtx('company_a', 'alice', 'recruiter'),
    );

    const crossCompanyRes = await cancelChatTurnRoute(
      new NextRequest('http://localhost/api/chat/sess-turn-cancel-alice/turn', {
        method: 'DELETE',
        headers: headersB,
      }),
      { params: Promise.resolve({ sessionId: 'sess-turn-cancel-alice' }) },
    );
    expect(crossCompanyRes.status).toBe(404);

    const crossRecruiterRes = await cancelChatTurnRoute(
      new NextRequest('http://localhost/api/chat/sess-turn-cancel-alice/turn', {
        method: 'DELETE',
        headers: headersOtherRec,
      }),
      { params: Promise.resolve({ sessionId: 'sess-turn-cancel-alice' }) },
    );
    expect(crossRecruiterRes.status).toBe(404);
  });
});
