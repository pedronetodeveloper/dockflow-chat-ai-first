import { type ClientSession, MongoServerError } from 'mongodb';
import { z } from 'zod';
import {
  assertRole,
  getDefaultCompanyId,
  resolveImplicitContext,
  type RequestContext,
} from '@/lib/auth/context';
import {
  captureMemoryValue,
  registerMemoryTransactionParticipant,
} from '@/lib/db/memoryTransactions';
import { getMongoDb, isMemoryStubMode } from '@/lib/db/mongo';
import { ensureParitySeed } from '@/lib/db/seed';
import { withTransaction } from '@/lib/db/transactions';
import { ecosystemStore } from '@/lib/ecosystemStore';
import { maskText } from '@/lib/moderation';
import { recordAuditEvent } from '@/lib/security/audit';

const TALENT_ID_PATTERN = /^TAL_[0-9]{3,}$/;
const stubTalentCompanies = new Map<string, string>();

registerMemoryTransactionParticipant('stubTalentCompanies', () =>
  captureMemoryValue(stubTalentCompanies),
);

function getStubTalentCompany(talentId: string): string {
  return stubTalentCompanies.get(talentId) ?? getDefaultCompanyId();
}

export function resetStubTalentCompanies(): void {
  stubTalentCompanies.clear();
}

export function registerStubTalentCompany(talentId: string, companyId: string): void {
  stubTalentCompanies.set(talentId, companyId);
}

export const TalentSenioritySchema = z.enum(['junior', 'pleno', 'senior', 'staff']);

export const TalentSchema = z.object({
  talent_id: z.string(),
  display_name: z.string(),
  role: z.string(),
  seniority: TalentSenioritySchema,
  skills: z.array(z.string()),
  domains: z.array(z.string()),
  summary: z.string(),
  availability: z.string(),
  location: z.string(),
  shortlisted: z.boolean(),
  match_ats: z.number().min(0).max(100),
});

export const TalentCreateSchema = z
  .object({
    talent_id: z.string().nullable().optional(),
    display_name: z.string().max(160),
    role: z.string().max(160),
    seniority: TalentSenioritySchema,
    skills: z.array(z.string().max(80)).max(32).default([]),
    domains: z.array(z.string().max(80)).max(32).default([]),
    summary: z.string().max(4000).default(''),
    availability: z.string().max(120).default(''),
    location: z.string().max(160).default(''),
    shortlisted: z.boolean().default(false),
    match_ats: z.number().int().min(0).max(100).default(50),
  })
  .strip();

const optionalSearchTermSchema = z.string().optional();

export const TalentSearchFiltersSchema = z.object({
  q: optionalSearchTermSchema,
  seniority: optionalSearchTermSchema,
  skill: optionalSearchTermSchema,
  domain: optionalSearchTermSchema,
  location: optionalSearchTermSchema,
  shortlisted: z.boolean().optional(),
});

export const ShortlistInputSchema = z.object({
  note: z.string().max(500).nullable().optional(),
});

export const ShortlistOutputSchema = z.object({
  talent_id: z.string(),
  shortlisted: z.boolean(),
  note: z.string().nullable(),
});

export type Talent = z.infer<typeof TalentSchema>;
export type TalentCreateInput = z.input<typeof TalentCreateSchema>;
export type TalentSearchFilters = z.input<typeof TalentSearchFiltersSchema>;
export type ShortlistResult = z.infer<typeof ShortlistOutputSchema>;

function includesCaseInsensitive(value: string, search: string) {
  return value.toLowerCase().includes(search.toLowerCase());
}

function equalsCaseInsensitive(value: string, search: string) {
  return value.toLowerCase() === search.toLowerCase();
}

function isTalentActiveInMemory(companyId: string, talentId: string): boolean {
  let identityCount = 0;

  for (const identity of ecosystemStore.externalIdentities) {
    if (identity.company_id !== companyId || identity.talent_id !== talentId) {
      continue;
    }

    identityCount += 1;
    if (identity.source_state !== 'inactive') {
      return true;
    }
  }

  return identityCount === 0;
}

