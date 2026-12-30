import {
  ToolLoopAgent,
  stepCountIs,
  type InferAgentUIMessage,
  type LanguageModel,
  type ToolLoopAgentOnStepFinishCallback,
  type ToolSet,
} from 'ai';
import { getConfig } from '@/lib/config';
import { PLAN_SYSTEM } from '@/lib/agent/prompts';

export interface CreateTalentAgentOptions<TOOLS extends ToolSet = ToolSet> {
  tools: TOOLS;
  model?: LanguageModel;
  instructions?: string;
  maxToolIterations?: number;
  onStepFinish?: ToolLoopAgentOnStepFinishCallback<TOOLS>;
}

export function createTalentAgent<TOOLS extends ToolSet = ToolSet>({
  tools,
  model,
  instructions = PLAN_SYSTEM,
  maxToolIterations = getConfig().maxToolIterations,
  onStepFinish,
}: CreateTalentAgentOptions<TOOLS>) {
  const resolvedModel: LanguageModel = model ?? getConfig().gatewayModel;

  return new ToolLoopAgent({
    model: resolvedModel,
    instructions,
    tools,
    stopWhen: stepCountIs(maxToolIterations),
    onStepFinish,
  });
}

export type TalentAgentUIMessage<TOOLS extends ToolSet = ToolSet> = InferAgentUIMessage<
  ReturnType<typeof createTalentAgent<TOOLS>>
>;
