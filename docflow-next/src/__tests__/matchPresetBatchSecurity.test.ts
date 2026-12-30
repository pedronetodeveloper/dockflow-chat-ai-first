import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as applyBatchRoute } from '@/app/api/match-presets/[presetId]/apply-batch/route';
import { POST as previewBatchRoute } from '@/app/api/match-presets/[presetId]/preview-batch/route';
import {
  DELETE as archivePresetRoute,
  PATCH as updatePresetRoute,
} from '@/app/api/match-presets/[presetId]/route';
import { POST as createPresetRoute } from '@/app/api/match-presets/route';
import {
  getDefaultCompanyId,
  signAuthToken,
  type RequestContext,
  type Role,
} from '@/lib/auth/context';
import * as mongoModule from '@/lib/db/mongo';
import { ecosystemStore } from '@/lib/ecosystemStore';
import { resetStubJobCompanies } from '@/lib/jobs';
import { listMatchConfigHistory, saveMatchConfig } from '@/lib/matchConfigs';
import { resetStubMatchRankings } from '@/lib/matching/rankings';
import type { MatchWeights } from '@/lib/matching/schemas';
import { listAuditLogs, recordAuditEvent, resetMemoryAuditLogs } from '@/lib/security/audit';
import { resetStubTalentCompanies } from '@/lib/talents';

const TEST_AUTH_SECRET = 'test-auth-secret-phase3-batch5b-ok';
const COMPANY_ID = getDefaultCompanyId();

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

const WEIGHTS_A: MatchWeights = {
  technical_skills: 50,
  related_experience: 20,
  seniority: 15,
  location_availability: 10,
  job_context: 5,
};

