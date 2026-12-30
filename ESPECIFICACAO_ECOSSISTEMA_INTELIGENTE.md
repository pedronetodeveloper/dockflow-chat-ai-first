# DocFlow · Ecossistema Inteligente de Talentos

## Resumo executivo

O DocFlow deve evoluir de uma plataforma de gerenciamento de talentos e vagas para um ecossistema inteligente de recrutamento, onde pessoas, vagas, documentos e decisões são conectados por agentes de IA.

A principal experiência é uma rede viva de relacionamentos:

- Talentos são nós.
- Vagas são polos.
- Matches são conexões.
- Ártemis é o agente central.
- O recrutador supervisiona e confirma decisões.
- Cada ação gera contexto, evidência e histórico.

### Governança canônica do T-00

O T-00 implementa exclusivamente o desacoplamento e a equivalência do comportamento existente, não as funcionalidades de produto de fases posteriores. A ordem de exclusão física é servidor MCP, gateway de chat e backend por último, cada etapa com aprovação separada e validação nova. Os componentes internos FastAPI e MCP não são dependências do runtime-alvo; somente Next.js/TypeScript é runtime-alvo. A filtragem de injeção de prompt, o bloqueio de invocação de ferramentas sensíveis e as exclusões de atributos protegidos são controles existentes preservados por testes de regressão, não novas funcionalidades.

## Produto desejado

### Proposta

Criar uma plataforma que ajuda recrutadores a:

- Descobrir talentos.
- Encontrar vagas compatíveis.
- Construir shortlists.
- Entender scores de aderência.
- Criar e atualizar vagas.
- Analisar currículos.
- Executar triagens.
- Automatizar etapas reversíveis.
- Acompanhar a jornada dos processos.

### Princípios

- IA como assistente, não como caixa-preta.
- Humanos aprovam decisões sensíveis.
- Scores devem apresentar evidências.
- Dados sensíveis devem ser protegidos.
- Interfaces devem preservar contexto.
- Automação deve ser reversível.
- Interações devem ser rápidas e objetivas.
- O visual deve representar relações reais.

## Visão de interface

### Constelação DocFlow

Adotar uma linguagem visual baseada em uma constelação inteligente.

- Vagas são pontos maiores.
- Talentos são estrelas ou pontos menores.
- Matches fortes possuem conexões visíveis.
- Talentos de maior aderência aparecem com maior brilho.
- Novos dados produzem pulsos discretos.
- A seleção de uma vaga reorganiza o contexto.
- A seleção de um talento mostra suas relações.

### Estrutura da tela

#### Header

- Logo DocFlow.
- Busca global.
- Notificações.
- Conta da recrutadora.
- Altura ampliada para reforçar hierarquia.

#### Chat da Ártemis

- Ocupa o centro da experiência.
- Permite texto e voz.
- Permite anexar PDF.
- Usa estrelas como plano de fundo.
- Exibe ferramentas e resultados durante o processamento.
- Pode receber cards de match, shortlist e confirmação.

#### Painel RH

- Aparece à direita.
- Organiza vagas, talentos, matches e histórico.
- Pode ser reduzido para uma visão compacta.
- Deve mostrar relações entre entidades.

#### Modais

- Detalhes do talento.
- Criação e edição de vaga.
- Confirmação de exclusão.
- Confirmações críticas da Ártemis.

## Navegação

Visões recomendadas:

- Resumo.
- Vagas.
- Talentos.
- Matches.
- Processos.
- Histórico.
- Integrações.
- Ártemis.

Cada visão deve preservar o contexto do chat e da vaga selecionada.

## Visões funcionais

### Resumo

Mostrar:

- Vagas abertas.
- Novos talentos.
- Matches recentes.
- Curiosidades ou alertas de processo.
- Histórico recente.
- Próximas ações.

### Vagas

Permitir:

- Criar vaga.
- Editar vaga.
- Configurar pesos do Match ATS.
- Aplicar presets de matching.
- Visualizar o impacto dos pesos no ranking.
- Abrir vaga.
- Pausar vaga.
- Excluir vaga.
- Selecionar vaga.
- Ver talentos aderentes.
- Comparar skills exigidas.

