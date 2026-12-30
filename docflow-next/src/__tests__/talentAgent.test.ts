import { describe, expect, it } from 'vitest';
import { tool } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';
import { z } from 'zod';
import { createTalentAgent } from '@/lib/agent/talentAgent';
import { ShortlistSchema } from '@/lib/agent/schemas';
import { filterAgentTools } from '@/lib/mcp/client';
import { AGENT_TOOL_NAMES } from '@/lib/config';

describe('filterAgentTools', () => {
  it('keeps only the approved local AGENT_TOOL_NAMES', () => {
    const fakeTools = {
      job_get: tool({ description: 'get job', inputSchema: z.object({ job_id: z.string() }) }),
      talent_search: tool({ description: 'search', inputSchema: z.object({ q: z.string() }) }),
      talent_delete: tool({ description: 'forbidden', inputSchema: z.object({ id: z.string() }) }),
      unknown_tool: tool({ description: 'forbidden', inputSchema: z.object({}) }),
    };

    const filtered = filterAgentTools(fakeTools);
    expect(Object.keys(filtered)).toEqual(['job_get', 'talent_search']);
    expect(AGENT_TOOL_NAMES).toContain('rag_search');
    expect(AGENT_TOOL_NAMES).toContain('recruitment_brief');
    expect(AGENT_TOOL_NAMES).toContain('process_next_actions');
    expect(AGENT_TOOL_NAMES).toContain('integration_health');
    expect(AGENT_TOOL_NAMES).toContain('talent_comparison');
    expect(AGENT_TOOL_NAMES).toContain('audit_summary');
  });
});

describe('ShortlistSchema', () => {
  it('validates a grounded shortlist envelope', () => {
    const parsed = ShortlistSchema.parse({
      job_id: 'JOB_101',
      reply: 'Encontrei 1 candidato aderente.',
      candidates: [
        {
          talent_id: 'TAL_042',
          display_name: 'Dev Python Sênior',
          role: 'Backend Engineer',
          seniority: 'Sênior',
          score: 99,
          skills: ['Python', 'AWS'],
          reason: 'Match ATS 99',
        },
      ],
      citations: ['JOB_101', 'TAL_042'],
    });

    expect(parsed.candidates[0]?.talent_id).toBe('TAL_042');
    expect(parsed.candidates[0]?.score).toBe(99);
    expect(parsed.refused).toBe(false);
  });
});

describe('createTalentAgent with MockLanguageModelV3', () => {
  it('executes a tool call loop and produces final response without network', async () => {
    let callCount = 0;

    const mockModel = new MockLanguageModelV3({
      doGenerate: async () => {
        callCount += 1;
        if (callCount === 1) {
          return {
            content: [
              {
                type: 'tool-call',
                toolCallId: 'call_1',
                toolName: 'job_matches',
                input: JSON.stringify({ job_id: 'JOB_101' }),
              },
            ],
            finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
            usage: {
              inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 5, text: 5, reasoning: 0 },
            },
            warnings: [],
          };
        }

        return {
          content: [
            {
              type: 'text',
              text: 'Shortlist pronta para JOB_101: TAL_042 (score 99).',
            },
          ],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: {
            inputTokens: { total: 20, noCache: 20, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 15, text: 15, reasoning: 0 },
          },
          warnings: [],
        };
      },
    });

    const tools = {
      job_matches: tool({
        description: 'Match ATS para a vaga',
        inputSchema: z.object({ job_id: z.string() }),
        execute: async ({ job_id }) => ({
          job_id,
          matches: [{ talent_id: 'TAL_042', score: 99, skills: ['Python', 'AWS'] }],
        }),
      }),
    };

    const agent = createTalentAgent({
      model: mockModel,
      tools,
      maxToolIterations: 8,
    });

    const result = await agent.generate({
      prompt: 'Monte a shortlist para JOB_101',
    });

    expect(callCount).toBe(2);
    expect(result.text).toContain('TAL_042');
    expect(result.steps).toHaveLength(2);
  });
});