function nextTalentId(existingIds: Iterable<string>, width = 3): string {
  const prefix = 'TAL_';
  let maxNumber = 0;

  for (const id of existingIds) {
    if (id.startsWith(prefix)) {
      const suffix = id.slice(prefix.length);
      if (/^[0-9]+$/.test(suffix)) {
        const parsed = Number.parseInt(suffix, 10);
        if (parsed > maxNumber) {
          maxNumber = parsed;
        }
      }
    }
  }

  return `${prefix}${String(maxNumber + 1).padStart(width, '0')}`;
}

function isDuplicateKeyError(error: unknown): boolean {
  return error instanceof MongoServerError
    ? error.code === 11000
    : typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: unknown }).code === 11000;
}

function matchesTalentFilters(
  talent: Talent,
  parsedFilters: z.infer<typeof TalentSearchFiltersSchema>,
): boolean {
  if (parsedFilters.seniority && talent.seniority !== parsedFilters.seniority) {
    return false;
  }

  if (parsedFilters.shortlisted !== undefined && talent.shortlisted !== parsedFilters.shortlisted) {
    return false;
  }

  if (
    parsedFilters.skill &&
    !talent.skills.some((skill) => equalsCaseInsensitive(skill, parsedFilters.skill!))
  ) {
    return false;
  }

  if (
    parsedFilters.location &&
    !includesCaseInsensitive(talent.location, parsedFilters.location)
  ) {
    return false;
  }

  if (
    parsedFilters.domain &&
    !talent.domains.some((domain) => includesCaseInsensitive(domain, parsedFilters.domain!))
  ) {
    return false;
  }

  if (parsedFilters.q) {
    const searchableText = [
      talent.talent_id,
      talent.display_name,
      talent.role,
      talent.seniority,
      ...talent.skills,
      ...talent.domains,
    ].join(' ');
    const terms = parsedFilters.q
      .trim()
      .split(/\s+/)
      .filter((term) => term.length > 0);

    if (terms.some((term) => !includesCaseInsensitive(searchableText, term))) {
      return false;
    }
  }

  return true;
}

function projectTalent(talent: unknown): Talent {
  const projected = TalentSchema.parse(talent);

  return TalentSchema.parse({
    ...projected,
    talent_id: maskText(projected.talent_id),
    display_name: maskText(projected.display_name),
    role: maskText(projected.role),
    seniority: maskText(projected.seniority),
    skills: projected.skills.map(maskText),
    domains: projected.domains.map(maskText),
    summary: maskText(projected.summary),
    availability: maskText(projected.availability),
    location: maskText(projected.location),
  });
}

export class TalentNotFoundError extends Error {
  constructor(public readonly talentId: string) {
    super(`talent ${talentId} not found`);
    this.name = 'TalentNotFoundError';
  }
}

export class TalentConflictError extends Error {
  public readonly status = 409;

  constructor(public readonly talentId: string) {
    super(`talent ${talentId} already exists`);
    this.name = 'TalentConflictError';
  }
}

export class InvalidTalentIdError extends Error {
  constructor(public readonly talentId: string) {
    super(`invalid talent_id: ${talentId}`);
    this.name = 'InvalidTalentIdError';
  }
}

