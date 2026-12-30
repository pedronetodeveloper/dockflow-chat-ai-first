import { createDecision, type ModerationDecision, type ModerationStage } from '@/lib/moderation/decision';
import { moderateWithRegex } from '@/lib/moderation/backends/regex';

export function moderateWithStub(text: string, stage: ModerationStage): ModerationDecision {
  const decision = moderateWithRegex(text, stage);
  return createDecision({
    ...decision,
    providerId: 'stub',
  });
}
