# Tasks — `typescript-legacy-cutover`

## Slice T-00 — Canonical Reconciliation Gate

- [ ] **T-00** (`A-00`, `G0`): Antes de iniciar qualquer implementação ou promoção, reconciliar e versionar `ROADMAP_ECOSSISTEMA_INTELIGENTE.md`, `ESPECIFICACAO_ECOSSISTEMA_INTELIGENTE.md` e `INTEGRACOES_BASE_TALENTOS.md`, registrando versões aprovadas, comportamento existente preservado, contradições, resoluções, dependências legadas, owner TypeScript, evidência esperada e aprovação humana. Todas as demais tasks permanecem bloqueadas até T-00 passar; qualquer alteração de requisito canônico reabre T-00 e exige nova aprovação humana.

## Slice T-01 — Inventory And Current Contract Mapping

- [ ] **T-01** (`A-00`, `G0`): Produzir e aprovar o inventário completo do comportamento atual: contratos, efeitos, erros, IDs e campos, relações, fontes autoritativas, dados, configuração, adapters, rotas, serviços, chat, documentos e dependências legadas; identificar o owner TypeScript e a evidência de equivalência de cada item sem introduzir comportamento novo.
- [ ] **T-02** (`A-00`, `G0`): Mapear as chamadas e os contratos atuais dos fluxos de talent, job, match, shortlist, CRUD, documentos, ferramentas locais e chat, incluindo JSON, stream, eventos, sessões, histórico, resume, cancelamento, PDF e forwarding.

## Slice T-10 — Shared Contracts And Existing Domain Services

- [ ] **T-10** (`A-01`, `G1`): Definir ou reutilizar contratos Zod compartilhados somente para as fronteiras existentes, derivar tipos com `z.infer`, evitar DTOs duplicados e preservar campos, IDs, paginação, nulabilidade, códigos de erro e contratos públicos/persistidos atuais.
- [ ] **T-11** (`A-01`, `G1`): Implementar ou ajustar os serviços TypeScript existentes para talent, job, match, shortlist e CRUD sobre a mesma fonte autoritativa, sem store paralelo, escrita dupla, proxy Python, fallback silencioso ou regra de negócio nova.
- [ ] **T-12** (`A-01`, `G1`): Substituir as Route Handlers existentes de talent, job, match, shortlist e CRUD, preservando contratos, busca, filtros, efeitos, validação, erros e relações observáveis.
- [ ] **T-13** (`A-01`, `G1`): Adicionar evidência focada de contrato e regressão para as rotas substituídas, cobrindo leituras, mutações existentes, vazio, timeout, indisponibilidade e falha parcial aplicáveis.

## Slice T-20 — Existing Document Paths

- [ ] **T-20** (`A-02`, `G2`): Substituir os caminhos existentes de forwarding e upload de documentos, preservando associação, payload, validação de MIME/tamanho, arquivo ausente/inválido, extração, chunking, moderação, storage, metadata e erros atuais.
- [ ] **T-21** (`A-02`, `G2`): Substituir os caminhos existentes de busca, download e registro de documentos, preservando IDs, metadata, vínculos, conteúdo, indexação, migração/reconciliação, reprocessamento e integridade na deleção aprovada.
- [ ] **T-22** (`A-02`, `G2`): Adicionar evidência focada de paridade para os caminhos documentais existentes, incluindo metadados, blobs, chunks, índices, timeout, PDF inválido/sem texto, duplicidade, indisponibilidade e integridade de derivados.

## Slice T-30 — Existing Local Tools

- [ ] **T-30** (`A-04`, `G4`): Substituir exatamente as dez tools locais existentes por implementations TypeScript do Vercel AI SDK, uma por capacidade inventariada, sem adicionar, remover ou renomear a capacidade observável do conjunto atual.
- [ ] **T-31** (`A-04`, `G4`): Fazer cada tool chamar os mesmos serviços autenticados e adapters autoritativos usados pelas Route Handlers equivalentes, preservando argumentos, resultados, erros tipados, grounding, timeout, cancelamento e falha parcial.
- [ ] **T-32** (`A-04`, `G4`): Comprovar que a operação interna das dez tools não depende de Python, FastAPI, LangGraph, processo legado ou transporte `docflow-mcp-server`.

## Slice T-40 — Chat Compatibility