const WEIGHTS_B: MatchWeights = {
  technical_skills: 30,
  related_experience: 30,
  seniority: 20,
  location_availability: 10,
  job_context: 10,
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

function makeJsonRequest(
  url: string,
  method: string,
  body: unknown,
  role: Role = 'recruiter',
  recruiterId = 'rec_batch',
): NextRequest {
  return new NextRequest(url, {
    method,
    headers: {
      'content-type': 'application/json',
      ...makeAuthHeader(COMPANY_ID, recruiterId, role),
    },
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
  ecosystemStore.integrations.splice(0);
  ecosystemStore.syncRuns.splice(0);
  ecosystemStore.matchConfigHistory.clear();
  ecosystemStore.matchPresets.splice(0);
  ecosystemStore.matchBatchApplies.splice(0);
  ecosystemStore.processVersions.clear();
  resetStubMatchRankings();
  resetStubJobCompanies();
  resetStubTalentCompanies();
  resetMemoryAuditLogs();
}

function openJobIds(limit = 2): string[] {
  return ecosystemStore.jobs
    .filter((job) => job.status !== 'fechada')
    .slice(0, limit)
    .map((job) => job.job_id);
}

describe('match preset CRUD, batch strict contract, TOCTOU, and CF-6 audit guard', () => {
  beforeEach(() => {
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '1');
    vi.stubEnv('DOCFLOW_AUTH_SECRET', TEST_AUTH_SECRET);
    resetStores();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    resetStores();
  });

  it('enforces unique (company_id, slug) and role boundaries for default presets', async () => {
    const firstRes = await createPresetRoute(
      makeJsonRequest(
        'http://localhost/api/match-presets',
        'POST',
        {
          name: 'Engenharia Backend',
          slug: 'eng-backend',
          description: 'Foco em skills técnicas',
          weights: WEIGHTS_A,
          is_default: false,
        },
        'recruiter',
      ),
    );
    expect(firstRes.status).toBe(201);
    const created = (await firstRes.json()) as {
      preset_id: string;
      slug: string;
      version: number;
      is_default: boolean;
    };
    expect(created.slug).toBe('eng-backend');
    expect(created.is_default).toBe(false);

    // Duplicate (company_id, slug) → 409
    const dupRes = await createPresetRoute(
      makeJsonRequest(
        'http://localhost/api/match-presets',
        'POST',
        {
          name: 'Outro Backend',
          slug: 'eng-backend',
          weights: WEIGHTS_B,
          is_default: false,
        },
        'recruiter',
      ),
    );
    expect(dupRes.status).toBe(409);

    // recruiter can edit custom preset (is_default: false)
    const editRes = await updatePresetRoute(
      makeJsonRequest(
        `http://localhost/api/match-presets/${created.preset_id}`,
        'PATCH',
        {
          name: 'Engenharia Backend v2',
          weights: WEIGHTS_B,
          expected_version: 1,
        },
        'recruiter',
      ),
      { params: Promise.resolve({ presetId: created.preset_id }) },
    );
    expect(editRes.status).toBe(200);
    const updated = (await editRes.json()) as { version: number; name: string };
    expect(updated.version).toBe(2);
    expect(updated.name).toBe('Engenharia Backend v2');

    // recruiter cannot create is_default: true → 403
    const recDefaultCreate = await createPresetRoute(
      makeJsonRequest(
        'http://localhost/api/match-presets',
        'POST',
        {
          name: 'Default Tentativa',
          slug: 'default-tentativa',
          weights: WEIGHTS_A,
          is_default: true,
        },
        'recruiter',
      ),
    );
    expect(recDefaultCreate.status).toBe(403);

    // recruiter cannot promote existing preset to is_default: true → 403
    const recDefaultPromote = await updatePresetRoute(
      makeJsonRequest(
        `http://localhost/api/match-presets/${created.preset_id}`,
        'PATCH',
        { is_default: true },
        'recruiter',
      ),
      { params: Promise.resolve({ presetId: created.preset_id }) },
    );
    expect(recDefaultPromote.status).toBe(403);

    // admin can create, update, and archive is_default: true
    const adminDefaultCreate = await createPresetRoute(
      makeJsonRequest(
        'http://localhost/api/match-presets',
        'POST',
        {
          name: 'Default Empresa',
          slug: 'default-empresa',
          weights: WEIGHTS_A,
          is_default: true,
        },
        'admin',
        'admin_01',
      ),
    );
    expect(adminDefaultCreate.status).toBe(201);
    const adminPreset = (await adminDefaultCreate.json()) as {
      preset_id: string;
      is_default: boolean;
    };
    expect(adminPreset.is_default).toBe(true);

    // recruiter cannot archive a default preset → 403
    const recArchiveDefault = await archivePresetRoute(
      new NextRequest(`http://localhost/api/match-presets/${adminPreset.preset_id}`, {
        method: 'DELETE',
        headers: makeAuthHeader(COMPANY_ID, 'rec_batch', 'recruiter'),
      }),
      { params: Promise.resolve({ presetId: adminPreset.preset_id }) },
    );
    expect(recArchiveDefault.status).toBe(403);

    // admin can archive default preset → 200
    const adminArchiveDefault = await archivePresetRoute(
      new NextRequest(`http://localhost/api/match-presets/${adminPreset.preset_id}`, {
        method: 'DELETE',
        headers: makeAuthHeader(COMPANY_ID, 'admin_01', 'admin'),
      }),
      { params: Promise.resolve({ presetId: adminPreset.preset_id }) },
    );
    expect(adminArchiveDefault.status).toBe(200);
    const archivedAdmin = (await adminArchiveDefault.json()) as {
      is_archived: boolean;
      is_default: boolean;
    };
    expect(archivedAdmin.is_archived).toBe(true);
    expect(archivedAdmin.is_default).toBe(false);

    // recruiter can archive custom preset → 200
    const recArchiveCustom = await archivePresetRoute(
      new NextRequest(`http://localhost/api/match-presets/${created.preset_id}`, {
        method: 'DELETE',
        headers: makeAuthHeader(COMPANY_ID, 'rec_batch', 'recruiter'),
      }),
      { params: Promise.resolve({ presetId: created.preset_id }) },
    );
    expect(recArchiveCustom.status).toBe(200);
  });

  it('retains immutable copied weights on past match_configs and historical rankings after preset archive', async () => {
    const [jobId] = openJobIds(1);
    const createRes = await createPresetRoute(
      makeJsonRequest('http://localhost/api/match-presets', 'POST', {
        name: 'Preset Imutavel',
        slug: 'preset-imutavel',
        weights: WEIGHTS_A,
      }),
    );
    expect(createRes.status).toBe(201);
    const preset = (await createRes.json()) as { preset_id: string };

    const previewRes = await previewBatchRoute(
      makeJsonRequest(
        `http://localhost/api/match-presets/${preset.preset_id}/preview-batch`,
        'POST',
        { job_ids: [jobId] },
      ),
      { params: Promise.resolve({ presetId: preset.preset_id }) },
    );
    expect(previewRes.status).toBe(200);
    const preview = (await previewRes.json()) as { preview_hash: string };

    const applyRes = await applyBatchRoute(
      makeJsonRequest(
        `http://localhost/api/match-presets/${preset.preset_id}/apply-batch`,
        'POST',
        {
          job_ids: [jobId],
          confirmed: true,
          preview_hash: preview.preview_hash,
        },
      ),
      { params: Promise.resolve({ presetId: preset.preset_id }) },
    );
    expect(applyRes.status).toBe(200);

    // Archive preset (soft delete)
    const delRes = await archivePresetRoute(
      new NextRequest(`http://localhost/api/match-presets/${preset.preset_id}`, {
        method: 'DELETE',
        headers: makeAuthHeader(COMPANY_ID, 'rec_batch', 'recruiter'),
      }),
      { params: Promise.resolve({ presetId: preset.preset_id }) },
    );
    expect(delRes.status).toBe(200);

    // Verify historical match_configs & rankings still hold immutable copied weights
    const history = await listMatchConfigHistory(makeCtx(COMPANY_ID, 'rec_batch', 'recruiter'), jobId!);
    const appliedConfig = history.find((entry) => entry.preset_id === preset.preset_id);
    expect(appliedConfig).toBeDefined();
    expect(appliedConfig?.weights).toEqual(WEIGHTS_A);

    const storedRanking = ecosystemStore.matchRankings.find(
      (entry) => entry.company_id === COMPANY_ID && entry.job_id === jobId,
    );
    expect(storedRanking).toBeDefined();
    expect(storedRanking?.weights).toEqual(WEIGHTS_A);

    // Verify audit logs contain lifecycle events and zero candidate PII
    const logs = await listAuditLogs(makeCtx(COMPANY_ID, 'admin_01', 'admin'), { limit: 100 });
    const actions = logs.map((entry) => entry.action);
    expect(actions).toContain('match_preset.created');
    expect(actions).toContain('match_preset.batch_applied');
    expect(actions).toContain('match_preset.archived');

    const serializedLogs = JSON.stringify(logs);
    for (const talent of ecosystemStore.talents) {
      expect(serializedLogs).not.toContain(talent.display_name);
      if (talent.summary.length >= 12) {
        expect(serializedLogs).not.toContain(talent.summary);
      }
    }
  });

  it('rejects invalid apply-batch payloads with 422 (confirmation, bypass keys, preview_hash)', async () => {
    const jobIds = openJobIds(2);
    const createRes = await createPresetRoute(
      makeJsonRequest('http://localhost/api/match-presets', 'POST', {
        name: 'Preset Estrito',
        slug: 'preset-estrito',
        weights: WEIGHTS_A,
      }),
    );
    const preset = (await createRes.json()) as { preset_id: string };

    const previewRes = await previewBatchRoute(
      makeJsonRequest(
        `http://localhost/api/match-presets/${preset.preset_id}/preview-batch`,
        'POST',
        { job_ids: jobIds },
      ),
      { params: Promise.resolve({ presetId: preset.preset_id }) },
    );
    const preview = (await previewRes.json()) as { preview_hash: string };

    const badPayloads: Array<Record<string, unknown>> = [
      { job_ids: jobIds, confirmed: false, preview_hash: preview.preview_hash },
      { job_ids: jobIds, preview_hash: preview.preview_hash },
      { job_ids: jobIds, confirmed: 'true', preview_hash: preview.preview_hash },
      {
        job_ids: jobIds,
        confirmed: true,
        preview_hash: preview.preview_hash,
        force: true,
      },
      {
        job_ids: jobIds,
        confirmed: true,
        preview_hash: preview.preview_hash,
        skip_preview: true,
      },
      { job_ids: jobIds, confirmed: true },
      { job_ids: jobIds, confirmed: true, preview_hash: 'not-a-sha256' },
    ];

    for (const payload of badPayloads) {
      const res = await applyBatchRoute(
        makeJsonRequest(
          `http://localhost/api/match-presets/${preset.preset_id}/apply-batch`,
          'POST',
          payload,
        ),
        { params: Promise.resolve({ presetId: preset.preset_id }) },
      );
      expect(res.status).toBe(422);
    }

    expect(ecosystemStore.matchConfigHistory.size).toBe(0);
    expect(ecosystemStore.matchRankings.length).toBe(0);
    expect(ecosystemStore.matchBatchApplies.length).toBe(0);
  });

  it('rejects TOCTOU races and replay with 409 and zero mutations across all target jobs', async () => {
    const jobIds = openJobIds(2);
    expect(jobIds.length).toBe(2);
    const [job1, job2] = jobIds as [string, string];

    const createRes = await createPresetRoute(
      makeJsonRequest('http://localhost/api/match-presets', 'POST', {
        name: 'Preset TOCTOU',
        slug: 'preset-toctou',
        weights: WEIGHTS_A,
      }),
    );
    const preset = (await createRes.json()) as { preset_id: string };

    // 1. Preset weights/version changed between preview and apply → 409
    const preview1 = (await (
      await previewBatchRoute(
        makeJsonRequest(
          `http://localhost/api/match-presets/${preset.preset_id}/preview-batch`,
          'POST',
          { job_ids: jobIds },
        ),
        { params: Promise.resolve({ presetId: preset.preset_id }) },
      )
    ).json()) as { preview_hash: string };

    const updateRes = await updatePresetRoute(
      makeJsonRequest(
        `http://localhost/api/match-presets/${preset.preset_id}`,
        'PATCH',
        { weights: WEIGHTS_B, expected_version: 1 },
      ),
      { params: Promise.resolve({ presetId: preset.preset_id }) },
    );
    expect(updateRes.status).toBe(200);

    const stalePresetApply = await applyBatchRoute(
      makeJsonRequest(
        `http://localhost/api/match-presets/${preset.preset_id}/apply-batch`,
        'POST',
        { job_ids: jobIds, confirmed: true, preview_hash: preview1.preview_hash },
      ),
      { params: Promise.resolve({ presetId: preset.preset_id }) },
    );
    expect(stalePresetApply.status).toBe(409);
    expect(ecosystemStore.matchConfigHistory.size).toBe(0);
    expect(ecosystemStore.matchRankings.length).toBe(0);

    // 2. Modified job_ids list between preview and apply → 409
    const preview2 = (await (
      await previewBatchRoute(
        makeJsonRequest(
          `http://localhost/api/match-presets/${preset.preset_id}/preview-batch`,
          'POST',
          { job_ids: [job1] },
        ),
        { params: Promise.resolve({ presetId: preset.preset_id }) },
      )
    ).json()) as { preview_hash: string };

    const changedJobsApply = await applyBatchRoute(
      makeJsonRequest(
        `http://localhost/api/match-presets/${preset.preset_id}/apply-batch`,
        'POST',
        { job_ids: [job1, job2], confirmed: true, preview_hash: preview2.preview_hash },
      ),
      { params: Promise.resolve({ presetId: preset.preset_id }) },
    );
    expect(changedJobsApply.status).toBe(409);
    expect(ecosystemStore.matchConfigHistory.size).toBe(0);
    expect(ecosystemStore.matchRankings.length).toBe(0);

    // 3. One job's match_configs version changed between preview and apply → 409
    const preview3 = (await (
      await previewBatchRoute(
        makeJsonRequest(
          `http://localhost/api/match-presets/${preset.preset_id}/preview-batch`,
          'POST',
          { job_ids: jobIds },
        ),
        { params: Promise.resolve({ presetId: preset.preset_id }) },
      )
    ).json()) as { preview_hash: string };

    await saveMatchConfig(makeCtx(COMPANY_ID, 'rec_other', 'recruiter'), job2, {
      ...WEIGHTS_A,
      recalculate: false,
    });
    const job1BeforeCount =
      ecosystemStore.matchConfigHistory.get(`${COMPANY_ID}::${job1}`)?.length ?? 0;
    const job2BeforeCount =
      ecosystemStore.matchConfigHistory.get(`${COMPANY_ID}::${job2}`)?.length ?? 0;
    const rankingsBeforeCount = ecosystemStore.matchRankings.length;

    const staleJobConfigApply = await applyBatchRoute(
      makeJsonRequest(
        `http://localhost/api/match-presets/${preset.preset_id}/apply-batch`,
        'POST',
        { job_ids: jobIds, confirmed: true, preview_hash: preview3.preview_hash },
      ),
      { params: Promise.resolve({ presetId: preset.preset_id }) },
    );
    expect(staleJobConfigApply.status).toBe(409);
    expect(ecosystemStore.matchConfigHistory.get(`${COMPANY_ID}::${job1}`)?.length ?? 0).toBe(
      job1BeforeCount,
    );
    expect(ecosystemStore.matchConfigHistory.get(`${COMPANY_ID}::${job2}`)?.length ?? 0).toBe(
      job2BeforeCount,
    );
    expect(ecosystemStore.matchRankings.length).toBe(rankingsBeforeCount);

    // 4. Valid apply succeeds once; replay with same preview_hash returns 409
    const freshPreview = (await (
      await previewBatchRoute(
        makeJsonRequest(
          `http://localhost/api/match-presets/${preset.preset_id}/preview-batch`,
          'POST',
          { job_ids: jobIds },
        ),
        { params: Promise.resolve({ presetId: preset.preset_id }) },
      )
    ).json()) as { preview_hash: string };

    const validApply = await applyBatchRoute(
      makeJsonRequest(
        `http://localhost/api/match-presets/${preset.preset_id}/apply-batch`,
        'POST',
        { job_ids: jobIds, confirmed: true, preview_hash: freshPreview.preview_hash },
      ),
      { params: Promise.resolve({ presetId: preset.preset_id }) },
    );
    expect(validApply.status).toBe(200);
    const rankingsAfterApply = ecosystemStore.matchRankings.length;

    const replayApply = await applyBatchRoute(
      makeJsonRequest(
        `http://localhost/api/match-presets/${preset.preset_id}/apply-batch`,
        'POST',
        { job_ids: jobIds, confirmed: true, preview_hash: freshPreview.preview_hash },
      ),
      { params: Promise.resolve({ presetId: preset.preset_id }) },
    );
    expect(replayApply.status).toBe(409);
    expect(ecosystemStore.matchRankings.length).toBe(rankingsAfterApply);
  });

  it('CF-6: throws when NODE_ENV=production and DOCFLOW_AUDIT_STRICT=0 on audit write failure', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '0');
    vi.stubEnv('DOCFLOW_AUDIT_STRICT', '0');
    vi.spyOn(mongoModule, 'getMongoDb').mockRejectedValueOnce(new Error('mongo write failure'));

    await expect(
      recordAuditEvent(
        {
          ctx: makeCtx(COMPANY_ID, 'admin_01', 'admin'),
          action: 'match_preset.created',
          entity_type: 'match_preset',
          entity_id: 'PRESET_CF6',
          outcome: 'success',
          source: 'api',
          metadata: {},
        },
        { critical: true },
      ),
    ).rejects.toThrow('DOCFLOW_AUDIT_STRICT=0 is forbidden when NODE_ENV=production.');
  });
});
