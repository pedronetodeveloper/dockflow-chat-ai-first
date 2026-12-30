import { MongoServerError } from 'mongodb';
import { z } from 'zod';
import {
  assertRole,
  getDefaultCompanyId,
  resolveImplicitContext,
  type RequestContext,
} from '@/lib/auth/context';
import { getMongoDb, isMemoryStubMode } from '@/lib/db/mongo';
import { ensureParitySeed } from '@/lib/db/seed';
import { withTransaction } from '@/lib/db/transactions';
import { ecosystemStore } from '@/lib/ecosystemStore';
import { maskText } from '@/lib/moderation';
import { recordAuditEvent } from '@/lib/security/audit';

const stubJobCompanies = new Map<string, string>();

function getStubJobCompany(jobId: string): string {
  return stubJobCompanies.get(jobId) ?? getDefaultCompanyId();
}

export function resetStubJobCompanies(): void {
  stubJobCompanies.clear();
}

export const JobSenioritySchema = z.enum(['junior', 'pleno', 'senior', 'staff']);
export const JobStatusSchema = z.enum(['aberta', 'pausada', 'fechada']);
export const JobStatusActionSchema = z.enum(['open', 'close', 'pause']);

export const JobSchema = z.object({
  job_id: z.string(),
  title: z.string(),
  team: z.string(),
  seniority: JobSenioritySchema,
  skills: z.array(z.string()),
  location: z.string(),
  status: JobStatusSchema,
});

export const JobCreateSchema = z
  .object({
    job_id: z.string().min(1).optional(),
    title: z.string().min(1),
    team: z.string().min(1),
    seniority: JobSenioritySchema.default('pleno'),
    skills: z.array(z.string()).default([]),
    location: z.string().default(''),
    status: JobStatusSchema.default('aberta'),
  })
  .strip();

export const JobUpdateSchema = z
  .object({
    title: z.string().min(1).optional(),
    team: z.string().min(1).optional(),
    seniority: JobSenioritySchema.optional(),
    skills: z.array(z.string()).optional(),
    location: z.string().optional(),
    status: JobStatusSchema.optional(),
  })
  .strip();

export const JobListFiltersSchema = z.object({
  status: JobStatusSchema.nullable().optional(),
});

export type Job = z.infer<typeof JobSchema>;
export type JobCreateInput = z.input<typeof JobCreateSchema>;
export type JobUpdateInput = z.input<typeof JobUpdateSchema>;
export type JobListFilters = z.input<typeof JobListFiltersSchema>;
export type JobStatus = z.infer<typeof JobStatusSchema>;
export type JobStatusAction = z.infer<typeof JobStatusActionSchema>;

function projectJob(job: unknown): Job {
  const projected = JobSchema.parse(job);

  return JobSchema.parse({
    ...projected,
    job_id: maskText(projected.job_id),
    title: maskText(projected.title),
    team: maskText(projected.team),
    seniority: maskText(projected.seniority),
    skills: projected.skills.map(maskText),
    location: maskText(projected.location),
    status: maskText(projected.status),
  });
}

export class JobNotFoundError extends Error {
  constructor(public readonly jobId: string) {
    super(`job ${jobId} not found`);
    this.name = 'JobNotFoundError';
  }
}

export class JobConflictError extends Error {
  readonly statusCode = 409;

  constructor(public readonly jobId: string) {
    super(`job ${jobId} already exists`);
    this.name = 'JobConflictError';
  }
}

export class JobStatusValidationError extends Error {
  constructor(public readonly status: unknown) {
    super("Input should be 'aberta', 'pausada' or 'fechada'");
    this.name = 'JobStatusValidationError';
  }
}

function isDuplicateKeyError(error: unknown): boolean {
  return error instanceof MongoServerError
    ? error.code === 11000
    : typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: unknown }).code === 11000;
}

export async function getJob(jobId: string, ctx?: RequestContext): Promise<Job> {
  const resolvedCtx = ctx ?? resolveImplicitContext();

  if (isMemoryStubMode()) {
    const job = ecosystemStore.jobs.find(
      (item) =>
        item.job_id === jobId && getStubJobCompany(item.job_id) === resolvedCtx.company_id,
    );

    if (!job) {
      throw new JobNotFoundError(jobId);
    }

    return projectJob(job);
  }

  const db = await getMongoDb();
  await ensureParitySeed(db, resolvedCtx.company_id);
  const job = await db
    .collection<Job & { company_id: string }>('jobs')
    .findOne(
      { company_id: resolvedCtx.company_id, job_id: jobId },
      { projection: { _id: 0, company_id: 0 } },
    );

  if (!job) {
    throw new JobNotFoundError(jobId);
  }

  return projectJob(job);
}

