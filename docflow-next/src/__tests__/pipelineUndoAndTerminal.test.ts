import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as movementsRoute from '@/app/api/processes/[processId]/movements/route';
import { POST as undoRoute } from '@/app/api/processes/[processId]/undo/route';
import {
  PATCH as patchProcessesRoute,
  POST as postProcessesRoute,
} from '@/app/api/processes/route';
import {
  getDefaultCompanyId,
  signAuthToken,
  type RequestContext,
  type Role,
} from '@/lib/auth/context';
import { ecosystemStore } from '@/lib/ecosystemStore';
import { resetStubJobCompanies } from '@/lib/jobs';
import {
  getProcessById,
  listProcessMovements,
  resetStubPipelineStores,
} from '@/lib/processes';
import { listAuditLogs, resetMemoryAuditLogs } from '@/lib/security/audit';
import { resetStubTalentCompanies } from '@/lib/talents';

const TEST_AUTH_SECRET = 'test-auth-secret-phase4-undo-ok';
const COMPANY_A = getDefaultCompanyId();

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
  ecosystemStore.processes.splice(
    0,
    ecosystemStore.processes.length,
    ...initialProcessesSnapshot.map((item) => ({ ...item })),
  );
  ecosystemStore.processVersions.clear();
  resetStubPipelineStores();
  resetMemoryAuditLogs();
  resetStubJobCompanies();
  resetStubTalentCompanies();
}