### Talentos

Mostrar:

- Perfil público.
- Nome.
- Cargo.
- Senioridade.
- Competências.
- Domínios.
- Localização.
- Disponibilidade.
- Shortlist.
- Origem dos dados.

A tabela de talentos não deve mostrar match global sem uma vaga associada.

### Matches

Exibir três dimensões:

- Talento.
- Vaga.
- Percentual ATS.

Cada linha deve permitir:

- Abrir detalhes.
- Visualizar lacunas.
- Adicionar à shortlist.
- Ver currículo.
- Iniciar conversa com a Ártemis.

### Processos

Criar uma visualização de pipeline:

- Aplicado.
- Triagem.
- Entrevista.
- Avaliação.
- Proposta.
- Contratado.
- Recusado.

Cada candidato pode ser arrastado entre etapas somente quando autorizado.

### Histórico

Permitir:

- Listar conversas.
- Restaurar conversa.
- Criar nova conversa.
- Filtrar por vaga.
- Filtrar por talento.
- Reabrir decisão.

### Integrações

Permitir conectar bases externas de talentos ao ecossistema DocFlow.

Essa capacidade transforma as integrações em uma entrada contínua de talentos para a rede inteligente. Uma base externa não deve apenas importar registros: ela deve alimentar a constelação, o histórico de matches, a shortlist e as recomendações da Ártemis.

#### Tipos suportados

- API REST.
- CSV e Excel.
- OAuth com fornecedores compatíveis.
- Webhooks.
- ATS e HRIS.
- Bases internas ou privadas.
- Currículos individuais em PDF.

#### Experiência de conexão

O recrutador deve conseguir configurar uma integração pela interface em etapas:

1. Selecionar a origem.
2. Conectar credenciais ou realizar OAuth.
3. Testar o acesso.
4. Mapear os campos externos.
5. Revisar uma amostra dos dados.
6. Detectar duplicatas e inconsistências.
7. Confirmar a primeira importação.
8. Configurar sincronização automática.

Cada integração deve mostrar:

- Status da conexão.
- Última sincronização.
- Próxima sincronização.
- Novos talentos.
- Talentos atualizados.
- Registros ignorados.
- Erros.
- Histórico das execuções.

#### Mapeamento inteligente

Os dados externos devem ser normalizados para o modelo público do DocFlow:

- `display_name`.
- `role`.
- `seniority`.
- `skills`.
- `domains`.
- `summary`.
- `availability`.
- `location`.
- `match_ats`.
- `shortlisted`.

O assistente deve sugerir o mapeamento, permitindo ao usuário revisar campos como nome, cargo, senioridade, localização e competências.

A conexão não deve exigir que o navegador conheça secrets. API keys, tokens, refresh tokens e credenciais OAuth devem permanecer no backend.

#### Sincronização

A sincronização pode ocorrer por:

- Execução manual.
- Agenda periódica.
- Webhook.
- Solicitação da Ártemis.
- Atualização incremental pela origem.

Toda sincronização deve gerar um resumo chamado Sync Run, contendo:

- Quantidade recebida.
- Novos talentos.
- Talentos atualizados.
- Duplicatas detectadas.
- Registros ignorados.
- Erros por campo.
- Tempo de execução.
- Próximo cursor.

As atualizações não devem bloquear a interface. O processo deve ocorrer em segundo plano e informar progresso em tempo quase real.

#### Identidade e deduplicação

A conexão deve preservar a identidade do fornecedor e evitar criar candidatos repetidos.

Chaves recomendadas:

1. `source_id + source_talent_id`.
2. Email autorizado.
3. Identificador público consistente.
4. Heurística por nome, cargo e localização.
5. Revisão humana em casos ambíguos.

Uma duplicata pode resultar em:

- Atualização.
- Junção proposta.
- Registro separado.
- Revisão manual.
- Ignorar.

