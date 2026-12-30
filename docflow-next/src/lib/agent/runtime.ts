import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { tool, type LanguageModel, type ToolSet, type UIMessage } from 'ai';
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import { z } from 'zod';
import { createLocalDocumentTools } from '@/lib/agent/tools/documentTools';
import { createLocalOperationalTools } from '@/lib/agent/tools/operationalTools';
import { createLocalJobTools } from '@/lib/agent/tools/jobTools';
import { createLocalMatchTools } from '@/lib/agent/tools/matchTools';
import { createLocalTalentTools } from '@/lib/agent/tools/talentTools';
import type { RequestContext } from '@/lib/auth/context';
import { getConfig } from '@/lib/config';
import { connectDocflowMcp } from '@/lib/mcp/client';

export function extractLastUserText(messages: UIMessage[], fallbackMessage?: string): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg?.role === 'user') {
      const textParts = (msg.parts ?? [])
        .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
        .map((p) => p.text);
      if (textParts.length > 0) {
        return textParts.join('\n').trim();
      }
    }
  }
  return (fallbackMessage ?? '').trim();
}

export function createStubLanguageModel(replyText = 'Shortlist pronta para JOB_101: TAL_042 (score 99).'): LanguageModel {
  const usage = {
    inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 10, text: 10, reasoning: 0 },
  };

  return new MockLanguageModelV3({
    doGenerate: async () => ({
      content: [{ type: 'text', text: replyText }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage,
      warnings: [],
    }),
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: 'text-start', id: 'txt-1' },
          { type: 'text-delta', id: 'txt-1', delta: replyText },
          { type: 'text-end', id: 'txt-1' },
          {
            type: 'finish',
            finishReason: { unified: 'stop', raw: 'stop' },
            usage,
          },
        ],
      }),
    }),
  });
}

export function createStubTools(): ToolSet {
  return {
    job_matches: tool({
      description: 'Match ATS para a vaga',
      inputSchema: z.object({ job_id: z.string() }),
      execute: async ({ job_id }) => ({
        job_id,
        matches: [{ talent_id: 'TAL_042', score: 99, skills: ['Python', 'AWS'] }],
      }),
    }),
    talent_search: tool({
      description: 'Busca talentos no pool',
      inputSchema: z.object({ q: z.string().optional() }),
      execute: async () => ({
        talents: [{ talent_id: 'TAL_042', display_name: 'MR.ROBOT Silva', score: 99 }],
      }),
    }),
  };
}

export function createLocalAgentTools({
  sessionId,
  ctx,
}: { sessionId?: string; ctx?: RequestContext } = {}): ToolSet {
  return {
    ...createLocalJobTools({ ctx }),
    ...createLocalTalentTools({ sessionId, ctx }),
    ...createLocalMatchTools({ ctx }),
    ...createLocalDocumentTools({ sessionId, ctx }),
    ...createLocalOperationalTools({ ctx }),
  };
}

function resolveLanguageModel(gatewayModel: string): LanguageModel {
  if (process.env.AI_GATEWAY_API_KEY?.trim()) {
    return gatewayModel;
  }

  const googleApiKey =
    process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim();

  if (googleApiKey) {
    const google = createGoogleGenerativeAI({ apiKey: googleApiKey });
    const modelId = gatewayModel.replace(/^google\//, '');
    return google(modelId);
  }

  return gatewayModel;
}

export async function resolveAgentRuntime({
  sessionId,
  ctx,
}: { sessionId?: string; ctx?: RequestContext } = {}): Promise<{
  model: LanguageModel;
  tools: ToolSet;
  close: () => Promise<void>;
}> {
  const cfg = getConfig();

  if (cfg.llmStub) {
    throw new Error('DOCFLOW_LLM_STUB não é permitido em runtime. Execute testes com o modelo stub nos testes, não no servidor.');
  }

  const model = resolveLanguageModel(cfg.gatewayModel);
  const localTools = createLocalAgentTools({ sessionId, ctx });
  const externalMcpUrl = cfg.externalMcpUrl;

  if (externalMcpUrl) {
    const mcp = await connectDocflowMcp(externalMcpUrl);
    return {
      model,
      tools: {
        ...mcp.tools,
        ...localTools,
      },
      close: mcp.close,
    };
  }

  return {
    model,
    tools: localTools,
    close: async () => {},
  };
}