- [ ] **T-40** (`A-03`, `G3`): Preservar a compatibilidade JSON atual de chat: método, rota, payload, resposta, IDs, status e erros.
- [ ] **T-41** (`A-03`, `G3`): Preservar a compatibilidade de stream: cabeçalhos, framing, ordem, eventos, progressão, conclusão e encerramento.
- [ ] **T-42** (`A-03`, `G3`): Preservar criação, retomada e isolamento de sessões, histórico, paginação/cursor, IDs, resume e estado após restart.
- [ ] **T-43** (`A-03`, `G3`): Preservar cancelamento, upload/PDF, forwarding documental, moderação, grounding, confirmação e semântica existente de timeout, indisponibilidade e falha parcial.
- [ ] **T-44** (`A-03`, `G3`): Adicionar evidência focada de contrato, regressão e E2E para os clientes existentes cobrindo JSON, stream, eventos, histórico, resume, cancelamento, PDFs e erros.

## Slice T-50 — Minimum Existing Controls

- [ ] **T-50** (`A-01`, `A-02`, `A-03`, `A-04`): Preservar os controles existentes mínimos: identidade/contexto derivados no servidor, autorização server-side, confirmação existente para mutações sensíveis, audit intent/resultado e separação entre saída do modelo e validação, autorização, confirmação, mutação e auditoria.
- [ ] **T-51** (`A-02`, `A-04`): Preservar filtro/minimização de PII, grounding e restrição dos campos expostos ao browser, tools, logs e prompts; impedir credenciais ou segredos em browser code, logs, prompts, tool output ou payloads de auditoria.
- [ ] **T-52** (`A-02`, `A-07`): Preservar integridade de migração, deleção e reprocessamento documentais existentes, sem retry cego, e comprovar que nenhuma regressão de controle mínimo bloqueia promoção.
- [ ] **T-53** (`A-07`, `G7`): Adicionar ou ajustar somente testes focados de regressão para prompt injection malicioso em chat, cobrindo a rejeição/bloqueio pelo controle existente; sem criar plataforma nova de moderação, comportamento novo ou feature adicional.
- [ ] **T-54** (`A-07`, `G7`): Adicionar ou ajustar somente testes focados de regressão para conteúdo malicioso em documentos ou prompts, cobrindo a contenção pelo controle documental/chat existente; sem criar plataforma nova de moderação, alterar ranking ou adicionar feature.
- [ ] **T-55** (`A-07`, `G7`): Adicionar ou ajustar somente testes focados de regressão que comprovem execução bloqueada sem invocação de tool sensível para tentativas maliciosas, preservando o fluxo atual de autorização, confirmação e auditoria, sem introduzir comportamento ou feature nova.
- [ ] **T-56** (`A-07`, `G7`): Adicionar ou ajustar somente testes focados de regressão para preservar as exclusões já existentes de atributos protegidos em matching/shortlist; sem alterar regras, scoring, ordenação, ranking ou feature.
- [ ] **T-08** (`A-00`, `A-01`, `A-02`, `A-07`): Após T-00 passar e antes de cada promoção, reconciliar novamente contratos, planos, evidências e implementação com as versões aprovadas dos três documentos; registrar drift e bloquear promoção enquanto houver divergência, requisito não reconciliado ou alteração sem nova aprovação humana.

## Slice T-60 — Integrity, Rollback And Python-Free Compose

- [ ] **T-60** (`A-05`, `G5`): Registrar contagens, checksums ou marcadores de versão compatíveis para dados autoritativos e estado documental antes e depois de promoção e rollback, provando ausência de perda, duplicação, corrupção, órfãos e divergência silenciosa.
- [ ] **T-61** (`A-05`, `G5`): Definir e aprovar rollback estreito contra uma baseline versionada, cobrindo código/imagem, Compose, contratos, adapters e estado de dados/documentos; suspender mutações em falha e impedir efeito repetido, reprocessamento indevido ou perda durante a recuperação.
- [x] **T-62** (`A-06`, `G6`): Atualizar somente o Compose, Dockerfile e configuração necessária para que `docflow-next` construa, inicie e opere sem Python, FastAPI, LangGraph, `docflow-backend`, `docflow-chat-gateway` ou `docflow-mcp-server` no caminho ativo, mantendo as dependências aprovadas, persistência, storage e health/readiness existentes. Evidência confirmada: clean-start Podman/Compose passou para MongoDB, Redis e Web; smoke `/api/health`, `/api/talents` e `/api/jobs` passou; no estado final não há runtime Python/legado ativo.

