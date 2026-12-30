import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import { PATCH as patchNotificationRoute } from '@/app/api/notifications/[notificationId]/route';
import { GET as listNotificationsRoute } from '@/app/api/notifications/route';
import { POST as scanNotificationsRoute } from '@/app/api/notifications/scan/route';
import { PATCH as patchInterviewRoute } from '@/app/api/processes/[processId]/interviews/[interviewId]/route';
import {
  GET as listInterviewsRoute,
  POST as createInterviewRoute,
} from '@/app/api/processes/[processId]/interviews/route';
import { GET as listMovementsRoute } from '@/app/api/processes/[processId]/movements/route';
import {
  DELETE as archiveNoteRoute,
  PATCH as patchNoteRoute,
} from '@/app/api/processes/[processId]/notes/[noteId]/route';
import {
  GET as listNotesRoute,
  POST as createNoteRoute,
} from '@/app/api/processes/[processId]/notes/route';
import {
  GET as getProcessRoute,
  PATCH as patchProcessRoute,
} from '@/app/api/processes/[processId]/route';
import { PATCH as patchTaskRoute } from '@/app/api/processes/[processId]/tasks/[taskId]/route';
import {
  GET as listTasksRoute,
  POST as createTaskRoute,
} from '@/app/api/processes/[processId]/tasks/route';
import { POST as undoRoute } from '@/app/api/processes/[processId]/undo/route';
import {
  GET as listProcessesRoute,
  PATCH as patchProcessesRoute,
  POST as postProcessesRoute,
} from '@/app/api/processes/route';
import { GET as getSlaSummaryRoute } from '@/app/api/processes/sla-summary/route';
import {
  getDefaultCompanyId,
  signAuthToken,
  type RequestContext,
  type Role,
} from '@/lib/auth/context';
import { ecosystemStore } from '@/lib/ecosystemStore';
import { createJob, resetStubJobCompanies } from '@/lib/jobs';
import {
  ProcessConflictError,
  resetStubPipelineStores,
  updateProcessStage,
} from '@/lib/processes';
import { listAuditLogs, resetMemoryAuditLogs } from '@/lib/security/audit';
import { createTalent, resetStubTalentCompanies } from '@/lib/talents';

const TEST_AUTH_SECRET = 'test-auth-secret-phase4-api-ok';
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
  ecosystemStore.processVersions.clear();
  resetStubPipelineStores();
  resetMemoryAuditLogs();
  resetStubJobCompanies();
  resetStubTalentCompanies();
}

