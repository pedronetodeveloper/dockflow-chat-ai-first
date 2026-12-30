import type { Db } from 'mongodb';
import { getDefaultCompanyId } from '@/lib/auth/context';
import { jobs as jobParityFixtures } from '@/lib/fixtures/jobs';
import { talents as talentParityFixtures } from '@/lib/fixtures/talents';

interface SeedGlobalCache {
  __docflowParitySeedPromises?: Map<string, Promise<void>>;
}

const globalForSeed = globalThis as typeof globalThis & SeedGlobalCache;

const INITIAL_PROCESS_FIXTURES = [
  {
    process_id: 'PROC_001',
    talent_id: 'TAL_042',
    display_name: 'Camila R.',
    job_id: 'JOB_101',
    stage: 'triagem',
  },
  {
    process_id: 'PROC_002',
    talent_id: 'TAL_071',
    display_name: 'Thiago M.',
    job_id: 'JOB_101',
    stage: 'entrevista',
  },
  {
    process_id: 'PROC_003',
    talent_id: 'TAL_055',
    display_name: 'Bruno T.',
    job_id: 'JOB_108',
    stage: 'aplicado',
  },
] as const;

async function runParitySeed(db: Db, companyId: string): Promise<void> {
  const talentsCollection = db.collection('talents');
  if (
    (await talentsCollection.countDocuments({ company_id: companyId }, { limit: 1 })) === 0 &&
    talentParityFixtures.length > 0
  ) {
    await talentsCollection.bulkWrite(
      talentParityFixtures.map((talent) => ({
        updateOne: {
          filter: { company_id: companyId, talent_id: talent.talent_id },
          update: {
            $setOnInsert: {
              ...talent,
              company_id: companyId,
              skills: [...talent.skills],
              domains: [...talent.domains],
            },
          },
          upsert: true,
        },
      })),
      { ordered: false },
    );
  }

  const jobsCollection = db.collection('jobs');
  if (
    (await jobsCollection.countDocuments({ company_id: companyId }, { limit: 1 })) === 0 &&
    jobParityFixtures.length > 0
  ) {
    await jobsCollection.bulkWrite(
      jobParityFixtures.map((job) => ({
        updateOne: {
          filter: { company_id: companyId, job_id: job.job_id },
          update: {
            $setOnInsert: {
              ...job,
              company_id: companyId,
              skills: [...job.skills],
            },
          },
          upsert: true,
        },
      })),
      { ordered: false },
    );
  }

  const processesCollection = db.collection('processes');
  if (
    (await processesCollection.countDocuments({ company_id: companyId }, { limit: 1 })) === 0 &&
    INITIAL_PROCESS_FIXTURES.length > 0
  ) {
    const now = new Date().toISOString();
    await processesCollection.bulkWrite(
      INITIAL_PROCESS_FIXTURES.map((processItem) => ({
        updateOne: {
          filter: { company_id: companyId, process_id: processItem.process_id },
          update: {
            $setOnInsert: {
              ...processItem,
              company_id: companyId,
              owner_recruiter_id: null,
              version: 1,
              updated_at: now,
              created_at: now,
              stage_entered_at: now,
              last_activity_at: now,
              last_candidate_response_at: null,
              next_action: null,
              closed_at: null,
              closed_reason: null,
              previous_stage: null,
            },
          },
          upsert: true,
        },
      })),
      { ordered: false },
    );
  }
}

export async function ensureParitySeed(db: Db, companyId = getDefaultCompanyId()): Promise<void> {
  if (!globalForSeed.__docflowParitySeedPromises) {
    globalForSeed.__docflowParitySeedPromises = new Map();
  }

  let promise = globalForSeed.__docflowParitySeedPromises.get(companyId);
  if (!promise) {
    promise = runParitySeed(db, companyId).catch((error) => {
      globalForSeed.__docflowParitySeedPromises?.delete(companyId);
      throw error;
    });
    globalForSeed.__docflowParitySeedPromises.set(companyId, promise);
  }

  await promise;
}

export function resetParitySeedFlag(): void {
  globalForSeed.__docflowParitySeedPromises = undefined;
}
