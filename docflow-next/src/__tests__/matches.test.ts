import { asSchema } from 'ai';
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveAgentRuntime } from '@/lib/agent/runtime';
import { AGENT_TOOL_NAMES } from '@/lib/config';
import { listMatches, matchAts } from '@/lib/matches';
import { connectDocflowMcp } from '@/lib/mcp/client';

vi.mock('@/lib/mcp/client', () => ({
  connectDocflowMcp: vi.fn(() => {
    throw new Error('local match tools must not be bypassed by MCP');
  }),
  filterAgentTools: vi.fn(),
}));

const job101 = {
  job_id: 'JOB_101',
  title: 'Backend Python · onboarding',
  team: 'DocFlow Platform',
  seniority: 'senior' as const,
  skills: ['Python', 'AWS', 'FastAPI', 'serverless'],
  location: 'Remoto BR',
  status: 'aberta' as const,
};

const scoringTalents = [
  {
    talent_id: 'TAL_042',
    display_name: 'Camila R.',
    role: 'Backend Engineer',
    seniority: 'senior' as const,
    skills: ['Python', 'AWS', 'FastAPI', 'serverless'],
    domains: [],
    summary: '',
    availability: '',
    location: 'São Paulo · remoto BR',
    shortlisted: false,
    match_ats: 92,
  },
  {
    talent_id: 'TAL_071',
    display_name: 'Thiago M.',
    role: 'Staff Backend Engineer',
    seniority: 'staff' as const,
    skills: ['Python', 'AWS', 'FastAPI', 'Redis'],
    domains: [],
    summary: '',
    availability: '',
    location: 'São Paulo · híbrido',
    shortlisted: false,
    match_ats: 94,
  },
  {
    talent_id: 'TAL_018',
    display_name: 'Diego M.',
    role: 'Fullstack Engineer',
    seniority: 'pleno' as const,
    skills: ['TypeScript', 'React', 'Node', 'PostgreSQL'],
    domains: [],
    summary: '',
    availability: '',
    location: 'Curitiba · híbrido',
    shortlisted: false,
    match_ats: 81,
  },
  {
    talent_id: 'TAL_031',
    display_name: 'Lia P.',
    role: 'Backend Engineer',
    seniority: 'junior' as const,
    skills: ['Python', 'FastAPI', 'SQL', 'Docker'],
    domains: [],
    summary: '',
    availability: '',
    location: 'Belo Horizonte · remoto BR',
    shortlisted: false,
    match_ats: 74,
  },
];

const matchRouteModules = import.meta.glob<{
  GET: (
    request: NextRequest,
    context: { params: Promise<{ jobId: string }> },
  ) => Promise<Response>;
}>('../app/api/jobs/[jobId]/matches/route.ts');
const loadMatchRoute = matchRouteModules['../app/api/jobs/[jobId]/matches/route.ts'];

describe('matchAts', () => {
  it('matches the Python scores for the JOB_101 reference talents', () => {
    expect(matchAts(scoringTalents[0]!, job101)).toBe(99);
    expect(matchAts(scoringTalents[1]!, job101)).toBe(84);
    expect(matchAts(scoringTalents[2]!, job101)).toBe(32);
    expect(matchAts(scoringTalents[3]!, job101)).toBe(56);
  });
});

describe('listMatches', () => {
  it('returns 14 projected matches sorted by score then talent_id', async () => {
    const result = await listMatches('JOB_101');

    expect(result.job_id).toBe('JOB_101');
    expect(result.matches).toHaveLength(14);
    expect(result.matches.map((match) => match.match_ats)).toEqual(
      [...result.matches].map((match) => match.match_ats),
    );
    expect(result.matches).toEqual(
      [...result.matches].sort(
        (left, right) =>
          right.match_ats - left.match_ats || left.talent_id.localeCompare(right.talent_id),
      ),
    );
    result.matches.forEach((match) => {
      expect(Object.keys(match).sort()).toEqual([
        'display_name',
        'location',
        'match_ats',
        'role',
        'seniority',
        'shortlisted',
        'skills',
        'talent_id',
      ]);
    });
    expect(Object.fromEntries(result.matches.map((match) => [match.talent_id, match.match_ats])))
      .toMatchObject({
        TAL_042: 99,
        TAL_071: 84,
        TAL_018: 32,
        TAL_031: 56,
      });
  });

  it('accepts limits from 1 through 100 and rejects values outside the range', async () => {
    await expect(listMatches('JOB_101', { limit: 1 })).resolves.toMatchObject({
      job_id: 'JOB_101',
      matches: [expect.objectContaining({ talent_id: 'TAL_042' })],
    });
    await expect(listMatches('JOB_101', { limit: 100 })).resolves.toMatchObject({
      job_id: 'JOB_101',
      matches: expect.arrayContaining([expect.objectContaining({ talent_id: 'TAL_042' })]),
    });
    await expect(listMatches('JOB_101', { limit: 0 })).rejects.toThrow();
    await expect(listMatches('JOB_101', { limit: 101 })).rejects.toThrow();
  });

  it('rejects an unknown job with the legacy not-found error', async () => {
    await expect(listMatches('JOB_999')).rejects.toThrow('job JOB_999 not found');
  });
});

