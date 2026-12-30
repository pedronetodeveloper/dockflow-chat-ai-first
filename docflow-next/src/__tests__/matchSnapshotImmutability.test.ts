import type { ClientSession, Db } from 'mongodb';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as explainRoute from '@/app/api/jobs/[jobId]/matches/explain/[talentId]/route';
import * as historyRoute from '@/app/api/jobs/[jobId]/matches/history/route';
import { GET as getJobMatchesRoute } from '@/app/api/jobs/[jobId]/matches/route';
import { signAuthToken, type RequestContext } from '@/lib/auth/context';
import * as mongoModule from '@/lib/db/mongo';
import * as transactionsModule from '@/lib/db/transactions';
import { ecosystemStore } from '@/lib/ecosystemStore';
import { resetStubJobCompanies } from '@/lib/jobs';
import { saveMatchConfig } from '@/lib/matchConfigs';
import { resetStubMatchPresets } from '@/lib/matching/presets';
import {
  getLatestRankingWithItems,
  listRankingHistory,
  recalculateJobMatches,
  resetStubMatchRankings,
} from '@/lib/matching/rankings';
import {
  DEFAULT_MATCH_WEIGHTS,
  MATCH_ALGORITHM_VERSION,
} from '@/lib/matching/schemas';
import { resetMemoryAuditLogs } from '@/lib/security/audit';
import { resetMemoryLtm } from '@/lib/session/ltm';
import { resetStubTalentCompanies } from '@/lib/talents';

const TEST_AUTH_SECRET = 'test-auth-secret-phase3-snapshot-ok';

