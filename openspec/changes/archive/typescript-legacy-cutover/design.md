# Design — `typescript-legacy-cutover`

## Decisão

Desacoplar apenas o comportamento já aprovado dos serviços Python e torná-lo operacional em `docflow-next`. O trabalho preserva contratos, efeitos, erros, documentos, dados e experiência de chat existentes; ele não entrega novas funcionalidades de roadmap.

As Route Handlers, os serviços TypeScript e as tools locais do Vercel AI SDK compartilham os mesmos limites de identidade, autorização, confirmação, auditoria e acesso à fonte autoritativa. `docflow-backend`, `docflow-chat-gateway` e `docflow-mcp-server` deixam de participar do runtime interno, mas permanecem fisicamente no repositório até as aprovações de deleção separadas.

FastAPI não é reescrita nem adaptada como novo backend. Não haverá proxy Python, escrita dupla, store paralelo, fixture de fallback ou roteamento por requisição para legado. MCP não compõe a execução interna de ações existentes.

## Princípio E Escopo

- **Paridade:** portar o comportamento observável existente, não o formato interno ou a arquitetura dos serviços Python.
- **Autoridade única:** cada agregado existente possui exatamente um adapter autoritativo para persistência e, quando aplicável, storage/indexação.
- **Compatibilidade:** IDs, campos, formas de resposta, relações, códigos de erro e efeitos existentes permanecem estáveis.
- **Migração mínima:** reutilizar dados e caminhos existentes; transformar somente o necessário para o contrato TypeScript, sem troca de provider, reindexação ampla ou remodelagem de domínio.
- **Falha explícita:** incompatibilidade, indisponibilidade ou evidência incompleta interrompe a operação; nunca seleciona uma fonte alternativa silenciosamente.
- **Rollback:** toda promoção usa baseline versionada, estado de dados verificável e procedimento reversível sem perda ou duplicação.

Este design cobre inventário, paridade de domínio, documentos, ferramentas internas, chat, Compose Python-free, integridade, rollback e evidência de cutover.

Ficam explicitamente fora: CSV/Excel; REST/OAuth/webhooks e novas integrações; workers, filas, DLQ ou expansão assíncrona; matching avançado, ranking novo ou atributos protegidos; processo de recrutamento completo; hardening de Fase 1; ciclo LGPD completo de Fase 11; novos providers, frameworks, protocolos, bancos, storage, contratos públicos ou persistidos.

## T-00 E Bloqueio De Início

Antes de implementar ou promover qualquer capacidade, T-00 deve reconciliar e registrar a versão aprovada de:

- `ROADMAP_ECOSSISTEMA_INTELIGENTE.md`;
- `ESPECIFICACAO_ECOSSISTEMA_INTELIGENTE.md`;
- `INTEGRACOES_BASE_TALENTOS.md`.

O inventário resultante registra comportamento existente, contratos, IDs/campos, relações, chamadas legadas, fonte autoritativa, adapter TypeScript proprietário, controles aplicáveis, evidência esperada, contradições e resolução humana. A mudança de requisito canônico reabre T-00. Sem aprovação de T-00, não há implementação nem cutover.

## Estrutura De Decoupling

`docflow-next` é o único owner TypeScript do runtime. A implementação pode usar diretórios existentes equivalentes e deve manter estas fronteiras:

- Route Handlers validam a fronteira HTTP e chamam serviços TypeScript;
- serviços de domínio preservam regras e efeitos existentes;
- contratos Zod ou contratos estabelecidos validam entradas, saídas, erros e argumentos de tools;
- repositories/adapters expõem a fonte autoritativa existente por agregado;
- o pipeline de documentos usa os adapters de storage, extração, chunking, moderação e busca já necessários ao comportamento atual;
- tools AI locais são adapters finos sobre os mesmos serviços autenticados das rotas;
- composição por ambiente seleciona explicitamente os adapters existentes, sem fallback automático.

Não se cria agregado, store, provider ou camada pública nova para cumprir o cutover. Um serviço e sua tool equivalente chamam o mesmo repository/adapter autoritativo.

## Ownership Da Implementação

