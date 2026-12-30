# Roadmap do Ecossistema Inteligente DocFlow

## Objetivo

Transformar o DocFlow em um ecossistema persistente, seguro e auditável de recrutamento inteligente, com talentos, vagas, matches, integrações, processos e agentes conectados.

Documentos relacionados:

- [ESPECIFICACAO_ECOSSISTEMA_INTELIGENTE.md](./ESPECIFICACAO_ECOSSISTEMA_INTELIGENTE.md)
- [INTEGRACOES_BASE_TALENTOS.md](./INTEGRACOES_BASE_TALENTOS.md)

## Decisão de arquitetura

O produto será consolidado em uma única stack TypeScript:

- Next.js como interface, API backend e ponto de entrada do produto.
- Vercel AI SDK para agentes, tools, structured output e streaming.
- AI SDK MCP para consumir integrações externas que realmente precisarem do protocolo MCP.
- TypeScript compartilhado entre frontend, contratos, validações e regras de domínio.
- Banco, cache, storage de arquivos e filas gerenciados por adapters TypeScript substituíveis.
- Provider de modelo configurável pelo Vercel AI Gateway; nenhuma chamada ao modelo ficará acoplada ao navegador.

Os serviços Python existentes são considerados código legado de transição. Novas funcionalidades não devem ser criadas em Python, FastAPI ou LangGraph. A remoção física ocorrerá somente após a versão TypeScript atingir paridade funcional, regressões serem cobertas por testes e o deploy produzir uma única aplicação operacional.

Princípios da consolidação:

1. Uma única fonte de verdade para talentos, vagas, matches, processos, documentos e integrações.
2. Regras de domínio compartilhadas em TypeScript, sem duplicação entre frontend e serviços remotos.
3. MCP interno não deve ser necessário para tools que operam diretamente dentro do backend TypeScript.
4. Operações sensíveis continuam com autorização, confirmação, auditoria e guardrails antes e depois da execução.
5. O navegador recebe somente dados públicos necessários; credenciais, tokens e segredos permanecem no servidor.
6. A escolha por Vercel AI SDK não deve acoplar o domínio a um provedor de modelo ou à infraestrutura Vercel.
7. A infraestrutura deve manter modo local de desenvolvimento e deploy containerizado compatível com o ambiente atual.

## Situação atual

As seguintes capacidades já possuem implementação funcional ou protótipo no app TypeScript:

- Chat da Ártemis com AI SDK, streaming e tools.
- Histórico de conversas com MongoDB opcional.
- Sessões curtas e locks com Redis opcional.
- Upload e moderação de PDF implementados em TypeScript.
- Busca, perfil e shortlist de talentos.
- CRUD básico de vagas.
- Modal de detalhes do talento.
- Pipeline inicial de processos.
- Configuração de pesos do Match ATS em memória.
- Tela inicial de integrações.
- APIs locais para talentos, vagas, processos e integrações.
- Guardrails de PII, prompt injection e grounding.

Os dados principais ainda são mantidos em memória, e parte do fluxo depende de APIs ou MCP hospedados nos serviços Python. Importação real, persistência completa, workers e deduplicação avançada continuam pendentes.

> **Nota canônica T-00 — governança do cutover:** T-00 e o cutover TypeScript implementam apenas desacoplamento e equivalência do comportamento existente, não funcionalidades posteriores do roadmap. A remoção física ocorre primeiro em `docflow-mcp-server`, depois em `docflow-chat-gateway` e por último em `docflow-backend`, com aprovação separada e validação renovada para cada etapa. O filtro de prompt injection, a proibição de invocação de tools sensíveis e as exclusões de atributos protegidos são controles existentes a preservar e cobrir por testes de regressão, não novas funcionalidades.

## Prioridade das entregas

- **P0:** necessária para uma versão segura e utilizável em produção.
- **P1:** necessária para operação recorrente e escalável.
- **P2:** adiciona inteligência contextual e governança avançada.
- **P3:** expansão de produto e marketplace.

## Fase 0 — Consolidação da stack TypeScript

**Prioridade:** P0  
**Dependências:** nenhuma  
**Status:** Concluída (2026-12-22)

### Entregas

