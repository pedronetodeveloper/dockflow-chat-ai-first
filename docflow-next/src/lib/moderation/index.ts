import { CircuitBreaker, withTimeout } from '@/lib/moderation/circuit';
import { getModerationConfig, type ModerationConfig } from '@/lib/moderation/config';
import { createDecision, type ModerationDecision, type ModerationStage } from '@/lib/moderation/decision';
import { moderateWithBedrock } from '@/lib/moderation/backends/bedrock';
import { moderateWithRegex } from '@/lib/moderation/backends/regex';
import { moderateWithStub } from '@/lib/moderation/backends/stub';

export {
  extractTalentIds,
  filterUngrounded,
  maskText,
  piiFields,
} from '@/lib/moderation/backends/regex';
export * from '@/lib/moderation/decision';
export * from '@/lib/moderation/config';

const sharedBreaker = new CircuitBreaker(5, 30);

export interface ModerateOptions {
  stage?: ModerationStage;
  locale?: string;
  config?: ModerationConfig;
  breaker?: CircuitBreaker;
}

export async function moderate(
  text: string,
  options: ModerateOptions = {},
): Promise<ModerationDecision> {
  const stage = options.stage ?? 'input';
  const config = options.config ?? getModerationConfig();
  const breaker = options.breaker ?? sharedBreaker;

  if (config.provider === 'stub') {
    return moderateWithStub(text, stage);
  }

  if (config.provider === 'regex') {
    return moderateWithRegex(text, stage);
  }

  // Bedrock provider with circuit breaker and regex fallback
  if (breaker.isOpen()) {
    const fallback = moderateWithRegex(text, stage);
    return createDecision({
      ...fallback,
      fallbackReason: 'circuit_open',
    });
  }

  const timeoutMs = stage === 'output' ? config.timeoutOutMs : config.timeoutInMs;

  try {
    const decision = await withTimeout(
      (signal) => moderateWithBedrock(text, stage, config, signal),
      timeoutMs,
    );
    breaker.recordSuccess();

    // Also enforce local regex guardrails in case Bedrock allows local Brazilian PII/injection patterns
    if (decision.action === 'allow') {
      const localCheck = moderateWithRegex(text, stage);
      if (localCheck.action !== 'allow') {
        return localCheck;
      }
    }
    return decision;
  } catch (err) {
    breaker.recordFailure();
    const fallback = moderateWithRegex(text, stage);
    return createDecision({
      ...fallback,
      fallbackReason: err instanceof Error ? err.message : 'bedrock_error',
    });
  }
}