- **Route Handlers:** mantêm a forma HTTP e de streaming atuais, validam a entrada, derivam contexto no servidor e chamam o serviço correspondente.
- **Serviços TypeScript:** preservam as regras, validações, erros, efeitos e relações existentes sem depender do modelo ou de transporte Python.
- **Adapter autoritativo por agregado:** Route Handler e tool local usam a mesma instância de serviço/repository para o agregado preservado. Não há escrita dupla ou seleção dinâmica da fonte.
- **Tools locais:** expõem apenas capacidades internas já existentes e chamam os mesmos serviços das rotas; a saída do modelo nunca concede autorização.
- **Legado:** fornece evidência de comparação e recuperação de versão somente. Não recebe tráfego por fallback automático nem novas correções funcionais além das necessárias ao diagnóstico aprovado.
- **UI e browser:** continuam consumindo os contratos públicos existentes, sem credenciais, PII não necessária ou autoridade derivada do cliente.

A organização física exata acompanha os módulos já existentes em `docflow-next`; este design não exige uma árvore nova nem uma nova abstração pública.

## Contratos E Adapters

Os contratos existentes são a baseline. Schemas Zod ou contratos TypeScript equivalentes cobrem somente as fronteiras não confiáveis já existentes: HTTP/chat, upload/documento, argumentos e resultados de tools, e leitura da fonte persistida. Tipos compartilhados derivam do schema ou do contrato estabelecido, sem DTO paralelo.

IDs, campos, nomes, formatos, nulabilidade, relações, paginação/cursors, códigos de erro, status HTTP e semântica de mutação permanecem estáveis. Mudança incompatível em API, documento ou dado persistido não pertence a este design e bloqueia o cutover até handoff separado.

Para cada agregado já inventariado existe um único adapter autoritativo. O adapter preserva tipos e relações existentes, mapeia somente diferenças de transporte ou persistência inevitáveis e falha explicitamente para estado indisponível, inválido ou incompatível. Não pode escolher memória, fixture, FastAPI, outro store ou snapshot em runtime.

A migração é mínima e reversível: reutiliza a mesma fonte e storage; acrescenta transformação somente para preservar IDs e campos estáveis; evita reindexação, copy-on-write, dupla escrita, remodelagem e migração de massa não exigida; e registra contagens/checksums antes e depois de promoção e rollback.

## Adapters Persistentes Dos Agregados

O inventário G0 define o agregado, o owner TypeScript e a fonte autoritativa já utilizada. Repositories e services adicionam apenas a fronteira necessária ao acesso TypeScript, preservando filtros, consultas, relações e efeitos existentes.

Não se seleciona provider novo, não se cria coleção paralela e não se altera política de tenancy ou concorrência como parte deste cutover. Divergência de contagem, checksum, campo estável, ID, versão ou relação bloqueia a capacidade.

## Encaminhamento De Documentos

O TypeScript executa os caminhos de documentos já existentes: upload e associação à entidade; validação de MIME, tamanho e arquivo ausente/inválido; extração, chunking, moderação e busca; metadados, estado, storage, recuperação e download; migração/reconciliação de estado existente; reprocessamento e deleção aprovada.

A semântica do pipeline não é redesenhada. Metadados, blobs, chunks e índices já utilizados permanecem vinculados aos mesmos IDs e relações. O novo código preserva falhas, timeout, PDF inválido ou sem texto, duplicidade e indisponibilidade sem retry cego. Migração e deleção exigem verificações de existência, vínculo e integridade dos derivados aplicáveis.

Nenhum provider, storage, indexação, moderação externa ou política de retenção nova é selecionado por este encaminhamento. O trabalho usa os adapters existentes necessários ao comportamento atual.

## Tools Internas Locais Do AI SDK

Cada ação Python/MCP interna necessária ao comportamento preservado é substituída por uma tool TypeScript local do Vercel AI SDK. A tool valida argumento, sessão e contexto no servidor; chama o mesmo serviço e adapter da Route Handler equivalente; reaplica autorização, confirmação, audit intent/resultado, grounding e minimização existentes; retorna somente IDs/campos observados e autorizados; e preserva cancelamento, timeout, erro tipado e falha parcial.

A tool não chama `docflow-mcp-server`, FastAPI, LangGraph ou outro processo Python. A saída do modelo permanece separada de validação, autorização, confirmação e mutação. MCP não compõe o runtime interno deste cutover.

## Matriz De Compatibilidade De Chat