export async function createJob(input: unknown, ctx?: RequestContext): Promise<Job> {
  const resolvedCtx = ctx ?? resolveImplicitContext();
  assertRole(resolvedCtx, ['admin', 'recruiter']);

  const parsed = JobCreateSchema.parse(input);
  const job: Job = {
    job_id:
      parsed.job_id ?? `JOB_${String(Date.now()).slice(-6)}_${crypto.randomUUID().slice(0, 4)}`,
    title: parsed.title,
    team: parsed.team,
    seniority: parsed.seniority,
    skills: [...parsed.skills],
    location: parsed.location,
    status: parsed.status,
  };

  if (isMemoryStubMode()) {
    if (ecosystemStore.jobs.some((item) => item.job_id === job.job_id)) {
      throw new JobConflictError(job.job_id);
    }
    ecosystemStore.jobs.unshift(job);
    stubJobCompanies.set(job.job_id, resolvedCtx.company_id);
    await recordAuditEvent({
      ctx: resolvedCtx,
      action: 'job.created',
      entity_type: 'job',
      entity_id: job.job_id,
      outcome: 'success',
      source: 'api',
      metadata: { status: job.status, seniority: job.seniority },
    });
    return projectJob(job);
  }

  const db = await getMongoDb();
  await ensureParitySeed(db, resolvedCtx.company_id);

  await withTransaction(async (session) => {
    try {
      await db.collection<Job & { company_id: string }>('jobs').insertOne(
        {
          ...job,
          company_id: resolvedCtx.company_id,
          skills: [...job.skills],
        },
        { session },
      );
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new JobConflictError(job.job_id);
      }
      throw error;
    }

    await recordAuditEvent(
      {
        ctx: resolvedCtx,
        action: 'job.created',
        entity_type: 'job',
        entity_id: job.job_id,
        outcome: 'success',
        source: 'api',
        metadata: { status: job.status, seniority: job.seniority },
      },
      { session },
    );
  });

  return projectJob(job);
}

export async function updateJob(
  jobId: string,
  input: unknown,
  ctx?: RequestContext,
): Promise<Job> {
  const resolvedCtx = ctx ?? resolveImplicitContext();
  assertRole(resolvedCtx, ['admin', 'recruiter']);

  const patch = JobUpdateSchema.parse(input);

  if (isMemoryStubMode()) {
    const index = ecosystemStore.jobs.findIndex(
      (item) =>
        item.job_id === jobId && getStubJobCompany(item.job_id) === resolvedCtx.company_id,
    );
    if (index < 0) {
      throw new JobNotFoundError(jobId);
    }

    const current = ecosystemStore.jobs[index]!;
    const updated: Job = {
      ...current,
      ...patch,
      skills: patch.skills ? [...patch.skills] : current.skills,
      job_id: jobId,
    };
    ecosystemStore.jobs[index] = updated;
    await recordAuditEvent({
      ctx: resolvedCtx,
      action: 'job.updated',
      entity_type: 'job',
      entity_id: jobId,
      outcome: 'success',
      source: 'api',
      metadata: { fields: Object.keys(patch) },
    });
    return projectJob(updated);
  }

  const db = await getMongoDb();
  await ensureParitySeed(db, resolvedCtx.company_id);
  const jobsCollection = db.collection<Job & { company_id: string }>('jobs');

  if (Object.keys(patch).length === 0) {
    const existing = await jobsCollection.findOne(
      { company_id: resolvedCtx.company_id, job_id: jobId },
      { projection: { _id: 0, company_id: 0 } },
    );
    if (!existing) {
      throw new JobNotFoundError(jobId);
    }
    return projectJob(existing);
  }

  const updateFields: Partial<Omit<Job, 'job_id'>> = {
    ...patch,
    ...(patch.skills ? { skills: [...patch.skills] } : {}),
  };

  const updated = await withTransaction(async (session) => {
    const doc = await jobsCollection.findOneAndUpdate(
      { company_id: resolvedCtx.company_id, job_id: jobId },
      { $set: updateFields },
      { returnDocument: 'after', projection: { _id: 0, company_id: 0 }, session },
    );

    if (!doc) {
      throw new JobNotFoundError(jobId);
    }

    await recordAuditEvent(
      {
        ctx: resolvedCtx,
        action: 'job.updated',
        entity_type: 'job',
        entity_id: jobId,
        outcome: 'success',
        source: 'api',
        metadata: { fields: Object.keys(patch) },
      },
      { session },
    );

    return doc;
  });

  return projectJob(updated);
}

