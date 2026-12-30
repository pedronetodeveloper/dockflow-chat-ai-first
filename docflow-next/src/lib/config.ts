export const DEFAULT_GATEWAY_MODEL = 'google/gemini-2.5-flash';
export const DEFAULT_MAX_TOOL_ITERATIONS = 8;

export const AGENT_TOOL_NAMES = [
  'job_get',
  'job_list',
  'job_matches',
  'match_explain',
  'job_open',
  'job_close',
  'talent_search',
  'talent_get_profile',
  'talent_shortlist',
  'talent_register_from_document',
  'document_search',
  'rag_search',
  'recruitment_brief',
  'process_next_actions',
  'integration_health',
  'talent_comparison',
  'audit_summary',
] as const;

export type AgentToolName = (typeof AGENT_TOOL_NAMES)[number];

export const CONFIRM_REQUIRED_TOOLS = new Set<string>([
  'job_open',
  'job_close',
  'talent_register_from_document',
]);

export function envFlag(name: string): boolean {
  const raw = process.env[name] ?? '';
  return ['1', 'true', 'yes', 'on'].includes(raw.trim().toLowerCase());
}

export function getConfig() {
  const rawModel = process.env.GEMINI_MODEL?.trim();
  const gatewayModel = rawModel
    ? rawModel.includes('/')
      ? rawModel
      : `google/${rawModel}`
    : DEFAULT_GATEWAY_MODEL;

  return {
    externalMcpUrl: process.env.DOCFLOW_EXTERNAL_MCP_URL?.trim() || undefined,
    gatewayModel,
    llmStub: envFlag('DOCFLOW_LLM_STUB'),
    maxToolIterations: Number(process.env.AGENT_MAX_TOOL_ITERATIONS ?? DEFAULT_MAX_TOOL_ITERATIONS),
  };
}