const defaultCtx: RequestContext = {
  company_id: 'default',
  recruiter_id: 'MR.ROBOT',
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

function createTrackingMockDb() {
  const accessedCollections = new Set<string>();
  const store = new Map<string, Array<Record<string, unknown>>>();

  const getRows = (name: string) => {
    let rows = store.get(name);
    if (!rows) {
      rows = [];
      store.set(name, rows);
    }
    return rows;
  };

  getRows('jobs').push({
    company_id: 'default',
    job_id: 'JOB_101',
    title: 'Backend Python · onboarding',
    team: 'DocFlow Platform',
    seniority: 'senior',
    skills: ['Python', 'AWS', 'FastAPI', 'serverless'],
    location: 'Remoto BR',
    status: 'aberta',
  });
  getRows('talents').push({
    company_id: 'default',
    talent_id: 'TAL_042',
    display_name: 'Camila R.',
    role: 'Backend Engineer',
    seniority: 'senior',
    skills: ['Python', 'AWS', 'FastAPI', 'serverless'],
    domains: ['onboarding'],
    summary: 'Backend',
    availability: 'imediata',
    location: 'São Paulo · remoto BR',
    shortlisted: false,
    match_ats: 92,
  });
  getRows('processes').push({
    company_id: 'default',
    process_id: 'PROC_SEED',
  });

  const makeCursor = (rows: Array<Record<string, unknown>>) => {
    let result = [...rows];
    const cursor = {
      sort(spec: Record<string, number>) {
        const entries = Object.entries(spec);
        result.sort((a, b) => {
          for (const [key, dir] of entries) {
            const av = a[key];
            const bv = b[key];
            if (av === bv) continue;
            if (typeof av === 'number' && typeof bv === 'number') {
              return dir >= 0 ? av - bv : bv - av;
            }
            const as = String(av ?? '');
            const bs = String(bv ?? '');
            return dir >= 0 ? as.localeCompare(bs) : bs.localeCompare(as);
          }
          return 0;
        });
        return cursor;
      },
      limit(count: number) {
        result = result.slice(0, count);
        return cursor;
      },
      async toArray() {
        return result.map((doc) => ({ ...doc }));
      },
    };
    return cursor;
  };

  const matches = (doc: Record<string, unknown>, query: Record<string, unknown>) => {
    for (const [key, expected] of Object.entries(query)) {
      if (doc[key] !== expected) return false;
    }
    return true;
  };

  const db = {
    collection(name: string) {
      accessedCollections.add(name);
      return {
        async findOne(query: Record<string, unknown>) {
          const found = getRows(name).find((doc) => matches(doc, query));
          return found ? { ...found } : null;
        },
        find(query: Record<string, unknown>) {
          return makeCursor(getRows(name).filter((doc) => matches(doc, query)));
        },
        async countDocuments(query: Record<string, unknown>) {
          return getRows(name).filter((doc) => matches(doc, query)).length;
        },
        async insertOne(doc: Record<string, unknown>) {
          getRows(name).push({ ...doc });
          return { acknowledged: true };
        },
        async insertMany(docs: Array<Record<string, unknown>>) {
          for (const doc of docs) {
            getRows(name).push({ ...doc });
          }
          return { acknowledged: true };
        },
        async bulkWrite() {
          return { ok: 1 };
        },
        async updateMany(query: Record<string, unknown>, update: { $set?: Record<string, unknown> }) {
          let modifiedCount = 0;
          for (const doc of getRows(name)) {
            if (matches(doc, query) && update.$set) {
              Object.assign(doc, update.$set);
              modifiedCount += 1;
            }
          }
          return { modifiedCount };
        },
      };
    },
  } as unknown as Db;

  return { db, accessedCollections };
}

describe('match snapshot immutability, history diff, and API contract separation', () => {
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
    resetMemoryLtm();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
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
    resetMemoryLtm();
  });

  it('creates linked immutable snapshots on recalculate:true and keeps prior snapshots byte-identical', async () => {
    const firstRun = await recalculateJobMatches(defaultCtx, 'JOB_101');
    expect(firstRun.ranking.ranking_version).toBe(1);
    expect(firstRun.ranking.previous_ranking_id).toBeNull();
    expect(firstRun.ranking.weights).toEqual(DEFAULT_MATCH_WEIGHTS);
    expect(firstRun.ranking.algorithm_version).toBe(MATCH_ALGORITHM_VERSION);

    const v1Snapshot = JSON.stringify(
      await getLatestRankingWithItems(defaultCtx, 'JOB_101', { rankingVersion: 1 }),
    );

    const newWeightsV2 = {
      technical_skills: 100,
      related_experience: 0,
      seniority: 0,
      location_availability: 0,
      job_context: 0,
    };

    const savedV2 = await saveMatchConfig(defaultCtx, 'JOB_101', {
      ...newWeightsV2,
      recalculate: true,
    });
    expect(savedV2.version).toBe(2);
    expect(savedV2.ranking_version).toBe(2);
    expect(savedV2.ranking_id).toBeDefined();

    const v2Data = await getLatestRankingWithItems(defaultCtx, 'JOB_101', {
      rankingVersion: 2,
    });
    expect(v2Data.ranking?.ranking_id).toBe(savedV2.ranking_id);
    expect(v2Data.ranking?.previous_ranking_id).toBe(firstRun.ranking.ranking_id);
    expect(v2Data.ranking?.weights).toEqual(newWeightsV2);
    expect(v2Data.ranking?.algorithm_version).toBe(MATCH_ALGORITHM_VERSION);

    const v1ByTalent = new Map(firstRun.items.map((item) => [item.talent_id, item]));
    for (const item of v2Data.items) {
      const prev = v1ByTalent.get(item.talent_id);
      expect(prev).toBeDefined();
      expect(item.previous_rank).toBe(prev!.rank);
      expect(item.rank_delta).toBe(prev!.rank - item.rank);
      expect(item.previous_score).toBe(prev!.score);
      expect(item.score_delta).toBe(item.score - prev!.score);
    }

    const v2Snapshot = JSON.stringify(v2Data);

    await saveMatchConfig(defaultCtx, 'JOB_101', {
      technical_skills: 10,
      related_experience: 10,
      seniority: 60,
      location_availability: 10,
      job_context: 10,
      recalculate: true,
      expected_version: 2,
    });

    const v1AfterV3 = JSON.stringify(
      await getLatestRankingWithItems(defaultCtx, 'JOB_101', { rankingVersion: 1 }),
    );
    const v2AfterV3 = JSON.stringify(
      await getLatestRankingWithItems(defaultCtx, 'JOB_101', { rankingVersion: 2 }),
    );

    expect(v1AfterV3).toBe(v1Snapshot);
    expect(v2AfterV3).toBe(v2Snapshot);
  });

  it('computes accurate diffs in listRankingHistory with fromVersion and toVersion', async () => {
    const r1 = await recalculateJobMatches(defaultCtx, 'JOB_101');
    await saveMatchConfig(defaultCtx, 'JOB_101', {
      technical_skills: 100,
      related_experience: 0,
      seniority: 0,
      location_availability: 0,
      job_context: 0,
      recalculate: true,
    });
    const r2 = await getLatestRankingWithItems(defaultCtx, 'JOB_101', {
      rankingVersion: 2,
    });

    const history = await listRankingHistory(defaultCtx, 'JOB_101', {
      fromVersion: 1,
      toVersion: 2,
    });

    expect(history.rankings).toHaveLength(2);
    expect(history.rankings.map((entry) => entry.ranking_version)).toEqual([2, 1]);
    expect(history.diff).toBeDefined();
    expect(history.diff!.from_version).toBe(1);
    expect(history.diff!.to_version).toBe(2);
    expect(history.diff!.avg_score_before).toBe(r1.ranking.avg_score);
    expect(history.diff!.avg_score_after).toBe(r2.ranking!.avg_score);

    const movedUp = history.diff!.items.filter(
      (item) => item.rank_delta !== null && item.rank_delta > 0,
    ).length;
    const movedDown = history.diff!.items.filter(
      (item) => item.rank_delta !== null && item.rank_delta < 0,
    ).length;
    const unchanged = history.diff!.items.length - movedUp - movedDown;

    expect(history.diff!.moved_up).toBe(movedUp);
    expect(history.diff!.moved_down).toBe(movedDown);
    expect(history.diff!.unchanged).toBe(unchanged);

    const r1ByTalent = new Map(r1.items.map((item) => [item.talent_id, item]));
    const r2ByTalent = new Map(r2.items.map((item) => [item.talent_id, item]));
    for (const diffItem of history.diff!.items) {
      const fromItem = r1ByTalent.get(diffItem.talent_id)!;
      const toItem = r2ByTalent.get(diffItem.talent_id)!;
      expect(diffItem.from_rank).toBe(fromItem.rank);
      expect(diffItem.to_rank).toBe(toItem.rank);
      expect(diffItem.rank_delta).toBe(fromItem.rank - toItem.rank);
      expect(diffItem.from_score).toBe(fromItem.score);
      expect(diffItem.to_score).toBe(toItem.score);
      expect(diffItem.score_delta).toBe(toItem.score - fromItem.score);
    }
  });

  it('never touches match_results (chat LTM) during saveMatchConfig or recalculateJobMatches', async () => {
    vi.stubEnv('DOCFLOW_MEMORY_STUB', '');
    const mock = createTrackingMockDb();

    vi.spyOn(mongoModule, 'getMongoDb').mockResolvedValue(mock.db);
    vi.spyOn(transactionsModule, 'withTransaction').mockImplementation(
      async <T,>(fn: (session: ClientSession | undefined) => Promise<T>) => fn(undefined),
    );

    await saveMatchConfig(defaultCtx, 'JOB_101', {
      technical_skills: 60,
      related_experience: 10,
      seniority: 10,
      location_availability: 10,
      job_context: 10,
      recalculate: true,
    });

    expect(mock.accessedCollections.has('match_configs')).toBe(true);
    expect(mock.accessedCollections.has('match_rankings')).toBe(true);
    expect(mock.accessedCollections.has('match_ranking_items')).toBe(true);
    expect(mock.accessedCollections.has('match_results')).toBe(false);
  });

  it('keeps default GET /api/jobs/[jobId]/matches payload to 8 keys and returns full breakdown for ?explain=1', async () => {
    const headers = makeBearerHeader(defaultCtx);

    await recalculateJobMatches(defaultCtx, 'JOB_101');

    const defaultRes = await getJobMatchesRoute(
      new NextRequest('http://localhost/api/jobs/JOB_101/matches', { headers }),
      { params: Promise.resolve({ jobId: 'JOB_101' }) },
    );
    expect(defaultRes.status).toBe(200);
    const defaultBody = (await defaultRes.json()) as {
      job_id: string;
      matches: Array<Record<string, unknown>>;
    };
    expect(defaultBody.job_id).toBe('JOB_101');
    expect(defaultBody.matches.length).toBeGreaterThan(0);
    for (const match of defaultBody.matches) {
      expect(Object.keys(match).sort()).toEqual([
        'display_name',
        'location',
        'match_ats',
        'role',
        'seniority',
        'shortlisted',
        'skills',
        'talent_id',
      ]);
    }

    const explainRes = await getJobMatchesRoute(
      new NextRequest('http://localhost/api/jobs/JOB_101/matches?explain=1', { headers }),
      { params: Promise.resolve({ jobId: 'JOB_101' }) },
    );
    expect(explainRes.status).toBe(200);
    const explainBody = (await explainRes.json()) as {
      job_id: string;
      ranking: Record<string, unknown> | null;
      matches: Array<Record<string, unknown>>;
    };
    expect(explainBody.job_id).toBe('JOB_101');
    expect(explainBody.ranking).not.toBeNull();
    expect(explainBody.ranking).toMatchObject({
      job_id: 'JOB_101',
      ranking_version: 1,
      algorithm_version: MATCH_ALGORITHM_VERSION,
    });
    expect(explainBody.matches.length).toBeGreaterThan(0);
    const firstExplain = explainBody.matches[0]!;
    expect(Array.isArray(firstExplain.factors)).toBe(true);
    expect((firstExplain.factors as unknown[]).length).toBe(5);
    expect(firstExplain.gaps).toBeDefined();
    expect(firstExplain.confidence).toBeDefined();
    expect(typeof firstExplain.score).toBe('number');
    expect(typeof firstExplain.rank).toBe('number');
  });

  it('exposes no PUT, PATCH, or DELETE handlers on ranking history or explain routes', () => {
    expect('GET' in historyRoute).toBe(true);
    expect('PUT' in historyRoute).toBe(false);
    expect('PATCH' in historyRoute).toBe(false);
    expect('DELETE' in historyRoute).toBe(false);

    expect('GET' in explainRoute).toBe(true);
    expect('PUT' in explainRoute).toBe(false);
    expect('PATCH' in explainRoute).toBe(false);
    expect('DELETE' in explainRoute).toBe(false);
  });
});
