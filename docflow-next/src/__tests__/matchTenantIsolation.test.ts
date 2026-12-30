import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as listMatchConfigHistoryRoute } from '@/app/api/jobs/[jobId]/match-config/history/route';
import { POST as previewMatchConfigRoute } from '@/app/api/jobs/[jobId]/match-config/preview/route';
import {
  GET as getMatchConfigRoute,
  PUT as putMatchConfigRoute,
} from '@/app/api/jobs/[jobId]/match-config/route';
import { GET as explainCandidateRoute } from '@/app/api/jobs/[jobId]/matches/explain/[talentId]/route';
import { GET as listMatchHistoryRoute } from '@/app/api/jobs/[jobId]/matches/history/route';
import { POST as recalculateMatchesRoute } from '@/app/api/jobs/[jobId]/matches/recalculate/route';
import { GET as getJobMatchesRoute } from '@/app/api/jobs/[jobId]/matches/route';
import { POST as applyBatchRoute } from '@/app/api/match-presets/[presetId]/apply-batch/route';
import { POST as previewBatchRoute } from '@/app/api/match-presets/[presetId]/preview-batch/route';
import {
  DELETE as archivePresetRoute,
  GET as getPresetRoute,
  PATCH as updatePresetRoute,
} from '@/app/api/match-presets/[presetId]/route';
import {
  GET as listPresetsRoute,
  POST as createPresetRoute,
} from '@/app/api/match-presets/route';
import {
  getDefaultCompanyId,
  signAuthToken,
  type RequestContext,
  type Role,
} from '@/lib/auth/context';
import { ecosystemStore } from '@/lib/ecosystemStore';
import { createJob, resetStubJobCompanies } from '@/lib/jobs';
import { saveMatchConfig } from '@/lib/matchConfigs';
import { createPreset } from '@/lib/matching/presets';
import { recalculateJobMatches, resetStubMatchRankings } from '@/lib/matching/rankings';
import type { MatchWeights } from '@/lib/matching/schemas';
import { resetMemoryAuditLogs } from '@/lib/security/audit';
import { createTalent, resetStubTalentCompanies } from '@/lib/talents';

const TEST_AUTH_SECRET = 'test-auth-secret-phase3-tenant-ok';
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

const VALID_WEIGHTS: MatchWeights = {
  technical_skills: 45,
  related_experience: 25,
  seniority: 15,
  location_availability: 10,
  job_context: 5,
};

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

