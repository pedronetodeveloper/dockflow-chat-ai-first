import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DELETE as deleteBatchRoute,
  GET as getBatchRoute,
} from '@/app/api/integrations/[integrationId]/imports/[batchId]/route';
import { POST as commitBatchRoute } from '@/app/api/integrations/[integrationId]/imports/[batchId]/commit/route';
import { PUT as mapBatchRoute } from '@/app/api/integrations/[integrationId]/imports/[batchId]/mapping/route';
import { GET as listBatchRowsRoute } from '@/app/api/integrations/[integrationId]/imports/[batchId]/rows/route';
import {
  GET as listBatchesRoute,
  POST as uploadBatchRoute,
} from '@/app/api/integrations/[integrationId]/imports/route';
import {
  GET as getIntegrationMappingRoute,
  PUT as putIntegrationMappingRoute,
} from '@/app/api/integrations/[integrationId]/mapping/route';
import { GET as getRunDetailRoute } from '@/app/api/integrations/[integrationId]/runs/[runId]/route';
import { signAuthToken, type RequestContext, type Role } from '@/lib/auth/context';
import { ecosystemStore } from '@/lib/ecosystemStore';
import { resetStubImportBatches } from '@/lib/imports/service';
import { createIntegration, resetStubIntegrationOwners } from '@/lib/integrations';
import { listAuditLogs, resetMemoryAuditLogs } from '@/lib/security/audit';
import { resetStubTalentCompanies } from '@/lib/talents';

const TEST_AUTH_SECRET = 'test-auth-secret-phase2-service-32b';

const initialTalentsSnapshot = ecosystemStore.talents.map((item) => ({
  ...item,
  skills: [...item.skills],
  domains: [...item.domains],
}));