Nenhum registro sensível ou protegido deve ser usado para criar regras automáticas de ranking.

#### Integração com a Ártemis

Novos talentos provenientes de uma integração devem ficar disponíveis imediatamente para:

- Busca por ferramentas de IA locais em TypeScript fundamentadas no backend normalizado.
- Comparação com vagas.
- Criação de shortlist.
- Análise por Document Agent.
- Geração de match cards.
- Notificações de novos candidatos.

Exemplos de contexto para Ártemis:

- “Busque novos talentos integrados nas últimas 24 horas.”
- “Compare estes candidatos com a vaga JOB_101.”
- “Identifique talentos duplicados antes de criar a shortlist.”
- “Atualize o perfil de TAL_042 pela fonte externa.”

#### Segurança e LGPD

- Credenciais criptografadas.
- Secrets fora do navegador e dos logs.
- Webhooks assinados.
- Consentimento ou finalidade registrada.
- Controle de retenção.
- Exportação e exclusão de dados.
- Permissões por empresa e recrutador.
- Rate limiting e timeout.
- Deduplicação sem exposição de PII completa.
- Confirmação humana para junções ambíguas.

A especificação técnica completa está em [INTEGRACOES_BASE_TALENTOS.md](./INTEGRACOES_BASE_TALENTOS.md).

## Arquitetura de agentes

### Ártemis

Agente orquestrador.

Responsabilidades:

- Interpretar intenção.
- Escolher o agente especializado.
- Usar ferramentas locais do AI SDK em TypeScript; MCP apenas para integrações externas reais.
- Confirmar operações críticas.
- Apresentar evidências.
- Responder em português.

### Job Agent

Responsável por:

- Interpretar requisitos de vagas.
- Sugerir título.
- Sugerir senioridade.
- Extrair skills.
- Detectar vagas duplicadas.
- Identificar requisitos implícitos.

### Talent Agent

Responsável por:

- Buscar talentos.
- Ler perfis públicos.
- Comparar experiências.
- Identificar lacunas.
- Gerenciar shortlist.
- Encontrar talentos semelhantes.

### Matching Agent

Responsável por:

- Calcular aderência.
- Comparar vaga e talento.
- Gerar justificativas.
- Identificar skills aderentes.
- Explicar lacunas.
- Produzir um score transparente.

### Document Agent

Responsável por:

- Extrair texto de PDF.
- Identificar competências.
- Vincular documento ao talento.
- Detectar PII.
- Bloquear dados não autorizados.

### Workflow Agent

Responsável por:

- Atualizar etapas.
- Criar tarefas.
- Agendar entrevistas.
- Enviar notificações.
- Registrar decisões.
- Sugerir próximas ações.

### Talent Sync Agent

Responsável por:

- Interpretar o estado das integrações.
- Normalizar dados externos.
- Detectar novos talentos.
- Identificar alterações.
- Sugerir deduplicação.
- Solicitar revisão humana.
- Informar progresso e falhas de sincronização.
- Disponibilizar registros atualizados ao Talent Agent e ao Matching Agent.

## Componentes inteligentes

### Card de talento

Exibir:

- Avatar.
- Nome público.
- Cargo.
- Senioridade.
- Local.
- Skills.
- Disponibilidade.
- Status de shortlist.
- Score apenas quando uma vaga estiver ativa.

### Card de vaga

Exibir:

- Título.
- Equipe.
- Senioridade.
- Local.
- Status.
- Skills.
- Quantidade de talentos aderentes.
- Evolução do processo.

### Card de match

Exibir:

- Talento.
- Vaga.
- Percentual.
- Pontos fortes.
- Lacunas.
- Evidências.
- Confiança.
- Botões de shortlist e conversa.

### Card de confirmação

Exibir:

- Ação solicitada.
- Objetos afetados.
- Consequência.
- Confirmar.
- Cancelar.

## Score de Match explicável

O score não deve ser uma caixa-preta.

Modelo recomendado:

- Skills técnicas: 40%.
- Experiência relacionada: 25%.
- Senioridade: 15%.
- Localização e disponibilidade: 10%.
- Contexto da vaga: 10%.

