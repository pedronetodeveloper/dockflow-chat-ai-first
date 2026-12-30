import { asSchema } from 'ai';
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as jobsRoute from '@/app/api/jobs/route';
import { wrapToolsWithGuards } from '@/lib/agent/guardrails';
import { createLocalJobTools } from '@/lib/agent/tools/jobTools';
import { resolveAgentRuntime } from '@/lib/agent/runtime';
import { AGENT_TOOL_NAMES } from '@/lib/config';
import { connectDocflowMcp } from '@/lib/mcp/client';
import * as jobs from '@/lib/jobs';
import { getJob, JobStatusValidationError, searchJobs, type Job } from '@/lib/jobs';

vi.mock('@/lib/mcp/client', () => ({
  connectDocflowMcp: vi.fn(() => {
    throw new Error('local job tools must not connect to MCP');
  }),
  filterAgentTools: vi.fn(),
}));

const legacyJobFixtures = [
  {
    job_id: 'JOB_095',
    title: 'Platform · Redis & K8s',
    team: 'SRE',
    seniority: 'senior',
    skills: ['Kubernetes', 'Redis', 'Terraform'],
    location: 'Remoto BR',
    status: 'aberta',
  },
  {
    job_id: 'JOB_101',
    title: 'Backend Python · onboarding',
    team: 'DocFlow Platform',
    seniority: 'senior',
    skills: ['Python', 'AWS', 'FastAPI', 'serverless'],
    location: 'Remoto BR',
    status: 'aberta',
  },
  {
    job_id: 'JOB_108',
    title: 'RAG / Search Engineer',
    team: 'Talent Intelligence',
    seniority: 'pleno',
    skills: ['Python', 'OpenSearch', 'LangChain'],
    location: 'Híbrido · SP',
    status: 'aberta',
  },
  {
    job_id: 'JOB_112',
    title: 'Frontend React · console ops',
    team: 'Produto Hiring',
    seniority: 'senior',
    skills: ['React', 'TypeScript', 'Vite'],
    location: 'Remoto BR',
    status: 'aberta',
  },
];

const job101 = legacyJobFixtures[1]!;
const jobRouteModules = import.meta.glob<{
  GET: (
    request: NextRequest,
    context: { params: Promise<{ jobId: string }> },
  ) => Promise<Response>;
}>('../app/api/jobs/[jobId]/route.ts');
const loadJobRoute = jobRouteModules['../app/api/jobs/[jobId]/route.ts'];
const jobActionRouteModules = import.meta.glob<{
  POST: (
    request: NextRequest,
    context: { params: Promise<{ jobId: string; action: string }> },
  ) => Promise<Response>;
}>('../app/api/jobs/[jobId]/[action]/route.ts');
const loadJobActionRoute = jobActionRouteModules['../app/api/jobs/[jobId]/[action]/route.ts'];
const futureJobs = jobs as typeof jobs & {
  setJobStatus: (jobId: string, action: 'open' | 'close' | 'pause') => Promise<Job>;
};

it('returns the exact four legacy job fixtures sorted by job_id', async () => {
  await expect(searchJobs({})).resolves.toEqual(legacyJobFixtures);
});

describe('searchJobs', () => {
  it('filters by a valid status and treats null or undefined as no filter', async () => {
    await expect(searchJobs({ status: 'aberta' })).resolves.toEqual(legacyJobFixtures);
    await expect(searchJobs({ status: 'pausada' })).resolves.toEqual([]);
    await expect(searchJobs({ status: null })).resolves.toEqual(legacyJobFixtures);
    await expect(searchJobs({ status: undefined })).resolves.toEqual(legacyJobFixtures);
  });

  it('throws the legacy-compatible validation error for an invalid status', async () => {
    const invalidSearch = searchJobs({ status: 'encerrada' as never });

    await expect(invalidSearch).rejects.toBeInstanceOf(JobStatusValidationError);
    await expect(invalidSearch).rejects.toMatchObject({
      name: 'JobStatusValidationError',
      status: 'encerrada',
      message: "Input should be 'aberta', 'pausada' or 'fechada'",
    });
  });
});

describe('getJob', () => {
  it('returns the exact legacy job', async () => {
    await expect(getJob('JOB_101')).resolves.toEqual(job101);
  });

  it('rejects an unknown job with the legacy not-found error', async () => {
    await expect(getJob('JOB_999')).rejects.toThrow('job JOB_999 not found');
  });
});