| Superfície | Escopo preservado | Evidência mínima |
| --- | --- | --- |
| JSON | método, rota, payload, resposta, IDs, status e erros do modo não-stream | contract/regression e comparação campo a campo/efeitos |
| Stream | protocolo, cabeçalhos, framing, ordem e término do stream | E2E de início, progressão, conclusão e encerramento |
| Eventos | nomes, payload, sequência e eventos de tool, moderação e erro existentes | gravação e comparação por evento |
| Sessões | criação, retomada, isolamento, ID e associação usuário/conversa | persistência, restart e identidade/contexto |
| Histórico | ordenação, conteúdo, paginação/cursor e IDs das mensagens | comparação de leitura/retomada e estabilidade dos IDs |
| Erros | status, código, corpo, correlação, retryability e timing observados | validação, indisponibilidade, moderação, timeout e falha parcial |
| Cancelamento | abort do cliente, parada de stream/tool e estado persistido observável | E2E de cancelamento precoce sem efeito adicional |
| Upload/PDF | upload no chat, validação, processamento, referência e erro | PDF válido e casos inválidos, incluindo metadata e forwarding |
| Moderação/grounding/confirmação | decisões e limites existentes antes/depois de AI/tools | bloqueio, IDs grounding e confirmação independente do modelo |

A matriz não autoriza evento, endpoint, campo ou comportamento novo.

## Registro De Cutover

Cada capacidade inventariada registra owner TypeScript, estado `blocked|ready|active|rollback`, rota/serviço, fonte autoritativa, versão de contrato, evidência G0-G7 aplicável, counts/checksums da baseline e versão de rollback. O registro é documentação/controle operacional, não mecanismo de roteamento.

Somente capacidade aprovada como `active` recebe tráfego normal. O estado `blocked` ou uma falha TypeScript produz erro explícito; não há campo de fallback nem seleção automática de legado, memória, fixture ou fonte alternativa. Mudança de estado requer aprovação e artefato humano rastreável, sem segredo ou PII.

## Migração Por Capacidade

Para cada capacidade existente:

1. registrar contrato, efeito, erro, source of truth, dados/documentos e controls na baseline G0;
2. portar schema, serviço, Route Handler e tool local sem alterar o contrato observável;
3. comprovar leitura/escrita contra a única fonte autoritativa, sem escrita dupla;
4. comparar respostas, efeitos, IDs/campos, chat e documentos com a baseline aprovada;
5. exercer loading, vazio, cancelamento, timeout, indisponibilidade e falha parcial aplicáveis;
6. registrar contagens/checksums, evidência, versão TypeScript e rollback;
7. obter aprovação humana e promover explicitamente;
8. validar restart/cutover e, em falha, executar rollback humano para a baseline.

Uma nova tentativa de mutação exige comprovação de que a anterior não teve efeito ou foi revertida. FastAPI, MCP interno, fixtures, memória e fontes alternativas não participam da recuperação automática.

## Controles De Segurança Existentes

O cutover preserva os controles mínimos já exercitados pelos fluxos, sem convertê-los em programa novo de hardening:

- identidade e contexto derivados no servidor, nunca a partir de payload ou modelo;
- autorização server-side e confirmação existente para mutações sensíveis;
- filtro/minimização de PII, grounding e restrição dos campos expostos ao browser, tools e logs;
- audit intent e resultado pela fronteira existente, sem segredo/credencial em prompts, logs, tool output, browser ou audit payload;
- integridade entre metadata autoritativa, blob, chunks e índices já aplicáveis à operação de documento;
- confirmação e reconciliação para deleção ou reprocessamento de documentos existentes;
- ausência de retry cego de mutação e comportamento explícito em timeout, cancelamento ou indisponibilidade;
- saída do modelo separada de validação, autorização, confirmação, mutação e auditoria.

A revisão cobre somente regressão de PII existente e integridade dos caminhos de documentos. Não exige matriz LGPD 7x11, lifecycle completo da Fase 11, hardening da Fase 1, novo modelo de tenancy, criptografia, retenção ou política de segredo. Regressão de controle existente ainda bloqueia o gate correspondente.

## Compose Python-Free

O Compose ativo mantém `docflow-next` como processo principal e inclui somente as dependências aprovadas que o comportamento existente já utiliza para persistência, storage e demais operações. Não inicia Python, FastAPI, LangGraph, `docflow-backend`, `docflow-chat-gateway` ou `docflow-mcp-server` no caminho de runtime.

Dockerfile, variáveis, volumes, health/readiness e configuração de ambiente devem construir e iniciar a aplicação TypeScript sem intérprete Python ou serviço legado. Configuração ausente ou incompatível falha explicitamente. O Compose de cutover não seleciona provider, store ou perfil legado alternativo.

G6 cobre build, clean-start, readiness, operação do chat/documentos/capacidades existentes e restart com dados autoritativos preservados.

## Migração E Rollback