describe('pipeline service and API routes', () => {
  beforeEach(() => {
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '1');
    vi.stubEnv('DOCFLOW_AUTH_SECRET', TEST_AUTH_SECRET);
    resetStores();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    resetStores();
  });

  it('supports process filters, detail PATCH without resetting stage_entered_at, and SLA summary', async () => {
    const recruiterHeaders = makeAuthHeader(COMPANY_A, 'MR.ROBOT', 'recruiter');
    const oldTs = new Date(Date.now() - 150 * 3_600_000).toISOString();

    ecosystemStore.processVersions.set('PROC_001', {
      company_id: COMPANY_A,
      version: 1,
      updated_at: oldTs,
      owner_recruiter_id: 'MR.ROBOT',
      created_at: oldTs,
      stage_entered_at: oldTs,
      last_activity_at: oldTs,
      last_candidate_response_at: null,
      next_action: null,
      closed_at: null,
      closed_reason: null,
      previous_stage: null,
    });

    const filteredRes = await listProcessesRoute(
      new NextRequest(
        'http://localhost/api/processes?job_id=JOB_101&stage=triagem&owner_recruiter_id=MR.ROBOT&sla_status=breached&unresponsive=1',
        { headers: recruiterHeaders },
      ),
    );
    expect(filteredRes.status).toBe(200);
    const filtered = (await filteredRes.json()) as Array<{ process_id: string }>;
    expect(filtered.map((p) => p.process_id)).toEqual(['PROC_001']);

    const responseTs = new Date(Date.now() - 2 * 3_600_000).toISOString();
    const patchRes = await patchProcessRoute(
      makeJsonReq(
        'http://localhost/api/processes/PROC_001',
        'PATCH',
        {
          next_action: {
            type: 'call',
            title: 'Ligar para confirmar disponibilidade',
            due_at: new Date(Date.now() + 24 * 3_600_000).toISOString(),
            assignee_id: 'MR.ROBOT',
          },
          last_candidate_response_at: responseTs,
          expected_version: 1,
        },
        recruiterHeaders,
      ),
      { params: Promise.resolve({ processId: 'PROC_001' }) },
    );
    expect(patchRes.status).toBe(200);
    const updated = (await patchRes.json()) as {
      stage_entered_at: string;
      last_candidate_response_at: string | null;
      next_action: { title: string } | null;
      sla: { is_unresponsive: boolean };
    };
    expect(updated.stage_entered_at).toBe(oldTs);
    expect(updated.last_candidate_response_at).toBe(responseTs);
    expect(updated.next_action?.title).toBe('Ligar para confirmar disponibilidade');
    expect(updated.sla.is_unresponsive).toBe(false);

    const getRes = await getProcessRoute(
      new NextRequest('http://localhost/api/processes/PROC_001', {
        headers: recruiterHeaders,
      }),
      { params: Promise.resolve({ processId: 'PROC_001' }) },
    );
    expect(getRes.status).toBe(200);
    const detail = (await getRes.json()) as { can_undo: boolean; version: number };
    expect(detail.version).toBe(2);
    expect(detail.can_undo).toBe(false);

    const summaryRes = await getSlaSummaryRoute(
      new NextRequest('http://localhost/api/processes/sla-summary?job_id=JOB_101', {
        headers: recruiterHeaders,
      }),
    );
    expect(summaryRes.status).toBe(200);
    const summary = (await summaryRes.json()) as {
      total_active: number;
      breached: number;
      by_stage: Record<string, number>;
    };
    expect(summary.total_active).toBe(2);
    expect(summary.breached).toBe(1);
    expect(summary.by_stage.triagem).toBe(1);
    expect(summary.by_stage.entrevista).toBe(1);
  });

  it('requires expected_version in the stage service and route validation envelope', async () => {
    const recruiterHeaders = makeAuthHeader(COMPANY_A, 'MR.ROBOT', 'recruiter');
    const recruiterCtx = makeCtx(COMPANY_A, 'MR.ROBOT', 'recruiter');
    const invalidInput = { process_id: 'PROC_001', stage: 'entrevista' } as never;

    await expect(updateProcessStage(recruiterCtx, invalidInput)).rejects.toBeInstanceOf(
      ZodError,
    );

    const response = await patchProcessesRoute(
      makeJsonReq(
        'http://localhost/api/processes',
        'PATCH',
        { process_id: 'PROC_001', stage: 'entrevista' },
        recruiterHeaders,
      ),
    );
    expect(response.status).toBe(422);
    const body = (await response.json()) as {
      error: string;
      code: string;
      issues: Array<{ path: Array<string | number>; message: string; code: string }>;
    };
    expect(Object.keys(body).sort()).toEqual(['code', 'error', 'issues']);
    expect(body.error).toBe('Dados inválidos.');
    expect(body.code).toBe('validation_error');
    expect(body.issues).toEqual([
      expect.objectContaining({
        path: ['expected_version'],
        code: 'invalid_type',
      }),
    ]);
  });

  it('returns a real 409 for stale stage versions before a same-stage no-op', async () => {
    const recruiterHeaders = makeAuthHeader(COMPANY_A, 'MR.ROBOT', 'recruiter');
    const recruiterCtx = makeCtx(COMPANY_A, 'MR.ROBOT', 'recruiter');

    const moved = await patchProcessesRoute(
      makeJsonReq(
        'http://localhost/api/processes',
        'PATCH',
        { process_id: 'PROC_001', stage: 'entrevista', expected_version: 1 },
        recruiterHeaders,
      ),
    );
    expect(moved.status).toBe(200);

    await expect(
      updateProcessStage(recruiterCtx, {
        process_id: 'PROC_001',
        stage: 'entrevista',
        expected_version: 1,
      }),
    ).rejects.toBeInstanceOf(ProcessConflictError);

    const stale = await patchProcessesRoute(
      makeJsonReq(
        'http://localhost/api/processes',
        'PATCH',
        { process_id: 'PROC_001', stage: 'entrevista', expected_version: 1 },
        recruiterHeaders,
      ),
    );
    expect(stale.status).toBe(409);
    const body = (await stale.json()) as { error: string; code: string };
    expect(Object.keys(body).sort()).toEqual(['code', 'error']);
    expect(body.code).toBe('conflict');
    expect(body.error).toContain('Versão atual: 2');
  });

  it('returns trusted movement capabilities for the authenticated actor with the existing process rows', async () => {
    const cases = [
      {
        role: 'admin' as const,
        recruiterId: 'admin_a',
        canMoveStage: true,
        canReopenTerminal: true,
      },
      {
        role: 'recruiter' as const,
        recruiterId: 'MR.ROBOT',
        canMoveStage: true,
        canReopenTerminal: false,
      },
      {
        role: 'viewer' as const,
        recruiterId: 'viewer_a',
        canMoveStage: false,
        canReopenTerminal: false,
      },
    ];

    for (const testCase of cases) {
      const response = await listProcessesRoute(
        new NextRequest('http://localhost/api/processes', {
          headers: makeAuthHeader(COMPANY_A, testCase.recruiterId, testCase.role),
        }),
      );
      expect(response.status).toBe(200);
      const rows = (await response.json()) as Array<{
        process_id: string;
        canMoveStage: boolean;
        canReopenTerminal: boolean;
      }>;

      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => typeof row.process_id === 'string')).toBe(true);
      expect(rows.every((row) => row.canMoveStage === testCase.canMoveStage)).toBe(true);
      expect(rows.every((row) => row.canReopenTerminal === testCase.canReopenTerminal)).toBe(
        true,
      );
    }
  });

  it('handles notes CRUD with author/admin checks, soft-archive, admin include_archived, and 422 on PII/bias', async () => {
    const mrRobotHeaders = makeAuthHeader(COMPANY_A, 'MR.ROBOT', 'recruiter');
    const brunoHeaders = makeAuthHeader(COMPANY_A, 'bruno', 'recruiter');
    const adminHeaders = makeAuthHeader(COMPANY_A, 'admin_a', 'admin');
    const adminCtx = makeCtx(COMPANY_A, 'admin_a', 'admin');

    // Guardrails reject PII and bias with 422
    const piiRes = await createNoteRoute(
      makeJsonReq(
        'http://localhost/api/processes/PROC_001/notes',
        'POST',
        { body: 'Contato direto 123.456.789-00' },
        mrRobotHeaders,
      ),
      { params: Promise.resolve({ processId: 'PROC_001' }) },
    );
    expect(piiRes.status).toBe(422);

    const biasRes = await createNoteRoute(
      makeJsonReq(
        'http://localhost/api/processes/PROC_001/notes',
        'POST',
        { body: 'Muito velho para a cultura da equipe' },
        mrRobotHeaders,
      ),
      { params: Promise.resolve({ processId: 'PROC_001' }) },
    );
    expect(biasRes.status).toBe(422);

    // Create clean note as MR.ROBOT
    const secretNotePhrase = 'Experiência sólida com sistemas distribuídos internos';
    const createRes = await createNoteRoute(
      makeJsonReq(
        'http://localhost/api/processes/PROC_001/notes',
        'POST',
        { body: secretNotePhrase },
        mrRobotHeaders,
      ),
      { params: Promise.resolve({ processId: 'PROC_001' }) },
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { note_id: string; body: string };

    // Another recruiter cannot edit MR.ROBOT's note
    const otherEditRes = await patchNoteRoute(
      makeJsonReq(
        `http://localhost/api/processes/PROC_001/notes/${created.note_id}`,
        'PATCH',
        { body: 'Tentativa de edição indevida' },
        brunoHeaders,
      ),
      { params: Promise.resolve({ processId: 'PROC_001', noteId: created.note_id }) },
    );
    expect(otherEditRes.status).toBe(403);

    // Author can edit
    const editRes = await patchNoteRoute(
      makeJsonReq(
        `http://localhost/api/processes/PROC_001/notes/${created.note_id}`,
        'PATCH',
        { body: `${secretNotePhrase} e arquitetura` },
        mrRobotHeaders,
      ),
      { params: Promise.resolve({ processId: 'PROC_001', noteId: created.note_id }) },
    );
    expect(editRes.status).toBe(200);

    // Non-admin cannot request include_archived=1
    const nonAdminArchivedRes = await listNotesRoute(
      new NextRequest(
        'http://localhost/api/processes/PROC_001/notes?include_archived=1',
        { headers: mrRobotHeaders },
      ),
      { params: Promise.resolve({ processId: 'PROC_001' }) },
    );
    expect(nonAdminArchivedRes.status).toBe(403);

    // Soft archive note
    const archiveRes = await archiveNoteRoute(
      new NextRequest(
        `http://localhost/api/processes/PROC_001/notes/${created.note_id}`,
        { method: 'DELETE', headers: mrRobotHeaders },
      ),
      { params: Promise.resolve({ processId: 'PROC_001', noteId: created.note_id }) },
    );
    expect(archiveRes.status).toBe(200);

    const activeList = (await (
      await listNotesRoute(
        new NextRequest('http://localhost/api/processes/PROC_001/notes', {
          headers: mrRobotHeaders,
        }),
        { params: Promise.resolve({ processId: 'PROC_001' }) },
      )
    ).json()) as Array<{ note_id: string }>;
    expect(activeList).toHaveLength(0);

    // Admin can read archived notes
    const archivedList = (await (
      await listNotesRoute(
        new NextRequest(
          'http://localhost/api/processes/PROC_001/notes?include_archived=1',
          { headers: adminHeaders },
        ),
        { params: Promise.resolve({ processId: 'PROC_001' }) },
      )
    ).json()) as Array<{ note_id: string }>;
    expect(archivedList.map((n) => n.note_id)).toEqual([created.note_id]);

    // Audit metadata must NOT contain raw note body
    const noteAudits = await listAuditLogs(adminCtx, {
      entity_type: 'process_note',
      entity_id: created.note_id,
    });
    expect(noteAudits.length).toBeGreaterThanOrEqual(3);
    for (const entry of noteAudits) {
      expect(JSON.stringify(entry.metadata)).not.toContain(secretNotePhrase);
    }
  });

  it('handles tasks CRUD with filters and sets completed_at when marked done', async () => {
    const mrRobotHeaders = makeAuthHeader(COMPANY_A, 'MR.ROBOT', 'recruiter');
    const dueAt = new Date(Date.now() - 2 * 3_600_000).toISOString();

    const createRes = await createTaskRoute(
      makeJsonReq(
        'http://localhost/api/processes/PROC_001/tasks',
        'POST',
        {
          title: 'Enviar feedback técnico',
          description: 'Resumir pontos objetivos da entrevista',
          priority: 'high',
          assignee_id: 'MR.ROBOT',
          due_at: dueAt,
        },
        mrRobotHeaders,
      ),
      { params: Promise.resolve({ processId: 'PROC_001' }) },
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { task_id: string; status: string };
    expect(created.status).toBe('open');

    const filteredOpen = (await (
      await listTasksRoute(
        new NextRequest(
          'http://localhost/api/processes/PROC_001/tasks?status=open&assignee_id=MR.ROBOT',
          { headers: mrRobotHeaders },
        ),
        { params: Promise.resolve({ processId: 'PROC_001' }) },
      )
    ).json()) as Array<{ task_id: string }>;
    expect(filteredOpen.map((t) => t.task_id)).toEqual([created.task_id]);

    const doneRes = await patchTaskRoute(
      makeJsonReq(
        `http://localhost/api/processes/PROC_001/tasks/${created.task_id}`,
        'PATCH',
        { status: 'done' },
        mrRobotHeaders,
      ),
      { params: Promise.resolve({ processId: 'PROC_001', taskId: created.task_id }) },
    );
    expect(doneRes.status).toBe(200);
    const storedTask = ecosystemStore.processTasks.find(
      (t) => t.task_id === created.task_id,
    ) as { completed_at?: string | null; status?: string } | undefined;
    expect(storedTask?.status).toBe('done');
    expect(typeof storedTask?.completed_at).toBe('string');
  });

  it('handles interviews CRUD, rejects unsafe meeting_ref (422), and sanitizes meeting_ref in audit_logs', async () => {
    const mrRobotHeaders = makeAuthHeader(COMPANY_A, 'MR.ROBOT', 'recruiter');
    const adminCtx = makeCtx(COMPANY_A, 'admin_a', 'admin');
    const scheduledAt = new Date(Date.now() + 6 * 3_600_000).toISOString();

    const badRefRes = await createInterviewRoute(
      makeJsonReq(
        'http://localhost/api/processes/PROC_001/interviews',
        'POST',
        {
          type: 'technical',
          scheduled_at: scheduledAt,
          duration_minutes: 60,
          meeting_ref: 'https://meet.google.com/secret-room?token=xyz999',
        },
        mrRobotHeaders,
      ),
      { params: Promise.resolve({ processId: 'PROC_001' }) },
    );
    expect(badRefRes.status).toBe(422);

    const safeMeetingUrl = 'https://meet.google.com/abc-defg-hij?authuser=1';
    const createRes = await createInterviewRoute(
      makeJsonReq(
        'http://localhost/api/processes/PROC_001/interviews',
        'POST',
        {
          type: 'technical',
          scheduled_at: scheduledAt,
          duration_minutes: 60,
          interviewer_ids: ['MR.ROBOT', 'carlos'],
          meeting_ref: safeMeetingUrl,
          notes: 'Avaliação de arquitetura',
        },
        mrRobotHeaders,
      ),
      { params: Promise.resolve({ processId: 'PROC_001' }) },
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      interview_id: string;
      status: string;
    };
    expect(created.status).toBe('scheduled');

    const listed = (await (
      await listInterviewsRoute(
        new NextRequest('http://localhost/api/processes/PROC_001/interviews', {
          headers: mrRobotHeaders,
        }),
        { params: Promise.resolve({ processId: 'PROC_001' }) },
      )
    ).json()) as Array<{ interview_id: string }>;
    expect(listed.map((i) => i.interview_id)).toEqual([created.interview_id]);

    const patchRes = await patchInterviewRoute(
      makeJsonReq(
        `http://localhost/api/processes/PROC_001/interviews/${created.interview_id}`,
        'PATCH',
        { status: 'completed' },
        mrRobotHeaders,
      ),
      {
        params: Promise.resolve({
          processId: 'PROC_001',
          interviewId: created.interview_id,
        }),
      },
    );
    expect(patchRes.status).toBe(200);

    const audits = await listAuditLogs(adminCtx, {
      entity_type: 'process_interview',
      entity_id: created.interview_id,
    });
    expect(audits.length).toBeGreaterThanOrEqual(2);
    for (const entry of audits) {
      expect(entry.metadata.meeting_ref_summary).toBe('https://meet.google.com');
      const serialized = JSON.stringify(entry.metadata);
      expect(serialized).not.toContain('abc-defg-hij');
      expect(serialized).not.toContain('authuser=1');
    }
  });

  it('scans deduplicated notifications without leaking PII or rejection reason and supports read/dismissed updates', async () => {
    const mrRobotHeaders = makeAuthHeader(COMPANY_A, 'MR.ROBOT', 'recruiter');
    const oldTs = new Date(Date.now() - 160 * 3_600_000).toISOString();
    const rejectionReason = 'Motivo confidencial de encerramento interno XYZ';

    ecosystemStore.processVersions.set('PROC_001', {
      company_id: COMPANY_A,
      version: 1,
      updated_at: oldTs,
      owner_recruiter_id: 'MR.ROBOT',
      created_at: oldTs,
      stage_entered_at: oldTs,
      last_activity_at: oldTs,
      last_candidate_response_at: null,
      next_action: null,
      closed_at: null,
      closed_reason: null,
      previous_stage: null,
    });

    // Reject PROC_003 with confidential reason (should never appear in notifications)
    await patchProcessesRoute(
      makeJsonReq(
        'http://localhost/api/processes',
        'PATCH',
        {
          process_id: 'PROC_003',
          stage: 'recusado',
          confirmed: true,
          reason: rejectionReason,
          expected_version: 1,
        },
        mrRobotHeaders,
      ),
    );

    const firstScanRes = await scanNotificationsRoute(
      new NextRequest('http://localhost/api/notifications/scan', {
        method: 'POST',
        headers: mrRobotHeaders,
      }),
    );
    expect(firstScanRes.status).toBe(200);
    const firstScan = (await firstScanRes.json()) as {
      created: number;
      skipped_duplicates: number;
    };
    expect(firstScan.created).toBeGreaterThanOrEqual(2);
    expect(firstScan.skipped_duplicates).toBe(0);

    const secondScanRes = await scanNotificationsRoute(
      new NextRequest('http://localhost/api/notifications/scan', {
        method: 'POST',
        headers: mrRobotHeaders,
      }),
    );
    expect(secondScanRes.status).toBe(200);
    const secondScan = (await secondScanRes.json()) as {
      created: number;
      skipped_duplicates: number;
    };
    expect(secondScan.created).toBe(0);
    expect(secondScan.skipped_duplicates).toBeGreaterThanOrEqual(2);

    const listRes = await listNotificationsRoute(
      new NextRequest('http://localhost/api/notifications', { headers: mrRobotHeaders }),
    );
    expect(listRes.status).toBe(200);
    const notifications = (await listRes.json()) as Array<{
      notification_id: string;
      message: string;
      status: string;
    }>;
    expect(notifications.length).toBeGreaterThanOrEqual(2);
    for (const notif of notifications) {
      expect(notif.message).not.toContain(rejectionReason);
      expect(notif.message).not.toContain('Camila');
      expect(notif.message).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.-]+/);
    }

    const markReadRes = await patchNotificationRoute(
      makeJsonReq(
        `http://localhost/api/notifications/${notifications[0]!.notification_id}`,
        'PATCH',
        { status: 'read' },
        mrRobotHeaders,
      ),
      { params: Promise.resolve({ notificationId: notifications[0]!.notification_id }) },
    );
    expect(markReadRes.status).toBe(200);
    expect(((await markReadRes.json()) as { status: string }).status).toBe('read');

    const markDismissedRes = await patchNotificationRoute(
      makeJsonReq(
        `http://localhost/api/notifications/${notifications[1]!.notification_id}`,
        'PATCH',
        { status: 'dismissed' },
        mrRobotHeaders,
      ),
      { params: Promise.resolve({ notificationId: notifications[1]!.notification_id }) },
    );
    expect(markDismissedRes.status).toBe(200);
    expect(((await markDismissedRes.json()) as { status: string }).status).toBe('dismissed');
  });

  it('enforces 401 in production, 403 for viewer on mutations, and cross-tenant 404 isolation', async () => {
    // 1. Unauthenticated in production -> 401
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '0');

    const unauthResponses = await Promise.all([
      listProcessesRoute(new NextRequest('http://localhost/api/processes')),
      getSlaSummaryRoute(new NextRequest('http://localhost/api/processes/sla-summary')),
      getProcessRoute(new NextRequest('http://localhost/api/processes/PROC_001'), {
        params: Promise.resolve({ processId: 'PROC_001' }),
      }),
      listMovementsRoute(
        new NextRequest('http://localhost/api/processes/PROC_001/movements'),
        { params: Promise.resolve({ processId: 'PROC_001' }) },
      ),
      listNotesRoute(new NextRequest('http://localhost/api/processes/PROC_001/notes'), {
        params: Promise.resolve({ processId: 'PROC_001' }),
      }),
      listTasksRoute(new NextRequest('http://localhost/api/processes/PROC_001/tasks'), {
        params: Promise.resolve({ processId: 'PROC_001' }),
      }),
      listInterviewsRoute(
        new NextRequest('http://localhost/api/processes/PROC_001/interviews'),
        { params: Promise.resolve({ processId: 'PROC_001' }) },
      ),
      listNotificationsRoute(new NextRequest('http://localhost/api/notifications')),
      scanNotificationsRoute(
        new NextRequest('http://localhost/api/notifications/scan', { method: 'POST' }),
      ),
    ]);
    for (const res of unauthResponses) {
      expect(res.status).toBe(401);
    }

    // Restore stub mode for RBAC & tenant isolation checks
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '1');

    const mrRobotHeaders = makeAuthHeader(COMPANY_A, 'MR.ROBOT', 'recruiter');
    const viewerHeaders = makeAuthHeader(COMPANY_A, 'viewer_a', 'viewer');
    const tenantBHeaders = makeAuthHeader(COMPANY_B, 'recruiter_b', 'admin');
    const ctxB = makeCtx(COMPANY_B, 'recruiter_b', 'admin');

    // 2. Viewer denied on mutations -> 403
    const viewerMutations = await Promise.all([
      postProcessesRoute(
        makeJsonReq(
          'http://localhost/api/processes',
          'POST',
          { talent_id: 'TAL_001', display_name: 'Teste', job_id: 'JOB_101' },
          viewerHeaders,
        ),
      ),
      patchProcessesRoute(
        makeJsonReq(
          'http://localhost/api/processes',
          'PATCH',
          { process_id: 'PROC_001', stage: 'entrevista' },
          viewerHeaders,
        ),
      ),
      patchProcessRoute(
        makeJsonReq(
          'http://localhost/api/processes/PROC_001',
          'PATCH',
          { owner_recruiter_id: 'viewer_a' },
          viewerHeaders,
        ),
        { params: Promise.resolve({ processId: 'PROC_001' }) },
      ),
      undoRoute(
        makeJsonReq(
          'http://localhost/api/processes/PROC_001/undo',
          'POST',
          { expected_version: 1 },
          viewerHeaders,
        ),
        { params: Promise.resolve({ processId: 'PROC_001' }) },
      ),
      createNoteRoute(
        makeJsonReq(
          'http://localhost/api/processes/PROC_001/notes',
          'POST',
          { body: 'Nota viewer' },
          viewerHeaders,
        ),
        { params: Promise.resolve({ processId: 'PROC_001' }) },
      ),
      createTaskRoute(
        makeJsonReq(
          'http://localhost/api/processes/PROC_001/tasks',
          'POST',
          { title: 'Tarefa viewer' },
          viewerHeaders,
        ),
        { params: Promise.resolve({ processId: 'PROC_001' }) },
      ),
      createInterviewRoute(
        makeJsonReq(
          'http://localhost/api/processes/PROC_001/interviews',
          'POST',
          {
            type: 'screening',
            scheduled_at: new Date(Date.now() + 3_600_000).toISOString(),
            duration_minutes: 30,
          },
          viewerHeaders,
        ),
        { params: Promise.resolve({ processId: 'PROC_001' }) },
      ),
      scanNotificationsRoute(
        new NextRequest('http://localhost/api/notifications/scan', {
          method: 'POST',
          headers: viewerHeaders,
        }),
      ),
    ]);
    for (const res of viewerMutations) {
      expect(res.status).toBe(403);
    }

    // Seed Company A resources + notification
    const noteRes = await createNoteRoute(
      makeJsonReq(
        'http://localhost/api/processes/PROC_001/notes',
        'POST',
        { body: 'Nota confidencial empresa A' },
        mrRobotHeaders,
      ),
      { params: Promise.resolve({ processId: 'PROC_001' }) },
    );
    const note = (await noteRes.json()) as { note_id: string };

    const taskRes = await createTaskRoute(
      makeJsonReq(
        'http://localhost/api/processes/PROC_001/tasks',
        'POST',
        { title: 'Tarefa empresa A' },
        mrRobotHeaders,
      ),
      { params: Promise.resolve({ processId: 'PROC_001' }) },
    );
    const task = (await taskRes.json()) as { task_id: string };

    const intvRes = await createInterviewRoute(
      makeJsonReq(
        'http://localhost/api/processes/PROC_001/interviews',
        'POST',
        {
          type: 'screening',
          scheduled_at: new Date(Date.now() + 3_600_000).toISOString(),
          duration_minutes: 30,
        },
        mrRobotHeaders,
      ),
      { params: Promise.resolve({ processId: 'PROC_001' }) },
    );
    const intv = (await intvRes.json()) as { interview_id: string };

    await scanNotificationsRoute(
      new NextRequest('http://localhost/api/notifications/scan', {
        method: 'POST',
        headers: mrRobotHeaders,
      }),
    );
    const notifList = (await (
      await listNotificationsRoute(
        new NextRequest('http://localhost/api/notifications', { headers: mrRobotHeaders }),
      )
    ).json()) as Array<{ notification_id: string }>;
    const notifId = notifList[0]!.notification_id;

    // 3. Cross-tenant access from Company B -> 404 everywhere
    const crossTenantResponses = await Promise.all([
      getProcessRoute(
        new NextRequest('http://localhost/api/processes/PROC_001', {
          headers: tenantBHeaders,
        }),
        { params: Promise.resolve({ processId: 'PROC_001' }) },
      ),
      listMovementsRoute(
        new NextRequest('http://localhost/api/processes/PROC_001/movements', {
          headers: tenantBHeaders,
        }),
        { params: Promise.resolve({ processId: 'PROC_001' }) },
      ),
      listNotesRoute(
        new NextRequest('http://localhost/api/processes/PROC_001/notes', {
          headers: tenantBHeaders,
        }),
        { params: Promise.resolve({ processId: 'PROC_001' }) },
      ),
      patchNoteRoute(
        makeJsonReq(
          `http://localhost/api/processes/PROC_001/notes/${note.note_id}`,
          'PATCH',
          { body: 'Invasão' },
          tenantBHeaders,
        ),
        { params: Promise.resolve({ processId: 'PROC_001', noteId: note.note_id }) },
      ),
      listTasksRoute(
        new NextRequest('http://localhost/api/processes/PROC_001/tasks', {
          headers: tenantBHeaders,
        }),
        { params: Promise.resolve({ processId: 'PROC_001' }) },
      ),
      patchTaskRoute(
        makeJsonReq(
          `http://localhost/api/processes/PROC_001/tasks/${task.task_id}`,
          'PATCH',
          { status: 'done' },
          tenantBHeaders,
        ),
        { params: Promise.resolve({ processId: 'PROC_001', taskId: task.task_id }) },
      ),
      listInterviewsRoute(
        new NextRequest('http://localhost/api/processes/PROC_001/interviews', {
          headers: tenantBHeaders,
        }),
        { params: Promise.resolve({ processId: 'PROC_001' }) },
      ),
      patchInterviewRoute(
        makeJsonReq(
          `http://localhost/api/processes/PROC_001/interviews/${intv.interview_id}`,
          'PATCH',
          { status: 'cancelled' },
          tenantBHeaders,
        ),
        {
          params: Promise.resolve({
            processId: 'PROC_001',
            interviewId: intv.interview_id,
          }),
        },
      ),
      patchNotificationRoute(
        makeJsonReq(
          `http://localhost/api/notifications/${notifId}`,
          'PATCH',
          { status: 'read' },
          tenantBHeaders,
        ),
        { params: Promise.resolve({ notificationId: notifId }) },
      ),
    ]);
    for (const res of crossTenantResponses) {
      expect(res.status).toBe(404);
    }

    // 4. Cross-tenant talent_id / job_id rejected on createProcess -> 404
    const jobB = await createJob(
      {
        title: 'Vaga Exclusiva B',
        team: 'Core',
        seniority: 'senior',
        skills: ['TypeScript'],
        location: 'Remoto',
        status: 'aberta',
      },
      ctxB,
    );
    const talentB = await createTalent(
      {
        display_name: 'Talento Exclusivo B',
        role: 'Engineer',
        seniority: 'senior',
        skills: ['TypeScript'],
        domains: ['SaaS'],
        summary: 'Resumo objetivo',
        availability: 'imediata',
        location: 'São Paulo',
      },
      ctxB,
    );

    const crossJobRes = await postProcessesRoute(
      makeJsonReq(
        'http://localhost/api/processes',
        'POST',
        { talent_id: 'TAL_001', display_name: 'Cross Job', job_id: jobB.job_id },
        mrRobotHeaders,
      ),
    );
    expect(crossJobRes.status).toBe(404);

    const crossTalentRes = await postProcessesRoute(
      makeJsonReq(
        'http://localhost/api/processes',
        'POST',
        { talent_id: talentB.talent_id, display_name: 'Cross Talent', job_id: 'JOB_101' },
        mrRobotHeaders,
      ),
    );
    expect(crossTalentRes.status).toBe(404);
  });
});
