import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GET as getMatchConfigRoute,
  PUT as saveMatchConfigRoute,
} from '@/app/api/jobs/[jobId]/match-config/route';
import { signAuthToken, type RequestContext } from '@/lib/auth/context';
import { ecosystemStore } from '@/lib/ecosystemStore';
import { createJob, JobNotFoundError, resetStubJobCompanies } from '@/lib/jobs';
import {
  getActiveMatchConfig,
  listMatchConfigHistory,
  MatchConfigConflictError,
  MatchConfigValidationError,
  saveMatchConfig,
} from '@/lib/matchConfigs';
import {
  applyBatch,
  createPreset,
  previewBatch,
  resetStubMatchPresets,
} from '@/lib/matching/presets';
import {
  recalculateJobMatches,
  resetStubMatchRankings,
} from '@/lib/matching/rankings';
import {
  DEFAULT_MATCH_WEIGHTS,
  MAX_BATCH_JOBS,
  MatchGuardrailError,
  MatchPoolLimitError,
} from '@/lib/matching/schemas';
import { listAuditLogs, resetMemoryAuditLogs } from '@/lib/security/audit';
import { resetStubTalentCompanies } from '@/lib/talents';

const TEST_AUTH_SECRET = 'test-auth-secret-phase3-batch5a-ok';

const adminCtx: RequestContext = {
  company_id: 'company_cfg',
  recruiter_id: 'admin_cfg',
  role: 'admin',
  auth_source: 'bearer_hmac',
};

const initialJobsSnapshot = ecosystemStore.jobs.map((item) => ({
  ...item,
  skills: [...item.skills],
}));
const initialTalentsSnapshot = ecosystemStore.talents.map((item) => ({
  ...item,
  skills: [...item.skills],
  domains: [...item.domains],
}));

function makeBearerHeader(ctx: RequestContext): Record<string, string> {
  const token = signAuthToken(
    {
      company_id: ctx.company_id,
      recruiter_id: ctx.recruiter_id,
      role: ctx.role,
      exp: Math.floor(Date.now() / 1000) + 300,
    },
    TEST_AUTH_SECRET,
  );
  return { authorization: `Bearer ${token}` };
}

