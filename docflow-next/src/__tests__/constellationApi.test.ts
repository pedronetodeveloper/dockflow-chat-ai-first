import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as constellationRoute from '@/app/api/constellation/route';
import {
  getDefaultCompanyId,
  signAuthToken,
  type RequestContext,
  type Role,
} from '@/lib/auth/context';
import type { ConstellationSnapshot } from '@/lib/constellation/schemas';
import { ecosystemStore } from '@/lib/ecosystemStore';
import { createJob, resetStubJobCompanies } from '@/lib/jobs';
import { resetStubMatchRankings } from '@/lib/matching/rankings';
import { resetStubPipelineStores } from '@/lib/processes';
import { resetMemoryAuditLogs } from '@/lib/security/audit';
import { createTalent, resetStubTalentCompanies } from '@/lib/talents';

const TEST_AUTH_SECRET = 'test-auth-secret-phase9-api-ok';
const COMPANY_A = getDefaultCompanyId();
const COMPANY_B = 'globex';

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

function makeAuthHeader(
  companyId: string,
  recruiterId: string,
  role: Role,
): Record<string, string> {
  const token = signAuthToken(
    {
      company_id: companyId,
      recruiter_id: recruiterId,
      role,
      exp: Math.floor(Date.now() / 1000) + 300,
    },
    TEST_AUTH_SECRET,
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

function resetStores(): void {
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
  ecosystemStore.externalIdentities.splice(0);
  ecosystemStore.matchConfigHistory.clear();
  ecosystemStore.matchPresets.splice(0);
  ecosystemStore.matchBatchApplies.splice(0);
  ecosystemStore.processVersions.clear();
  resetStubMatchRankings();
  resetStubPipelineStores();
  resetStubJobCompanies();
  resetStubTalentCompanies();
  resetMemoryAuditLogs();
}

describe('GET /api/constellation', () => {
  beforeEach(() => {
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '1');
    vi.stubEnv('DOCFLOW_AUTH_SECRET', TEST_AUTH_SECRET);
    resetStores();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    resetStores();
  });

  it('exports ONLY the GET handler (read-only route)', () => {
    const mod = constellationRoute as Record<string, unknown>;
    expect(typeof mod.GET).toBe('function');
    expect(mod.POST).toBeUndefined();
    expect(mod.PUT).toBeUndefined();
    expect(mod.PATCH).toBeUndefined();
    expect(mod.DELETE).toBeUndefined();
  });

  it('returns 401 when unauthenticated in NODE_ENV=production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '0');

    const res = await constellationRoute.GET(
      new NextRequest('http://localhost/api/constellation'),
    );
    expect(res.status).toBe(401);
  });

  it('allows admin, recruiter, and viewer roles with private no-store cache headers', async () => {
    for (const role of ['admin', 'recruiter', 'viewer'] as const) {
      const res = await constellationRoute.GET(
        new NextRequest('http://localhost/api/constellation', {
          headers: makeAuthHeader(COMPANY_A, `user_${role}`, role),
        }),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      const body = (await res.json()) as ConstellationSnapshot;
      expect(body.focus_mode).toBe('overview');
      expect(body.jobs.length).toBeGreaterThan(0);
    }
  });

  it('rejects invalid query parameters with 422', async () => {
    const headers = makeAuthHeader(COMPANY_A, 'MR.ROBOT', 'recruiter');
    const invalidQueries = [
      'min_score=49',
      'min_score=91',
      'min_score=abc',
      'shortlisted_only=maybe',
      'include_closed=2',
      'include_stale=nope',
      'density=ultra',
      'job_id=%20%20',
    ];

    for (const qs of invalidQueries) {
      const res = await constellationRoute.GET(
        new NextRequest(`http://localhost/api/constellation?${qs}`, { headers }),
      );
      expect(res.status, `Expected 422 for query: ${qs}`).toBe(422);
    }
  });

  it('enforces multi-tenant isolation and returns uniform 404 for missing or cross-tenant focus ids', async () => {
    const ctxB = makeCtx(COMPANY_B, 'admin_b', 'admin');
    const headersA = makeAuthHeader(COMPANY_A, 'MR.ROBOT', 'recruiter');

    const jobB = await createJob(
      {
        job_id: 'JOB_B_901',
        title: 'Segredo Empresa B',
        team: 'Core B',
        seniority: 'staff',
        skills: ['Go'],
        location: 'Remoto',
        status: 'aberta',
      },
      ctxB,
    );
    const talentB = await createTalent(
      {
        talent_id: 'TAL_901',
        display_name: 'Talento Secreto B',
        role: 'Staff Engineer',
        seniority: 'staff',
        skills: ['Go'],
        domains: ['cloud'],
        summary: 'Resumo privado B',
        availability: 'Imediato',
        location: 'Remoto',
        shortlisted: true,
        match_ats: 92,
      },
      ctxB,
    );

    ecosystemStore.matchRankings.push({
      company_id: COMPANY_B,
      ranking_id: 'RNK_B_1',
      job_id: jobB.job_id,
      ranking_version: 5,
      applied_at: new Date().toISOString(),
    });
    ecosystemStore.matchRankingItems.push({
      company_id: COMPANY_B,
      ranking_id: 'RNK_B_1',
      job_id: jobB.job_id,
      talent_id: talentB.talent_id,
      score: 99,
      confidence: { level: 'high' },
    });
    ecosystemStore.externalIdentities.push({
      company_id: COMPANY_B,
      talent_id: talentB.talent_id,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    ecosystemStore.processes.push({
      process_id: 'PROC_B_901',
      talent_id: talentB.talent_id,
      display_name: talentB.display_name,
      job_id: jobB.job_id,
      stage: 'entrevista',
    });
    ecosystemStore.processVersions.set('PROC_B_901', {
      company_id: COMPANY_B,
      version: 1,
      updated_at: new Date().toISOString(),
      owner_recruiter_id: 'admin_b',
    });

    const overviewRes = await constellationRoute.GET(
      new NextRequest('http://localhost/api/constellation', { headers: headersA }),
    );
    expect(overviewRes.status).toBe(200);
    const overviewRaw = await overviewRes.text();
    expect(overviewRaw).not.toContain('JOB_B_901');
    expect(overviewRaw).not.toContain('TAL_901');
    expect(overviewRaw).not.toContain('PROC_B_901');
    expect(overviewRaw).not.toContain('Segredo Empresa B');

    const crossJobRes = await constellationRoute.GET(
      new NextRequest('http://localhost/api/constellation?job_id=JOB_B_901', {
        headers: headersA,
      }),
    );
    const missingJobRes = await constellationRoute.GET(
      new NextRequest('http://localhost/api/constellation?job_id=JOB_DOES_NOT_EXIST', {
        headers: headersA,
      }),
    );
    expect(crossJobRes.status).toBe(404);
    expect(missingJobRes.status).toBe(404);
    expect(((await crossJobRes.json()) as { code: string }).code).toBe('not_found');
    expect(((await missingJobRes.json()) as { code: string }).code).toBe('not_found');

    const crossTalentRes = await constellationRoute.GET(
      new NextRequest('http://localhost/api/constellation?talent_id=TAL_901', {
        headers: headersA,
      }),
    );
    const missingTalentRes = await constellationRoute.GET(
      new NextRequest('http://localhost/api/constellation?talent_id=TAL_DOES_NOT_EXIST', {
        headers: headersA,
      }),
    );
    expect(crossTalentRes.status).toBe(404);
    expect(missingTalentRes.status).toBe(404);
    expect(((await crossTalentRes.json()) as { code: string }).code).toBe('not_found');
    expect(((await missingTalentRes.json()) as { code: string }).code).toBe('not_found');
  });

  it('never leaks internal fields or raw PII in the JSON response', async () => {
    const ctxA = makeCtx(COMPANY_A, 'MR.ROBOT', 'recruiter');
    const headersA = makeAuthHeader(COMPANY_A, 'MR.ROBOT', 'recruiter');

    await createTalent(
      {
        talent_id: 'TAL_902',
        display_name: 'Joao joao.silva@example.com',
        role: 'Dev CPF 123.456.789-00',
        seniority: 'senior',
        skills: ['TypeScript'],
        domains: ['web'],
        summary: 'Segredo interno de resumo',
        availability: 'Imediato',
        location: 'Remoto',
        shortlisted: false,
        match_ats: 80,
      },
      ctxA,
    );

    const res = await constellationRoute.GET(
      new NextRequest('http://localhost/api/constellation?density=expanded', {
        headers: headersA,
      }),
    );
    expect(res.status).toBe(200);
    const raw = await res.text();

    expect(raw).not.toContain('"company_id"');
    expect(raw).not.toContain('"summary"');
    expect(raw).not.toContain('"source_talent_id"');
    expect(raw).not.toContain('"recruiter_id"');
    expect(raw).not.toContain('"owner_recruiter_id"');
    expect(raw).not.toContain('joao.silva@example.com');
    expect(raw).not.toContain('123.456.789-00');
    expect(raw).not.toContain('Segredo interno de resumo');
  });

  it('uses persisted match_rankings when available and falls back to computed_live when absent', async () => {
    const headersA = makeAuthHeader(COMPANY_A, 'MR.ROBOT', 'recruiter');
    const freshIso = new Date(Date.now() - 3_600_000).toISOString();

    ecosystemStore.matchRankings.push({
      company_id: COMPANY_A,
      ranking_id: 'RNK_A_101',
      job_id: 'JOB_101',
      ranking_version: 3,
      applied_at: freshIso,
    });
    ecosystemStore.matchRankingItems.push({
      company_id: COMPANY_A,
      ranking_id: 'RNK_A_101',
      job_id: 'JOB_101',
      talent_id: 'TAL_042',
      score: 94,
      confidence: { level: 'high' },
    });

    const res = await constellationRoute.GET(
      new NextRequest('http://localhost/api/constellation', { headers: headersA }),
    );
    expect(res.status).toBe(200);
    const snapshot = (await res.json()) as ConstellationSnapshot;

    const job101 = snapshot.jobs.find((j) => j.job_id === 'JOB_101');
    const job108 = snapshot.jobs.find((j) => j.job_id === 'JOB_108');

    expect(job101?.ranking_source).toBe('persisted');
    expect(job101?.ranking_version).toBe(3);

    expect(job108?.ranking_source).toBe('computed_live');
    expect(job108?.ranking_version).toBeNull();
    expect(job108?.is_stale).toBe(true);
    expect(job108?.stale_reasons).toContain('no_ranking_snapshot');
  });

  it('honors include_closed, shortlisted_only, include_stale, and density filters', async () => {
    const ctxA = makeCtx(COMPANY_A, 'MR.ROBOT', 'admin');
    const headersA = makeAuthHeader(COMPANY_A, 'MR.ROBOT', 'admin');

    await createJob(
      {
        job_id: 'JOB_CLOSED_1',
        title: 'Vaga Fechada',
        team: 'Core',
        seniority: 'pleno',
        skills: ['SQL'],
        location: 'Remoto',
        status: 'fechada',
      },
      ctxA,
    );

    ecosystemStore.matchRankings.push({
      company_id: COMPANY_A,
      ranking_id: 'RNK_FRESH_101',
      job_id: 'JOB_101',
      ranking_version: 2,
      applied_at: new Date().toISOString(),
    });
    ecosystemStore.matchRankingItems.push({
      company_id: COMPANY_A,
      ranking_id: 'RNK_FRESH_101',
      job_id: 'JOB_101',
      talent_id: 'TAL_042',
      score: 90,
      confidence: { level: 'high' },
    });

    const defaultRes = await constellationRoute.GET(
      new NextRequest('http://localhost/api/constellation?density=compact', {
        headers: headersA,
      }),
    );
    const defaultSnap = (await defaultRes.json()) as ConstellationSnapshot;
    expect(defaultSnap.filters.density).toBe('compact');
    expect(defaultSnap.jobs.some((j) => j.job_id === 'JOB_CLOSED_1')).toBe(false);

    const closedRes = await constellationRoute.GET(
      new NextRequest('http://localhost/api/constellation?include_closed=true', {
        headers: headersA,
      }),
    );
    const closedSnap = (await closedRes.json()) as ConstellationSnapshot;
    expect(closedSnap.jobs.some((j) => j.job_id === 'JOB_CLOSED_1')).toBe(true);

    const shortlistedRes = await constellationRoute.GET(
      new NextRequest('http://localhost/api/constellation?shortlisted_only=true', {
        headers: headersA,
      }),
    );
    const shortlistedSnap = (await shortlistedRes.json()) as ConstellationSnapshot;
    expect(shortlistedSnap.talents.every((t) => t.shortlisted)).toBe(true);

    const freshOnlyRes = await constellationRoute.GET(
      new NextRequest('http://localhost/api/constellation?include_stale=false', {
        headers: headersA,
      }),
    );
    const freshOnlySnap = (await freshOnlyRes.json()) as ConstellationSnapshot;
    expect(freshOnlySnap.jobs.every((j) => !j.is_stale)).toBe(true);
    expect(freshOnlySnap.jobs.map((j) => j.job_id)).toEqual(['JOB_101']);
    expect(freshOnlySnap.talents.every((t) => !t.is_stale)).toBe(true);
  });
});