1. Portar os contratos públicos de talentos, vagas, matches e documentos para schemas TypeScript com Zod.
2. Consolidar as rotas de Next.js como API oficial do domínio, removendo os proxies para FastAPI.
3. Reimplementar em TypeScript a busca, shortlist, CRUD, match base e ingestão de documentos.
4. Substituir as tools chamadas pelo MCP Python por tools TypeScript locais do AI SDK.
5. Manter MCP apenas como integração opcional com sistemas externos, sem ser dependência interna do agente.
6. Portar o processamento de PDF, extração, chunking e storage de arquivos para módulos TypeScript testáveis.
7. Adotar persistência única para os módulos portados, sem fallback silencioso entre fontes diferentes.
8. Definir contratos de autorização e identidade de contexto para todas as operações server-side.
9. Criar testes de paridade entre os comportamentos legados e a nova implementação TypeScript.
10. Atualizar Compose, Dockerfile, variáveis de ambiente e documentação para uma aplicação TypeScript única.
11. Remover `docflow-backend`, `docflow-chat-gateway`, `docflow-mcp-server` e dependências Python somente após o cutover validado.

### Critério de aceite

- O aplicativo inicia e conclui os fluxos principais sem FastAPI, LangGraph ou processos Python.
- Chat, documentos, busca, shortlist, CRUD e matches usam a mesma fonte de dados TypeScript.
- O agente usa tools TypeScript locais e não exige MCP para acessar o domínio DocFlow.
- A suíte de regressão cobre os fluxos hoje dependentes dos serviços Python.
- O deploy e o desenvolvimento local não exigem Python instalado.
- Os diretórios Python podem ser removidos sem alterar comportamento público validado.

### Evidência confirmada em 2026-12-22

- A suíte unitária passou com 140/140 testes em 9 arquivos; typecheck e build Next passaram.
- O Playwright E2E passou com 4/4 testes.
- O clean-start Podman/Compose iniciou MongoDB, Redis e Web corretamente.
- Smoke test confirmou `/api/health` com status `ok` e persistência `mongodb`, além de respostas HTTP 200 em `/api/talents` e `/api/jobs`.
- T-90, T-91 e T-92 tiveram aprovação humana registrada; as três aplicações removeram os diretórios `docflow-mcp-server`, `docflow-chat-gateway` e `docflow-backend` da árvore física. Não permanece runtime Python ou legado ativo.
- Residuais não comprovados explicitamente nesta fase: integridade/checksum, rollback e T-60/T-61 permanecem sem evidência registrada e não são tratados como concluídos.

## Fase 1 — Persistência e segurança

**Prioridade:** P0  
**Dependências:** Fase 0  
**Status:** Concluída (2026-12-23)

### Entregas

1. Banco persistente para talentos, vagas, matches e processos.
2. Persistencia de conversas, decisões e histórico de ações.
3. Migrações e transações do banco.
4. Entidades de integração, Sync Run e item sincronizado.
5. Entidades de identidade externa.
6. Autorização por empresa e recrutador.
7. Auditoria de todas as mutações sensíveis.
8. Armazenamento separado e criptografado de credenciais.
9. Proteção contra segredo em logs.
10. Testes de concorrência e consistência.

### Criterio de aceite

- Reiniciar a aplicação não apaga dados.
- Operações sensíveis têm usuário, empresa e data registrados.
- Nenhum secret é exposto ao navegador ou aos logs.
- Recrutadores não acessam dados de outra empresa.

### Evidência confirmada em 2026-12-23

