import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestContext } from '@/lib/auth/context';
import { ecosystemStore } from '@/lib/ecosystemStore';
import {
  IntegrationConflictError,
  recordSyncItem,
  recordWebhookEvent,
  registerExternalIdentity,
} from '@/lib/integrations';
import { createJob, resetStubJobCompanies } from '@/lib/jobs';
import {
  listMatchConfigHistory,
  MatchConfigConflictError,
  saveMatchConfig,
} from '@/lib/matchConfigs';
import {
  createProcess,
  ProcessConflictError,
  updateProcessStage,
} from '@/lib/processes';
import { resetMemoryAuditLogs } from '@/lib/security/audit';
import { shortlistTalent, unshortlistTalent } from '@/lib/talents';

const ctx: RequestContext = {
  company_id: 'company_conc',
  recruiter_id: 'admin_conc',
  role: 'admin',
  auth_source: 'bearer_hmac',
};

const defaultCtx: RequestContext = {
  company_id: 'default',
  recruiter_id: 'MR.ROBOT',
  role: 'admin',
  auth_source: 'bearer_hmac',
};

const initialProcessesSnapshot = ecosystemStore.processes.map((item) => ({ ...item }));
const initialJobsSnapshot = ecosystemStore.jobs.map((item) => ({
  ...item,
  skills: [...item.skills],
}));
const initialTalentsSnapshot = ecosystemStore.talents.map((item) => ({
  ...item,
  skills: [...item.skills],
  domains: [...item.domains],
}));

describe('concurrency and idempotency controls', () => {
  beforeEach(() => {
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '1');
    ecosystemStore.integrations.splice(0);
    ecosystemStore.syncRuns.splice(0);
    ecosystemStore.syncItems.splice(0);
    ecosystemStore.externalIdentities.splice(0);
    ecosystemStore.webhookEvents.splice(0);
    ecosystemStore.matchConfigHistory.clear();
    ecosystemStore.processVersions.clear();
    ecosystemStore.shortlistNotes.clear();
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
    ecosystemStore.talents.splice(
      0,
      ecosystemStore.talents.length,
      ...initialTalentsSnapshot.map((item) => ({
        ...item,
        skills: [...item.skills],
        domains: [...item.domains],
      })),
    );
    resetStubJobCompanies();
    resetMemoryAuditLogs();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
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
    ecosystemStore.talents.splice(
      0,
      ecosystemStore.talents.length,
      ...initialTalentsSnapshot.map((item) => ({
        ...item,
        skills: [...item.skills],
        domains: [...item.domains],
      })),
    );
    resetStubJobCompanies();
  });

  it('allows at most one winner for parallel saveMatchConfig calls with the same expected_version', async () => {
    await createJob(
      {
        job_id: 'JOB_CONC_1',
        title: 'Vaga Concorrência',
        team: 'Core',
        seniority: 'senior',
      },
      ctx,
    );

    const payload = {
      technical_skills: 50,
      related_experience: 20,
      seniority: 10,
      location_availability: 10,
      job_context: 10,
      expected_version: 1,
    };

    const results = await Promise.allSettled([
      saveMatchConfig(ctx, 'JOB_CONC_1', payload),
      saveMatchConfig(ctx, 'JOB_CONC_1', { ...payload, technical_skills: 45, job_context: 15 }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toBeInstanceOf(MatchConfigConflictError);
    expect((rejected[0]!.reason as MatchConfigConflictError).statusCode).toBe(409);

    const history = await listMatchConfigHistory(ctx, 'JOB_CONC_1');
    expect(history).toHaveLength(2);
    expect(history[0]?.version).toBe(2);
    expect(history[0]?.is_active).toBe(true);
    expect(history[1]?.version).toBe(1);
    expect(history[1]?.source).toBe('baseline');
    expect(history[1]?.is_active).toBe(false);
  });

  it('allows at most one winner for parallel updateProcessStage calls with the same expected_version', async () => {
    const created = await createProcess(ctx, {
      talent_id: 'TAL_042',
      display_name: 'Camila R.',
      job_id: 'JOB_101',
      stage: 'aplicado',
    });

    const results = await Promise.allSettled([
      updateProcessStage(ctx, {
        process_id: created.process_id,
        stage: 'triagem',
        expected_version: 1,
      }),
      updateProcessStage(ctx, {
        process_id: created.process_id,
        stage: 'entrevista',
        expected_version: 1,
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toBeInstanceOf(ProcessConflictError);
    expect((rejected[0]!.reason as ProcessConflictError).statusCode).toBe(409);
  });

  it('rejects duplicate external identities registered in parallel', async () => {
    const input = {
      talent_id: 'TAL_042',
      integration_id: 'INT_CONC_1',
      source_type: 'rest' as const,
      external_id: 'EXT-USER-99',
    };

    const results = await Promise.allSettled([
      registerExternalIdentity(ctx, input),
      registerExternalIdentity(ctx, input),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toBeInstanceOf(IntegrationConflictError);
    expect((rejected[0]!.reason as IntegrationConflictError).statusCode).toBe(409);
  });

  it('rejects duplicate sync items recorded in parallel for the same run and external_id', async () => {
    const input = {
      run_id: 'RUN_CONC_1',
      integration_id: 'INT_CONC_1',
      external_id: 'REC-123',
      status: 'created' as const,
    };

    const results = await Promise.allSettled([
      recordSyncItem(ctx, input),
      recordSyncItem(ctx, input),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toBeInstanceOf(IntegrationConflictError);
    expect((rejected[0]!.reason as IntegrationConflictError).statusCode).toBe(409);
  });

  it('deduplicates parallel webhook events with the same integration and event_id', async () => {
    const input = {
      integration_id: 'INT_CONC_1',
      event_id: 'EVT-DUP-1',
      event_type: 'candidate.updated',
    };

    const results = await Promise.allSettled([
      recordWebhookEvent(ctx, input),
      recordWebhookEvent(ctx, input),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toBeInstanceOf(IntegrationConflictError);
    expect((rejected[0]!.reason as IntegrationConflictError).statusCode).toBe(409);
  });

  it('keeps talents.shortlisted and shortlist_notes consistent across parallel shortlist/unshortlist calls', async () => {
    await Promise.all([
      shortlistTalent('TAL_042', 'Aprovado na triagem', defaultCtx),
      unshortlistTalent('TAL_042', defaultCtx),
      shortlistTalent('TAL_042', 'Finalista', defaultCtx),
    ]);

    const talent = ecosystemStore.talents.find((item) => item.talent_id === 'TAL_042');
    const hasNote = ecosystemStore.shortlistNotes.has('TAL_042');
    expect(talent).toBeDefined();
    expect(Boolean(talent!.shortlisted)).toBe(hasNote);
  });
});
