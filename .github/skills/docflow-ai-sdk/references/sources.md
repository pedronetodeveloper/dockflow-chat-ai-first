# DocFlow AI SDK References

Review date: 2026-12-19

## Installed Authority

- `docflow-next/package.json`
- `docflow-next/node_modules/ai/docs/`
- `docflow-next/node_modules/ai/src/`
- installed `@ai-sdk/react`, `@ai-sdk/mcp`, and provider package docs/types when present

## Official References

- AI SDK documentation: https://ai-sdk.dev/docs
- Documentation index: https://ai-sdk.dev/llms.txt
- Tool calling and approvals: https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling
- Building agents: https://ai-sdk.dev/docs/agents/building-agents
- AI SDK UI chat: https://ai-sdk.dev/docs/ai-sdk-ui/chatbot
- MCP tools: https://ai-sdk.dev/docs/ai-sdk-core/mcp-tools
- Vercel AI Gateway: https://vercel.com/docs/ai-gateway
- MCP specification security guidance: https://modelcontextprotocol.io/specification/2025-11-25

## Rules

- Verify installed major/minor before using a web example.
- Prefer official current APIs over copied examples.
- Prefer local typed AI SDK tools for internal production actions unless an external MCP boundary is genuinely required.
- Keep credentials server-side and use explicit approval for sensitive mutations.