Para cada score:

- Mostrar evidências.
- Mostrar skills aderentes.
- Mostrar lacunas.
- Permitir ajuste do peso.
- Destacar confiança.
- Não usar atributos protegidos.

### Configuração pelos parâmetros do RH

O responsável pela vaga deve configurar quais fatores a IA deve considerar e quanto cada fator pesa no Match ATS.

Essa configuração deve estar disponível por interface durante:

- A criação da vaga.
- A edição da vaga.
- A seleção da vaga ativa.
- Uma nova execução de triagem.

O RH deve poder ajustar os seguintes pesos:

- Skills técnicas.
- Experiência relacionada.
- Senioridade.
- Localização e disponibilidade.
- Contexto da vaga.
- Competências adicionais configuradas pela empresa.

Cada peso deve ser representado por um controle de porcentagem:

- Valor mínimo: 0%.
- Valor máximo: 100%.
- Soma obrigatória: 100%.
- Ajuste em incrementos configuráveis.
- Atualização imediata da barra visual.
- Preview dos pesos antes da aplicação.

Exemplo visual:

```text
Skills técnicas             40%
Experiência relacionada     25%
Senioridade                 15%
Localização & disponibilidade 10%
Contexto da vaga            10%
```

### Interface recomendada

A configuração pode ser apresentada como painel lateral chamado **Parâmetros do Match**.

Componentes:

- Título: “Score de Match Explicável”.
- Subtítulo: “Defina quais fatores são mais importantes para esta vaga”.
- Controles de porcentagem.
- Barras proporcionais.
- Indicador da soma atual.
- Botão para restaurar configuração padrão.
- Botão para visualizar como o ranking muda.
- Botão para salvar parâmetros.
- Histórico das configurações anteriores.

As barras devem alterar a cor apenas para organizar hierarquia visual:

- Azul: critérios técnicos.
- Verde: contexto e aderência prática.
- Cinza ou azul escuro: contexto da vaga.
- Vermelho não deve ser usado para pesos.

### Regras de validação

- Impedir salvar se a soma estiver diferente de 100%.
- Mostrar quanto falta ou excede.
- Permitir adicionar apenas critérios compatíveis com dados disponíveis.
- Impedir o uso direto de atributos protegidos.
- Informar quais dados sustentam cada peso.
- Preservar a configuração original da vaga.
- Criar uma nova versão ao alterar os pesos.

### Compatibilidade com a IA

Os pesos configurados devem virar um objeto usado pelo Matching Agent.

Exemplo conceptual:

```json
{
  "job_id": "JOB_101",
  "weights": {
    "technical_skills": 40,
    "related_experience": 25,
    "seniority": 15,
    "location_availability": 10,
    "job_context": 10
  }
}
```

O Matching Agent deve:

- Ler os pesos da vaga.
- Normalizar valores.
- Calcular o score base.
- Ranquear talentos.
- Produzir uma justificativa por fator.
- Mostrar evidências utilizadas.
- Aplicar guardrails independentes dos pesos.

O agente não pode aumentar arbitrariamente um score apenas por pedir que determinado atributo seja mais importante.

### Evolução do Match

Quando o RH altera os pesos:

1. O sistema cria uma nova configuração.
2. Mantém o ranking anterior como referência.
3. Recalcula os matches da vaga.
4. Apresenta mudanças de posição.
5. Exibe talentos que subiram ou desceram.
6. Solicita confirmação para salvar.
7. Atualiza a constelação e o histórico.

### Transparência para o RH

Para cada talento, o sistema deve mostrar:

- Score final.
- Contribuição de cada fator.
- Evidências utilizadas.
- Lacunas.
- Skills não correspondentes.
- Confiança da avaliação.
- Ranking anterior.
- Ranking atual.

Exemplo:

```text
Camila R. · 92%

Skills técnicas             38 / 40
Experiência relacionada     22 / 25
Senioridade                 15 / 15
Local & disponibilidade      9 / 10
Contexto da vaga             8 / 10
```