- Revisão independente concluída com todos os 9 achados resolvidos; OpenSpec arquivada em `openspec/changes/archive/phase1-persistence-and-security/`.
- `npm run typecheck` (exit 0), `npm test` (14 arquivos, 174/174 testes), `npm run build` (Next.js 16.5.1 Turbopack, exit 0) e Playwright `npm run test:e2e` (4/4 em porta isolada `:5174`, sem colisão com Compose `:5173`).
- Smoke test real Podman Compose (`mongo:7` replica set `rs0` PRIMARY health 1): migração `001_phase1_tenant_and_indexes` aplicada uma vez, `/api/health` (`ok`, `mongodb`), unauth `401`, `/api/talents` (14), `/api/jobs` (4), `/api/processes` (3), criação/sync/runs de integração e `audit-logs` persistidos após `restart web mongo`, e isolamento cross-tenant `company_b` (`404`/`count=0`).
- Validação `podman compose config`: fail-fast sem `DOCFLOW_AUTH_SECRET`/`DOCFLOW_CREDENTIALS_KEY`, interpolação limpa quando definidos e `DOCFLOW_ALLOW_DEV_AUTH` mantido comentado.
- Round-trip real do vault AES-256-GCM (`integration_credentials`) no MongoDB `rs0` (`store` mascarado, envelope sem plaintext, `decrypt` v1, isolamento cross-tenant, rotação v2, `revoke` duplo idempotente, recusa de revogado e limpeza sintética).
- Nota operacional explícita: em `NODE_ENV=production`, requisições de navegador (`docflow-next/src/app/page.tsx`) requerem proxy reverso com headers HMAC (`DOCFLOW_TRUST_PROXY_HEADERS=1` + `DOCFLOW_PROXY_HMAC_SECRET`) ou fluxo de login/Bearer token.

## Fase 2 — Importacao CSV e Excel

**Prioridade:** P0  
**Dependências:** Fase 1  
**Status:** Concluída (2026-12-23 — corte inicial CSV-only aprovado)

### Entregas

1. Upload seguro com limite de tamanho.
2. Detecção de encoding e cabeçalhos.
3. Detecção automática inicial das colunas.
4. Mapeamento manual para o modelo DocFlow.
5. Normalização de senioridade, skills, lista e texto.
6. Preview dos novos, atualizados, duplicados e inválidos.
7. Bloqueio de PII não autorizada.
8. Deduplicação simples por source ID.
9. Revisão humana antes da publicação.
10. Registro completo de Sync Run.

### Criterio de aceite

- Um recrutador importa uma planilha real pela interface.
- O sistema informa a quantidade criada, atualizada, ignorada e com erro.
- Nenhum talento é publicado antes da confirmação.
- Arquivos inválidos ou com PII não autorizada são bloqueados corretamente.

### Evidência confirmada em 2026-12-23

- Escopo aprovado (decisões `D1`–`D5`, zero novas dependências npm): parser CSV RFC 4180 puro em TypeScript, limite de `10 MiB` (`1.000` linhas padrão / `5.000` teto), 5 encodings e 3 delimitadores, rejeição explícita de `.xlsx`/`.xls`/`.xlsm`/`.xlsb`/`.ods` (`415 excel_not_enabled`; `xlsx` npm `0.18.5` banido), quarentena por linha (`pii_blocked`) com bloqueio de PII/atributos protegidos e scan com colapso de tags HTML, triagem de prompt injection, neutralização de fórmulas, staging com TTL BSON `Date` de `24h` (`migration 002_phase2_import_staging`), exclusão de `match_ats` e campos internos, commit transacional CAS (`preview_hash` TOCTOU) com `integration_sync_runs` / `integration_sync_items` sanitizados, 7 rotas API protegidas por tenant/RBAC e wizard acessível em 4 etapas (`ImportWizardModal.tsx`).
- Revisão independente (`DocFlow Reviewer`) com veredito **`APPROVE`** (blockers `B1`–`B8` verificados).
- `npm run typecheck` (exit 0), `npm test` (18/18 arquivos, 209/209 testes), `npm run build` (Next.js 16.5.1 Turbopack, exit 0, `14/14` páginas estáticas) e Playwright `npm run test:e2e -- e2e/import.spec.ts` (`1/1` em `7.4s` na porta isolada `:5174`; execução completa anterior `5/5`).
- Residuais explicitamente registrados (não tratados como concluídos): suporte `.xlsx` via `exceljs` (`S5`) permanece deferido fora do corte CSV-only; smoke test real no Compose `rs0` da migração `002_phase2_import_staging` e confirmação jurídica LGPD (`D5` — base legal e prazo de retenção) permanecem pendentes antes de produção externa.
- OpenSpec direcionada para arquivamento em `openspec/changes/archive/phase2-csv-excel-import/`.

## Fase 3 — Match ATS explicavel

**Prioridade:** P0  
**Dependências:** Fases 1 e 2  
**Status:** Concluída (2026-12-23)

### Entregas

