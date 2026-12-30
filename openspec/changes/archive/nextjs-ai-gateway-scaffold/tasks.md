# Tasks — `nextjs-ai-gateway-scaffold`

- [x] **T-01** (`AC-01`, `AC-05`): Inicializar projeto Next.js (App Router, TypeScript, React 19) em `docflow-next/` com `ai`, `@ai-sdk/react`, `@ai-sdk/mcp`, `zod` e `vitest`.
- [x] **T-02** (`AC-01`): Configurar `next.config.ts` com `rewrites` para `/api/talents/:path*`, `/api/jobs/:path*`, `/api/documents/:path*` e `/api/health` apontando para `DOCFLOW_API_PROXY`.
- [x] **T-03** (`AC-02`): Implementar `src/lib/mcp/client.ts` usando `createMCPClient` + `StreamableHTTPClientTransport` e filtro estrito para `AGENT_TOOL_NAMES`.
- [x] **T-04** (`AC-03`): Implementar `src/lib/agent/schemas.ts` (Zod para `Candidate` e `Shortlist`), `prompts.ts` e `talentAgent.ts` com `ToolLoopAgent`, `stopWhen: isStepCount(8)` e modelo via Vercel AI Gateway.
- [x] **T-05** (`AC-04`, `AC-05`): Criar `src/__tests__/talentAgent.test.ts` usando `MockLanguageModelV2` validando loop de tools, limite de passos e schema de `Shortlist`; rodar `npm run typecheck && npm test`.
