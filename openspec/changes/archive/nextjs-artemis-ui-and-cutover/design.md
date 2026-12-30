# Design — `nextjs-artemis-ui-and-cutover`

## Estrutura da UI no Next.js (`src/app/` & `src/features/`)
- Portar componentes de `docflow-web/src/features/`, `layouts/`, `lib/` e `styles/` para `docflow-next/src/`.
- Garantir diretiva `'use client'` nos componentes interativos (console, chat da Ártemis, modais e upload de PDF).
- Substituir o cliente SSE customizado em `docflow-web/src/api/` por `useChat` tipado com `InferAgentUIMessage<typeof talentAgent>`:
  - `data-shortlist` → componente `ShortlistCard` (chips de `skills` e badge de `score` 0–99).
  - `data-moderation` → banner de bloqueio/redação/alerta.
  - `data-document` → indicador de indexação de CV + link para `/api/chat/documents/[id]/file`.

## Infraestrutura (`docker-compose.yml`)
- Substituir os containers `web` (Vite `:5173`) e `chat-gateway` (FastAPI `:8200`) por um único serviço `web` (Next.js `:3000` ou mapeado para `:5173:3000` para preservar URLs locais).
- Variáveis injetadas no serviço `web`:
  - `DOCFLOW_API_PROXY=http://api:8000`
  - `DOCFLOW_MCP_HTTP_URL=http://mcp:8100/mcp`
  - `REDIS_URL=redis://redis:6379/0`
  - `MONGODB_URI=mongodb://mongo:27017/docflow`
  - `AI_GATEWAY_API_KEY` (ou OIDC em deploy Vercel)