1. Modelo persistente de configuração por vaga.
2. Versões das configurações de pesos.
3. Histórico da configuração aplicada.
4. Recalculo real dos matches.
5. Ranking anterior e ranking atual.
6. Evidência e contribuição de cada fator.
7. Lacunas e skills não correspondentes.
8. Confiança da avaliação.
9. Guardrails contra atributos protegidos e proxies.
10. Presets reutilizáveis por empresa.
11. Preview das mudanças antes da aplicação.
12. Aplicação em lote quando autorizada.

### Criterio de aceite

- A soma dos pesos sempre é validada como 100%.
- Cada score possui evidências verificáveis.
- Alterar os pesos cria uma nova versão sem apagar o ranking anterior.
- A configuração não pode usar diretamente atributos protegidos.

### Evidência confirmada em 2026-12-23

- Escopo implementado (decisões `D1`–`D5` e `L1`–`L4`, zero novas dependências npm, zero LLM no scoring): motor determinístico puro `ats-explain-v1` com 5 fatores (`sum(contribution) === score` por maior resto), exclusão de `talent.summary` bruto e `talent.match_ats` opaco, paridade legada preservada (`matchAtsForJob` / payload 8 chaves em `GET /api/jobs/[jobId]/matches` + ramo opt-in `?explain=1`), snapshots imutáveis em `match_rankings` + `match_ranking_items` (`match_results` preservado para chat LTM), baseline `v1` materializado (`CF-5`), validação de `jobId` por tenant (`CF-1`), `DOCFLOW_AUDIT_STRICT=0` proibido em `NODE_ENV=production` (`CF-6`), guardrails contra atributos protegidos/proxies/PII (`guardrails.ts` importando `PROTECTED_PHRASES` de `piiGuard.ts`), presets reutilizáveis por empresa (`match_presets`, catálogo read-only), preview sem efeitos colaterais e aplicação em lote transacional (`1..50` vagas, `preview_hash` TOCTOU, replay guard em `match_batch_applies`), 11 rotas API protegidas por tenant/RBAC e UI acessível (`MatchConfigModal.tsx`, `MatchExplainDrawer.tsx`, aviso LGPD Art. 20).
- Revisão independente (`DocFlow Reviewer`) com veredito **`APPROVE`**.
- `npm run typecheck` (exit 0), `npm test` (24/24 arquivos, 239/239 testes em `2.32s`), `npm run build` (Next.js 16.5.1 Turbopack, exit 0, `15/15` páginas estáticas) e Playwright `npm run test:e2e` (`6/6` em `13.7s` na porta isolada `:5174`, execução anterior imediata aos ajustes finais de tipo de mock e guarda `admin` em `getPreset`).
- Residuais explicitamente registrados (não tratados como concluídos): smoke test real no Compose `rs0` da migração `003_phase3_explainable_matches`, sign-off pós-implementação de `DocFlow Trust & Safety` (`B1`–`B7`, `CF-1`–`CF-9`) e itens *low* registrados em `tasks.md` (`preset_id` não resolvido em `saveMatchConfig`, escopo tenant vs `recruiter_id` em `computeSingleMatchPreviewHash`, e teste unitário dedicado de `getPreset(..., { includeArchived: true })` para não-admin).
- OpenSpec direcionada para arquivamento em `openspec/changes/archive/phase3-explainable-ats-match/`.

## Fase 4 — Pipeline operacional

**Prioridade:** P1  
**Dependências:** Fase 1  
**Status:** Concluída (2026-12-23)

### Entregas

1. Drag-and-drop autorizado entre etapas.
2. Confirmação para contratação e recusa definitiva.
3. Notas por processo.
4. Tarefas e responsáveis.
5. Agendamento de entrevistas.
6. Próxima ação e prazo.
7. Histórico de movimentações.
8. Indicadores de SLA.
9. Notificação de candidatos sem resposta.
10. Filtros por vaga, recrutador e etapa.

### Criterio de aceite

- Toda movimentação possui auditoria.
- Ações definitivas exigem confirmação.
- Ações reversíveis podem ser desfeitas.
- O processo mostra claramente o próximo passo.

### Evidência confirmada em 2026-12-23