export async function allocateTalentIdRange(
  ctx: RequestContext,
  count: number,
  options?: { session?: ClientSession },
): Promise<string[]> {
  if (count <= 0) {
    return [];
  }

  const prefix = 'TAL_';
  let maxNumber = 0;

  if (isMemoryStubMode()) {
    for (const item of ecosystemStore.talents) {
      if (item.talent_id.startsWith(prefix)) {
        const suffix = item.talent_id.slice(prefix.length);
        if (/^[0-9]+$/.test(suffix)) {
          const parsed = Number.parseInt(suffix, 10);
          if (parsed > maxNumber) {
            maxNumber = parsed;
          }
        }
      }
    }
  } else {
    const db = await getMongoDb();
    const docs = await db
      .collection<Talent & { company_id: string }>('talents')
      .find(
        { company_id: ctx.company_id },
        { projection: { _id: 0, talent_id: 1 }, session: options?.session },
      )
      .toArray();
    for (const item of docs) {
      if (item.talent_id.startsWith(prefix)) {
        const suffix = item.talent_id.slice(prefix.length);
        if (/^[0-9]+$/.test(suffix)) {
          const parsed = Number.parseInt(suffix, 10);
          if (parsed > maxNumber) {
            maxNumber = parsed;
          }
        }
      }
    }
  }

  const ids: string[] = [];
  for (let i = 1; i <= count; i += 1) {
    ids.push(`${prefix}${String(maxNumber + i).padStart(3, '0')}`);
  }
  return ids;
}

export async function createTalent(input: unknown, ctx?: RequestContext): Promise<Talent> {
  const resolvedCtx = ctx ?? resolveImplicitContext();
  assertRole(resolvedCtx, ['admin', 'recruiter']);

  const parsed = TalentCreateSchema.parse(input);
  const requestedId = parsed.talent_id ?? null;

  if (requestedId !== null && !TALENT_ID_PATTERN.test(requestedId)) {
    throw new InvalidTalentIdError(requestedId);
  }

  if (isMemoryStubMode()) {
    const talentId =
      requestedId ?? nextTalentId(ecosystemStore.talents.map((item) => item.talent_id));

    if (ecosystemStore.talents.some((item) => item.talent_id === talentId)) {
      throw new TalentConflictError(talentId);
    }

    const record: Talent = {
      ...parsed,
      talent_id: talentId,
      skills: [...parsed.skills],
      domains: [...parsed.domains],
    };
    ecosystemStore.talents.push(record);
    stubTalentCompanies.set(talentId, resolvedCtx.company_id);
    await recordAuditEvent({
      ctx: resolvedCtx,
      action: 'talent.created',
      entity_type: 'talent',
      entity_id: talentId,
      outcome: 'success',
      source: 'api',
      metadata: { seniority: record.seniority, skills_count: record.skills.length },
    });
    return projectTalent(record);
  }

  const db = await getMongoDb();
  await ensureParitySeed(db, resolvedCtx.company_id);
  const talentsCollection = db.collection<Talent & { company_id: string }>('talents');

  const record = await withTransaction(async (session) => {
    const resolvedId =
      requestedId ??
      nextTalentId(
        (
          await talentsCollection
            .find(
              { company_id: resolvedCtx.company_id },
              { projection: { _id: 0, talent_id: 1 }, session },
            )
            .toArray()
        ).map((item) => item.talent_id),
      );

    const nextRecord: Talent = {
      ...parsed,
      talent_id: resolvedId,
      skills: [...parsed.skills],
      domains: [...parsed.domains],
    };

    try {
      await talentsCollection.insertOne(
        {
          ...nextRecord,
          company_id: resolvedCtx.company_id,
          skills: [...nextRecord.skills],
          domains: [...nextRecord.domains],
        },
        { session },
      );
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new TalentConflictError(resolvedId);
      }
      throw error;
    }

    await recordAuditEvent(
      {
        ctx: resolvedCtx,
        action: 'talent.created',
        entity_type: 'talent',
        entity_id: resolvedId,
        outcome: 'success',
        source: 'api',
        metadata: { seniority: nextRecord.seniority, skills_count: nextRecord.skills.length },
      },
      { session },
    );

    return nextRecord;
  });

  return projectTalent(record);
}