describe('job matches GET route', () => {
  it.skipIf(!loadMatchRoute)(
    'returns matches, validates limit, and reports an unknown job when the route is importable',
    async () => {
      const { GET } = await loadMatchRoute!();
      const response = await GET(
        new NextRequest('http://localhost/api/jobs/JOB_101/matches'),
        { params: Promise.resolve({ jobId: 'JOB_101' }) },
      );
      const limitedResponse = await GET(
        new NextRequest('http://localhost/api/jobs/JOB_101/matches?limit=1'),
        { params: Promise.resolve({ jobId: 'JOB_101' }) },
      );
      const invalidLowResponse = await GET(
        new NextRequest('http://localhost/api/jobs/JOB_101/matches?limit=0'),
        { params: Promise.resolve({ jobId: 'JOB_101' }) },
      );
      const invalidHighResponse = await GET(
        new NextRequest('http://localhost/api/jobs/JOB_101/matches?limit=101'),
        { params: Promise.resolve({ jobId: 'JOB_101' }) },
      );
      const invalidLimitResponses = await Promise.all(
        ['', '1e2', '0x10', '10.0'].map((limit) =>
          GET(
            new NextRequest(`http://localhost/api/jobs/JOB_101/matches?limit=${limit}`),
            { params: Promise.resolve({ jobId: 'JOB_101' }) },
          ),
        ),
      );
      const missingResponse = await GET(
        new NextRequest('http://localhost/api/jobs/JOB_999/matches'),
        { params: Promise.resolve({ jobId: 'JOB_999' }) },
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        job_id: 'JOB_101',
        matches: expect.arrayContaining([expect.objectContaining({ match_ats: 99 })]),
      });
      await expect(limitedResponse.json()).resolves.toMatchObject({
        job_id: 'JOB_101',
        matches: [expect.objectContaining({ talent_id: 'TAL_042' })],
      });
      expect(invalidLowResponse.status).toBe(422);
      expect(invalidHighResponse.status).toBe(422);
      await Promise.all(
        invalidLimitResponses.map(async (invalidResponse, index) => {
          expect(invalidResponse.status).toBe(422);
          await expect(invalidResponse.json()).resolves.toMatchObject({
            detail: [
              {
                type: 'int_parsing',
                input: ['', '1e2', '0x10', '10.0'][index],
              },
            ],
          });
        }),
      );
      expect(missingResponse.status).toBe(404);
      await expect(missingResponse.json()).resolves.toEqual({
        detail: 'job JOB_999 not found',
      });
    },
  );
});

describe('agent runtime job_matches', () => {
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
    const localMatchTool = runtime.tools.job_matches!;
    const schema = asSchema(localMatchTool.inputSchema);

    expect(connectDocflowMcp).not.toHaveBeenCalled();
    expect(Object.keys(runtime.tools).sort()).toEqual([...AGENT_TOOL_NAMES].sort());
    await expect(schema.validate!({ job_id: 'JOB_101', limit: 1 })).resolves.toMatchObject({
      success: true,
      value: { job_id: 'JOB_101', limit: 1 },
    });
    await expect(schema.validate!({ job_id: 'JOB_101', limit: 100 })).resolves.toMatchObject({
      success: true,
      value: { job_id: 'JOB_101', limit: 100 },
    });
    await expect(schema.validate!({ job_id: 'JOB_101', limit: 0 })).resolves.toMatchObject({
      success: false,
    });
    await expect(schema.validate!({ job_id: 'JOB_101', limit: 101 })).resolves.toMatchObject({
      success: false,
    });
    await expect(
      localMatchTool.execute!(
        { job_id: 'JOB_101', limit: 1 },
        { toolCallId: 'job-matches-test', messages: [] },
      ),
    ).resolves.toMatchObject({
      job_id: 'JOB_101',
      matches: [expect.objectContaining({ talent_id: 'TAL_042', match_ats: 99 })],
    });
    await expect(runtime.close()).resolves.toBeUndefined();
  });
});
