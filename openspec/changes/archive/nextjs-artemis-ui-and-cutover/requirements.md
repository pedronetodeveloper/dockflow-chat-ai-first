# Requirements — `nextjs-artemis-ui-and-cutover`

## Escopo
- **IN:**
  - Migração da interface de `docflow-web` (console de talentos/vagas à esquerda + chat **Ártemis** à direita) para Next.js App Router.
  - Adoção do hook `useChat` (`@ai-sdk/react`) com `DefaultChatTransport` e renderização baseada em `message.parts`.
  - Migração da suíte E2E Playwright para o novo app Next.js.
  - Atualização do `docker-compose.yml` e cutover removendo a dependência de `docflow-web` (Vite) e `docflow-chat-gateway` (Python).
- **OUT:**
  - Alterações visuais não solicitadas no layout atual (manter paridade visual com `docflow-web`).

## Acceptance Criteria (EARS)

- **AC-01:** *When* o usuário acessar a página inicial no Next.js, *the* UI *shall* exibir o console de talentos/vagas à esquerda (consumindo `/api/talents`, `/api/jobs`, `/api/jobs/{id}/matches`) e o painel da Ártemis à direita.
- **AC-02:** *When* MR.ROBOT enviar uma mensagem ou selecionar uma vaga (`job_id`), *the* componente de chat *shall* usar `useChat` (`@ai-sdk/react`) com `DefaultChatTransport({ api: '/api/chat/stream' })`, `sendMessage({ text })` e indicador de carregamento via `status === 'streaming' || status === 'submitted'`.
- **AC-03:** *When* o stream retornar `UIMessage.parts`, *the* UI *shall* renderizar cada part conforme `part.type`: texto (`text`), invocação/resultado de tools (`tool-*`), cards de shortlist (`data-shortlist`), alertas de moderação (`data-moderation`) e status de upload de CV (`data-document`).
- **AC-04:** *When* o botão de parar geração for clicado durante o streaming, *the* UI *shall* chamar `stop()` do `useChat` e disparar `DELETE /api/chat/{sessionId}/turn` para liberar o lock no Redis.
- **AC-05:** *When* `npm run test:e2e` (Playwright) e `docker compose up --build` forem executados, *the* suíte E2E *shall* passar integralmente com `DOCFLOW_LLM_STUB=1` e o serviço Next.js servindo UI + Chat API na infraestrutura unificada.
