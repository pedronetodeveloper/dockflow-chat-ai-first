import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { GET as listAuditLogsRoute } from '@/app/api/audit-logs/route';
import { GET as listIntegrations, POST as createIntegration } from '@/app/api/integrations/route';
import { POST as pauseIntegration } from '@/app/api/integrations/[integrationId]/pause/route';
import { GET as getSyncRunWithItems } from '@/app/api/integrations/[integrationId]/runs/[runId]/route';
import { GET as listIntegrationRuns } from '@/app/api/integrations/[integrationId]/runs/route';
import { POST as syncIntegration } from '@/app/api/integrations/[integrationId]/sync/route';
import { GET as getWeights, PUT as saveWeights } from '@/app/api/jobs/[jobId]/match-config/route';
import {
  GET as listProcesses,
  PATCH as updateProcess,
  POST as createProcess,
} from '@/app/api/processes/route';
import {
  getDefaultCompanyId,
  getDefaultRecruiterId,
  type RequestContext,
} from '@/lib/auth/context';
import { ecosystemStore } from '@/lib/ecosystemStore';
import { IntegrationValidationError, recordSyncItem } from '@/lib/integrations';
import { resetMemoryAuditLogs } from '@/lib/security/audit';

const initialProcessesSnapshot = ecosystemStore.processes.map((item) => ({ ...item }));