## Slice T-70 — Narrow Ignore Checks

- [ ] **T-70** (`A-07`, `G7`): Restringir a limpeza e a revisão a artefatos regeneráveis comprovados, diferenciando-os de fonte, configuração, dados autoritativos e histórico protegido; não alterar os três diretórios legados nesta slice.
- [ ] **T-71** (`A-07`, `G7`): Realizar revisão humana estreita de `.gitignore` e dos caminhos relevantes com `git status --short`, `git diff --check`, `git status --ignored`, `git check-ignore -v <path>` e `git ls-files --others --ignored --exclude-standard`, comprovando que fonte ou histórico legado não foi removido ou mascarado.

## Slice T-80 — Final Review And Promotion

- [ ] **T-80** (`A-07`, `G7`): Produzir e aprovar humanamente o pacote final de regressão focada, E2E existente, build, clean-start Python-free, paridade G1-G4, integridade/rollback G5, controles mínimos, revisão de segurança e revisão de mudança. Esse pacote deve incluir obrigatoriamente as evidências dos testes T-53 a T-56 para prompt injection em chat, conteúdo malicioso documental/de prompt, bloqueio sem invocação de tool sensível e exclusões existentes de atributos protegidos em matching/shortlist. Evidência ausente ou falha bloqueia promoção e toda deleção física.
- [ ] **T-81** (`A-07`, `G7`): Congelar a baseline de produção aprovada e confirmar que os três diretórios legados permanecem intactos e versionados até as aprovações físicas separadas.

## Final Gate T-90 — Separately Approved Physical Deletion

- [x] **T-90** (`A-07`, `G7`): Obter aprovação humana específica e registrada para remover fisicamente `docflow-mcp-server` primeiro; somente após essa aprovação, executar a deleção e validar novamente a árvore resultante, paridade aplicável, controles, integridade de dados/documentos, rollback, `.gitignore`, build, E2E e clean-start Python-free. Evidência confirmada pelo humano: aprovação registrada e remoção/build validados; o diretório não existe na árvore física final.
- [x] **T-91** (`A-07`, `G7`): Somente se T-90 e sua validação passarem, obter nova aprovação humana específica e registrada para remover fisicamente `docflow-chat-gateway` segundo; executar a deleção e repetir toda a validação aplicável sobre a nova árvore antes de prosseguir. Evidência confirmada pelo humano: aprovação registrada e remoção/build validados; o diretório não existe na árvore física final.
- [x] **T-92** (`A-07`, `G7`): Somente se T-91 e sua validação passarem, obter nova aprovação humana específica e registrada para remover fisicamente `docflow-backend` por último; executar a deleção e repetir toda a validação aplicável sobre a árvore final. Evidência confirmada pelo humano: aprovação registrada e remoção/build validados; o diretório não existe na árvore física final.
- [ ] **T-93** (`A-07`, `G7`): Após cada deleção individualmente aprovada e validada, revisar o controle de versão e o rollback do estado resultante; qualquer falha ou aprovação ausente interrompe a sequência e bloqueia todas as remoções restantes. Lacuna de evidência: não há revisão registrada de controle de versão/rollback ou evidência de integridade/checksum; T-60/T-61 permanecem residuais.

### Evidência de implementação da Fase 0 (2026-12-22)

- Unit tests: 140/140 aprovados em 9 arquivos; typecheck aprovado; build Next aprovado.
- Playwright E2E: 4/4 aprovado.
- Clean-start Podman/Compose aprovado para MongoDB, Redis e Web; smoke `/api/health` (`ok`, persistência `mongodb`) e `/api/talents`/`/api/jobs` (HTTP 200) aprovado.
- T-90/T-91/T-92 aprovados pelo humano e diretórios legados removidos fisicamente; não há runtime Python/legado ativo.
- Residuais explícitos: T-60/T-61 não têm evidência registrada de integridade/rollback; T-70/T-71 não têm revisão humana estreita de Git registrada; T-80/T-81 não têm pacote completo aprovado; T-93 não tem revisão registrada de controle de versão/rollback.