describe('pipeline terminal guards (B1) and immutable undo (B4)', () => {
  beforeEach(() => {
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '1');
    vi.stubEnv('DOCFLOW_AUTH_SECRET', TEST_AUTH_SECRET);
    resetStores();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    resetStores();
  });

  it('requires confirmed: true for PATCH to contratado or recusado without mutating state or movements (B1)', async () => {
    const recruiterHeaders = makeAuthHeader(COMPANY_A, 'MR.ROBOT', 'recruiter');
    const adminCtx = makeCtx(COMPANY_A, 'admin_a', 'admin');

    for (const targetStage of ['contratado', 'recusado'] as const) {
      const res = await patchProcessesRoute(
        makeJsonReq(
          'http://localhost/api/processes',
          'PATCH',
          { process_id: 'PROC_001', stage: targetStage, expected_version: 1 },
          recruiterHeaders,
        ),
      );
      expect(res.status).toBe(422);
      const body = (await res.json()) as { code: string };
      expect(body.code).toBe('confirmation_required');

      const proc = await getProcessById(adminCtx, 'PROC_001');
      expect(proc.stage).toBe('triagem');
      expect(proc.version).toBe(1);
      expect(await listProcessMovements(adminCtx, 'PROC_001')).toHaveLength(0);
    }
  });

  it('requires confirmed: true for POST creating process directly in contratado or recusado', async () => {
    const recruiterHeaders = makeAuthHeader(COMPANY_A, 'MR.ROBOT', 'recruiter');

    for (const stage of ['contratado', 'recusado'] as const) {
      const res = await postProcessesRoute(
        makeJsonReq(
          'http://localhost/api/processes',
          'POST',
          {
            talent_id: 'TAL_001',
            display_name: 'Novo Candidato',
            job_id: 'JOB_101',
            stage,
          },
          recruiterHeaders,
        ),
      );
      expect(res.status).toBe(422);
      const body = (await res.json()) as { code: string };
      expect(body.code).toBe('confirmation_required');
    }
  });

  it('blocks recruiter from reopening terminal stage (403) and lets admin reopen with confirmed + sanitized reason + critical audit without raw reason', async () => {
    const recruiterHeaders = makeAuthHeader(COMPANY_A, 'MR.ROBOT', 'recruiter');
    const recruiterCtx = makeCtx(COMPANY_A, 'MR.ROBOT', 'recruiter');
    const adminHeaders = makeAuthHeader(COMPANY_A, 'admin_a', 'admin');
    const adminCtx = makeCtx(COMPANY_A, 'admin_a', 'admin');

    // Close PROC_001 as contratado
    const closeRes = await patchProcessesRoute(
      makeJsonReq(
        'http://localhost/api/processes',
        'PATCH',
        {
          process_id: 'PROC_001',
          stage: 'contratado',
          confirmed: true,
          reason: 'Aprovado pela banca técnica',
          expected_version: 1,
        },
        recruiterHeaders,
      ),
    );
    expect(closeRes.status).toBe(200);
    const closed = (await closeRes.json()) as {
      stage: string;
      version: number;
      closed_at: string | null;
      stage_entered_at: string;
    };
    expect(closed.stage).toBe('contratado');
    expect(closed.version).toBe(2);
    expect(closed.closed_at).not.toBeNull();

    // Recruiter cannot reopen
    const reopenDenied = await patchProcessesRoute(
      makeJsonReq(
        'http://localhost/api/processes',
        'PATCH',
        {
          process_id: 'PROC_001',
          stage: 'proposta',
          confirmed: true,
          expected_version: 2,
        },
        recruiterHeaders,
      ),
    );
    expect(reopenDenied.status).toBe(403);
    const deniedBody = (await reopenDenied.json()) as {
      error: { code: string; message: string };
    };
    expect(deniedBody).toEqual({
      error: {
        code: 'forbidden',
        message: 'Apenas administradores podem reabrir um processo encerrado.',
      },
    });
    const stillClosed = await getProcessById(recruiterCtx, 'PROC_001');
    expect(stillClosed.stage).toBe('contratado');
    expect(stillClosed.version).toBe(2);

    // Admin reopens with confirmed + reason + expected_version
    const reopenReason = 'Reabertura autorizada por ajuste de escopo interno <b>urgente</b>';
    const reopenRes = await patchProcessesRoute(
      makeJsonReq(
        'http://localhost/api/processes',
        'PATCH',
        {
          process_id: 'PROC_001',
          stage: 'proposta',
          confirmed: true,
          reason: reopenReason,
          expected_version: 2,
        },
        adminHeaders,
      ),
    );
    expect(reopenRes.status).toBe(200);
    const reopened = (await reopenRes.json()) as {
      stage: string;
      version: number;
      closed_at: string | null;
      closed_reason: string | null;
      stage_entered_at: string;
    };
    expect(reopened.stage).toBe('proposta');
    expect(reopened.version).toBe(3);
    expect(reopened.closed_at).toBeNull();
    expect(reopened.closed_reason).toBeNull();
    expect(Date.parse(reopened.stage_entered_at)).toBeGreaterThanOrEqual(
      Date.parse(closed.stage_entered_at),
    );

    const movements = await listProcessMovements(adminCtx, 'PROC_001');
    expect(movements).toHaveLength(2);
    expect(movements[0]?.reason).not.toContain('<b>');

    const audits = await listAuditLogs(adminCtx, {
      entity_type: 'process',
      entity_id: 'PROC_001',
      action: 'process.stage_updated',
    });
    expect(audits.length).toBeGreaterThanOrEqual(2);
    const reopenAudit = audits[0]!;
    expect(reopenAudit.metadata.is_reopen).toBe(true);
    expect(reopenAudit.metadata.has_reason).toBe(true);
    expect(JSON.stringify(reopenAudit.metadata)).not.toContain('ajuste de escopo');
    expect(JSON.stringify(reopenAudit.metadata)).not.toContain('Aprovado pela banca');
  });

  it('treats same-stage PATCH as no-op without bumping version or appending movement', async () => {
    const recruiterHeaders = makeAuthHeader(COMPANY_A, 'MR.ROBOT', 'recruiter');
    const adminCtx = makeCtx(COMPANY_A, 'admin_a', 'admin');

    const res = await patchProcessesRoute(
      makeJsonReq(
        'http://localhost/api/processes',
        'PATCH',
        { process_id: 'PROC_001', stage: 'triagem', expected_version: 1 },
        recruiterHeaders,
      ),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { stage: string; version: number };
    expect(body.stage).toBe('triagem');
    expect(body.version).toBe(1);
    expect(await listProcessMovements(adminCtx, 'PROC_001')).toHaveLength(0);
  });

  it('undoes latest non-terminal move, restores from_stage and from_stage_entered_at, and appends is_undo movement without deleting history (B4)', async () => {
    const recruiterHeaders = makeAuthHeader(COMPANY_A, 'MR.ROBOT', 'recruiter');
    const adminCtx = makeCtx(COMPANY_A, 'admin_a', 'admin');

    const originalEnteredAt = '2026-06-01T10:00:00.000Z';
    ecosystemStore.processVersions.set('PROC_001', {
      company_id: COMPANY_A,
      version: 1,
      updated_at: originalEnteredAt,
      owner_recruiter_id: 'MR.ROBOT',
      created_at: originalEnteredAt,
      stage_entered_at: originalEnteredAt,
      last_activity_at: originalEnteredAt,
      last_candidate_response_at: null,
      next_action: null,
      closed_at: null,
      closed_reason: null,
      previous_stage: null,
    });

    // Move triagem -> entrevista
    const moveRes = await patchProcessesRoute(
      makeJsonReq(
        'http://localhost/api/processes',
        'PATCH',
        { process_id: 'PROC_001', stage: 'entrevista', expected_version: 1 },
        recruiterHeaders,
      ),
    );
    expect(moveRes.status).toBe(200);
    const moved = (await moveRes.json()) as { version: number; stage: string };
    expect(moved.stage).toBe('entrevista');
    expect(moved.version).toBe(2);

    const beforeUndoMovements = await listProcessMovements(adminCtx, 'PROC_001');
    expect(beforeUndoMovements).toHaveLength(1);
    const originalMovementId = beforeUndoMovements[0]!.movement_id;

    // Undo move
    const undoRes = await undoRoute(
      makeJsonReq(
        'http://localhost/api/processes/PROC_001/undo',
        'POST',
        { expected_version: 2 },
        recruiterHeaders,
      ),
      { params: Promise.resolve({ processId: 'PROC_001' }) },
    );
    expect(undoRes.status).toBe(200);
    const undoBody = (await undoRes.json()) as {
      process: { stage: string; version: number; stage_entered_at: string };
      movement: {
        is_undo: boolean;
        undone_movement_id: string | null;
        from_stage: string | null;
        to_stage: string;
        process_version_after: number;
      };
    };
    expect(undoBody.process.stage).toBe('triagem');
    expect(undoBody.process.version).toBe(3);
    expect(undoBody.process.stage_entered_at).toBe(originalEnteredAt);
    expect(undoBody.movement.is_undo).toBe(true);
    expect(undoBody.movement.undone_movement_id).toBe(originalMovementId);
    expect(undoBody.movement.from_stage).toBe('entrevista');
    expect(undoBody.movement.to_stage).toBe('triagem');
    expect(undoBody.movement.process_version_after).toBe(3);

    // Prior movement history is preserved (append-only)
    const afterUndoMovements = await listProcessMovements(adminCtx, 'PROC_001');
    expect(afterUndoMovements).toHaveLength(2);
    expect(afterUndoMovements.map((m) => m.movement_id)).toContain(originalMovementId);
  });

  it('handles parallel /undo race so exactly one succeeds (200), one fails (409), and one undo movement is inserted', async () => {
    const recruiterHeaders = makeAuthHeader(COMPANY_A, 'MR.ROBOT', 'recruiter');
    const adminCtx = makeCtx(COMPANY_A, 'admin_a', 'admin');

    const moveRes = await patchProcessesRoute(
      makeJsonReq(
        'http://localhost/api/processes',
        'PATCH',
        { process_id: 'PROC_001', stage: 'entrevista', expected_version: 1 },
        recruiterHeaders,
      ),
    );
    expect(moveRes.status).toBe(200);

    const results = await Promise.allSettled([
      undoRoute(
        makeJsonReq(
          'http://localhost/api/processes/PROC_001/undo',
          'POST',
          { expected_version: 2 },
          recruiterHeaders,
        ),
        { params: Promise.resolve({ processId: 'PROC_001' }) },
      ),
      undoRoute(
        makeJsonReq(
          'http://localhost/api/processes/PROC_001/undo',
          'POST',
          { expected_version: 2 },
          recruiterHeaders,
        ),
        { params: Promise.resolve({ processId: 'PROC_001' }) },
      ),
    ]);

    const statuses = results.map((r) => (r.status === 'fulfilled' ? r.value.status : -1)).sort();
    expect(statuses).toEqual([200, 409]);

    const movements = await listProcessMovements(adminCtx, 'PROC_001');
    expect(movements.filter((m) => m.is_undo)).toHaveLength(1);
    expect(movements).toHaveLength(2);
  });

  it('rejects /undo on terminal moves (409), already-undone movement (409), and stale expected_version (409)', async () => {
    const recruiterHeaders = makeAuthHeader(COMPANY_A, 'MR.ROBOT', 'recruiter');

    // Terminal move on PROC_001
    const closeRes = await patchProcessesRoute(
      makeJsonReq(
        'http://localhost/api/processes',
        'PATCH',
        {
          process_id: 'PROC_001',
          stage: 'recusado',
          confirmed: true,
          expected_version: 1,
        },
        recruiterHeaders,
      ),
    );
    expect(closeRes.status).toBe(200);

    const terminalUndoRes = await undoRoute(
      makeJsonReq(
        'http://localhost/api/processes/PROC_001/undo',
        'POST',
        { expected_version: 2 },
        recruiterHeaders,
      ),
      { params: Promise.resolve({ processId: 'PROC_001' }) },
    );
    expect(terminalUndoRes.status).toBe(409);

    // Non-terminal move on PROC_002, stale version check, undo once, then already_undone
    const moveRes = await patchProcessesRoute(
      makeJsonReq(
        'http://localhost/api/processes',
        'PATCH',
        { process_id: 'PROC_002', stage: 'avaliacao', expected_version: 1 },
        recruiterHeaders,
      ),
    );
    expect(moveRes.status).toBe(200);

    const staleUndoRes = await undoRoute(
      makeJsonReq(
        'http://localhost/api/processes/PROC_002/undo',
        'POST',
        { expected_version: 1 },
        recruiterHeaders,
      ),
      { params: Promise.resolve({ processId: 'PROC_002' }) },
    );
    expect(staleUndoRes.status).toBe(409);

    const firstUndoRes = await undoRoute(
      makeJsonReq(
        'http://localhost/api/processes/PROC_002/undo',
        'POST',
        { expected_version: 2 },
        recruiterHeaders,
      ),
      { params: Promise.resolve({ processId: 'PROC_002' }) },
    );
    expect(firstUndoRes.status).toBe(200);

    const secondUndoRes = await undoRoute(
      makeJsonReq(
        'http://localhost/api/processes/PROC_002/undo',
        'POST',
        { expected_version: 3 },
        recruiterHeaders,
      ),
      { params: Promise.resolve({ processId: 'PROC_002' }) },
    );
    expect(secondUndoRes.status).toBe(409);
  });

  it('exports ONLY GET from movements/route.ts (no PATCH or DELETE)', () => {
    expect(typeof movementsRoute.GET).toBe('function');
    expect('PATCH' in movementsRoute).toBe(false);
    expect('DELETE' in movementsRoute).toBe(false);
    expect('POST' in movementsRoute).toBe(false);
    expect('PUT' in movementsRoute).toBe(false);
  });
});
