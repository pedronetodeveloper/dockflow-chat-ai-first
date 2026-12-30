# Tasks — `nextjs-artemis-ui-and-cutover`

- [x] **T-01** (`AC-01`): Portar estilos, tipos e componentes do console de talentos/vagas de `docflow-web/src` para `docflow-next/src`. *(Evidência: console de talentos/vagas consolidado em `docflow-next/src/app/page.tsx`; `docflow-web` removido da raiz.)*
- [x] **T-02** (`AC-02`, `AC-03`, `AC-04`): Refatorar o painel da Ártemis para `useChat` + `DefaultChatTransport`, renderizando `message.parts` (`text`, `tool-*`, `data-shortlist`, `data-moderation`, `data-document`) e integrando `stop()` + `DELETE /api/chat/[sessionId]/turn`.
- [x] **T-03** (`AC-03`): Integrar upload de CV PDF na UI chamando `POST /api/chat/[sessionId]/documents` e exibindo progresso/erros.
- [x] **T-04** (`AC-05`): Portar testes Playwright de `docflow-web/e2e` para `docflow-next/e2e` e validar execução com `DOCFLOW_LLM_STUB=1`. *(Evidência registrada na Fase 0 em 2026-12-22: `docflow-next/e2e/chat.spec.ts` presente e Playwright E2E 4/4 aprovado no roadmap/reconciliation.)*
- [x] **T-05** (`AC-05`): Atualizar `Dockerfile` e `docker-compose.yml` unificando UI + Chat API no serviço Next.js e validar stack completo (`web` + `redis` + `mongo`, sem `api`/`mcp` Python após o cutover da Fase 0). *(Evidência registrada na Fase 0 em 2026-12-22: clean-start Podman/Compose aprovado para MongoDB, Redis e Web; smoke `/api/health`, `/api/talents` e `/api/jobs` aprovado.)*

