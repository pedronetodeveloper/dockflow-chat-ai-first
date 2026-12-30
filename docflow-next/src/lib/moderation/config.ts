import { envFlag } from '@/lib/config';

export type ModerationProviderName = 'regex' | 'stub' | 'bedrock';

export interface ModerationConfig {
  provider: ModerationProviderName;
  stub: boolean;
  bedrockGuardrailId: string;
  bedrockGuardrailVersion: string;
  awsRegion: string;
  timeoutInMs: number;
  timeoutOutMs: number;
  cbFailures: number;
  cbWindowSeconds: number;
  toxicityBlock: number;
  toxicityFlag: number;
  toxicityFailOpen: boolean;
  auditTtlDays: number;
}

export function getModerationConfig(): ModerationConfig {
  const llmStub = envFlag('DOCFLOW_LLM_STUB');
  const modStub = envFlag('DOCFLOW_MODERATION_STUB') || llmStub;
  const rawProvider = (process.env.DOCFLOW_MODERATION_PROVIDER ?? 'regex').trim().toLowerCase();

  let provider: ModerationProviderName = 'regex';
  if (modStub || rawProvider === 'stub') {
    provider = 'stub';
  } else if (rawProvider === 'bedrock') {
    provider = 'bedrock';
  }

  return {
    provider,
    stub: modStub,
    bedrockGuardrailId: process.env.DOCFLOW_BEDROCK_GUARDRAIL_ID ?? '',
    bedrockGuardrailVersion: process.env.DOCFLOW_BEDROCK_GUARDRAIL_VERSION ?? 'DRAFT',
    awsRegion: process.env.AWS_REGION ?? 'us-east-1',
    timeoutInMs: Number(process.env.DOCFLOW_MODERATION_TIMEOUT_IN_MS ?? 800),
    timeoutOutMs: Number(process.env.DOCFLOW_MODERATION_TIMEOUT_OUT_MS ?? 1200),
    cbFailures: Number(process.env.DOCFLOW_MODERATION_CB_FAILURES ?? 5),
    cbWindowSeconds: Number(process.env.DOCFLOW_MODERATION_CB_WINDOW_S ?? 30),
    toxicityBlock: Number(process.env.DOCFLOW_MODERATION_TOXICITY_BLOCK ?? 0.85),
    toxicityFlag: Number(process.env.DOCFLOW_MODERATION_TOXICITY_FLAG ?? 0.5),
    toxicityFailOpen:
      (process.env.DOCFLOW_MODERATION_TOXICITY_ON_ERROR ?? 'fail_open').toLowerCase() !==
      'fail_closed',
    auditTtlDays: Number(process.env.DOCFLOW_MODERATION_TTL_DAYS ?? 90),
  };
}