- Escopo implementado (decisões `D1`–`D5`, zero novas dependências npm, zero chamadas externas de SMTP/calendário/WhatsApp e zero tools autônomas de IA no pipeline): migração `004_phase4_operational_pipeline` com backfill aditivo em `processes` e 5 novas coleções (`process_movements`, `process_notes`, `process_tasks`, `process_interviews`, `process_notifications` com `recipient_id` e `dedupe_key` único), confirmação obrigatória `confirmed: true` para `contratado`/`recusado` no `POST`/`PATCH` e reabertura `admin`-only, histórico append-only (`movements` `GET` only) e undo compensatório atômico (`is_undo: true`, restauração de `from_stage_entered_at`), auditoria `critical: true` fail-closed em todas as mutações sem texto livre/segredos, guardrails de PII (incluindo CPF partido por HTML)/atributos protegidos/prompt injection e URL `meeting_ref` `https:`-only, SLA determinístico (`48/72/120/96/72h`, sem resposta default `120h`), notificações in-app deduplicadas ignorando processos encerrados, 14 rotas API protegidas por tenant/RBAC e UI acessível (`ProcessBoard.tsx` com HTML5 DnD nativo + `<select>` e `ProcessDetailDrawer.tsx` com focus trap e links seguros).
- Revisão independente (`DocFlow Reviewer`) com veredito **`APPROVE WITH FOLLOW-UPS`**.
- `npm run typecheck` (exit 0), `npm test` (27/27 arquivos, 266/266 testes em `2.56s`), `npm run build` (Next.js 16.5.1 Turbopack, exit 0, `18/18` páginas estáticas) e Playwright `npm run test:e2e` (`7/7` em `18.3s` na porta isolada `:5174` — `chat`, `import`, `match`, `pipeline`).
- Residuais explicitamente registrados (não tratados como concluídos): smoke test real no Compose `rs0` da migração `004_phase4_operational_pipeline` e 3 follow-ups *low* registrados em `tasks.md` (paridade de código `empty_after_sanitize` em `createProcessNote`/`createProcessTask`, índice não-único `{ company_id: 1, process_id: 1, process_version_after: -1 }` vs `design.md`, e sync textual de `design.md` para `/api/notifications/*` e `409 terminal_stage_not_undoable`).
- OpenSpec direcionada para arquivamento em `openspec/changes/archive/phase4-operational-pipeline/`.

## Fase 5 — próxima: Integracao REST

**Prioridade:** P1  
**Dependências:** Fases 1 e 2

### Entregas

1. URL base e coleção configuráveis.
2. API key ou token no backend.
3. Headers personalizados.
4. Filtros iniciais.
5. Paginação.
6. Timeout e retry.
7. Rate limiting.
8. Cursor incremental.
9. Atualização por `updated_at`.
10. Exclusões incrementais.
11. `content_hash` para ignorar mudanças sem diferença.

### Criterio de aceite

- A origem pode ser sincronizada sem reprocessar registros intactos.
- O cursor só avança após páginas concluídas com sucesso.
- Erros por página não corrompem o estado da execução.
- Credenciais não chegam ao navegador.

## Fase 6 — OAuth e webhooks

**Prioridade:** P1  
**Dependências:** Fase 5

### Entregas

1. Fluxo OAuth 2.0 seguro.
2. Renovação de access token.
3. Revogação e scopes.
4. Assinatura HMAC.
5. Identificador único do evento.
6. Timestamp e proteção contra replay.
7. Retry com backoff.
8. Eventos de criação, atualização, exclusão e shortlist.
9. Pausa e desconexao da integração.
10. Auditoria de ações e credenciais.

### Criterio de aceite

- Tokens não são enviados ao frontend.
- Webhooks inválidos são rejeitados.
- Eventos duplicados não criam registros repetidos.
- OAuth pode ser renovado e revogado pela interface.

## Fase 7 — Sincronização assíncrona

**Prioridade:** P1  
**Dependências:** Fases 1, 5 e 6

### Entregas

1. Fila Redis ou solução serverless equivalente acessada por adapters TypeScript.
2. Worker de sincronização em TypeScript com retries idempotentes.
3. Execução em segundo plano sem depender de processos Python.
4. SSE para progresso no ambiente atual, com adapter substituível no deploy.
5. Contadores de recebidos, novos, atualizados e ignorados.
6. Indicador por página e por registro.
7. Próxima execução e cursor.
8. Cancelamento controlado.
9. Retry e recuperação do worker.
10. Preview antes da primeira publicação.