describe('setJobStatus', () => {
  afterEach(async () => {
    if (typeof futureJobs.setJobStatus === 'function') {
      await futureJobs.setJobStatus('JOB_101', 'open');
    }
  });

  it.each([
    ['open', 'aberta'],
    ['close', 'fechada'],
    ['pause', 'pausada'],
  ] as const)('sets %s to %s and returns the updated job', async (action, status) => {
    const updated = await futureJobs.setJobStatus('JOB_101', action);

    expect(updated).toEqual({ ...job101, status });
    await expect(getJob('JOB_101')).resolves.toEqual({ ...job101, status });
  });

  it('rejects an unknown job with the legacy not-found error', async () => {
    await expect(futureJobs.setJobStatus('JOB_999', 'open')).rejects.toThrow(
      'job JOB_999 not found',
    );
  });
});

describe('jobs GET route', () => {
  it('returns the exact sorted fixtures for no status or a valid status', async () => {
    const allResponse = await jobsRoute.GET(
      new NextRequest('http://localhost/api/jobs'),
    );
    const openResponse = await jobsRoute.GET(
      new NextRequest('http://localhost/api/jobs?status=aberta'),
    );

    expect(allResponse.status).toBe(200);
    await expect(allResponse.json()).resolves.toEqual(legacyJobFixtures);
    expect(openResponse.status).toBe(200);
    await expect(openResponse.json()).resolves.toEqual(legacyJobFixtures);
  });

  it('returns 422 with a FastAPI-style detail for an invalid status', async () => {
    const response = await jobsRoute.GET(
      new NextRequest('http://localhost/api/jobs?status=encerrada'),
    );

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({
      detail: [
        {
          loc: ['query', 'status'],
          msg: "Input should be 'aberta', 'pausada' or 'fechada'",
          type: 'literal_error',
        },
      ],
    });
  });
});

describe('job GET route', () => {
  it('returns the exact job and the legacy 404 detail', async () => {
    expect(loadJobRoute).toBeDefined();
    const { GET } = await loadJobRoute!();
    const jobResponse = await GET(
      new NextRequest('http://localhost/api/jobs/JOB_101'),
      { params: Promise.resolve({ jobId: 'JOB_101' }) },
    );
    const missingResponse = await GET(
      new NextRequest('http://localhost/api/jobs/JOB_999'),
      { params: Promise.resolve({ jobId: 'JOB_999' }) },
    );

    expect(jobResponse.status).toBe(200);
    await expect(jobResponse.json()).resolves.toEqual(job101);
    expect(missingResponse.status).toBe(404);
    await expect(missingResponse.json()).resolves.toEqual({
      detail: 'job JOB_999 not found',
    });
  });
});

describe('job action POST route', () => {
  afterEach(async () => {
    if (!loadJobActionRoute) return;
    const { POST } = await loadJobActionRoute();
    await POST(
      new NextRequest('http://localhost/api/jobs/JOB_101/open', { method: 'POST' }),
      { params: Promise.resolve({ jobId: 'JOB_101', action: 'open' }) },
    );
  });

  it.each([
    ['open', 'aberta'],
    ['close', 'fechada'],
    ['pause', 'pausada'],
  ] as const)('maps %s to %s', async (action, status) => {
    expect(loadJobActionRoute).toBeDefined();
    const { POST } = await loadJobActionRoute!();
    const response = await POST(
      new NextRequest(`http://localhost/api/jobs/JOB_101/${action}`, { method: 'POST' }),
      { params: Promise.resolve({ jobId: 'JOB_101', action }) },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ...job101, status });
    await expect(getJob('JOB_101')).resolves.toEqual({ ...job101, status });
  });

  it('returns the legacy 404 detail for an unknown job', async () => {
    expect(loadJobActionRoute).toBeDefined();
    const { POST } = await loadJobActionRoute!();
    const response = await POST(
      new NextRequest('http://localhost/api/jobs/JOB_999/open', { method: 'POST' }),
      { params: Promise.resolve({ jobId: 'JOB_999', action: 'open' }) },
    );

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({
      detail: 'job JOB_999 not found',
    });
  });

  it('preserves the existing 400 contract for an invalid action', async () => {
    expect(loadJobActionRoute).toBeDefined();
    const { POST } = await loadJobActionRoute!();
    const response = await POST(
      new NextRequest('http://localhost/api/jobs/JOB_101/archive', { method: 'POST' }),
      { params: Promise.resolve({ jobId: 'JOB_101', action: 'archive' }) },
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'Ação inválida.' });
  });
});