export async function upsertTalentIfAbsent(
  input: Talent,
  ctx?: RequestContext,
  options?: { session?: ClientSession },
): Promise<Talent> {
  const resolvedCtx = ctx ?? resolveImplicitContext();
  assertRole(resolvedCtx, ['admin', 'recruiter']);

  const record = TalentSchema.parse(input);

  if (isMemoryStubMode()) {
    const existing = ecosystemStore.talents.find((item) => item.talent_id === record.talent_id);
    if (existing) {
      if (getStubTalentCompany(existing.talent_id) !== resolvedCtx.company_id) {
        throw new TalentConflictError(record.talent_id);
      }
      return existing;
    }

    const stored: Talent = {
      ...record,
      skills: [...record.skills],
      domains: [...record.domains],
    };
    ecosystemStore.talents.push(stored);
    stubTalentCompanies.set(stored.talent_id, resolvedCtx.company_id);
    return stored;
  }

  const db = await getMongoDb();
  if (!options?.session) {
    await ensureParitySeed(db, resolvedCtx.company_id);
  }
  const talentsCollection = db.collection<Talent & { company_id: string }>('talents');

  try {
    const stored = await talentsCollection.findOneAndUpdate(
      { company_id: resolvedCtx.company_id, talent_id: record.talent_id },
      {
        $setOnInsert: {
          ...record,
          company_id: resolvedCtx.company_id,
          skills: [...record.skills],
          domains: [...record.domains],
        },
      },
      {
        upsert: true,
        returnDocument: 'after',
        projection: { _id: 0, company_id: 0 },
        session: options?.session,
      },
    );
    if (!stored) {
      throw new Error(`failed to upsert talent ${record.talent_id}`);
    }
    return stored;
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      const existing = await talentsCollection.findOne(
        { company_id: resolvedCtx.company_id, talent_id: record.talent_id },
        { projection: { _id: 0, company_id: 0 }, session: options?.session },
      );
      if (existing) {
        return existing;
      }
    }
    throw error;
  }
}

export async function getTalent(talentId: string, ctx?: RequestContext): Promise<Talent> {
  const resolvedCtx = ctx ?? resolveImplicitContext();

  if (isMemoryStubMode()) {
    const talent = ecosystemStore.talents.find(
      (item) =>
        item.talent_id === talentId && getStubTalentCompany(item.talent_id) === resolvedCtx.company_id,
    );

    if (!talent) {
      throw new TalentNotFoundError(talentId);
    }

    return projectTalent(talent);
  }

  const db = await getMongoDb();
  await ensureParitySeed(db, resolvedCtx.company_id);
  const talent = await db
    .collection<Talent & { company_id: string }>('talents')
    .findOne(
      { company_id: resolvedCtx.company_id, talent_id: talentId },
      { projection: { _id: 0, company_id: 0 } },
    );

  if (!talent) {
    throw new TalentNotFoundError(talentId);
  }

  return projectTalent(talent);
}

export async function shortlistTalent(
  talentId: string,
  note?: unknown,
  ctx?: RequestContext,
): Promise<ShortlistResult> {
  const resolvedCtx = ctx ?? resolveImplicitContext();
  assertRole(resolvedCtx, ['admin', 'recruiter']);

  const { note: parsedNote } = ShortlistInputSchema.parse({ note });
  const normalizedNote = parsedNote ?? undefined;

  if (isMemoryStubMode()) {
    const talent = ecosystemStore.talents.find(
      (item) =>
        item.talent_id === talentId && getStubTalentCompany(item.talent_id) === resolvedCtx.company_id,
    );

    if (!talent) {
      throw new TalentNotFoundError(talentId);
    }

    talent.shortlisted = true;
    if (normalizedNote) {
      ecosystemStore.shortlistNotes.set(talentId, normalizedNote);
    } else {
      ecosystemStore.shortlistNotes.delete(talentId);
    }

    await recordAuditEvent({
      ctx: resolvedCtx,
      action: 'talent.shortlisted',
      entity_type: 'talent',
      entity_id: talentId,
      outcome: 'success',
      source: 'api',
      metadata: { has_note: Boolean(normalizedNote) },
    });

    return ShortlistOutputSchema.parse({
      talent_id: talentId,
      shortlisted: true,
      note: normalizedNote ?? null,
    });
  }

  const db = await getMongoDb();
  await ensureParitySeed(db, resolvedCtx.company_id);

  await withTransaction(async (session) => {
    const result = await db
      .collection<Talent & { company_id: string }>('talents')
      .updateOne(
        { company_id: resolvedCtx.company_id, talent_id: talentId },
        { $set: { shortlisted: true } },
        { session },
      );

    if (result.matchedCount === 0) {
      throw new TalentNotFoundError(talentId);
    }

    const notesCollection = db.collection('shortlist_notes');
    if (normalizedNote) {
      await notesCollection.updateOne(
        { company_id: resolvedCtx.company_id, talent_id: talentId },
        {
          $set: {
            company_id: resolvedCtx.company_id,
            recruiter_id: resolvedCtx.recruiter_id,
            talent_id: talentId,
            note: normalizedNote,
            updated_at: new Date().toISOString(),
          },
        },
        { upsert: true, session },
      );
    } else {
      await notesCollection.deleteOne(
        { company_id: resolvedCtx.company_id, talent_id: talentId },
        { session },
      );
    }

    await recordAuditEvent(
      {
        ctx: resolvedCtx,
        action: 'talent.shortlisted',
        entity_type: 'talent',
        entity_id: talentId,
        outcome: 'success',
        source: 'api',
        metadata: { has_note: Boolean(normalizedNote) },
      },
      { session },
    );
  });

  return ShortlistOutputSchema.parse({
    talent_id: talentId,
    shortlisted: true,
    note: normalizedNote ?? null,
  });
}