### Criterio de aceite

- Sincronizações grandes não bloqueiam a interface.
- O recrutador vê progresso em quase tempo real.
- Falhas e tentativas ficam registradas.
- O processo pode ser pausado ou cancelado com segurança.

## Fase 8 — Deduplicacao avancada

**Prioridade:** P1  
**Dependências:** Fases 1, 2 e 7

### Entregas

1. `source_id + source_talent_id`.
2. Email autorizado.
3. CPF criptografado e fora do ranking.
4. Heurística por nome, cargo e localização.
5. Similaridade de currículo.
6. Novos registros, atualizações e junções propostas.
7. Registro separado para casos ambíguos.
8. Revisão humana obrigatória em casos incertos.
9. Auditoria e reversão de junções.
10. Métricas de duplicação e revisão manual.

### Criterio de aceite

- A junção automática não expõe PII integral.
- Junções ambíguas aguardam confirmação humana.
- Cada resultado tem evidência suficiente.
- Juntar ou ignorar um registro pode ser auditado.

## Fase 9 — Constelacao contextual

**Prioridade:** P2  
**Dependências:** Fases 3 e 4  
**Status:** Concluída (2026-12-24 — execução avulsa aprovada)

### Entregas

1. Vagas como nós principais.
2. Talentos como nós secundários.
3. Conexões para matches fortes.
4. Brilho conforme aderência.
5. Pulso discreto em novos talentos.
6. Reorganização ao selecionar vaga ou talento.
7. Conexões de shortlist.
8. Indicacao visual de dados desatualizados.
9. Controle de densidade e filtros.
10. Compatibilidade com reduced motion.

### Criterio de aceite

- O recrutador identifica relações por vaga em segundos.
- O movimento explica mudanças de contexto.
- Não há animação contínua em tabelas.
- O layout continua funcional em tablet e mobile.

### Evidência confirmada em 2026-12-24

- Fechamento administrativo aprovado após sign-off humano explícito; a execução pontual da Fase 9 fora da sequência não altera a **Fase 5 — próxima: Integracao REST** como próxima fase canônica do roadmap.
- Revisão independente concluída com veredito **`APPROVE WITH FOLLOW-UPS`** (`2026-12-23`).
- `npm run typecheck` (exit 0), `npm test` (**29/29 arquivos, 285/285 testes**), `npm run build` (exit 0, **19/19 páginas estáticas**) e `npm run test:e2e` (**11/11 testes**) foram validados pelo humano em `2026-12-23`.
- Residual opcional explicitamente registrado (não tratado como bloqueador): smoke test live no Compose `rs0` de `GET /api/constellation` não foi executado.

## Fase 10 — Integração completa da Ártemis

**Prioridade:** P2  
**Status:** Implementação parcial (2026-12-29)  
**Dependências:** Fases 1, 3, 5, 7 e 8

### Evidência parcial (2026-12-29)

- Melhorias presentes no prompt e nas tools: o chat da Ártemis possui tools TypeScript locais, schemas Zod de tools com descrições mais ricas, normalização de aliases e confirmação humana.
- Melhorias presentes na interface: chat, streaming e estado de execução das tools já possuem superfície visual na aplicação.
- Limite de evidência desta atualização: testes de runtime, build, Playwright E2E e validação pontual das últimas alterações de prompt/tools ainda estão pendentes.
- Tracing e métricas persistentes de turnos/tools, RAG/vector, avaliação, cache, sandbox, quotas, A/B e outras integrações detalhadas nesta fase não estão comprovados como concluídos por esta atualização.

### Estado atual do chat da Ártemis

- Tools TypeScript locais existem.
- Prompt e schemas Zod das tools possuem descrições mais ricas.
- Normalização de aliases existe.
- Confirmação humana existe.
- Chat, streaming e UI de tools existem.
- Testes de runtime, build e E2E das últimas alterações de prompt/tools estão pendentes.
- Fase 10 não está concluída.

### Trabalho restante exato da Fase 10 / 10.1