describe('createLocalJobTools', () => {
  it('exposes job_list and job_get with the expected input schemas', async () => {
    const tools = createLocalJobTools();
    const listSchema = asSchema(tools.job_list.inputSchema);
    const getSchema = asSchema(tools.job_get.inputSchema);

    expect(tools.job_list.execute).toBeTypeOf('function');
    expect(tools.job_get.execute).toBeTypeOf('function');
    await expect(listSchema.validate!({})).resolves.toMatchObject({
      success: true,
      value: {},
    });
    await expect(listSchema.validate!({ status: 'aberta' })).resolves.toMatchObject({
      success: true,
      value: { status: 'aberta' },
    });
    await expect(listSchema.validate!({ status: null })).resolves.toMatchObject({
      success: true,
      value: { status: null },
    });
    await expect(listSchema.validate!({ status: 'open' })).resolves.toMatchObject({
      success: false,
    });
    await expect(listSchema.validate!({ status: 'aberta', ignored: true })).resolves.toMatchObject({
      success: false,
    });
    await expect(getSchema.validate!({ job_id: 'JOB_101' })).resolves.toMatchObject({
      success: true,
      value: { job_id: 'JOB_101' },
    });
  });

  it('returns jobs through job_list and normalizes null to no filter', async () => {
    const tools = createLocalJobTools();

    await expect(
      tools.job_list.execute!(
        { status: 'aberta' },
        { toolCallId: 'job-list-test', messages: [] },
      ),
    ).resolves.toEqual(legacyJobFixtures);
    await expect(
      tools.job_list.execute!(
        { status: null },
        { toolCallId: 'job-list-null-test', messages: [] },
      ),
    ).resolves.toEqual(legacyJobFixtures);
    await expect(
      tools.job_list.execute!(
        { status: undefined },
        { toolCallId: 'job-list-undefined-test', messages: [] },
      ),
    ).resolves.toEqual(legacyJobFixtures);
  });

  it.each([
    ['open', 'aberta'],
    ['active', 'aberta'],
    ['ativa', 'aberta'],
    ['aberto', 'aberta'],
    ['closed', 'fechada'],
    ['fechado', 'fechada'],
    ['encerrada', 'fechada'],
    ['paused', 'pausada'],
    ['pausado', 'pausada'],
    ['  ABERTA  ', 'aberta'],
    [' PaUsAdA ', 'pausada'],
    [' FECHADA ', 'fechada'],
  ] as const)('normalizes job_list status %s to %s', async (status, canonicalStatus) => {
    const tools = createLocalJobTools();

    await expect(
      tools.job_list.execute!(
        { status },
        { toolCallId: `job-list-normalize-${status}`, messages: [] },
      ),
    ).resolves.toEqual(
      canonicalStatus === 'aberta' ? legacyJobFixtures : [],
    );
  });

  it.each(['encerrado', 'pending', '  draft  ', ''])('rejects unsupported job_list status %s', async (status) => {
    const tools = createLocalJobTools();

    await expect(
      tools.job_list.execute!(
        { status },
        { toolCallId: `job-list-invalid-${status}`, messages: [] },
      ),
    ).rejects.toBeInstanceOf(JobStatusValidationError);
  });

  it('returns a job through job_get', async () => {
    const tools = createLocalJobTools();

    await expect(
      tools.job_get.execute!(
        { job_id: 'JOB_101' },
        { toolCallId: 'job-get-test', messages: [] },
      ),
    ).resolves.toEqual(job101);
  });

  it('exposes job_open and job_close with exact input and output contracts', async () => {
    const tools = createLocalJobTools();
    const openSchema = asSchema(tools.job_open.inputSchema);
    const closeSchema = asSchema(tools.job_close.inputSchema);

    expect(tools.job_open.execute).toBeTypeOf('function');
    expect(tools.job_close.execute).toBeTypeOf('function');
    await expect(openSchema.validate!({ job_id: 'JOB_101' })).resolves.toMatchObject({
      success: true,
      value: { job_id: 'JOB_101' },
    });
    await expect(closeSchema.validate!({ job_id: 'JOB_101' })).resolves.toMatchObject({
      success: true,
      value: { job_id: 'JOB_101' },
    });
    await expect(openSchema.validate!({})).resolves.toMatchObject({ success: false });
    await expect(closeSchema.validate!({})).resolves.toMatchObject({ success: false });

    await expect(
      tools.job_close.execute!(
        { job_id: 'JOB_101' },
        { toolCallId: 'job-close-test', messages: [] },
      ),
    ).resolves.toEqual({ ...job101, status: 'fechada' });
    await expect(
      tools.job_open.execute!(
        { job_id: 'JOB_101' },
        { toolCallId: 'job-open-test', messages: [] },
      ),
    ).resolves.toEqual(job101);
  });

  it('requires a matching one-time challenge before a local job tool mutates state', async () => {
    const tools = createLocalJobTools();
    const sessionId = 'sess-job-confirmation';
    const callJobClose = (confirmation?: {
      id: string;
      tool: string;
      job_id: string;
    }) =>
      wrapToolsWithGuards(tools, {
        sessionId,
        seenTalentIds: new Set(),
      }).job_close.execute!(
        { job_id: 'JOB_101' },
        { toolCallId: `job-close-${crypto.randomUUID()}`, messages: [] },
      ) as Promise<{
        confirmation_required?: boolean;
        confirmation_id?: string;
        tool?: string;
        job_id?: string;
        expires_at?: string;
        status?: string;
      }>;

    const pending = await callJobClose();
    expect(pending).toMatchObject({
      confirmation_required: true,
      tool: 'job_close',
      job_id: 'JOB_101',
      message: 'Confirme para fechar JOB_101. A vaga só muda depois desta confirmação.',
    });
    expect(pending.confirmation_id).toEqual(expect.any(String));
    expect(pending.expires_at).toEqual(expect.any(String));
    await expect(getJob('JOB_101')).resolves.toEqual(job101);

    const mismatched = await callJobClose({
      id: pending.confirmation_id!,
      tool: 'job_open',
      job_id: 'JOB_101',
    });
    expect(mismatched.confirmation_required).toBe(true);
    expect(mismatched.confirmation_id).not.toBe(pending.confirmation_id);
    await expect(getJob('JOB_101')).resolves.toEqual(job101);

    const confirmation = {
      id: pending.confirmation_id!,
      tool: 'job_close',
      job_id: 'JOB_101',
    };
    await expect(callJobClose(confirmation)).resolves.toEqual({
      ...job101,
      status: 'fechada',
    });
    await expect(getJob('JOB_101')).resolves.toEqual({ ...job101, status: 'fechada' });

    const replay = await callJobClose(confirmation);
    expect(replay).toMatchObject({
      confirmation_required: true,
      tool: 'job_close',
      job_id: 'JOB_101',
    });
    expect(replay.confirmation_id).not.toBe(pending.confirmation_id);
    await expect(getJob('JOB_101')).resolves.toEqual({ ...job101, status: 'fechada' });

    await tools.job_open.execute!(
      { job_id: 'JOB_101' },
      { toolCallId: 'job-open-reset', messages: [] },
    );
  });
});