export async function unshortlistTalent(
  talentId: string,
  ctx?: RequestContext,
): Promise<ShortlistResult> {
  const resolvedCtx = ctx ?? resolveImplicitContext();
  assertRole(resolvedCtx, ['admin', 'recruiter']);

  if (isMemoryStubMode()) {
    const talent = ecosystemStore.talents.find(
      (item) =>
        item.talent_id === talentId && getStubTalentCompany(item.talent_id) === resolvedCtx.company_id,
    );

    if (!talent) {
      throw new TalentNotFoundError(talentId);
    }

    talent.shortlisted = false;
    ecosystemStore.shortlistNotes.delete(talentId);

    await recordAuditEvent({
      ctx: resolvedCtx,
      action: 'talent.unshortlisted',
      entity_type: 'talent',
      entity_id: talentId,
      outcome: 'success',
      source: 'api',
    });

    return ShortlistOutputSchema.parse({
      talent_id: talentId,
      shortlisted: false,
      note: null,
    });
  }

  const db = await getMongoDb();
  await ensureParitySeed(db, resolvedCtx.company_id);

  await withTransaction(async (session) => {
    const result = await db
      .collection<Talent & { company_id: string }>('talents')
      .updateOne(
        { company_id: resolvedCtx.company_id, talent_id: talentId },
        { $set: { shortlisted: false } },
        { session },
      );

    if (result.matchedCount === 0) {
      throw new TalentNotFoundError(talentId);
    }

    await db
      .collection('shortlist_notes')
      .deleteOne({ company_id: resolvedCtx.company_id, talent_id: talentId }, { session });

    await recordAuditEvent(
      {
        ctx: resolvedCtx,
        action: 'talent.unshortlisted',
        entity_type: 'talent',
        entity_id: talentId,
        outcome: 'success',
        source: 'api',
      },
      { session },
    );
  });

  return ShortlistOutputSchema.parse({
    talent_id: talentId,
    shortlisted: false,
    note: null,
  });
}