1. Persistência de tracing de turnos e tools.
2. RAG com embeddings e busca vetorial.
3. Avaliação automatizada de groundedness, precisão das tools e guardrails.
4. Cache semântico com validade, invalidação e restrição por tenancy.
5. Sandbox e isolamento de execução para tools e provedores.
6. Quotas e budgets por usuário, empresa e integração.
7. A/B controlado de prompts, modelos e recuperação.
8. Validação em runtime das alterações de prompt/tools, incluindo testes, build e E2E.

A execução pontual destas melhorias não altera a **Fase 5 — próxima: Integracao REST** como próxima fase canônica do roadmap.

### Entregas

1. Tools TypeScript do AI SDK para busca, sincronização e operações internas.
2. MCP como fronteira opcional para integrações externas, não para o domínio local.
3. Busca em talentos recém-importados.
4. Comparação com vagas e shortlist.
5. Cards detalhados de match.
6. Refresh solicitado pela Ártemis.
7. Explicação de duplicatas.
8. Detecção de perfis desatualizados.
9. Rastreio das tools executadas.
10. Confirmação centralizada de mutações.
11. Structured output tipado e respostas com evidências e grounding.
12. RAG com embeddings e busca vetorial sobre dados autorizados.
13. Avaliações automatizadas de groundedness, precisão das tools e guardrails.
14. Tracing de turno e tool com contexto, decisão, evidência e resultado.
15. Métricas técnicas de IA de latência, custo, grounding, fallback e taxa de erro.
16. Cache semântico com validade, invalidação e restrição por tenancy.
17. Sandbox e isolamento de execução para tools e provedores.
18. CI de regressão do agente e dos guardrails.
19. Quotas e budgets por usuário, empresa e integração.
20. A/B controlado de prompts, modelos e recuperação, com reversão e rastreamento.

### Criterio de aceite

- A Ártemis só usa dados normalizados do backend.
- Credenciais externas não são fornecidas aos agentes.
- Operações sensíveis possuem confirmação.
- Respostas podem citar a evidência utilizada.
- Busca vetorial respeita autorização por empresa/recrutador.
- Turnos rastreáveis por tools/latência/custo/fallback/erro.
- Falhas observadas sem vazamento.
- Cache/sandbox/quotas configuráveis/reversíveis.
- Avaliação automatizada bloqueia regressões.
- Experimentos A/B com atribuição/auditoria/rollback.

### Etapa 10.1 — Traces e métricas seguras da Ártemis

**Prioridade:** P2  
**Status:** Planejada (implementação pendente)  
**Dependências:** Fases 1, 3, 5, 7 e 8; controles da Fase 11 aprovados antes de produção

Esta etapa continua subordinada à sequência canônica do roadmap: a **Fase 5 — próxima: Integracao REST** permanece a próxima fase canônica. A sinalização planejada de traces e métricas não altera essa prioridade e não deve ser tratada como implementação concluída.

#### Entregas planejadas

1. Eventos MongoDB de trace para turnos e tools, com identificadores opacos, estado de ciclo de vida e eventos determinísticos de início, conclusão, erro e cancelamento.
2. Rollups agregados por ferramenta, tenant e janela temporal, sem copiar payloads livres de mensagens ou resultados.
3. Critérios de acesso por tenant e RBAC, retenção por TTL e expurgo consistente em eventos, rollups e índices.
4. Métricas permitidas de latência, execução, erro, grounding, fallback e contagem de citações, apenas quando observáveis e sem valores inventados pelo cliente.
5. Registro explícito de decisões humanas de confirmação, negação, cancelamento e expiração, sem inferir intenção a partir da saída do modelo.
6. Evidências visuais seguras para UI: resumo determinístico, entrada e resultado reduzidos por allowlist, métricas reais quando disponíveis e estado indisponível nos demais casos.

#### Critério de aceite planejado

- A produção permanece bloqueada até a governança da Fase 11 definir controles de retenção, exclusão, finalidade e acesso.
- Traces, eventos e rollups são isolados por tenant e cobertos por autorização RBAC no servidor.
- Eventos, rollups e caches seguem política de TTL e exclusão coerente, verificável e auditável.
- Nunca são persistidos ou exibidos chain-of-thought, raciocínio bruto do modelo, mensagens raw, PII sensível, credenciais, tokens ou segredos.
- Métricas derivadas têm origem definida, janela conhecida e ausência explícita quando o cliente não pode observá-las.
- Decisões humanas permanecem separadas do resultado do modelo e rastreáveis por ator, ação, alvo opaco e timestamp.
- A implementação, migrações, testes e validação operacional desta etapa seguem pendentes.