function makeBearerHeaders(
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

function makeUploadRequest(
  integrationId: string,
  csvContent: string,
  headers: Record<string, string>,
): NextRequest {
  const form = new FormData();
  form.append('file', new File([csvContent], 'talentos.csv', { type: 'text/csv' }));
  return new NextRequest(`http://localhost/api/integrations/${integrationId}/imports`, {
    method: 'POST',
    headers,
    body: form,
  });
}

function makeJsonRequest(
  url: string,
  method: string,
  body: unknown,
  headers: Record<string, string>,
): NextRequest {
  return new NextRequest(url, {
    method,
    headers: {
      ...headers,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

const STANDARD_MAPPINGS = [
  { source_field: 'external_id', target_field: 'external_id', transform: 'text', required: true },
  { source_field: 'display_name', target_field: 'display_name', transform: 'text', required: true },
  { source_field: 'role', target_field: 'role', transform: 'text', required: true },
  { source_field: 'seniority', target_field: 'seniority', transform: 'seniority_enum', required: true },
  { source_field: 'skills', target_field: 'skills', transform: 'list', required: false },
  { source_field: 'summary', target_field: 'summary', transform: 'text', required: false },
  { source_field: 'location', target_field: 'location', transform: 'text', required: false },
];

describe('import service and API route handlers lifecycle', () => {
  let integrationId: string;
  let adminHeaders: Record<string, string>;
  let adminCtx: RequestContext;

  beforeEach(async () => {
    vi.stubEnv('DOCFLOW_MEMORY_STUB', 'true');
    vi.stubEnv('DOCFLOW_AUTH_SECRET', TEST_AUTH_SECRET);
    vi.stubEnv('DOCFLOW_ALLOW_DEV_AUTH', 'false');
    vi.stubEnv('DOCFLOW_TRUST_PROXY_HEADERS', 'false');

    resetStubImportBatches();
    resetStubIntegrationOwners();
    resetStubTalentCompanies();
    resetMemoryAuditLogs();

    ecosystemStore.integrations.length = 0;
    ecosystemStore.syncRuns.length = 0;
    ecosystemStore.syncItems.length = 0;
    ecosystemStore.fieldMappings.length = 0;
    ecosystemStore.externalIdentities.length = 0;
    ecosystemStore.talents.splice(
      0,
      ecosystemStore.talents.length,
      ...initialTalentsSnapshot.map((item) => ({
        ...item,
        skills: [...item.skills],
        domains: [...item.domains],
      })),
    );

    adminCtx = makeCtx('company_a', 'admin_a', 'admin');
    adminHeaders = makeBearerHeaders('company_a', 'admin_a', 'admin');
    const integration = await createIntegration(adminCtx, {
      display_name: 'ATS CSV Principal',
      source_type: 'csv',
    });
    integrationId = integration.integration_id;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('runs upload -> suggest -> map/preview (no writes) -> commit -> full reconciliation and audit', async () => {
    const talentsBefore = ecosystemStore.talents.length;
    const csv = [
      'external_id,display_name,role,seniority,skills,summary,location',
      'EXT_100,MR.ROBOT Souza,Backend Engineer,senior,"TypeScript, AWS",API Specialist,São Paulo',
      'EXT_101,Bruno Lima,Data Engineer,pleno,"Python; SQL",Pipelines de dados,Remoto BR',
    ].join('\n');

    // 1. Upload
    const uploadRes = await uploadBatchRoute(
      makeUploadRequest(integrationId, csv, adminHeaders),
      { params: Promise.resolve({ integrationId }) },
    );
    expect(uploadRes.status).toBe(201);
    expect(uploadRes.headers.get('cache-control')).toBe('private, no-store');
    const uploaded = (await uploadRes.json()) as {
      batch: { batch_id: string; status: string; expires_at: string | null };
      suggested_mappings: Array<{ source_field: string; target_field: string }>;
    };
    const batchId = uploaded.batch.batch_id;
    expect(uploaded.batch.status).toBe('uploaded');
    expect(uploaded.batch.expires_at).not.toBeNull();
    expect(uploaded.suggested_mappings.length).toBe(7);

    // 2. List & get batch
    const listRes = await listBatchesRoute(
      new NextRequest(`http://localhost/api/integrations/${integrationId}/imports`, {
        headers: adminHeaders,
      }),
      { params: Promise.resolve({ integrationId }) },
    );
    expect(listRes.status).toBe(200);
    const batchesList = (await listRes.json()) as Array<{ batch_id: string }>;
    expect(batchesList.some((b) => b.batch_id === batchId)).toBe(true);

    const getRes = await getBatchRoute(
      new NextRequest(`http://localhost/api/integrations/${integrationId}/imports/${batchId}`, {
        headers: adminHeaders,
      }),
      { params: Promise.resolve({ integrationId, batchId }) },
    );
    expect(getRes.status).toBe(200);

    // 3. Map & preview — MUST write zero talents before commit
    const mapRes = await mapBatchRoute(
      makeJsonRequest(
        `http://localhost/api/integrations/${integrationId}/imports/${batchId}/mapping`,
        'PUT',
        { mappings: STANDARD_MAPPINGS, persist_to_integration: true },
        adminHeaders,
      ),
      { params: Promise.resolve({ integrationId, batchId }) },
    );
    expect(mapRes.status).toBe(200);
    expect(mapRes.headers.get('cache-control')).toBe('private, no-store');
    const preview = (await mapRes.json()) as {
      status: string;
      preview_hash: string;
      summary: { total_rows: number; create: number };
    };
    expect(preview.status).toBe('previewed');
    expect(preview.summary.total_rows).toBe(2);
    expect(preview.summary.create).toBe(2);
    expect(ecosystemStore.talents.length).toBe(talentsBefore);

    // 4. Commit
    const commitRes = await commitBatchRoute(
      makeJsonRequest(
        `http://localhost/api/integrations/${integrationId}/imports/${batchId}/commit`,
        'POST',
        { confirmed: true, preview_hash: preview.preview_hash },
        adminHeaders,
      ),
      { params: Promise.resolve({ integrationId, batchId }) },
    );
    expect(commitRes.status).toBe(200);
    expect(commitRes.headers.get('cache-control')).toBe('private, no-store');
    const committed = (await commitRes.json()) as {
      batch_id: string;
      sync_run: {
        run_id: string;
        received: number;
        created: number;
        updated: number;
        ignored: number;
        duplicates: number;
        errors: number;
      };
    };

    expect(committed.batch_id).toBe(batchId);
    expect(ecosystemStore.talents.length).toBe(talentsBefore + 2);
    expect(ecosystemStore.externalIdentities).toHaveLength(2);
    expect(ecosystemStore.syncRuns).toHaveLength(1);
    expect(ecosystemStore.syncItems).toHaveLength(2);

    const integrationState = ecosystemStore.integrations.find(
      (i) => i.integration_id === integrationId,
    );
    expect(integrationState?.imported).toBe(2);
    expect(integrationState?.created).toBe(2);
    expect(integrationState?.updated).toBe(0);
    expect(integrationState?.errors).toBe(0);

    const batchState = ecosystemStore.importBatches.find((b) => b.batch_id === batchId);
    expect(batchState?.status).toBe('committed');
    expect(batchState?.expires_at).toBeNull();

    const audits = await listAuditLogs(adminCtx, { limit: 50 });
    expect(audits.some((entry) => entry.action.includes('import'))).toBe(true);
  });

  it('reconciles re-upload counts and preserves shortlisted and match_ats on updated talents', async () => {
    // First import: EXT_1 (will stay unchanged) and EXT_2 (will be modified)
    const firstCsv = [
      'external_id,display_name,role,seniority,skills,summary,location',
      'EXT_1,MR.ROBOT Unchanged,Backend Engineer,senior,"Node, AWS",Resumo inicial,São Paulo',
      'EXT_2,Beto Modified,Data Engineer,pleno,"Python, SQL",Resumo v1,Curitiba',
    ].join('\n');

    const firstUpload = await uploadBatchRoute(
      makeUploadRequest(integrationId, firstCsv, adminHeaders),
      { params: Promise.resolve({ integrationId }) },
    );
    const { batch: b1 } = (await firstUpload.json()) as { batch: { batch_id: string } };
    const firstMap = await mapBatchRoute(
      makeJsonRequest(
        `http://localhost/api/integrations/${integrationId}/imports/${b1.batch_id}/mapping`,
        'PUT',
        { mappings: STANDARD_MAPPINGS, persist_to_integration: true },
        adminHeaders,
      ),
      { params: Promise.resolve({ integrationId, batchId: b1.batch_id }) },
    );
    const firstPreview = (await firstMap.json()) as { preview_hash: string };
    await commitBatchRoute(
      makeJsonRequest(
        `http://localhost/api/integrations/${integrationId}/imports/${b1.batch_id}/commit`,
        'POST',
        { confirmed: true, preview_hash: firstPreview.preview_hash },
        adminHeaders,
      ),
      { params: Promise.resolve({ integrationId, batchId: b1.batch_id }) },
    );

    // Recruiter manually shortlists and sets match_ats on EXT_2's talent.
    const ext2Identity = ecosystemStore.externalIdentities.find(
      (id) => id.source_talent_id === 'EXT_2',
    );
    const ext2Talent = ecosystemStore.talents.find((t) => t.talent_id === ext2Identity?.talent_id);
    expect(ext2Talent).toBeDefined();
    ext2Talent!.shortlisted = true;
    ext2Talent!.match_ats = 96;

    // Second import: 1 unchanged, 1 modified, 1 new, 1 intra-file dup, 1 invalid, 1 PII row
    const secondCsv = [
      'external_id,display_name,role,seniority,skills,summary,location',
      'EXT_1,MR.ROBOT Unchanged,Backend Engineer,senior,"Node, AWS",Resumo inicial,São Paulo',
      'EXT_2,Beto Modified,Staff Data Engineer,staff,"Python, Spark",Resumo v2,Remoto',
      'EXT_3,Clara New,Frontend Engineer,senior,"React, TS",UI Systems,Rio de Janeiro',
      'EXT_3,Clara Dup,Frontend Engineer,senior,"React, TS",Duplicada no arquivo,Rio de Janeiro',
      'EXT_BAD,Invalid Sen,QA Engineer,unknown_level,Cypress,Senioridade invalida,BH',
      'EXT_PII,PII Row,DevOps,senior,Terraform,"Contato: vazou@exemplo.com.br",SP',
    ].join('\n');

    const secondUpload = await uploadBatchRoute(
      makeUploadRequest(integrationId, secondCsv, adminHeaders),
      { params: Promise.resolve({ integrationId }) },
    );
    const { batch: b2 } = (await secondUpload.json()) as { batch: { batch_id: string } };
    const secondMap = await mapBatchRoute(
      makeJsonRequest(
        `http://localhost/api/integrations/${integrationId}/imports/${b2.batch_id}/mapping`,
        'PUT',
        { mappings: STANDARD_MAPPINGS, persist_to_integration: false },
        adminHeaders,
      ),
      { params: Promise.resolve({ integrationId, batchId: b2.batch_id }) },
    );
    const secondPreview = (await secondMap.json()) as {
      preview_hash: string;
      summary: {
        total_rows: number;
        create: number;
        update: number;
        ignored: number;
        duplicate: number;
        invalid: number;
        pii_blocked: number;
      };
    };

    expect(secondPreview.summary).toEqual({
      total_rows: 6,
      create: 1,
      update: 1,
      ignored: 0,
      duplicate: 2,
      invalid: 1,
      pii_blocked: 1,
    });

    const filteredRowsRes = await listBatchRowsRoute(
      new NextRequest(
        `http://localhost/api/integrations/${integrationId}/imports/${b2.batch_id}/rows?action=pii_blocked`,
        { headers: adminHeaders },
      ),
      { params: Promise.resolve({ integrationId, batchId: b2.batch_id }) },
    );
    expect(filteredRowsRes.headers.get('cache-control')).toBe('private, no-store');
    const filteredRows = (await filteredRowsRes.json()) as {
      integration_id: string;
      batch_id: string;
      rows: Array<{
        action: string;
        external_id: string | null;
        matched_talent_id: string | null;
        content_hash: string | null;
        normalized: unknown | null;
      }>;
    };
    expect(filteredRows.integration_id).toBe(integrationId);
    expect(filteredRows.batch_id).toBe(b2.batch_id);
    expect(filteredRows.rows).toHaveLength(1);
    expect(filteredRows.rows[0]).toMatchObject({
      action: 'pii_blocked',
      external_id: null,
      matched_talent_id: null,
      content_hash: null,
      normalized: null,
    });

    const secondCommit = await commitBatchRoute(
      makeJsonRequest(
        `http://localhost/api/integrations/${integrationId}/imports/${b2.batch_id}/commit`,
        'POST',
        { confirmed: true, preview_hash: secondPreview.preview_hash },
        adminHeaders,
      ),
      { params: Promise.resolve({ integrationId, batchId: b2.batch_id }) },
    );
    expect(secondCommit.status).toBe(200);
    const result = (await secondCommit.json()) as {
      sync_run: {
        run_id: string;
        received: number;
        created: number;
        updated: number;
        ignored: number;
        duplicates: number;
        errors: number;
      };
    };

    const run = result.sync_run;
    expect(run.received).toBe(6);
    expect(run.created).toBe(1);
    expect(run.updated).toBe(1);
    expect(run.ignored).toBe(0);
    expect(run.duplicates).toBe(2);
    expect(run.errors).toBe(2);
    expect(run.received).toBe(run.created + run.updated + run.ignored + run.duplicates + run.errors);

    // Existing shortlisted & match_ats MUST be preserved on update.
    expect(ext2Talent?.role).toBe('Staff Data Engineer');
    expect(ext2Talent?.shortlisted).toBe(true);
    expect(ext2Talent?.match_ats).toBe(96);

    // Verify GET /runs/[runId] returns reconciled run and sanitized items.
    const runDetailRes = await getRunDetailRoute(
      new NextRequest(
        `http://localhost/api/integrations/${integrationId}/runs/${run.run_id}`,
        { headers: adminHeaders },
      ),
      { params: Promise.resolve({ integrationId, runId: run.run_id }) },
    );
    expect(runDetailRes.status).toBe(200);
    const runDetail = (await runDetailRes.json()) as {
      run: { run_id: string; received: number };
      items: Array<{ status: string }>;
    };
    expect(runDetail.run.run_id).toBe(run.run_id);
    expect(runDetail.items).toHaveLength(6);
    expect(JSON.stringify(runDetail)).not.toContain('vazou@exemplo.com.br');
  });

  it('prevents double-commit races so exactly one succeeds (200) and one fails (409)', async () => {
    const talentsBefore = ecosystemStore.talents.length;
    const csv = 'external_id,display_name,role,seniority\nEXT_RACE,Race User,Backend,senior\n';
    const uploadRes = await uploadBatchRoute(
      makeUploadRequest(integrationId, csv, adminHeaders),
      { params: Promise.resolve({ integrationId }) },
    );
    const { batch } = (await uploadRes.json()) as { batch: { batch_id: string } };
    const mapRes = await mapBatchRoute(
      makeJsonRequest(
        `http://localhost/api/integrations/${integrationId}/imports/${batch.batch_id}/mapping`,
        'PUT',
        { mappings: STANDARD_MAPPINGS.slice(0, 4) },
        adminHeaders,
      ),
      { params: Promise.resolve({ integrationId, batchId: batch.batch_id }) },
    );
    const preview = (await mapRes.json()) as { preview_hash: string };

    const doCommit = () =>
      commitBatchRoute(
        makeJsonRequest(
          `http://localhost/api/integrations/${integrationId}/imports/${batch.batch_id}/commit`,
          'POST',
          { confirmed: true, preview_hash: preview.preview_hash },
          adminHeaders,
        ),
        { params: Promise.resolve({ integrationId, batchId: batch.batch_id }) },
      );

    const outcomes = await Promise.allSettled([doCommit(), doCommit()]);
    const statuses = outcomes.map((o) => {
      expect(o.status).toBe('fulfilled');
      return (o as PromiseFulfilledResult<Response>).value.status;
    });
    statuses.sort();
    expect(statuses).toEqual([200, 409]);

    expect(ecosystemStore.talents.length).toBe(talentsBefore + 1);
    const integrationState = ecosystemStore.integrations.find(
      (i) => i.integration_id === integrationId,
    );
    expect(integrationState?.created).toBe(1);
    expect(ecosystemStore.syncRuns).toHaveLength(1);
  });

  it('cancels a draft batch, deletes staged rows, and blocks subsequent commit (409)', async () => {
    const csv = 'external_id,display_name,role,seniority\nEXT_CANCEL,Cancel Me,QA,pleno\n';
    const uploadRes = await uploadBatchRoute(
      makeUploadRequest(integrationId, csv, adminHeaders),
      { params: Promise.resolve({ integrationId }) },
    );
    const { batch } = (await uploadRes.json()) as { batch: { batch_id: string } };
    const mapRes = await mapBatchRoute(
      makeJsonRequest(
        `http://localhost/api/integrations/${integrationId}/imports/${batch.batch_id}/mapping`,
        'PUT',
        { mappings: STANDARD_MAPPINGS.slice(0, 4) },
        adminHeaders,
      ),
      { params: Promise.resolve({ integrationId, batchId: batch.batch_id }) },
    );
    const preview = (await mapRes.json()) as { preview_hash: string };

    const deleteRes = await deleteBatchRoute(
      new NextRequest(
        `http://localhost/api/integrations/${integrationId}/imports/${batch.batch_id}`,
        { method: 'DELETE', headers: adminHeaders },
      ),
      { params: Promise.resolve({ integrationId, batchId: batch.batch_id }) },
    );
    expect(deleteRes.status).toBe(200);
    const cancelled = (await deleteRes.json()) as { status: string };
    expect(cancelled.status).toBe('cancelled');
    expect(ecosystemStore.importBatchRows.filter((r) => r.batch_id === batch.batch_id)).toHaveLength(0);

    const commitAfterCancel = await commitBatchRoute(
      makeJsonRequest(
        `http://localhost/api/integrations/${integrationId}/imports/${batch.batch_id}/commit`,
        'POST',
        { confirmed: true, preview_hash: preview.preview_hash },
        adminHeaders,
      ),
      { params: Promise.resolve({ integrationId, batchId: batch.batch_id }) },
    );
    expect(commitAfterCancel.status).toBe(409);
  });

  it('rejects mapping and commit on an expired batch (409)', async () => {
    const csv = 'external_id,display_name,role,seniority\nEXT_EXP,Old User,QA,junior\n';
    const uploadRes = await uploadBatchRoute(
      makeUploadRequest(integrationId, csv, adminHeaders),
      { params: Promise.resolve({ integrationId }) },
    );
    const { batch } = (await uploadRes.json()) as { batch: { batch_id: string } };
    const mapRes = await mapBatchRoute(
      makeJsonRequest(
        `http://localhost/api/integrations/${integrationId}/imports/${batch.batch_id}/mapping`,
        'PUT',
        { mappings: STANDARD_MAPPINGS.slice(0, 4) },
        adminHeaders,
      ),
      { params: Promise.resolve({ integrationId, batchId: batch.batch_id }) },
    );
    const preview = (await mapRes.json()) as { preview_hash: string };

    // Expire the staged batch in the stub store.
    const storedBatch = ecosystemStore.importBatches.find((b) => b.batch_id === batch.batch_id);
    expect(storedBatch).toBeDefined();
    storedBatch!.expires_at = new Date(Date.now() - 60_000);

    const mapExpired = await mapBatchRoute(
      makeJsonRequest(
        `http://localhost/api/integrations/${integrationId}/imports/${batch.batch_id}/mapping`,
        'PUT',
        { mappings: STANDARD_MAPPINGS.slice(0, 4) },
        adminHeaders,
      ),
      { params: Promise.resolve({ integrationId, batchId: batch.batch_id }) },
    );
    expect(mapExpired.status).toBe(409);

    const commitExpired = await commitBatchRoute(
      makeJsonRequest(
        `http://localhost/api/integrations/${integrationId}/imports/${batch.batch_id}/commit`,
        'POST',
        { confirmed: true, preview_hash: preview.preview_hash },
        adminHeaders,
      ),
      { params: Promise.resolve({ integrationId, batchId: batch.batch_id }) },
    );
    expect(commitExpired.status).toBe(409);
  });

  it('persists and restores companion GET/PUT /api/integrations/[integrationId]/mapping', async () => {
    const putRes = await putIntegrationMappingRoute(
      makeJsonRequest(
        `http://localhost/api/integrations/${integrationId}/mapping`,
        'PUT',
        { mappings: STANDARD_MAPPINGS.slice(0, 4) },
        adminHeaders,
      ),
      { params: Promise.resolve({ integrationId }) },
    );
    expect(putRes.status).toBe(200);
    const saved = (await putRes.json()) as {
      integration_id: string;
      mappings: Array<{ source_field: string; target_field: string }>;
    };
    expect(saved.integration_id).toBe(integrationId);
    expect(saved.mappings).toHaveLength(4);

    const getRes = await getIntegrationMappingRoute(
      new NextRequest(`http://localhost/api/integrations/${integrationId}/mapping`, {
        headers: adminHeaders,
      }),
      { params: Promise.resolve({ integrationId }) },
    );
    expect(getRes.status).toBe(200);
    const restored = (await getRes.json()) as {
      integration_id: string;
      mappings: Array<{ source_field: string; target_field: string }>;
    };
    expect(restored.mappings).toEqual(saved.mappings);
  });

  it('blanks HTML-split PII from raw_sanitized during upload staging', async () => {
    const csv = [
      'external_id,display_name,role,seniority,summary',
      'EXT_HTML_PII,Teste PII,Backend,senior,"Doc: 123.<span>456</span>.789-00"',
    ].join('\n');

    const uploadRes = await uploadBatchRoute(
      makeUploadRequest(integrationId, csv, adminHeaders),
      { params: Promise.resolve({ integrationId }) },
    );
    expect(uploadRes.status).toBe(201);
    const { batch } = (await uploadRes.json()) as { batch: { batch_id: string } };

    const stagedRow = ecosystemStore.importBatchRows.find(
      (r) => r.batch_id === batch.batch_id && r.row_number === 1,
    ) as
      | { raw_sanitized: Record<string, string>; pii_flags: Record<string, string[]> }
      | undefined;
    expect(stagedRow).toBeDefined();
    expect(stagedRow?.raw_sanitized.summary).toBe('');
    expect(stagedRow?.pii_flags.summary).toContain('cpf');
  });
});
