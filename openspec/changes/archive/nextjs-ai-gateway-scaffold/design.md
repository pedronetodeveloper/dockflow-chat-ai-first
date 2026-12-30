# Design — `nextjs-ai-gateway-scaffold`

## Estrutura Proposta (`docflow-next/`)

```text
docflow-next/
├── package.json              # next, react@19, ai, @ai-sdk/react, @ai-sdk/mcp, zod, vitest
├── next.config.ts            # rewrites para docflow-backend (:8000)
├── tsconfig.json
└── src/
    ├── lib/
    │   ├── config.ts         # env vars (DOCFLOW_API_PROXY, DOCFLOW_MCP_HTTP_URL, AI_GATEWAY_API_KEY, DOCFLOW_LLM_STUB)
    │   ├── mcp/
    │   │   └── client.ts     # createMCPClient + filtro AGENT_TOOL_NAMES
    │   └── agent/
    │       ├── prompts.ts    # PLAN_SYSTEM / SYNTH_SYSTEM (MR.ROBOT / DocFlow)
    │       ├── schemas.ts    # CandidateSchema, ShortlistSchema (Zod)
    │       └── talentAgent.ts# ToolLoopAgent + stopWhen: isStepCount(8)
    └── __tests__/
        └── talentAgent.test.ts # MockLanguageModelV2
```

## Decisões Técnicas
- **AI Gateway:** passar string `"google/gemini-2.5-flash"` (ou `env.GEMINI_MODEL` prefixado com `google/`) diretamente ao `ToolLoopAgent`, aproveitando autenticação automática via `AI_GATEWAY_API_KEY` ou OIDC na Vercel.
- **MCP:** reutilizar o `docflow-mcp-server` Python existente via `StreamableHTTPClientTransport`, mantendo o contrato de zero acesso direto ao banco ou REST fora do MCP.
- **Tipagem End-to-End:** exportar `InferAgentUIMessage<typeof talentAgent>` para consumo tipado no frontend nas changes seguintes.