## Fase 11 — LGPD e governanca completa

**Prioridade:** P2  
**Dependências:** Fases 1, 2 e 8

### Entregas

1. Consentimento ou finalidade operacional.
2. Controle de retenção.
3. Exportação de dados.
4. Correção de perfil.
5. Suspensão de ingestão.
6. Exclusão segura.
7. Revogação de integração.
8. Registro da origem dos dados.
9. Responsável pela sincronização.
10. Solicitações de correção e exclusão rastreáveis.

### Criterio de aceite

- Dados podem ser exportados, corrigidos, suspensos ou removidos.
- Toda ação LGPD possui responsável e registro.
- Dados excluídos não permanecem em logs ou caches.
- O recrutador consulta finalidade e origem por talento.

## Fase 12 — Produto avançado

**Prioridade:** P3  
**Dependências:** Fases 9, 10 e 11

### Entregas

1. Resumo executivo.
2. Perfis públicos.
3. Candidatura direta.
4. Recomendações proativas.
5. Marketplace de integrações.
6. Catálogo de fornecedores certificados.
7. Comunidades de skills.
8. Métricas agregadas de produto.
9. Automacoes semi-autônomas avançadas.
10. Integrações de calendário e comunicação.

## Sequência recomendada

0. Consolidação da stack TypeScript e remoção segura do Python.
1. Persistência e segurança.
2. CSV e Excel.
3. Match ATS explicável.
4. Pipeline operacional.
5. REST incremental.
6. OAuth e webhooks.
7. Sincronização assíncrona.
8. Deduplicação avançada.
9. Constelação contextual.
10. Ártemis completa.
11. LGPD e governança.
12. Produto avançado.

Nenhuma fase funcional deve depender da existência dos serviços Python. O legado pode permanecer apenas como evidência de paridade ou como rollback acionado pelo operador para uma base versionada, desabilitado do roteamento ativo de solicitações e nunca usado como fallback por solicitação.

## Plano por sprints

| Sprints | Entrega |
|---|---|
| 1–2 | Paridade de contratos, tools e domínio em TypeScript |
| 3–4 | Documentos, storage, APIs Next.js e remoção dos proxies Python |
| 5–6 | Banco, migrações, autorização e auditoria |
| 7–8 | CSV, mapeamento, preview e deduplicação básica |
| 9–10 | Match ATS versionado e evidência |
| 11–12 | Pipeline completo e histórico |
| 13–15 | REST, OAuth, webhooks e workers TypeScript |
| 16 | Deduplicação avançada |
| 17–19 | Constelação e integração completa da Ártemis |
| 20+ | LGPD avançada e marketplace |

## Marcos de produto

### Marco 0 — Runtime TypeScript único

Next.js e Vercel AI SDK executam todo o produto sem Python, com tools locais e testes de paridade aprovados.

### Marco 1 — Base segura

Dados persistentes, autorização por empresa, auditoria e credenciais protegidas.

### Marco 2 — Importação real

CSV e Excel podem alimentar o pool com preview e deduplicação básica.

### Marco 3 — Match confiável

Ranking recalculado, versionado e explicado por evidências.

### Marco 4 — Operação recorrente

REST, OAuth, webhooks e sincronização assíncrona em produção.

### Marco 5 — Ecossistema inteligente

Constelação, pipeline, Ártemis e governança LGPD conectados em uma experiência única.

## Metricas de acompanhamento

- Tempo até o primeiro talento importado.
- Tempo até a primeira shortlist.
- Taxa de importações concluídas.
- Taxa de duplicacao.
- Taxa de revisão manual.
- Tempo de sincronizacao.
- Latencia da Ártemis.
- Taxa de resposta fundamentada.
- Taxa de PII bloqueada.
- Taxa de mutações canceladas ou revertidas.
- Tempo até entrevista.
- Taxa de vagas com configuração de match.
- Taxa de exportação e exclusao LGPD concluída.
