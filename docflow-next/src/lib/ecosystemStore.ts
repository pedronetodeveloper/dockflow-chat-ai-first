import { jobs as jobParityFixtures } from '@/lib/fixtures/jobs';
import { talents as talentParityFixtures } from '@/lib/fixtures/talents';
import {
  captureMemoryValue,
  registerMemoryTransactionParticipant,
  withMemoryTransaction,
} from '@/lib/db/memoryTransactions';
import type {
  RestCheckpointV1,
  RestStoredConfig,
  RestD7Readiness,
  RestOperationLease,
  RestPreviewBinding,
  RestRateWindow,
} from '@/lib/integrations/restSchemas';

export type Talent = {
  talent_id: string;
  display_name: string;
  role: string;
  seniority: 'junior' | 'pleno' | 'senior' | 'staff';
  skills: string[];
  domains: string[];
  summary: string;
  availability: string;
  location: string;
  shortlisted: boolean;
  match_ats: number;
  source_updated_at?: string;
  sync_status?: 'synced' | 'new' | 'review';
};

export type Job = {
  job_id: string;
  title: string;
  team: string;
  seniority: 'junior' | 'pleno' | 'senior' | 'staff';
  skills: string[];
  location: string;
  status: 'aberta' | 'pausada' | 'fechada';
};

export type MatchWeights = {
  technical_skills: number;
  related_experience: number;
  seniority: number;
  location_availability: number;
  job_context: number;
};

export type Integration = {
  integration_id: string;
  display_name: string;
  source_type: 'csv' | 'rest' | 'oauth' | 'webhook';
  status: 'connected' | 'paused' | 'error';
  last_sync_at: string | null;
  next_sync_at: string | null;
  imported: number;
  created: number;
  updated: number;
  ignored: number;
  errors: number;
  rest_config?: RestStoredConfig | null;
  rest_checkpoint_v1?: RestCheckpointV1 | null;
  rest_preview?: RestPreviewBinding | null;
  rest_operation_epoch?: number;
  rest_active_operation?: RestOperationLease | null;
  rest_rate_window?: RestRateWindow | null;
  rest_readiness?: RestD7Readiness | null;
};

export type ProcessCandidate = {
  process_id: string;
  talent_id: string;
  display_name: string;
  job_id: string;
  stage: 'aplicado' | 'triagem' | 'entrevista' | 'avaliacao' | 'proposta' | 'contratado' | 'recusado';
};

const talents: Talent[] = talentParityFixtures.map((talent) => ({
  ...talent,
  skills: [...talent.skills],
  domains: [...talent.domains],
}));

const jobs: Job[] = jobParityFixtures.map((job) => ({
  ...job,
  skills: [...job.skills],
}));

const integrations: Integration[] = [];
const processes: ProcessCandidate[] = [
  { process_id: 'PROC_001', talent_id: 'TAL_042', display_name: 'Camila R.', job_id: 'JOB_101', stage: 'triagem' },
  { process_id: 'PROC_002', talent_id: 'TAL_071', display_name: 'Thiago M.', job_id: 'JOB_101', stage: 'entrevista' },
  { process_id: 'PROC_003', talent_id: 'TAL_055', display_name: 'Bruno T.', job_id: 'JOB_108', stage: 'aplicado' },
];
const weightVersions = new Map<string, MatchWeights & { version: number }>();
const shortlistNotes = new Map<string, string>();
const syncRuns: Array<Record<string, unknown>> = [];
const syncItems: Array<Record<string, unknown>> = [];
const fieldMappings: Array<Record<string, unknown>> = [];
const externalIdentities: Array<Record<string, unknown>> = [];
const webhookEvents: Array<Record<string, unknown>> = [];
const importBatches: Array<Record<string, unknown>> = [];
const importBatchRows: Array<Record<string, unknown>> = [];
const matchRankings: Array<Record<string, unknown>> = [];
const matchRankingItems: Array<Record<string, unknown>> = [];
const matchPresets: Array<Record<string, unknown>> = [];
const matchBatchApplies: Array<Record<string, unknown>> = [];
const processMovements: Array<Record<string, unknown>> = [];
const processNotes: Array<Record<string, unknown>> = [];
const processTasks: Array<Record<string, unknown>> = [];
const processInterviews: Array<Record<string, unknown>> = [];
const processNotifications: Array<Record<string, unknown>> = [];
const matchConfigHistory = new Map<
  string,
  Array<{
    config_id: string;
    company_id: string;
    job_id: string;
    version: number;
    weights: MatchWeights;
    is_active: boolean;
    created_by: string;
    created_at: string;
    source?: 'baseline' | 'manual' | 'preset' | 'batch';
    preset_id?: string | null;
    preset_version?: number | null;
    note?: string | null;
  }>
>();
const processVersions = new Map<
  string,
  {
    company_id: string;
    version: number;
    updated_at: string;
    owner_recruiter_id?: string | null;
    created_at?: string;
    stage_entered_at?: string;
    last_activity_at?: string;
    last_candidate_response_at?: string | null;
    next_action?: Record<string, unknown> | null;
    closed_at?: string | null;
    closed_reason?: string | null;
    previous_stage?: ProcessCandidate['stage'] | null;
  }
>();

export const ecosystemStore = {
  talents,
  jobs,
  integrations,
  processes,
  weightVersions,
  shortlistNotes,
  syncRuns,
  syncItems,
  fieldMappings,
  externalIdentities,
  webhookEvents,
  importBatches,
  importBatchRows,
  matchRankings,
  matchRankingItems,
  matchPresets,
  matchBatchApplies,
  processMovements,
  processNotes,
  processTasks,
  processInterviews,
  processNotifications,
  matchConfigHistory,
  processVersions,
};

registerMemoryTransactionParticipant('ecosystemStore', () =>
  captureMemoryValue(ecosystemStore),
);

export function withMemoryRestTransaction<T>(fn: () => Promise<T>): Promise<T> {
  return withMemoryTransaction(fn);
}