### Presets por empresa

O RH deve poder criar modelos reutilizáveis:

- Perfil técnico.
- Perfil de liderança.
- Perfil comercial.
- Perfil operacional.
- Perfil altamente sênior.
- Perfil para vaga remota.
- Modelo personalizado.

Um preset pode ser aplicado em lote e deve continuar editável para cada vaga.

### Guardrails dos pesos

Os pesos não podem:

- Usar raça, gênero, idade ou deficiência.
- Usar crença, religião ou orientação sexual.
- Usar endereço completo como critério de aptidão.
- Compensar dados protegidos por múltiplos proxies.
- Criar ranking que não tenha evidências verificáveis.
- Ignorar consentimento ou base autorizada para uso dos dados.

Se uma configuração tentar usar ou aproximar um atributo protegido, o sistema deve bloquear o ajuste e sugerir um critério profissional equivalente.

### Dados recomendados

Adicionar ao modelo da vaga:

```text
match_config_id
match_weights
match_config_version
match_config_updated_at
match_config_updated_by
match_config_source
```

Adicionar ao resultado do match:

```text
match_score
match_breakdown
match_evidence
match_confidence
match_version
previous_rank
current_rank
```

## Dados

### Talent

- talent_id.
- display_name.
- role.
- seniority.
- skills.
- domains.
- summary.
- availability.
- location.
- shortlisted.
- match_ats.
- external identities.
- source data.
- source_talent_id.
- source_updated_at.
- content_hash.
- sync_status.
- sync_error.
- last_synced_at.

### Job

- job_id.
- title.
- team.
- seniority.
- location.
- skills.
- status.
- owner.
- description.
- created_at.
- updated_at.

### Match

- talent_id.
- job_id.
- score.
- explanation.
- matched_skills.
- gaps.
- confidence.
- evidence.
- created_at.

### Conversation

- session_id.
- recruiter_id.
- job_id.
- messages.
- tool calls.
- moderation.
- shortlist.
- document_id.
- created_at.
- updated_at.

### Workflow

- process_id.
- talent_id.
- job_id.
- stage.
- owner.
- actions.
- notes.
- history.
- next_action.

### Integration

- integration_id.
- source_type.
- display_name.
- status.
- credential_reference.
- field_mapping.
- sync_frequency.
- webhook_secret_reference.
- last_sync_at.
- next_sync_at.

### IntegrationSyncRun

- run_id.
- integration_id.
- status.
- cursor_before.
- cursor_after.
- received.
- created.
- updated.
- ignored.
- duplicates.
- errors.
- started_at.
- completed_at.

## Segurança

### Moderação

- Bloqueio de PII.
- Proteção contra prompt injection.
- Filtragem de saída.
- Auditoria de ações.
- Grounding das respostas.
- Confirmação de mutações.
- Regras contra atributos protegidos.

### Autorização

- Recrutador visualiza apenas sua empresa.
- Integrações possuem permissões.
- Operações sensíveis possuem confirmação.
- Exclusões possuem registro.
- Agents não recebem credenciais externas.

## Automações

### Assistida

A IA recomenda uma ação e aguarda confirmação.

### Semi-autônoma

A IA executa ações reversíveis e informa o usuário.

### Autônoma limitada

A IA pode:

- Atualizar scores.
- Gerar resumos.
- Criar notificações.
- Identificar talentos novos.
- Sugerir próximas etapas.

### Não autônoma

Não permitir decisões autônomas para:

- Contratação.
- Recusa definitiva.
- Exclusão permanente.
- Uso de atributo protegido.
- Alteração de PII.
- Aprovação de vaga sem responsável.

## Eventos

A plataforma deve reagir a:

- Nova vaga criada.
- Novo talento importado.
- Currículo recebido.
- Match acima do threshold.
- Perfil atualizado.
- Vaga próxima do vencimento.
- Candidato sem resposta.
- Entrevista confirmada.
- Processo bloqueado.
- SLA próximo do limite.

## Motion

O movimento deve explicar relações, não decorar.