Antes de promover, a baseline registra versão/imagem de `docflow-next`, Compose, contratos, adapters, schema/metadata usados e ponto de recuperação aprovados. Para cada agregado e estado de documento existente são coletadas contagens e checksums/version markers compatíveis.

A migração usa no máximo as transformações necessárias para stable IDs/fields. Se houver incompatibilidade ou transformação mais ampla, a promoção para. O cutover não copia dados para store paralelo, não combina respostas de fontes e não reprocessa documentos indiscriminadamente.

Em falha, o operador suspende novas mutações, preserva evidências, retorna à baseline aprovada e compara novamente contagens, checksums, relações e estado documental. Rollback não pode causar perda, duplicação, divergência silenciosa, órfão ou efeito repetido. Qualquer retorno ao legado é uma operação humana separada, explicitamente aprovada, e não fallback por requisição.

## Gates De Cutover

Os únicos gates são G0-G7, cumulativos e aprovados separadamente:

- **G0, Inventário:** T-00 aprovado e inventário completo de comportamento, contrato, dados, documentos, tools, chat, configuração e dependência legada.
- **G1, Domínio:** contratos, efeitos, erros, busca, shortlist, CRUD e base matches preservados em TypeScript, com a mesma fonte autoritativa e sem comportamento novo.
- **G2, Documentos:** upload, validação, extração, chunking, moderação, storage, metadata, retrieval, busca, migração, reprocessamento e deleção preservados, com integridade de derivados.
- **G3, Chat:** matriz JSON/stream/eventos/sessões/histórico/erros/cancelamento/PDF aprovada por clientes e E2E existentes.
- **G4, Tools locais:** capacidades internas existentes executam por tools TypeScript locais sobre os serviços autenticados das rotas; sem transporte Python/MCP interno.
- **G5, Dados e rollback:** restart, promoção e rollback sem perda, duplicação, corrupção, órfão ou source divergence, comprovados por contagens/checksums e procedimento aprovado.
- **G6, Compose Python-free:** runtime local inicia e opera sem Python, FastAPI, LangGraph ou processos legados, mantendo persistência, storage, health/readiness e dependências existentes.
- **G7, Evidência final:** revisão humana de regressão focada, E2E, build, clean-start, rollback, controles existentes e mudança restrita; evidência ausente ou falha bloqueia promoção e deleção.

Evidência de unidade/contrato não substitui paridade operacional, E2E ou integridade. Hardening de Phase 1 e lifecycle/matriz LGPD completos não são gates deste cutover.

## Remoção Física Separada

Passar G0-G7 autoriza a sequência de remoção, mas não executa deleção automaticamente. Todos os diretórios permanecem intactos até uma decisão humana específica para cada operação.

A ordem física obrigatória é:

1. remover `docflow-mcp-server`;
2. somente após aprovação e validação fresca da remoção anterior, remover `docflow-chat-gateway`;
3. somente após aprovação e validação fresca das duas remoções anteriores, remover `docflow-backend` por último.

Cada etapa exige aprovação registrada, validação contra a árvore resultante, clean-start Python-free, paridade aplicável, integridade de dados/documentos e rollback compatível com o controle de versão. Antes de cada deleção, a evidência G0-G7 deve continuar aplicável ao estado resultante. Falha ou aprovação ausente interrompe a sequência e bloqueia as deleções seguintes.

A ordem inversa, a remoção em lote ou a remoção antecipada para satisfazer um gate não são permitidas.

## Aprovações E Stop Conditions

O mantenedor humano aprova separadamente T-00, o inventário G0, cada resultado G1-G7, a baseline/rollback de produção e cada remoção física. O cutover para quando houver comportamento divergente, evidência ausente, regressão de controle existente, integridade não demonstrada, rollback falho ou processo Python no caminho ativo.

Handoff distinto é necessário para quebra de contrato público/persistido, provider novo, feature de roadmap, nova integração, mudança de segurança/tenancy, hardening de Phase 1, lifecycle LGPD completo ou qualquer exceção fora deste escopo. Aprovação anterior de outro slice não substitui a aprovação aplicável.

## Consequências

O resultado operacional é um único runtime TypeScript para UI, API, domínio, chat, documentos e tools internas, com uma fonte autoritativa existente por agregado e Compose sem Python. A portabilidade fica explícita, observável e reversível.

O custo é manter evidência de paridade e integridade em vez de assumir equivalência por implementação. A recompensa do cutover é justamente reduzida: os serviços Python deixam de ser dependências ativas; novas capacidades de produto, integrações ou hardening permanecem fora desta mudança.