describe('match configs validation, baseline materialization, pool limit, and batch bounds', () => {
  beforeEach(() => {
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '1');
    vi.stubEnv('DOCFLOW_AUTH_SECRET', TEST_AUTH_SECRET);
    ecosystemStore.matchConfigHistory.clear();
    ecosystemStore.jobs.splice(
      0,
      ecosystemStore.jobs.length,
      ...initialJobsSnapshot.map((item) => ({ ...item, skills: [...item.skills] })),
    );
    ecosystemStore.talents.splice(
      0,
      ecosystemStore.talents.length,
      ...initialTalentsSnapshot.map((item) => ({
        ...item,
        skills: [...item.skills],
        domains: [...item.domains],
      })),
    );
    resetStubMatchRankings();
    resetStubMatchPresets();
    resetStubJobCompanies();
    resetStubTalentCompanies();
    resetMemoryAuditLogs();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    ecosystemStore.jobs.splice(
      0,
      ecosystemStore.jobs.length,
      ...initialJobsSnapshot.map((item) => ({ ...item, skills: [...item.skills] })),
    );
    ecosystemStore.talents.splice(
      0,
      ecosystemStore.talents.length,
      ...initialTalentsSnapshot.map((item) => ({
        ...item,
        skills: [...item.skills],
        domains: [...item.domains],
      })),
    );
    resetStubMatchRankings();
    resetStubMatchPresets();
    resetStubJobCompanies();
    resetStubTalentCompanies();
    resetMemoryAuditLogs();
  });

  it('rejects invalid weight values, missing/extra keys, and sums != 100 with 422', async () => {
    await createJob(
      {
        job_id: 'JOB_VAL_1',
        title: 'Backend Engineer',
        team: 'Core',
        seniority: 'senior',
      },
      adminCtx,
    );

    const invalidDirectPayloads: unknown[] = [
      { ...DEFAULT_MATCH_WEIGHTS, technical_skills: Number.NaN },
      { ...DEFAULT_MATCH_WEIGHTS, technical_skills: Number.POSITIVE_INFINITY },
      { ...DEFAULT_MATCH_WEIGHTS, technical_skills: -1 },
      { ...DEFAULT_MATCH_WEIGHTS, technical_skills: 101 },
      { ...DEFAULT_MATCH_WEIGHTS, technical_skills: 33.5 },
      { ...DEFAULT_MATCH_WEIGHTS, technical_skills: '40' },
      { ...DEFAULT_MATCH_WEIGHTS, technical_skills: null },
      {
        related_experience: 25,
        seniority: 15,
        location_availability: 10,
        job_context: 10,
      },
      { ...DEFAULT_MATCH_WEIGHTS, unexpected_field: 0 },
    ];

    for (const payload of invalidDirectPayloads) {
      await expect(saveMatchConfig(adminCtx, 'JOB_VAL_1', payload)).rejects.toMatchObject({
        name: 'MatchConfigValidationError',
        statusCode: 422,
      });
    }

    const headers = makeBearerHeader(adminCtx);
    const jsonInvalidPayloads: unknown[] = [
      { ...DEFAULT_MATCH_WEIGHTS, technical_skills: -1 },
      { ...DEFAULT_MATCH_WEIGHTS, technical_skills: 101 },
      { ...DEFAULT_MATCH_WEIGHTS, technical_skills: 33.5 },
      { ...DEFAULT_MATCH_WEIGHTS, technical_skills: '40' },
      { ...DEFAULT_MATCH_WEIGHTS, technical_skills: null },
      {
        related_experience: 25,
        seniority: 15,
        location_availability: 10,
        job_context: 10,
      },
      { ...DEFAULT_MATCH_WEIGHTS, extra_weight: 0 },
    ];

    for (const payload of jsonInvalidPayloads) {
      const res = await saveMatchConfigRoute(
        new NextRequest('http://localhost/api/jobs/JOB_VAL_1/match-config', {
          method: 'PUT',
          headers: { ...headers, 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        }),
        { params: Promise.resolve({ jobId: 'JOB_VAL_1' }) },
      );
      expect(res.status).toBe(422);
    }

    const sum99Res = await saveMatchConfigRoute(
      new NextRequest('http://localhost/api/jobs/JOB_VAL_1/match-config', {
        method: 'PUT',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ ...DEFAULT_MATCH_WEIGHTS, technical_skills: 39 }),
      }),
      { params: Promise.resolve({ jobId: 'JOB_VAL_1' }) },
    );
    expect(sum99Res.status).toBe(422);
    await expect(sum99Res.json()).resolves.toMatchObject({ sum: 99, delta: -1 });

    const sum101Res = await saveMatchConfigRoute(
      new NextRequest('http://localhost/api/jobs/JOB_VAL_1/match-config', {
        method: 'PUT',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ ...DEFAULT_MATCH_WEIGHTS, technical_skills: 41 }),
      }),
      { params: Promise.resolve({ jobId: 'JOB_VAL_1' }) },
    );
    expect(sum101Res.status).toBe(422);
    await expect(sum101Res.json()).resolves.toMatchObject({ sum: 101, delta: 1 });

    await expect(
      saveMatchConfig(adminCtx, 'JOB_VAL_1', { ...DEFAULT_MATCH_WEIGHTS, technical_skills: 39 }),
    ).rejects.toBeInstanceOf(MatchConfigValidationError);
  });

  it('materializes immutable baseline v1 alongside v2 on first save (CF-5)', async () => {
    await createJob(
      {
        job_id: 'JOB_BASE_1',
        title: 'Backend Engineer',
        team: 'Core',
        seniority: 'senior',
      },
      adminCtx,
    );

    const savedV2 = await saveMatchConfig(adminCtx, 'JOB_BASE_1', {
      technical_skills: 50,
      related_experience: 20,
      seniority: 10,
      location_availability: 10,
      job_context: 10,
    });
    expect(savedV2.version).toBe(2);

    const historyAfterV2 = await listMatchConfigHistory(adminCtx, 'JOB_BASE_1');
    expect(historyAfterV2).toHaveLength(2);
    expect(historyAfterV2[0]).toMatchObject({
      version: 2,
      is_active: true,
      source: 'manual',
      weights: {
        technical_skills: 50,
        related_experience: 20,
        seniority: 10,
        location_availability: 10,
        job_context: 10,
      },
    });
    expect(historyAfterV2[1]).toMatchObject({
      version: 1,
      is_active: false,
      source: 'baseline',
      weights: DEFAULT_MATCH_WEIGHTS,
    });

    const baselineSnapshot = JSON.stringify(historyAfterV2[1]);

    const savedV3 = await saveMatchConfig(adminCtx, 'JOB_BASE_1', {
      technical_skills: 30,
      related_experience: 30,
      seniority: 20,
      location_availability: 10,
      job_context: 10,
      expected_version: 2,
    });
    expect(savedV3.version).toBe(3);

    const historyAfterV3 = await listMatchConfigHistory(adminCtx, 'JOB_BASE_1');
    expect(historyAfterV3).toHaveLength(3);
    expect(JSON.stringify(historyAfterV3[2])).toBe(baselineSnapshot);
    expect(historyAfterV3[1]?.is_active).toBe(false);
    expect(historyAfterV3[0]?.is_active).toBe(true);
  });

  it('enforces expected_version optimistic locking with 409', async () => {
    await createJob(
      {
        job_id: 'JOB_VER_1',
        title: 'Backend Engineer',
        team: 'Core',
        seniority: 'senior',
      },
      adminCtx,
    );

    await saveMatchConfig(adminCtx, 'JOB_VER_1', {
      technical_skills: 50,
      related_experience: 20,
      seniority: 10,
      location_availability: 10,
      job_context: 10,
    });

    await expect(
      saveMatchConfig(adminCtx, 'JOB_VER_1', {
        technical_skills: 45,
        related_experience: 25,
        seniority: 10,
        location_availability: 10,
        job_context: 10,
        expected_version: 1,
      }),
    ).rejects.toBeInstanceOf(MatchConfigConflictError);

    const headers = makeBearerHeader(adminCtx);
    const conflictRes = await saveMatchConfigRoute(
      new NextRequest('http://localhost/api/jobs/JOB_VER_1/match-config', {
        method: 'PUT',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({
          technical_skills: 45,
          related_experience: 25,
          seniority: 10,
          location_availability: 10,
          job_context: 10,
          expected_version: 1,
        }),
      }),
      { params: Promise.resolve({ jobId: 'JOB_VER_1' }) },
    );
    expect(conflictRes.status).toBe(409);
  });

  it('returns 404 for nonexistent jobs without creating orphan records or audit entries (CF-1)', async () => {
    const missingId = 'JOB_DOES_NOT_EXIST';
    const headers = makeBearerHeader(adminCtx);

    await expect(getActiveMatchConfig(adminCtx, missingId)).rejects.toBeInstanceOf(
      JobNotFoundError,
    );
    await expect(listMatchConfigHistory(adminCtx, missingId)).rejects.toBeInstanceOf(
      JobNotFoundError,
    );
    await expect(
      saveMatchConfig(adminCtx, missingId, DEFAULT_MATCH_WEIGHTS),
    ).rejects.toBeInstanceOf(JobNotFoundError);
    await expect(recalculateJobMatches(adminCtx, missingId)).rejects.toBeInstanceOf(
      JobNotFoundError,
    );

    const getRes = await getMatchConfigRoute(
      new NextRequest(`http://localhost/api/jobs/${missingId}/match-config`, { headers }),
      { params: Promise.resolve({ jobId: missingId }) },
    );
    expect(getRes.status).toBe(404);

    const putRes = await saveMatchConfigRoute(
      new NextRequest(`http://localhost/api/jobs/${missingId}/match-config`, {
        method: 'PUT',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(DEFAULT_MATCH_WEIGHTS),
      }),
      { params: Promise.resolve({ jobId: missingId }) },
    );
    expect(putRes.status).toBe(404);

    expect(ecosystemStore.matchConfigHistory.size).toBe(0);
    expect(ecosystemStore.matchRankings).toHaveLength(0);
    expect(ecosystemStore.matchRankingItems).toHaveLength(0);
    const audits = await listAuditLogs(adminCtx, { entity_type: 'match_config' });
    expect(audits).toHaveLength(0);
    const rankAudits = await listAuditLogs(adminCtx, { entity_type: 'match_ranking' });
    expect(rankAudits).toHaveLength(0);
  });

  it('enforces DOCFLOW_MAX_SYNC_RANKING_TALENTS pool limit with MatchPoolLimitError 422 (CF-3)', async () => {
    await createJob(
      {
        job_id: 'JOB_POOL_1',
        title: 'Backend Engineer',
        team: 'Core',
        seniority: 'senior',
        skills: ['Python', 'AWS'],
      },
      adminCtx,
    );
    // Re-seed default company talents under adminCtx company so searchTalents sees > 2 talents
    const poolCtx: RequestContext = {
      company_id: 'default',
      recruiter_id: 'MR.ROBOT',
      role: 'admin',
      auth_source: 'bearer_hmac',
    };
    await createJob(
      {
        job_id: 'JOB_POOL_DEFAULT',
        title: 'Backend Engineer',
        team: 'Core',
        seniority: 'senior',
        skills: ['Python', 'AWS'],
      },
      poolCtx,
    );

    vi.stubEnv('DOCFLOW_MAX_SYNC_RANKING_TALENTS', '2');

    let caught: unknown;
    try {
      await recalculateJobMatches(poolCtx, 'JOB_POOL_DEFAULT');
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(MatchPoolLimitError);
    expect((caught as MatchPoolLimitError).statusCode).toBe(422);
    expect((caught as MatchPoolLimitError).max).toBe(2);
    expect((caught as MatchPoolLimitError).count).toBeGreaterThan(2);
  });

  it('enforces batch bounds (0 jobs, 51 jobs, and fechada job -> 422)', async () => {
    const preset = await createPreset(adminCtx, {
      name: 'Preset Engenharia',
      description: 'Foco em competencias tecnicas',
      weights: {
        technical_skills: 50,
        related_experience: 20,
        seniority: 10,
        location_availability: 10,
        job_context: 10,
      },
    });

    await expect(previewBatch(adminCtx, preset.preset_id, { job_ids: [] })).rejects.toThrow();

    const fiftyOneJobIds = Array.from(
      { length: MAX_BATCH_JOBS + 1 },
      (_, index) => `JOB_BATCH_${index + 1}`,
    );
    await expect(
      previewBatch(adminCtx, preset.preset_id, { job_ids: fiftyOneJobIds }),
    ).rejects.toThrow();

    await createJob(
      {
        job_id: 'JOB_CLOSED_BATCH',
        title: 'Vaga Encerrada',
        team: 'Core',
        seniority: 'senior',
        status: 'fechada',
      },
      adminCtx,
    );

    let previewError: unknown;
    try {
      await previewBatch(adminCtx, preset.preset_id, { job_ids: ['JOB_CLOSED_BATCH'] });
    } catch (error) {
      previewError = error;
    }
    expect(previewError).toBeInstanceOf(MatchGuardrailError);
    expect((previewError as MatchGuardrailError).statusCode).toBe(422);
    expect((previewError as MatchGuardrailError).code).toBe('job_closed_for_batch');

    let applyError: unknown;
    try {
      await applyBatch(adminCtx, preset.preset_id, {
        job_ids: ['JOB_CLOSED_BATCH'],
        confirmed: true,
        preview_hash: 'a'.repeat(64),
      });
    } catch (error) {
      applyError = error;
    }
    expect(applyError).toBeInstanceOf(MatchGuardrailError);
    expect((applyError as MatchGuardrailError).statusCode).toBe(422);
    expect((applyError as MatchGuardrailError).code).toBe('job_closed_for_batch');
  });
});