export async function findAllInactiveTalentIds(
  ctx: RequestContext,
  session?: ClientSession,
): Promise<ReadonlySet<string>> {
  if (isMemoryStubMode()) {
    const identitiesByTalent = new Map<string, Array<Record<string, unknown>>>();

    for (const identity of ecosystemStore.externalIdentities) {
      if (identity.company_id !== ctx.company_id || typeof identity.talent_id !== 'string') {
        continue;
      }

      const identities = identitiesByTalent.get(identity.talent_id) ?? [];
      identities.push(identity);
      identitiesByTalent.set(identity.talent_id, identities);
    }

    return new Set(
      [...identitiesByTalent]
        .filter(
          ([, identities]) =>
            identities.length > 0 &&
            identities.every((identity) => identity.source_state === 'inactive'),
        )
        .map(([talentId]) => talentId),
    );
  }

  const db = await getMongoDb();
  const rows = await db
    .collection('talent_external_identities')
    .aggregate<{ talent_id: string }>(
      [
        { $match: { company_id: ctx.company_id } },
        {
          $group: {
            _id: '$talent_id',
            identity_count: { $sum: 1 },
            active_count: {
              $sum: {
                $cond: [{ $eq: ['$source_state', 'inactive'] }, 0, 1],
              },
            },
          },
        },
        { $match: { identity_count: { $gt: 0 }, active_count: 0 } },
        { $project: { _id: 0, talent_id: '$_id' } },
      ],
      { session },
    )
    .toArray();

  return new Set(rows.map((row) => row.talent_id));
}

export async function resolveTalentIdByName(
  talentName: string,
  ctx?: RequestContext,
): Promise<string | null> {
  const resolvedCtx = ctx ?? resolveImplicitContext();
  const normalizedName = talentName.trim().toLocaleLowerCase('pt-BR');

  if (isMemoryStubMode()) {
    const talent = ecosystemStore.talents.find((item) =>
      getStubTalentCompany(item.talent_id) === resolvedCtx.company_id &&
      item.display_name.toLocaleLowerCase('pt-BR') === normalizedName,
    );
    if (!talent) {
      const partial = ecosystemStore.talents.find((item) =>
        getStubTalentCompany(item.talent_id) === resolvedCtx.company_id &&
        item.display_name.toLocaleLowerCase('pt-BR').includes(normalizedName),
      );
      return partial?.talent_id ?? null;
    }
    return talent.talent_id;
  }

  const db = await getMongoDb();
  await ensureParitySeed(db, resolvedCtx.company_id);
  const talent = await db.collection<Talent & { company_id: string }>('talents').findOne(
    { company_id: resolvedCtx.company_id, display_name: { $regex: normalizedName, $options: 'i' } },
    { projection: { _id: 0, talent_id: 1 } },
  );
  return talent?.talent_id ?? null;
}

export async function searchTalents(
  filters: TalentSearchFilters = {},
  ctx?: RequestContext,
): Promise<Talent[]> {
  const resolvedCtx = ctx ?? resolveImplicitContext();
  const parsedFilters = TalentSearchFiltersSchema.parse(filters);

  if (isMemoryStubMode()) {
    return ecosystemStore.talents
      .filter(
        (talent) =>
          getStubTalentCompany(talent.talent_id) === resolvedCtx.company_id &&
          isTalentActiveInMemory(resolvedCtx.company_id, talent.talent_id) &&
          matchesTalentFilters(talent, parsedFilters),
      )
      .sort((left, right) => {
        if (left.talent_id < right.talent_id) return -1;
        if (left.talent_id > right.talent_id) return 1;
        return 0;
      })
      .map(projectTalent);
  }

  const db = await getMongoDb();
  await ensureParitySeed(db, resolvedCtx.company_id);

  const inactiveTalentIds = await findAllInactiveTalentIds(resolvedCtx);
  const query: Record<string, unknown> = { company_id: resolvedCtx.company_id };
  if (inactiveTalentIds.size > 0) {
    query.talent_id = { $nin: [...inactiveTalentIds] };
  }
  if (parsedFilters.seniority) {
    query.seniority = parsedFilters.seniority;
  }
  if (parsedFilters.shortlisted !== undefined) {
    query.shortlisted = parsedFilters.shortlisted;
  }

  const rows = await db
    .collection<Talent & { company_id: string }>('talents')
    .find(query, { projection: { _id: 0, company_id: 0 } })
    .sort({ talent_id: 1 })
    .toArray();

  return rows
    .filter((talent) => matchesTalentFilters(talent, parsedFilters))
    .map(projectTalent);
}