Momentos recomendados:

- Entrada das linhas da tabela.
- Transição entre visões.
- Atualização da barra de match.
- Pulso discreto em novos talentos.
- Conexão de vaga e candidatos.
- Entrada de modais.
- Mensagens chegando ao chat.
- Indicador de processamento da Ártemis.
- Erros desaparecendo após 2 segundos.

Evitar:

- Movimento contínuo em tabelas.
- Animações em todas as seções.
- Bounce ou elasticidade exagerada.
- Layout deslocando sob o cursor.
- Bloqueio da interface durante animações.

### Preferência por redução

Quando `prefers-reduced-motion` estiver ativo:

- Remover movimento espacial.
- Manter opacidade e feedback de estado.
- Remover pulso contínuo.
- Preservar foco e resultado.

## Responsividade

### Desktop

- Header em toda largura.
- Chat à esquerda.
- Painel RH à direita.
- Rede de relações no painel.

### Tablet

- Chat ocupa maior parte.
- Painel se transforma em drawer.
- Tabs permanecem acessíveis.

### Mobile

- Header compacto com busca abaixo.
- Chat ocupa a tela principal.
- Painel vira abas inferiores.
- Modais ocupam largura máxima.
- Ações permanecem em linha quando possível.

## Métricas

### Produto

- Tempo até encontrar talentos.
- Tempo até primeira shortlist.
- Taxa de conversão de vaga.
- Tempo até entrevista.
- Taxa de retorno ao histórico.
- Taxa de uso da Ártemis.

### IA

- Precisão do ranking.
- Taxa de resposta fundamentada.
- Taxa de ferramenta concluída.
- Taxa de PII bloqueada.
- Taxa de respostas recusadas corretamente.
- Confiança média.

### Operação

- Latência de chat.
- Tempo de processamento de PDF.
- Falhas de ferramentas de IA/integração, rastreando MCP externo separadamente quando presente.
- Falhas de integração.
- Tempo de sincronização.
- Taxa de duplicação.
- Registros ignorados por sincronização.
- Tempo até um novo talento aparecer no pool.
- Taxa de revisão manual de duplicatas.

## Roadmap

### Fase 1 · Fundação

- Integrar telas existentes.
- Histórico de chat.
- Shortlist persistente.
- Detalhes de talentos.
- CRUD de vagas.
- Matches explicáveis.
- Configuração de pesos do Match ATS pela interface.
- Integração CSV.

### Fase 2 · Ecossistema

- Constelação contextual.
- Processo de candidatos.
- Cards inteligentes.
- Timeline de eventos.
- Notificações.
- Integração API.
- Webhooks.
- Sincronização incremental de bases externas.
- Preview de importação e deduplicação.

### Fase 3 · Automação

- Automações assistidas.
- Triagem por agente.
- Atualização de etapas.
- Agendamento.
- Alertas automáticos.
- Sincronização em tempo quase real.

### Fase 4 · Rede

- Perfis públicos de talentos.
- Candidatura direta.
- Recomendações proativas.
- Marketplace de vagas.
- Marketplace de integrações.
- Comunidades de skills.

## Critérios de sucesso

O ecossistema estará bem implementado quando:

- Uma vaga conecta automaticamente talentos existentes.
- A IA explica por que recomendou alguém.
- O recrutador consegue confirmar ou cancelar ações.
- Novas bases alimentam o pool sem perder contexto.
- Cada interação deixa rastreabilidade.
- O usuário entende o estado da plataforma.
- O sistema parece conectado, não fragmentado.
- A interface é clara em desktop e mobile.
- O movimento reforça relações reais.
- O recrutador mantém controle sobre decisões sensíveis.
- O RH pode definir os pesos do Match ATS por vaga.
- Cada ranking recalculado preserva evidências e comparação anterior.
- Uma base externa pode ser conectada pela interface.
- Novos talentos entram no pool sem exposição indevida de PII.
- Integrações mostram progresso, erros e histórico.
- A Ártemis usa os talentos sincronizados nas buscas e matches.