function makeJsonReq(
  url: string,
  method: string,
  body: unknown,
  headers: Record<string, string>,
): NextRequest {
  return new NextRequest(url, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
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
  ecosystemStore.matchConfigHistory.clear();
  ecosystemStore.matchPresets.splice(0);
  ecosystemStore.matchBatchApplies.splice(0);
  resetStubMatchRankings();
  resetStubJobCompanies();
  resetStubTalentCompanies();
  resetMemoryAuditLogs();
}

describe('match routes auth, viewer RBAC, and multi-tenant isolation', () => {
  beforeEach(() => {
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '1');
    vi.stubEnv('DOCFLOW_AUTH_SECRET', TEST_AUTH_SECRET);
    resetStores();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    resetStores();
  });

  it('returns 401 for unauthenticated requests in NODE_ENV=production across all match endpoints', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '0');

    const responses = await Promise.all([
      getMatchConfigRoute(new NextRequest('http://localhost/api/jobs/JOB_101/match-config'), {
        params: Promise.resolve({ jobId: 'JOB_101' }),
      }),
      putMatchConfigRoute(
        new NextRequest('http://localhost/api/jobs/JOB_101/match-config', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(VALID_WEIGHTS),
        }),
        { params: Promise.resolve({ jobId: 'JOB_101' }) },
      ),
      listMatchConfigHistoryRoute(
        new NextRequest('http://localhost/api/jobs/JOB_101/match-config/history'),
        { params: Promise.resolve({ jobId: 'JOB_101' }) },
      ),
      previewMatchConfigRoute(
        new NextRequest('http://localhost/api/jobs/JOB_101/match-config/preview', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ weights: VALID_WEIGHTS }),
        }),
        { params: Promise.resolve({ jobId: 'JOB_101' }) },
      ),
      getJobMatchesRoute(
        new NextRequest('http://localhost/api/jobs/JOB_101/matches?explain=1'),
        { params: Promise.resolve({ jobId: 'JOB_101' }) },
      ),
      listMatchHistoryRoute(
        new NextRequest('http://localhost/api/jobs/JOB_101/matches/history'),
        { params: Promise.resolve({ jobId: 'JOB_101' }) },
      ),
      recalculateMatchesRoute(
        new NextRequest('http://localhost/api/jobs/JOB_101/matches/recalculate', {
          method: 'POST',
        }),
        { params: Promise.resolve({ jobId: 'JOB_101' }) },
      ),
      explainCandidateRoute(
        new NextRequest('http://localhost/api/jobs/JOB_101/matches/explain/TAL_001'),
        { params: Promise.resolve({ jobId: 'JOB_101', talentId: 'TAL_001' }) },
      ),
      listPresetsRoute(new NextRequest('http://localhost/api/match-presets')),
      createPresetRoute(
        new NextRequest('http://localhost/api/match-presets', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: 'Unauth', weights: VALID_WEIGHTS }),
        }),
      ),
      getPresetRoute(new NextRequest('http://localhost/api/match-presets/PRESET_X'), {
        params: Promise.resolve({ presetId: 'PRESET_X' }),
      }),
      updatePresetRoute(
        new NextRequest('http://localhost/api/match-presets/PRESET_X', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: 'New' }),
        }),
        { params: Promise.resolve({ presetId: 'PRESET_X' }) },
      ),
      archivePresetRoute(
        new NextRequest('http://localhost/api/match-presets/PRESET_X', {
          method: 'DELETE',
        }),
        { params: Promise.resolve({ presetId: 'PRESET_X' }) },
      ),
      previewBatchRoute(
        new NextRequest('http://localhost/api/match-presets/PRESET_X/preview-batch', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ job_ids: ['JOB_101'] }),
        }),
        { params: Promise.resolve({ presetId: 'PRESET_X' }) },
      ),
      applyBatchRoute(
        new NextRequest('http://localhost/api/match-presets/PRESET_X/apply-batch', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            job_ids: ['JOB_101'],
            confirmed: true,
            preview_hash: 'a'.repeat(64),
          }),
        }),
        { params: Promise.resolve({ presetId: 'PRESET_X' }) },
      ),
    ]);

    for (const res of responses) {
      expect(res.status).toBe(401);
    }
  });

  it('denies viewer role on all match mutations (403) while permitting reads (200)', async () => {
    const adminCtx = makeCtx(COMPANY_A, 'admin_a', 'admin');
    const job = ecosystemStore.jobs.find((entry) => entry.status === 'aberta')!;
    const talent = ecosystemStore.talents[0]!;
    const preset = await createPreset(adminCtx, {
      name: 'Preset Viewer Test',
      slug: 'preset-viewer-test',
      weights: VALID_WEIGHTS,
    });
    await recalculateJobMatches(adminCtx, job.job_id);

    const viewerHeaders = makeAuthHeader(COMPANY_A, 'viewer_a', 'viewer');

    // Allowed reads → 200
    const reads = await Promise.all([
      getMatchConfigRoute(
        new NextRequest(`http://localhost/api/jobs/${job.job_id}/match-config`, {
          headers: viewerHeaders,
        }),
        { params: Promise.resolve({ jobId: job.job_id }) },
      ),
      listMatchConfigHistoryRoute(
        new NextRequest(`http://localhost/api/jobs/${job.job_id}/match-config/history`, {
          headers: viewerHeaders,
        }),
        { params: Promise.resolve({ jobId: job.job_id }) },
      ),
      getJobMatchesRoute(
        new NextRequest(`http://localhost/api/jobs/${job.job_id}/matches?explain=1`, {
          headers: viewerHeaders,
        }),
        { params: Promise.resolve({ jobId: job.job_id }) },
      ),
      listMatchHistoryRoute(
        new NextRequest(`http://localhost/api/jobs/${job.job_id}/matches/history`, {
          headers: viewerHeaders,
        }),
        { params: Promise.resolve({ jobId: job.job_id }) },
      ),
      explainCandidateRoute(
        new NextRequest(
          `http://localhost/api/jobs/${job.job_id}/matches/explain/${talent.talent_id}`,
          { headers: viewerHeaders },
        ),
        { params: Promise.resolve({ jobId: job.job_id, talentId: talent.talent_id }) },
      ),
      listPresetsRoute(
        new NextRequest('http://localhost/api/match-presets', { headers: viewerHeaders }),
      ),
      getPresetRoute(
        new NextRequest(`http://localhost/api/match-presets/${preset.preset_id}`, {
          headers: viewerHeaders,
        }),
        { params: Promise.resolve({ presetId: preset.preset_id }) },
      ),
    ]);
    for (const res of reads) {
      expect(res.status).toBe(200);
    }
    const explanationResponse = reads[4]!;
    expect(explanationResponse.headers.get('cache-control')).toBe('private, no-store');
    const explanation = (await explanationResponse.json()) as {
      job_id: string;
      talent_id: string;
      item: { talent_id: string };
    };
    expect(explanation.job_id).toBe(job.job_id);
    expect(explanation.talent_id).toBe(talent.talent_id);
    expect(explanation.item.talent_id).toBe(talent.talent_id);

    // Forbidden mutations → 403
    const mutations = await Promise.all([
      putMatchConfigRoute(
        makeJsonReq(
          `http://localhost/api/jobs/${job.job_id}/match-config`,
          'PUT',
          VALID_WEIGHTS,
          viewerHeaders,
        ),
        { params: Promise.resolve({ jobId: job.job_id }) },
      ),
      previewMatchConfigRoute(
        makeJsonReq(
          `http://localhost/api/jobs/${job.job_id}/match-config/preview`,
          'POST',
          { weights: VALID_WEIGHTS },
          viewerHeaders,
        ),
        { params: Promise.resolve({ jobId: job.job_id }) },
      ),
      recalculateMatchesRoute(
        new NextRequest(`http://localhost/api/jobs/${job.job_id}/matches/recalculate`, {
          method: 'POST',
          headers: viewerHeaders,
        }),
        { params: Promise.resolve({ jobId: job.job_id }) },
      ),
      createPresetRoute(
        makeJsonReq(
          'http://localhost/api/match-presets',
          'POST',
          { name: 'Viewer Preset', weights: VALID_WEIGHTS },
          viewerHeaders,
        ),
      ),
      updatePresetRoute(
        makeJsonReq(
          `http://localhost/api/match-presets/${preset.preset_id}`,
          'PATCH',
          { name: 'Edited By Viewer' },
          viewerHeaders,
        ),
        { params: Promise.resolve({ presetId: preset.preset_id }) },
      ),
      archivePresetRoute(
        new NextRequest(`http://localhost/api/match-presets/${preset.preset_id}`, {
          method: 'DELETE',
          headers: viewerHeaders,
        }),
        { params: Promise.resolve({ presetId: preset.preset_id }) },
      ),
      previewBatchRoute(
        makeJsonReq(
          `http://localhost/api/match-presets/${preset.preset_id}/preview-batch`,
          'POST',
          { job_ids: [job.job_id] },
          viewerHeaders,
        ),
        { params: Promise.resolve({ presetId: preset.preset_id }) },
      ),
      applyBatchRoute(
        makeJsonReq(
          `http://localhost/api/match-presets/${preset.preset_id}/apply-batch`,
          'POST',
          {
            job_ids: [job.job_id],
            confirmed: true,
            preview_hash: 'b'.repeat(64),
          },
          viewerHeaders,
        ),
        { params: Promise.resolve({ presetId: preset.preset_id }) },
      ),
    ]);
    for (const res of mutations) {
      expect(res.status).toBe(403);
    }
  });

  it('enforces uniform 404 across tenants and atomic zero-mutation rejection for mixed job_ids', async () => {
    const ctxA = makeCtx(COMPANY_A, 'admin_a', 'admin');
    const ctxB = makeCtx(COMPANY_B, 'admin_b', 'admin');
    const headersA = makeAuthHeader(COMPANY_A, 'admin_a', 'admin');

    const jobA = ecosystemStore.jobs.find((entry) => entry.status === 'aberta')!;
    const jobB = await createJob(
      {
        job_id: 'JOB_B_900',
        title: 'Staff Engineer B',
        team: 'Core B',
        seniority: 'staff',
        skills: ['Go', 'Kubernetes'],
        location: 'Remoto',
        status: 'aberta',
      },
      ctxB,
    );
    const talentB = await createTalent(
      {
        talent_id: 'TAL_900',
        display_name: 'Talento Empresa B',
        role: 'Staff Engineer',
        seniority: 'staff',
        skills: ['Go'],
        domains: ['cloud'],
        summary: '',
        availability: 'Imediato',
        location: 'Remoto',
        shortlisted: false,
        match_ats: 75,
      },
      ctxB,
    );
    const presetA = await createPreset(ctxA, {
      name: 'Preset Empresa A',
      slug: 'preset-empresa-a',
      weights: VALID_WEIGHTS,
    });
    const presetB = await createPreset(ctxB, {
      name: 'Preset Empresa B',
      slug: 'preset-empresa-b',
      weights: VALID_WEIGHTS,
    });

    await saveMatchConfig(ctxB, jobB.job_id, { ...VALID_WEIGHTS, recalculate: false });
    await recalculateJobMatches(ctxB, jobB.job_id);

    // Company A cannot read Company B's match_configs, history, rankings, explain, or presets → uniform 404
    const crossTenantResponses = await Promise.all([
      getMatchConfigRoute(
        new NextRequest(`http://localhost/api/jobs/${jobB.job_id}/match-config`, {
          headers: headersA,
        }),
        { params: Promise.resolve({ jobId: jobB.job_id }) },
      ),
      listMatchConfigHistoryRoute(
        new NextRequest(`http://localhost/api/jobs/${jobB.job_id}/match-config/history`, {
          headers: headersA,
        }),
        { params: Promise.resolve({ jobId: jobB.job_id }) },
      ),
      getJobMatchesRoute(
        new NextRequest(`http://localhost/api/jobs/${jobB.job_id}/matches?explain=1`, {
          headers: headersA,
        }),
        { params: Promise.resolve({ jobId: jobB.job_id }) },
      ),
      listMatchHistoryRoute(
        new NextRequest(`http://localhost/api/jobs/${jobB.job_id}/matches/history`, {
          headers: headersA,
        }),
        { params: Promise.resolve({ jobId: jobB.job_id }) },
      ),
      explainCandidateRoute(
        new NextRequest(
          `http://localhost/api/jobs/${jobB.job_id}/matches/explain/${talentB.talent_id}`,
          { headers: headersA },
        ),
        { params: Promise.resolve({ jobId: jobB.job_id, talentId: talentB.talent_id }) },
      ),
      getPresetRoute(
        new NextRequest(`http://localhost/api/match-presets/${presetB.preset_id}`, {
          headers: headersA,
        }),
        { params: Promise.resolve({ presetId: presetB.preset_id }) },
      ),
      previewBatchRoute(
        makeJsonReq(
          `http://localhost/api/match-presets/${presetB.preset_id}/preview-batch`,
          'POST',
          { job_ids: [jobA.job_id] },
          headersA,
        ),
        { params: Promise.resolve({ presetId: presetB.preset_id }) },
      ),
      applyBatchRoute(
        makeJsonReq(
          `http://localhost/api/match-presets/${presetB.preset_id}/apply-batch`,
          'POST',
          {
            job_ids: [jobA.job_id],
            confirmed: true,
            preview_hash: 'c'.repeat(64),
          },
          headersA,
        ),
        { params: Promise.resolve({ presetId: presetB.preset_id }) },
      ),
    ]);
    for (const res of crossTenantResponses) {
      expect(res.status).toBe(404);
    }

    // Company A preset list does not leak Company B's preset
    const listARes = await listPresetsRoute(
      new NextRequest('http://localhost/api/match-presets', { headers: headersA }),
    );
    expect(listARes.status).toBe(200);
    const listA = (await listARes.json()) as { presets: Array<{ preset_id: string }> };
    expect(listA.presets.map((p) => p.preset_id)).toContain(presetA.preset_id);
    expect(listA.presets.map((p) => p.preset_id)).not.toContain(presetB.preset_id);

    // Mixed job_ids (1 valid Company A job + 1 Company B job) → 404 and zero mutations to Company A's job
    const configHistoryBefore =
      ecosystemStore.matchConfigHistory.get(`${COMPANY_A}::${jobA.job_id}`)?.length ?? 0;
    const rankingsABefore = ecosystemStore.matchRankings.filter(
      (entry) => entry.company_id === COMPANY_A && entry.job_id === jobA.job_id,
    ).length;
    const batchAppliesBefore = ecosystemStore.matchBatchApplies.length;

    const mixedPreviewRes = await previewBatchRoute(
      makeJsonReq(
        `http://localhost/api/match-presets/${presetA.preset_id}/preview-batch`,
        'POST',
        { job_ids: [jobA.job_id, jobB.job_id] },
        headersA,
      ),
      { params: Promise.resolve({ presetId: presetA.preset_id }) },
    );
    expect(mixedPreviewRes.status).toBe(404);

    const mixedApplyRes = await applyBatchRoute(
      makeJsonReq(
        `http://localhost/api/match-presets/${presetA.preset_id}/apply-batch`,
        'POST',
        {
          job_ids: [jobA.job_id, jobB.job_id],
          confirmed: true,
          preview_hash: 'd'.repeat(64),
        },
        headersA,
      ),
      { params: Promise.resolve({ presetId: presetA.preset_id }) },
    );
    expect(mixedApplyRes.status).toBe(404);

    expect(
      ecosystemStore.matchConfigHistory.get(`${COMPANY_A}::${jobA.job_id}`)?.length ?? 0,
    ).toBe(configHistoryBefore);
    expect(
      ecosystemStore.matchRankings.filter(
        (entry) => entry.company_id === COMPANY_A && entry.job_id === jobA.job_id,
      ).length,
    ).toBe(rankingsABefore);
    expect(ecosystemStore.matchBatchApplies.length).toBe(batchAppliesBefore);
  });
});
