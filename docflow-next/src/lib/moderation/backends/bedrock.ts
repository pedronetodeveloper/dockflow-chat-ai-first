import {
  ApplyGuardrailCommand,
  BedrockRuntimeClient,
  type ApplyGuardrailCommandOutput,
} from '@aws-sdk/client-bedrock-runtime';
import type { ModerationConfig } from '@/lib/moderation/config';
import {
  createDecision,
  type ModerationCategory,
  type ModerationDecision,
  type ModerationStage,
} from '@/lib/moderation/decision';

let cachedClient: { region: string; client: BedrockRuntimeClient } | null = null;

function getBedrockClient(region: string): BedrockRuntimeClient {
  if (!cachedClient || cachedClient.region !== region) {
    cachedClient = { region, client: new BedrockRuntimeClient({ region }) };
  }
  return cachedClient.client;
}

function mapAssessmentCategory(output: ApplyGuardrailCommandOutput): ModerationCategory {
  const assessment = output.assessments?.[0];
  if (assessment?.topicPolicy?.topics?.some((t) => t.action === 'BLOCKED')) {
    return 'policy';
  }
  if (assessment?.sensitiveInformationPolicy?.piiEntities?.length) {
    return 'pii';
  }
  if (assessment?.contentPolicy?.filters?.some((f) => f.type === 'PROMPT_ATTACK')) {
    return 'injection';
  }
  if (assessment?.contentPolicy?.filters?.length) {
    return 'toxicity';
  }
  return 'policy';
}

export async function moderateWithBedrock(
  text: string,
  stage: ModerationStage,
  config: ModerationConfig,
  signal: AbortSignal,
): Promise<ModerationDecision> {
  const started = performance.now();
  if (!config.bedrockGuardrailId) {
    throw new Error('DOCFLOW_BEDROCK_GUARDRAIL_ID is not configured');
  }

  const client = getBedrockClient(config.awsRegion);
  const command = new ApplyGuardrailCommand({
    guardrailIdentifier: config.bedrockGuardrailId,
    guardrailVersion: config.bedrockGuardrailVersion,
    source: stage === 'output' ? 'OUTPUT' : 'INPUT',
    content: [{ text: { text } }],
  });

  const response = await client.send(command, { abortSignal: signal });
  const latencyMs = performance.now() - started;

  if (response.action === 'GUARDRAIL_INTERVENED') {
    const outputText = response.outputs?.[0]?.text ?? null;
    const category = mapAssessmentCategory(response);
    if (category === 'pii' && outputText && outputText !== text) {
      return createDecision({
        action: 'redact',
        category: 'pii',
        redactedText: outputText,
        providerId: 'bedrock',
        latencyMs,
      });
    }
    return createDecision({
      action: 'block',
      category,
      providerId: 'bedrock',
      latencyMs,
    });
  }

  return createDecision({
    action: 'allow',
    providerId: 'bedrock',
    latencyMs,
  });
}
