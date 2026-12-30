# Requirements — `nextjs-ai-gateway-scaffold`

## Escopo
- **IN:**
  - Scaffold da aplicação Next.js (App Router, TypeScript, React 19) para unificar UI e Chat API.
  - Configuração de `rewrites` em `next.config.ts` para `docflow-backend` (`:8000`).
  - Cliente MCP (`@ai-sdk/mcp`) conectado ao `docflow-mcp-server` via Streamable HTTP.
  - Implementação do `TalentAgent` com `ToolLoopAgent` (Vercel AI SDK) roteado pelo **Vercel AI Gateway**.
  - Testes unitários determinísticos com `MockLanguageModelV2`.
- **OUT:**
  - Port de `moderation/`, Redis/MongoDB, upload de PDF e UI completa da Ártemis (cobertos pelas changes seguintes).

## Acceptance Criteria (EARS)

- **AC-01:** *When* uma requisição chegar em `/api/talents/*`, `/api/jobs/*` ou `/api/documents/*` no Next.js, *the* `next.config.ts` *shall* encaminhar via `rewrites` para `DOCFLOW_API_PROXY` (default `http://127.0.0.1:8000`).
- **AC-02:** *When* o `TalentAgent` inicializar as ferramentas, *the* cliente `@ai-sdk/mcp` *shall* conectar em `DOCFLOW_MCP_HTTP_URL` via `StreamableHTTPClientTransport` e expor apenas as 10 tools de `AGENT_TOOL_NAMES` (`job_get`, `job_list`, `job_matches`, `job_open`, `job_close`, `talent_search`, `talent_get_profile`, `talent_shortlist`, `talent_register_from_document`, `document_search`).
- **AC-03:** *When* o `TalentAgent` executar um turno, *the* `ToolLoopAgent` *shall* usar o modelo configurado via Vercel AI Gateway (`provider/model`, default `google/gemini-2.5-flash`) com `stopWhen: isStepCount(8)`.
- **AC-04:** *When* `DOCFLOW_LLM_STUB=1` estiver ativo ou em testes unitários, *the* agente *shall* usar `MockLanguageModelV2` sem realizar chamadas de rede externas nem exigir `AI_GATEWAY_API_KEY`.
- **AC-05:** *When* `npm run typecheck` e `npm test` forem executados, *the* projeto *shall* compilar sem erros de TypeScript e passar todos os testes unitários do agente.