describe('agent runtime', () => {
  const originalLlmStub = process.env.DOCFLOW_LLM_STUB;
  const originalExternalMcpUrl = process.env.DOCFLOW_EXTERNAL_MCP_URL;

  afterEach(() => {
    if (originalLlmStub === undefined) {
      delete process.env.DOCFLOW_LLM_STUB;
    } else {
      process.env.DOCFLOW_LLM_STUB = originalLlmStub;
    }
    if (originalExternalMcpUrl === undefined) {
      delete process.env.DOCFLOW_EXTERNAL_MCP_URL;
    } else {
      process.env.DOCFLOW_EXTERNAL_MCP_URL = originalExternalMcpUrl;
    }
    vi.clearAllMocks();
  });

  it('returns all local AGENT_TOOL_NAMES without calling connectDocflowMcp when no external MCP URL is configured', async () => {
    delete process.env.DOCFLOW_LLM_STUB;
    delete process.env.DOCFLOW_EXTERNAL_MCP_URL;

    const runtime = await resolveAgentRuntime();

    expect(connectDocflowMcp).not.toHaveBeenCalled();
    expect(Object.keys(runtime.tools).sort()).toEqual([...AGENT_TOOL_NAMES].sort());
    await expect(runtime.close()).resolves.toBeUndefined();
  });
});
