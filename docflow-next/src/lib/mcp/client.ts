import { createMCPClient, type MCPClient } from '@ai-sdk/mcp';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { ToolSet } from 'ai';
import { AGENT_TOOL_NAMES } from '@/lib/config';

export function filterAgentTools(allTools: ToolSet): ToolSet {
  const allowed = new Set<string>(AGENT_TOOL_NAMES);
  const filtered: ToolSet = {};

  for (const [name, toolDef] of Object.entries(allTools)) {
    if (allowed.has(name)) {
      filtered[name] = toolDef;
    }
  }

  return filtered;
}

export function filterExternalAgentTools(allTools: ToolSet): ToolSet {
  const reserved = new Set<string>(AGENT_TOOL_NAMES);
  const filtered: ToolSet = {};

  for (const [name, toolDef] of Object.entries(allTools)) {
    if (!reserved.has(name)) {
      filtered[name] = toolDef;
    }
  }

  return filtered;
}

export interface DocflowMcpSession {
  client: MCPClient;
  tools: ToolSet;
  close: () => Promise<void>;
}

export async function connectDocflowMcp(mcpHttpUrl: string): Promise<DocflowMcpSession> {
  const url = mcpHttpUrl?.trim();
  if (!url) {
    throw new Error('External MCP URL is required.');
  }
  const client = await createMCPClient({
    transport: new StreamableHTTPClientTransport(new URL(url)),
  });

  const allTools = await client.tools();
  const tools = filterExternalAgentTools(allTools as ToolSet);

  return {
    client,
    tools,
    close: () => client.close(),
  };
}