describe('ecosystem APIs', () => {
  beforeEach(() => {
    ecosystemStore.integrations.splice(0);
    ecosystemStore.syncRuns.splice(0);
    ecosystemStore.syncItems.splice(0);
    ecosystemStore.matchConfigHistory.clear();
    ecosystemStore.processVersions.clear();
    ecosystemStore.processes.splice(
      0,
      ecosystemStore.processes.length,
      ...initialProcessesSnapshot.map((item) => ({ ...item })),
    );
    resetMemoryAuditLogs();
  });

  afterEach(() => {
    ecosystemStore.processes.splice(
      0,
      ecosystemStore.processes.length,
      ...initialProcessesSnapshot.map((item) => ({ ...item })),
    );
  });

  it('creates, syncs, lists runs, and pauses a talent integration with audit coverage', async () => {
    const createResponse = await createIntegration(
      new NextRequest('http://localhost/api/integrations', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ display_name: 'Base CSV', source_type: 'csv' }),
      }),
    );
    expect(createResponse.status).toBe(201);
    const integration = (await createResponse.json()) as { integration_id: string };

    const syncResponse = await syncIntegration(
      new NextRequest(
        `http://localhost/api/integrations/${integration.integration_id}/sync`,
        { method: 'POST' },
      ),
      { params: Promise.resolve({ integrationId: integration.integration_id }) },
    );
    expect(syncResponse.status).toBe(200);
    const syncRun = (await syncResponse.json()) as {
      run_id: string;
      status: string;
      received: number;
      created: number;
      updated: number;
      errors: number;
    };
    expect(syncRun.run_id).toBeTruthy();
    expect(syncRun.status).toBe('completed');
    expect(syncRun.received).toBe(0);
    expect(syncRun.created).toBe(0);
    expect(syncRun.updated).toBe(0);
    expect(syncRun.errors).toBe(0);

    const listResponse = await listIntegrations(
      new NextRequest('http://localhost/api/integrations'),
    );
    expect(listResponse.status).toBe(200);
    const rows = (await listResponse.json()) as Array<{ imported: number }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.imported).toBe(0);

    const runsResponse = await listIntegrationRuns(
      new NextRequest(
        `http://localhost/api/integrations/${integration.integration_id}/runs`,
      ),
      { params: Promise.resolve({ integrationId: integration.integration_id }) },
    );
    expect(runsResponse.status).toBe(200);
    const runs = (await runsResponse.json()) as Array<{ run_id: string; status: string }>;
    expect(runs).toHaveLength(1);
    expect(runs[0]?.run_id).toBe(syncRun.run_id);
    expect(runs[0]?.status).toBe('completed');

    const pauseResponse = await pauseIntegration(
      new NextRequest(
        `http://localhost/api/integrations/${integration.integration_id}/pause`,
        { method: 'POST' },
      ),
      { params: Promise.resolve({ integrationId: integration.integration_id }) },
    );
    expect(pauseResponse.status).toBe(200);
    const paused = (await pauseResponse.json()) as { status: string };
    expect(paused.status).toBe('paused');

    const auditResponse = await listAuditLogsRoute(
      new NextRequest('http://localhost/api/audit-logs?action=integration.paused'),
    );
    expect(auditResponse.status).toBe(200);
    const auditEntries = (await auditResponse.json()) as Array<{
      action: string;
      entity_id: string | null;
      outcome: string;
    }>;
    expect(auditEntries.length).toBeGreaterThanOrEqual(1);
    expect(auditEntries[0]).toMatchObject({
      action: 'integration.paused',
      entity_id: integration.integration_id,
      outcome: 'success',
    });
  });

  it('rejects REST sync before creating runs, changing timestamps, or recording success', async () => {
    const createResponse = await createIntegration(
      new NextRequest('http://localhost/api/integrations', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ display_name: 'Base REST', source_type: 'rest' }),
      }),
    );
    expect(createResponse.status).toBe(201);
    const integration = (await createResponse.json()) as {
      integration_id: string;
      last_sync_at: string | null;
      next_sync_at: string | null;
    };

    const syncResponse = await syncIntegration(
      new NextRequest(
        `http://localhost/api/integrations/${integration.integration_id}/sync`,
        { method: 'POST' },
      ),
      { params: Promise.resolve({ integrationId: integration.integration_id }) },
    );
    expect(syncResponse.status).toBe(422);
    expect(await syncResponse.json()).toEqual({
      error: 'Sincronização real ainda não implementada para o tipo de origem.',
      code: 'validation_error',
    });

    const runsResponse = await listIntegrationRuns(
      new NextRequest(
        `http://localhost/api/integrations/${integration.integration_id}/runs`,
      ),
      { params: Promise.resolve({ integrationId: integration.integration_id }) },
    );
    expect(runsResponse.status).toBe(200);
    expect(await runsResponse.json()).toEqual([]);

    const listResponse = await listIntegrations(
      new NextRequest('http://localhost/api/integrations'),
    );
    expect(listResponse.status).toBe(200);
    const rows = (await listResponse.json()) as Array<{
      integration_id: string;
      last_sync_at: string | null;
      next_sync_at: string | null;
    }>;
    const listedIntegration = rows.find(
      (row) => row.integration_id === integration.integration_id,
    );
    expect(listedIntegration?.last_sync_at).toBeNull();
    expect(listedIntegration?.next_sync_at).toBeNull();

    const auditResponse = await listAuditLogsRoute(
      new NextRequest('http://localhost/api/audit-logs?action=integration.synced'),
    );
    expect(auditResponse.status).toBe(200);
    const auditEntries = (await auditResponse.json()) as Array<{
      action: string;
      entity_id: string | null;
      outcome: string;
    }>;
    expect(
      auditEntries.filter(
        (entry) =>
          entry.action === 'integration.synced' &&
          entry.entity_id === integration.integration_id &&
          entry.outcome === 'success',
      ),
    ).toEqual([]);
  });

  it('redacts legacy REST sync items and blocks CSV item writes against REST', async () => {
    const createResponse = await createIntegration(
      new NextRequest('http://localhost/api/integrations', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ display_name: 'Base REST Legada', source_type: 'rest' }),
      }),
    );
    expect(createResponse.status).toBe(201);
    const integration = (await createResponse.json()) as { integration_id: string };
    const companyId = getDefaultCompanyId();
    const runId = 'RUN_REST_LEGACY_001';
    const recordedAt = '2026-12-01T10:00:00Z';

    ecosystemStore.syncRuns.push({
      sync_run_id: runId,
      company_id: companyId,
      integration_id: integration.integration_id,
      status: 'completed',
      received: 1,
      created: 1,
      updated: 0,
      ignored: 0,
      duplicates: 0,
      errors: 0,
      pages: [],
      triggered_by: 'admin_test',
      started_at: recordedAt,
      finished_at: recordedAt,
    });
    ecosystemStore.syncItems.push({
      item_id: 'SITEM_REST_LEGACY_001',
      company_id: companyId,
      sync_run_id: runId,
      integration_id: integration.integration_id,
      source_record_id: 'RAW_REST_SOURCE_RECORD_ID',
      talent_id: 'TAL_042',
      page_number: null,
      safe_record_id: null,
      attempt: null,
      status: 'created',
      content_hash: 'a'.repeat(64),
      error_code: null,
      error_message: null,
      recorded_at: recordedAt,
    });

    const runResponse = await getSyncRunWithItems(
      new NextRequest(
        `http://localhost/api/integrations/${integration.integration_id}/runs/${runId}`,
      ),
      {
        params: Promise.resolve({ integrationId: integration.integration_id, runId }),
      },
    );
    expect(runResponse.status).toBe(200);
    const result = (await runResponse.json()) as {
      items: Array<Record<string, unknown>>;
    };
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      item_id: 'SITEM_REST_LEGACY_001',
      page_number: null,
      safe_record_id: null,
      attempt: null,
    });
    expect(result.items[0]).not.toHaveProperty('external_id');
    expect(result.items[0]).not.toHaveProperty('source_record_id');

    const adminContext: RequestContext = {
      company_id: companyId,
      recruiter_id: getDefaultRecruiterId(),
      role: 'admin',
      auth_source: 'memory_stub',
    };
    const itemCountBeforeWrite = ecosystemStore.syncItems.length;

    await expect(
      recordSyncItem(adminContext, {
        run_id: runId,
        integration_id: integration.integration_id,
        external_id: 'SAFE_REST_ITEM_ID',
        status: 'created',
      }),
    ).rejects.toBeInstanceOf(IntegrationValidationError);
    expect(ecosystemStore.syncItems).toHaveLength(itemCountBeforeWrite);
  });

  it('rejects match weights that do not sum to 100', async () => {
    const response = await saveWeights(
      new NextRequest('http://localhost/api/jobs/JOB_101/match-config', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          technical_skills: 40,
          related_experience: 20,
          seniority: 15,
          location_availability: 10,
          job_context: 10,
        }),
      }),
      { params: Promise.resolve({ jobId: 'JOB_101' }) },
    );
    expect(response.status).toBe(422);
  });

  it('rejects extra/protected keys and invalid weights, and bumps version on valid match config', async () => {
    for (const forbiddenBody of [
      '{"technical_skills":40,"related_experience":25,"seniority":15,"location_availability":10,"job_context":10,"gender":"female"}',
      '{"technical_skills":40,"related_experience":25,"seniority":15,"location_availability":10,"job_context":10,"age":30}',
      '{"technical_skills":40,"related_experience":25,"seniority":15,"location_availability":10,"job_context":10,"race":"parda"}',
      '{"technical_skills":40,"related_experience":25,"seniority":15,"location_availability":10,"job_context":10,"__proto__":{"polluted":true}}',
    ]) {
      const response = await saveWeights(
        new NextRequest('http://localhost/api/jobs/JOB_101/match-config', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: forbiddenBody,
        }),
        { params: Promise.resolve({ jobId: 'JOB_101' }) },
      );
      expect(response.status).toBe(422);
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    }

    for (const invalidBody of [
      {
        technical_skills: 40.5,
        related_experience: 24.5,
        seniority: 15,
        location_availability: 10,
        job_context: 10,
      },
      {
        technical_skills: -5,
        related_experience: 35,
        seniority: 30,
        location_availability: 20,
        job_context: 20,
      },
    ]) {
      const response = await saveWeights(
        new NextRequest('http://localhost/api/jobs/JOB_101/match-config', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(invalidBody),
        }),
        { params: Promise.resolve({ jobId: 'JOB_101' }) },
      );
      expect(response.status).toBe(422);
    }

    const firstSave = await saveWeights(
      new NextRequest('http://localhost/api/jobs/JOB_101/match-config', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          technical_skills: 45,
          related_experience: 25,
          seniority: 15,
          location_availability: 10,
          job_context: 5,
        }),
      }),
      { params: Promise.resolve({ jobId: 'JOB_101' }) },
    );
    expect(firstSave.status).toBe(200);
    const v2 = (await firstSave.json()) as { version: number; technical_skills: number };
    expect(v2.version).toBe(2);
    expect(v2.technical_skills).toBe(45);

    const activeResponse = await getWeights(
      new NextRequest('http://localhost/api/jobs/JOB_101/match-config'),
      { params: Promise.resolve({ jobId: 'JOB_101' }) },
    );
    expect(activeResponse.status).toBe(200);
    await expect(activeResponse.json()).resolves.toMatchObject({
      version: 2,
      technical_skills: 45,
    });
  });

  it('creates a process, moves stage with optimistic locking, and records audit logs', async () => {
    const createResponse = await createProcess(
      new NextRequest('http://localhost/api/processes', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          talent_id: 'TAL_042',
          display_name: 'Camila R.',
          job_id: 'JOB_101',
          stage: 'aplicado',
        }),
      }),
    );
    expect(createResponse.status).toBe(201);
    const created = (await createResponse.json()) as {
      process_id: string;
      stage: string;
      version: number;
    };
    expect(created.stage).toBe('aplicado');
    expect(created.version).toBe(1);

    const updateResponse = await updateProcess(
      new NextRequest('http://localhost/api/processes', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          process_id: created.process_id,
          stage: 'entrevista',
          expected_version: 1,
        }),
      }),
    );
    expect(updateResponse.status).toBe(200);
    const updated = (await updateResponse.json()) as { stage: string; version: number };
    expect(updated.stage).toBe('entrevista');
    expect(updated.version).toBe(2);

    const staleResponse = await updateProcess(
      new NextRequest('http://localhost/api/processes', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          process_id: created.process_id,
          stage: 'proposta',
          expected_version: 1,
        }),
      }),
    );
    expect(staleResponse.status).toBe(409);

    const listResponse = await listProcesses(
      new NextRequest('http://localhost/api/processes?job_id=JOB_101'),
    );
    expect(listResponse.status).toBe(200);
    const list = (await listResponse.json()) as Array<{ process_id: string; version: number }>;
    expect(list.find((item) => item.process_id === created.process_id)?.version).toBe(2);

    const auditResponse = await listAuditLogsRoute(
      new NextRequest(
        `http://localhost/api/audit-logs?entity_type=process&entity_id=${created.process_id}`,
      ),
    );
    expect(auditResponse.status).toBe(200);
    const auditEntries = (await auditResponse.json()) as Array<{ action: string }>;
    expect(auditEntries.map((entry) => entry.action)).toEqual(
      expect.arrayContaining(['process.created', 'process.stage_updated']),
    );
  });
});