export async function deleteJob(jobId: string, ctx?: RequestContext): Promise<void> {
  const resolvedCtx = ctx ?? resolveImplicitContext();
  assertRole(resolvedCtx, ['admin']);

  if (isMemoryStubMode()) {
    const index = ecosystemStore.jobs.findIndex(
      (item) =>
        item.job_id === jobId && getStubJobCompany(item.job_id) === resolvedCtx.company_id,
    );
    if (index < 0) {
      throw new JobNotFoundError(jobId);
    }

    ecosystemStore.jobs.splice(index, 1);
    stubJobCompanies.delete(jobId);
    await recordAuditEvent(
      {
        ctx: resolvedCtx,
        action: 'job.deleted',
        entity_type: 'job',
        entity_id: jobId,
        outcome: 'success',
        source: 'api',
      },
      { critical: true },
    );
    return;
  }

  const db = await getMongoDb();
  await ensureParitySeed(db, resolvedCtx.company_id);

  await withTransaction(async (session) => {
    const result = await db
      .collection<Job & { company_id: string }>('jobs')
      .deleteOne({ company_id: resolvedCtx.company_id, job_id: jobId }, { session });

    if (result.deletedCount === 0) {
      throw new JobNotFoundError(jobId);
    }

    await recordAuditEvent(
      {
        ctx: resolvedCtx,
        action: 'job.deleted',
        entity_type: 'job',
        entity_id: jobId,
        outcome: 'success',
        source: 'api',
      },
      { session, critical: true },
    );
  });
}

export async function setJobStatus(
  jobId: string,
  action: JobStatusAction,
  ctx?: RequestContext,
): Promise<Job> {
  const resolvedCtx = ctx ?? resolveImplicitContext();
  assertRole(resolvedCtx, ['admin', 'recruiter']);

  const parsedAction = JobStatusActionSchema.parse(action);
  const statusByAction = {
    open: 'aberta',
    close: 'fechada',
    pause: 'pausada',
  } satisfies Record<JobStatusAction, JobStatus>;
  const nextStatus = statusByAction[parsedAction];

  if (isMemoryStubMode()) {
    const job = ecosystemStore.jobs.find(
      (item) =>
        item.job_id === jobId && getStubJobCompany(item.job_id) === resolvedCtx.company_id,
    );

    if (!job) {
      throw new JobNotFoundError(jobId);
    }

    const previousStatus = job.status;
    job.status = nextStatus;
    await recordAuditEvent(
      {
        ctx: resolvedCtx,
        action: 'job.status_changed',
        entity_type: 'job',
        entity_id: jobId,
        outcome: 'success',
        source: 'api',
        metadata: { action: parsedAction, from: previousStatus, to: nextStatus },
      },
      { critical: true },
    );
    return projectJob(job);
  }

  const db = await getMongoDb();
  await ensureParitySeed(db, resolvedCtx.company_id);

  const updated = await withTransaction(async (session) => {
    const doc = await db
      .collection<Job & { company_id: string }>('jobs')
      .findOneAndUpdate(
        { company_id: resolvedCtx.company_id, job_id: jobId },
        { $set: { status: nextStatus } },
        { returnDocument: 'after', projection: { _id: 0, company_id: 0 }, session },
      );

    if (!doc) {
      throw new JobNotFoundError(jobId);
    }

    await recordAuditEvent(
      {
        ctx: resolvedCtx,
        action: 'job.status_changed',
        entity_type: 'job',
        entity_id: jobId,
        outcome: 'success',
        source: 'api',
        metadata: { action: parsedAction, to: nextStatus },
      },
      { session, critical: true },
    );

    return doc;
  });

  return projectJob(updated);
}

export async function searchJobs(
  filters: JobListFilters = {},
  ctx?: RequestContext,
): Promise<Job[]> {
  const resolvedCtx = ctx ?? resolveImplicitContext();
  const parsedFilters = JobListFiltersSchema.safeParse(filters);

  if (!parsedFilters.success) {
    throw new JobStatusValidationError(filters.status);
  }

  const status = parsedFilters.data.status ?? undefined;

  if (isMemoryStubMode()) {
    return ecosystemStore.jobs
      .filter(
        (job) =>
          getStubJobCompany(job.job_id) === resolvedCtx.company_id &&
          (status === undefined || job.status === status),
      )
      .sort((left, right) => {
        if (left.job_id < right.job_id) return -1;
        if (left.job_id > right.job_id) return 1;
        return 0;
      })
      .map(projectJob);
  }

  const db = await getMongoDb();
  await ensureParitySeed(db, resolvedCtx.company_id);
  const query: Record<string, unknown> = { company_id: resolvedCtx.company_id };
  if (status !== undefined) {
    query.status = status;
  }
  const rows = await db
    .collection<Job & { company_id: string }>('jobs')
    .find(query, { projection: { _id: 0, company_id: 0 } })
    .sort({ job_id: 1 })
    .toArray();

  return rows.map(projectJob);
}
